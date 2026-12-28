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
  assert.equal(new Client({ intents: [], rest: {
    globalRequestsPerSecond: context.getDiscordRestRequestsPerSecond(),
  } }).rest.options.globalRequestsPerSecond, 8);
  assert.match(index, /globalRequestsPerSecond: getDiscordRestRequestsPerSecond\(process\.env\.DISCORD_REST_REQUESTS_PER_SECOND\)/);
});
