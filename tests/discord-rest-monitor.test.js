const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createDiscordRestMonitor } = require('../discord-rest-monitor');

function setup(options = {}) {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  const logs = [];
  let disconnects = 0;
  let restarts = 0;
  const monitor = createDiscordRestMonitor({
    now: () => now,
    setTimer: (callback, delay) => {
      const id = ++nextId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    log: { warn: (...args) => logs.push(args) },
    onRestartScheduled: () => { disconnects++; },
    onRestart: () => { restarts++; },
    ...options,
  });
  return {
    monitor, timers, logs,
    setTime: (value) => { now = value; },
    get disconnects() { return disconnects; },
    get restarts() { return restarts; },
  };
}

const request = { method: 'get', route: '/test' };
function response(status, headers = {}) {
  return { status, headers: { get: (key) => headers[key] ?? null } };
}

test('global HTTP 429 disconnects once and waits for Discord retry-after before exiting', () => {
  const state = setup();
  state.monitor.response(request, response(429, { 'x-ratelimit-global': 'true', 'retry-after': '65.5' }));
  state.monitor.response(request, response(429, { 'x-ratelimit-global': 'true', 'retry-after': '60' }));
  assert.equal(state.disconnects, 1);
  assert.equal(state.timers.size, 1);
  assert.equal([...state.timers.values()][0].delay, 65500);
  assert.match(state.logs[0][0], /Automatic restart scheduled in 66s.*HTTP 429 \(global\)/);
  [...state.timers.values()][0].callback();
  assert.equal(state.restarts, 1);
  state.monitor.response(request, response(429, { 'x-ratelimit-global': 'true' }));
  assert.equal(state.restarts, 1);
  assert.equal(state.timers.size, 1);
});

test('route-specific 429s and normal Discord.js pacing do not restart', () => {
  const state = setup();
  state.monitor.response(request, response(429, { 'x-ratelimit-scope': 'user', 'retry-after': '1' }));
  state.monitor.rateLimited({ global: true, scope: 'user', retryAfter: 800, ...request });
  state.monitor.rateLimited({ global: false, scope: 'user', retryAfter: 1000, ...request });
  assert.equal(state.disconnects, 0);
  assert.equal(state.timers.size, 0);
  assert.equal(state.restarts, 0);
});

test('the rolling 300-request cap schedules one restart and expires old requests', () => {
  const state = setup();
  for (let i = 0; i < 299; i++) state.monitor.response(request, response(200));
  assert.equal(state.timers.size, 0);
  state.setTime(30000);
  state.monitor.response(request, response(200));
  assert.equal(state.timers.size, 0);
  for (let i = 0; i < 298; i++) state.monitor.response(request, response(200));
  assert.equal(state.timers.size, 0);
  state.monitor.response(request, response(200));
  assert.equal(state.disconnects, 1);
  assert.equal([...state.timers.values()][0].delay, 30000);
  state.monitor.response(request, response(200));
  assert.equal(state.timers.size, 1);
  assert.equal(state.disconnects, 1);
  assert.match(state.logs[0][0], /300 Discord REST requests in 30s/);
});

test('global Discord events can extend a pending restart but cannot create another', () => {
  const state = setup({ requestLimit: 2 });
  state.monitor.response(request, response(200));
  state.monitor.response(request, response(200));
  const firstTimer = [...state.timers.keys()][0];
  state.monitor.rateLimited({ global: true, scope: 'global', retryAfter: 45000, ...request });
  assert.equal(state.timers.has(firstTimer), false);
  assert.equal(state.timers.size, 1);
  assert.equal([...state.timers.values()][0].delay, 45000);
  state.monitor.rateLimited({ global: true, scope: 'global', retryAfter: 35000, ...request });
  assert.equal(state.disconnects, 1);
  assert.equal(state.timers.size, 1);
  assert.equal([...state.timers.values()][0].delay, 45000);
});

test('the default restart delay applies when Discord gives no retry-after', () => {
  const state = setup();
  state.monitor.response(request, response(429, { 'x-ratelimit-scope': 'global' }));
  assert.equal([...state.timers.values()][0].delay, 30000);
  assert.equal(state.disconnects, 1);
});

test('the bot wires the monitor to Discord and exits for the hosting auto-restart', () => {
  const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
  const hosting = fs.readFileSync(require.resolve('../discloud.config'), 'utf8');
  assert.match(index, /client\.rest\.on\('response', discordRestMonitor\.response\)/);
  assert.match(index, /client\.rest\.on\('rateLimited', discordRestMonitor\.rateLimited\)/);
  assert.match(index, /void client\.destroy\(\)\.catch/);
  assert.match(index, /process\.exit\(1\)/);
  assert.match(hosting, /^AUTORESTART=true$/m);
});
