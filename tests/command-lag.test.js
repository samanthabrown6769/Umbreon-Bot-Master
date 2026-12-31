const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { Client } = require('discord.js');

const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = index.indexOf(start);
  const to = index.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return index.slice(from, to);
}

test('ordinary commands allow quick follow-ups and rejected commands do not consume the global limit', () => {
  let now = 10000;
  const context = vm.createContext({
    Date: { now: () => now }, process: { env: { GLOBAL_COMMANDS_PER_10S: '3' } },
  });
  vm.runInContext(extract('const USER_COMMAND_GAP_MS =', '\n// Logs Discord REST usage'), context);
  assert.equal(context.isCommandThrottled('one'), false);
  now = 10100;
  assert.equal(context.isCommandThrottled('one'), true);
  now = 10250;
  assert.equal(context.isCommandThrottled('one'), false);
  assert.equal(context.isCommandThrottled('two'), false);

  assert.equal(context.isCommandThrottled('three'), false);
  assert.equal(context.isCommandThrottled('four'), true);
  assert.equal(context.isCommandThrottled('four'), true);
  now = 20251;
  assert.equal(context.isCommandThrottled('four'), false);
});

test('throttled prefix commands notify once per second and slash commands always notify', () => {
  let now = 10000;
  const replies = [];
  const context = vm.createContext({
    Date: { now: () => now }, lastCommandThrottleNoticeAt: new Map(),
  });
  vm.runInContext(extract('function replyCommandThrottle(', "\nclient.on('messageCreate'"), context);
  const message = { author: { id: 'user' }, reply: (text) => replies.push(text) };
  context.replyCommandThrottle(message);
  context.replyCommandThrottle(message);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Please wait/);
  now = 11000;
  context.replyCommandThrottle(message);
  assert.equal(replies.length, 2);
  context.replyCommandThrottle({ ...message, isSlashCommand: true });
  context.replyCommandThrottle({ ...message, isSlashCommand: true });
  assert.equal(replies.length, 4);
});

test('throttled buttons send one ephemeral response and never reach their handlers', async () => {
  let listener;
  const calls = [];
  const handlers = [];
  const tracked = [];
  const context = vm.createContext({
    client: { on: (name, handler) => { if (name === 'interactionCreate') listener = handler; } },
    discordRestMonitor: { interaction: (interaction) => tracked.push(interaction), buttonThrottled: () => tracked.push('throttled') },
    isUserBanned: () => false, getButtonClickCooldownRemaining: () => 250,
    throttledButtonInteractions: new WeakSet(), formatButtonCooldown: () => 'Please wait 1 second before clicking again.',
    recordButtonClick: () => handlers.push('recorded'), handleInteractionCreate: async () => handlers.push('handled'),
    MessageFlags: { Ephemeral: 64 },
  });
  vm.runInContext(extract("client.on('interactionCreate'", '\nasync function handleSlashEncounter('), context);
  const interaction = {
    user: { id: 'user' }, isButton: () => true,
    reply: async (payload) => { calls.push(['reply', payload]); },
    deferReply: async () => { calls.push(['deferReply']); },
    editReply: async () => { calls.push(['editReply']); },
  };
  listener(interaction);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'reply');
  assert.equal(calls[0][1].content, 'Please wait 1 second before clicking again.');
  assert.equal(calls[0][1].flags, 64);
  assert.deepEqual(handlers, []);
  assert.deepEqual(tracked, [interaction, 'throttled']);
  assert.equal(context.throttledButtonInteractions.has(interaction), true);
});

test('ordinary commands continue when optional Patreon role sync fails', async () => {
  const errors = [];
  const context = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, Date,
    patreonTierSyncedAt: new Map(), isUserBanned: () => false, isCommandThrottled: () => false,
    ignoreImplicitReplyMention: () => {}, getBannedCommandTargetName: async () => null,
    getPatreonTier: async () => { throw new Error('Discord unavailable'); },
    console: { error: (...args) => errors.push(args) },
  });
  const header = extract('async function handleMessageCreate(message)', "\n    if (command === 'research')");
  vm.runInContext(`${header}\nreturn 'handled'; } catch (error) { throw error; } }`, context);
  const message = { author: { id: 'user', bot: false }, content: '.bag' };
  assert.equal(await context.handleMessageCreate(message), 'handled');
  assert.match(errors[0][0], /Failed to sync Patreon role before command "bag" for user user/);
});

