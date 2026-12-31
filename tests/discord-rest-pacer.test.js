const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('discord.js');
const { createDiscordRestPacer, paceDiscordRest } = require('../discord-rest-pacer');

function setup(requestsPerSecond = 8) {
  let now = 0;
  let id = 0;
  const timers = new Map();
  const logs = [];
  const pacer = createDiscordRestPacer({
    requestsPerSecond, now: () => now,
    setTimer: (callback, delay) => { timers.set(++id, { callback, delay }); return id; },
    clearTimer: (key) => timers.delete(key),
    log: { warn: (message) => logs.push(message) },
  });
  return {
    pacer, timers, logs,
    advance(ms) {
      now += ms;
      for (const [key, timer] of [...timers]) {
        if (timer.delay <= ms) {
          timers.delete(key);
          timer.callback();
        }
      }
    },
  };
}

const ordinary = { method: 'PATCH', fullRoute: '/webhooks/123/token/messages/@original' };
const callback = { method: 'POST', fullRoute: '/interactions/123/token/callback' };
const other = { method: 'POST', fullRoute: '/channels/123/messages' };

async function flush() {
  await Promise.resolve();
}

test('all outbound REST routes share one budget and callbacks use the urgent slots', async () => {
  const state = setup();
  const sent = [];
  for (let i = 0; i < 8; i++) state.pacer.wait(ordinary).then(() => sent.push(`ordinary${i}`));
  state.pacer.wait(callback).then(() => sent.push('callback'));
  state.pacer.wait(other).then(() => sent.push('other'));
  await flush();
  assert.equal(sent.length, 9);
  assert.equal(sent.at(-1), 'callback');
  assert.equal(state.timers.size, 1);
  state.advance(1000);
  await flush();
  assert.equal(sent.at(-1), 'other');
  assert.equal(state.timers.size, 0);
});

test('callbacks take priority over queued ordinary requests without starving them', async () => {
  const state = setup();
  const sent = [];
  for (let i = 0; i < 8; i++) state.pacer.wait(ordinary).then(() => sent.push(`ordinary${i}`));
  state.pacer.wait(ordinary).then(() => sent.push('queued ordinary'));
  for (let i = 0; i < 10; i++) state.pacer.wait(callback).then(() => sent.push(`callback${i}`));
  await flush();
  assert.equal(sent.length, 9);
  assert.equal(sent.at(-1), 'callback0');
  state.advance(1000);
  await flush();
  assert.equal(sent.filter((item) => item.startsWith('callback')).length, 9);
  assert.ok(sent.includes('queued ordinary'));
  assert.equal(sent.filter((item) => item.startsWith('callback')).at(-1), 'callback8');
  state.advance(1000);
  await flush();
  assert.equal(sent.at(-1), 'callback9');
});

test('the urgent budget cannot exceed nine requests per second or 270 in 30 seconds', async () => {
  const state = setup(9);
  let sent = 0;
  for (let i = 0; i < 300; i++) state.pacer.wait(callback).then(() => sent++);
  await flush();
  assert.equal(sent, 9);
  for (let i = 1; i < 30; i++) {
    state.advance(1000);
    await flush();
    assert.equal(sent, (i + 1) * 9);
  }
  state.advance(1000);
  await flush();
  assert.equal(sent, 279);
  assert.ok(state.logs.length > 0);
  assert.match(state.logs[0], /interaction callbacks are queued/);
});

test('the pacer wraps the real REST request method and preserves its receiver and errors', async () => {
  const state = setup();
  const calls = [];
  const rest = {
    marker: 'rest',
    request(request) { calls.push([this.marker, request]); return Promise.reject(new Error('request failed')); },
  };
  paceDiscordRest(rest, state.pacer);
  await assert.rejects(rest.request(callback), /request failed/);
  assert.deepEqual(calls, [['rest', callback]]);
  assert.throws(() => createDiscordRestPacer({ requestsPerSecond: 10 }), /integer from 1 to 9/);
});

test('Discord.js routes interaction callbacks through the shared pacer', async () => {
  const state = setup(2);
  const client = new Client({ intents: [], rest: { globalRequestsPerSecond: 50 } });
  const calls = [];
  client.rest.queueRequest = async (request) => {
    calls.push(request.method);
    return new Response(null, { status: 204 });
  };
  paceDiscordRest(client.rest, state.pacer);
  await client.rest.post(callback.fullRoute);
  await client.rest.get('/channels/456');
  const get = client.rest.get('/channels/123');
  await flush();
  assert.deepEqual(calls, ['POST', 'GET']);
  state.advance(1000);
  await get;
  assert.deepEqual(calls, ['POST', 'GET', 'GET']);
  assert.equal(state.timers.size, 0);
});