test('ordinary Patreon syncs share a cached lookup while explicit syncs can force Discord', async () => {
  const calls = [];
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const guild = { members: { fetch: (options) => {
    calls.push({ ...options });
    return options.force ? Promise.resolve({ roles: { cache: new Set(['role']) } }) : pending;
  } } };
  const context = vm.createContext({
    client: { guilds: { cache: new Map([['support', guild]]) } },
    ENCOUNTER_BOOST_GUILD_ID: 'support', PATREON_TIER_OVERRIDES: {},
    PATREON_TIER_ROLES: [{ key: 'common', name: 'Common', roleId: 'role' }],
    EMOJIS: { common: 'emoji' }, getUser: () => ({}), console,
    syncPatreonTier: (_id, roles) => roles.has('role') ? { key: 'common', name: 'Common' } : null,
  });
  vm.runInContext(extract('async function getPatreonTier(', "\nclient.on('guildMemberUpdate'"), context);
  const first = context.getPatreonTier('user');
  const second = context.getPatreonTier('user');
  assert.deepEqual(calls, [{ user: 'user', force: false }]);
  const explicit = context.getPatreonTier('user', {}, true);
  assert.equal((await explicit).key, 'common');
  assert.deepEqual(calls, [{ user: 'user', force: false }, { user: 'user', force: true }]);
  resolve({ roles: { cache: new Set(['role']) } });
  assert.equal((await first).key, 'common');
  assert.equal((await second).key, 'common');
  assert.equal(vm.runInContext('patreonTierSyncs.size', context), 0);
});

test('Discord REST stays below the Discloud request cap and validates overrides', () => {
  const context = vm.createContext({ process: { env: {} } });
  vm.runInContext(extract('function getDiscordRestRequestsPerSecond(', '\nconst client ='), context);
  assert.equal(context.getDiscordRestRequestsPerSecond(), 8);
  assert.equal(context.getDiscordRestRequestsPerSecond(''), 8);
  assert.equal(context.getDiscordRestRequestsPerSecond('4'), 4);
  assert.equal(context.getDiscordRestRequestsPerSecond('9'), 9);
  for (const value of ['0', '10', '1.5', 'invalid']) {
    assert.throws(() => context.getDiscordRestRequestsPerSecond(value), /integer from 1 to 9/);
  }
  assert.equal(new Client({ intents: [], rest: { globalRequestsPerSecond: 50 } }).rest.options.globalRequestsPerSecond, 50);
  assert.match(index, /rest: \{ globalRequestsPerSecond: 50 \}/);
  assert.match(index, /paceDiscordRest\(client\.rest, createDiscordRestPacer\(\{/);
  assert.match(index, /requestsPerSecond: getDiscordRestRequestsPerSecond\(process\.env\.DISCORD_REST_REQUESTS_PER_SECOND\)/);
  assert.match(index, /const GLOBAL_COMMANDS_PER_10S = Number\(process\.env\.GLOBAL_COMMANDS_PER_10S\) \|\| 50/);
});

test('fast slash replies use one callback and return the message without fetching it', async () => {
  const timers = new Map();
  const calls = [];
  const message = { id: 'message' };
  const context = vm.createContext({
    setTimeout: (callback) => { timers.set(1, callback); return 1; },
    clearTimeout: (key) => timers.delete(key),
  });
  vm.runInContext(extract('function createSlashResponse(', '\nasync function handleSlashCommand('), context);
  const interaction = {
    reply: async (payload) => { calls.push(['reply', payload]); return { resource: { message } }; },
    deferReply: async () => calls.push(['defer']),
    editReply: async (payload) => calls.push(['edit', payload]),
    followUp: async (payload) => calls.push(['followUp', payload]),
  };
  const response = context.createSlashResponse(interaction);
  assert.equal(await response.reply('first'), message);
  assert.equal(response.replied, true);
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'reply');
  assert.equal(calls[0][1].content, 'first');
  assert.equal(calls[0][1].withResponse, true);
  await response.reply('second');
  assert.equal(calls[1][0], 'followUp');
  assert.equal(calls[1][1], 'second');
});

test('slow slash replies defer once and edit the original message', async () => {
  const timers = new Map();
  const calls = [];
  const context = vm.createContext({
    setTimeout: (callback) => { timers.set(1, callback); return 1; },
    clearTimeout: (key) => timers.delete(key),
  });
  vm.runInContext(extract('function createSlashResponse(', '\nasync function handleSlashCommand('), context);
  const interaction = {
    reply: async (payload) => calls.push(['reply', payload]),
    deferReply: async () => calls.push(['defer']),
    editReply: async (payload) => { calls.push(['edit', payload]); return 'edited'; },
  };
  const response = context.createSlashResponse(interaction);
  timers.get(1)();
  timers.get(1)();
  assert.equal(await response.reply({ content: 'slow' }), 'edited');
  response.finish();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'defer');
  assert.equal(calls[1][0], 'edit');
});
