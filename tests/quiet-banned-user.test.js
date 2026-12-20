const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const userId = '426946381098254336';

function extract(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

test('the targeted unban runs once without affecting other bans or player data', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE banned_users (user_id TEXT PRIMARY KEY, banned_at INTEGER);
      CREATE TABLE temporary_banned_users (user_id TEXT PRIMARY KEY, banned_at INTEGER);
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE catches (user_id TEXT, name TEXT);
      INSERT INTO banned_users VALUES ('426946381098254336', 1), ('other', 2);
      INSERT INTO temporary_banned_users VALUES ('426946381098254336', 1);
      INSERT INTO catches VALUES ('426946381098254336', 'Pikachu');
    `);
    const ctx = vm.createContext({ db, QUIET_BANNED_USER_ID: userId });
    vm.runInContext(extract(dbSource, 'function unbanUser(', '\nfunction wipeUserData('), ctx);
    ctx.migrateQuietBannedUser();
    assert.equal(ctx.isUserBanned(userId), false);
    assert.equal(ctx.isUserTemporarilyBanned(userId), false);
    assert.equal(ctx.isUserBanned('other'), true);
    assert.equal(db.prepare('SELECT name FROM catches').get().name, 'Pikachu');
    db.prepare('INSERT INTO banned_users VALUES (?, ?)').run(userId, 3);
    ctx.migrateQuietBannedUser();
    assert.equal(ctx.isUserBanned(userId), true);
  } finally { db.close(); }
});

test('stats still report the user as permanently banned without blocking other commands', async () => {
  const ctx = vm.createContext({
    QUIET_BANNED_USER_ID: userId,
    isUserBanned: (id) => id === userId,
    isUserTemporarilyBanned: () => false,
    client: { users: { cache: new Map(), fetch: async () => ({ username: 'QuietTrainer' }) } },
    console,
  });
  vm.runInContext(extract(index, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  const message = { mentions: { users: new Map() } };
  for (const [command, args] of [['stats', [userId]], ['s', [userId]], ['wb', ['stats', userId]]]) {
    const target = await ctx.getBannedCommandTargetName(message, `.${command} ${args.join(' ')}`, command, args);
    assert.deepEqual({ name: target.name, temporary: target.temporary }, { name: 'QuietTrainer', temporary: false });
  }
  assert.equal(await ctx.getBannedCommandTargetName(message, `.trade ${userId}`, 'trade', [userId]), null);

  const stats = vm.createContext({
    QUIET_BANNED_USER_ID: userId, PREFIX: '.',
    resolveCommandUser: async () => ({ user: { id: userId, username: 'QuietTrainer' } }),
    db: { prepare: () => assert.fail('Stats must not query the hidden user') },
  });
  vm.runInContext(extract(index, 'async function handleStatsCommand(', "\nclient.on('interactionCreate'"), stats);
  assert.equal(await stats.handleStatsCommand({ reply: (text) => text }, []), 'QuietTrainer is permanently banned from the game');
});

test('only the user and the designated viewer can inspect the quiet user profile and stats', async () => {
  const viewer = '1514082847609061541';
  const ordinaryBanned = '234567890123456789';
  const ctx = vm.createContext({
    QUIET_BANNED_USER_ID: userId,
    isUserBanned: (id) => id === ordinaryBanned,
    isUserTemporarilyBanned: () => false,
    client: { users: { cache: new Map(), fetch: async (id) => ({ username: id === userId ? 'QuietTrainer' : 'OrdinaryBanned' }) } },
    console,
  });
  vm.runInContext(extract(index, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  const message = (authorId, mention = false) => ({
    author: { id: authorId },
    mentions: { users: new Map(mention ? [[userId, { username: 'QuietTrainer' }]] : []) },
  });
  for (const [command, args] of [
    ['profile', [userId]], ['pr', [userId]], ['pro', [userId]], ['stats', [userId]],
    ['s', [userId]], ['wb', ['stats', userId]], ['worldboss', ['s', userId]],
  ]) {
    for (const mention of [false, true]) {
      const input = `.${command} ${mention ? `<@${userId}>` : args.join(' ')}`;
      for (const requester of [userId, viewer]) {
        assert.equal(await ctx.getBannedCommandTargetName(message(requester, mention), input, command, args), null);
      }
      for (const requester of ['other', 'another-admin']) {
        const result = await ctx.getBannedCommandTargetName(message(requester, mention), input, command, args);
        assert.equal(result.name, 'QuietTrainer');
        assert.equal(result.temporary, false);
      }
    }
  }
  assert.equal(await ctx.getBannedCommandTargetName(message(userId), '.profile', 'profile', []), null);
  assert.equal(await ctx.getBannedCommandTargetName(message(userId), '.stats', 'stats', []), null);
  assert.equal((await ctx.getBannedCommandTargetName(message(userId), `.profile ${ordinaryBanned}`, 'profile', [ordinaryBanned])).name, 'OrdinaryBanned');

  const stats = vm.createContext({
    QUIET_BANNED_USER_ID: userId, PREFIX: '.',
    resolveCommandUser: async () => ({ user: { id: userId, username: 'QuietTrainer' } }),
    db: { prepare: () => ({ get: () => undefined }) },
  });
  vm.runInContext(extract(index, 'async function handleStatsCommand(', "\nclient.on('interactionCreate'"), stats);
  for (const requester of [userId, viewer]) {
    assert.equal(await stats.handleStatsCommand({ author: { id: requester }, reply: (text) => text }, []),
      `<@${userId}> does not have a profile.`);
  }
  assert.equal(await stats.handleStatsCommand({ author: { id: 'other' }, reply: (text) => text }, []),
    'QuietTrainer is permanently banned from the game');

  const profile = vm.createContext({
    QUIET_BANNED_USER_ID: userId, resolved: { user: { id: userId, username: 'QuietTrainer' } },
    getUser: () => 'profile data',
  });
  vm.runInContext(`function run(message) {
    ${extract(index, '      const profileTarget = resolved.user;', '\n      // Badge row:')}
    return user;
  }`, profile);
  for (const requester of [userId, viewer]) {
    assert.equal(profile.run({ author: { id: requester }, reply: (text) => text }), 'profile data');
  }
  assert.equal(profile.run({ author: { id: 'other' }, reply: (text) => text }),
    'QuietTrainer is permanently banned from the game');
});

test('rare and event announcements omit the user without affecting other trainers', async () => {
  const calls = [];
  const ctx = vm.createContext({
    QUIET_BANNED_USER_ID: userId,
    BOT_LOG_CHANNEL_ID: null,
    getEventPokemonKey: () => 'event',
    resolveAnnouncementChannels: async () => { calls.push('channels'); return []; },
    getAllEventAnnouncementChannels: () => { calls.push('event'); return []; },
    resolveRareSpawnAnnouncementChannels: async () => { calls.push('rare'); return []; },
    notifyAdminOfRareSpawn: async () => { calls.push('notify'); },
    logRareSpawn: () => { calls.push('log'); },
  });
  for (const [start, end] of [
    ['async function announceEventCatch(', '\nasync function announceEventChecklistCompletion('],
    ['async function announceEventChecklistCompletion(', '\nconst BOT_LOG_CHANNEL_ID'],
    ['async function announceRareSpawn(', '\nasync function announceBattleIconDrop('],
    ['async function announceBattleIconDrop(', '\nasync function sendRareSpawnChannelEmbed('],
  ]) vm.runInContext(extract(index, start, end), ctx);
  const guild = { id: 'guild' };
  const quiet = { id: userId, username: 'QuietTrainer' };
  const other = { id: 'other', username: 'Other' };
  const pokemon = { id: 1, name: 'Pikachu', rarity: 'Shiny', isShiny: true };
  await ctx.announceRareSpawn(guild, quiet, pokemon, '.p');
  await ctx.announceEventCatch(guild, quiet, pokemon, { added: true });
  await ctx.announceEventChecklistCompletion(guild, quiet, pokemon, 1);
  await ctx.announceBattleIconDrop(guild, quiet, 1);
  assert.deepEqual(calls, []);
  await ctx.announceRareSpawn(guild, other, pokemon, '.p');
  assert.deepEqual(calls, ['notify', 'log', 'rare']);
});

test('rare spawn logs exclude historical and future entries for the user', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE rare_spawn_log (id INTEGER PRIMARY KEY, user_id TEXT, username TEXT, guild_id TEXT,
        pokemon_id INTEGER, pokemon_name TEXT, rarity TEXT, is_shiny INTEGER, is_golden INTEGER, caught_at INTEGER);
      INSERT INTO rare_spawn_log (user_id, pokemon_name) VALUES ('426946381098254336', 'Historic'), ('other', 'Visible');
    `);
    const ctx = vm.createContext({ db, QUIET_BANNED_USER_ID: userId, Date });
    vm.runInContext(extract(dbSource, 'function logRareSpawn(', '\nfunction getDailyBall('), ctx);
    assert.deepEqual(Array.from(ctx.getRareSpawnLog(), (row) => row.pokemon_name), ['Visible']);
    assert.equal(ctx.getRareSpawnLog({ userId }).length, 0);
    ctx.logRareSpawn({ userId, pokemonName: 'Hidden' });
    ctx.logRareSpawn({ userId: 'other', pokemonName: 'New' });
    assert.deepEqual(Array.from(ctx.getRareSpawnLog(), (row) => row.pokemon_name), ['New', 'Visible']);
  } finally { db.close(); }
});

test('the user is blocked from auctions and World Bosses even if their global ban is cleared', async () => {
  const ctx = vm.createContext({
    QUIET_BANNED_USER_ID: userId, PREFIX: '.', BOT_LOG_CHANNEL_ID: null,
    isUserBanned: () => false, isUserTemporarilyBanned: () => false,
    ignoreImplicitReplyMention: () => {}, isCommandThrottled: () => false,
    getBannedCommandTargetName: async () => null,
  });
  vm.runInContext(extract(index, 'function isQuietUserRestrictedCommand(', '\nasync function getBannedCommandTargetName('), ctx);
  const gate = extract(index, 'async function handleMessageCreate(message)', "\n  if (command === 'mbuy')");
  vm.runInContext(`${gate}\n  return 'allowed';\n}`, ctx);
  for (const command of ['auction', 'auc bid 1 10', 'wb', 'worldboss register', 'wb spawn', 'adminboss', 'admin boss', 'admingive boss', 'use boss coin', 'use bosscoin', 'admin auction start']) {
    const message = { author: { id: userId, username: 'QuietTrainer', bot: false }, content: `.${command}`, reply: (text) => text };
    assert.match(await ctx.handleMessageCreate(message), /cannot access World Bosses or auctions/, command);
  }
  const ordinary = { author: { id: userId, username: 'QuietTrainer', bot: false }, content: '.p', reply: (text) => text };
  assert.equal(await ctx.handleMessageCreate(ordinary), 'allowed');
  assert.equal(ctx.isQuietUserRestrictedCommand('wb', ['stats']), false);
  assert.equal(ctx.isQuietUserRestrictedCommand('worldboss', ['s']), false);
  const handlers = {};
  const interactionCtx = vm.createContext({
    QUIET_BANNED_USER_ID: userId,
    isUserBanned: () => false, isUserTemporarilyBanned: () => false,
    client: { on: (name, handler) => { handlers[name] = handler; } },
    handleInteractionCreate: async () => 'allowed',
    MessageFlags: { Ephemeral: 64 },
  });
  vm.runInContext(extract(index, 'function isQuietUserRestrictedCommand(', '\nasync function getBannedCommandTargetName('), interactionCtx);
  vm.runInContext(extract(index, "client.on('interactionCreate'", '\nasync function handleSlashEncounter('), interactionCtx);
  const calls = [];
  for (const customId of ['worldboss:choose:1:1', 'wbregister:previous', 'auction:next', 'auctionqueue:start']) {
    handlers.interactionCreate({
      user: { id: userId }, customId, isButton: () => true,
      isRepliable: () => true, reply: (payload) => { calls.push(payload); return Promise.resolve(); },
    });
  }
  assert.equal(calls.length, 4);
  assert.ok(calls.every((payload) => /cannot access/.test(payload.content)));
  assert.equal(interactionCtx.isQuietUserRestrictedInteraction({ customId: 'wbstats:basic' }), false);
  for (const [commandName, argumentsText] of [['worldboss', 'spawn'], ['auction', 'bid 1 10'], ['use', 'boss coin']]) {
    handlers.interactionCreate({
      user: { id: userId }, commandName, isChatInputCommand: () => true, isButton: () => false,
      options: { getString: () => argumentsText },
      isRepliable: () => true, reply: (payload) => { calls.push(payload); return Promise.resolve(); },
    });
  }
  assert.equal(calls.length, 7);
  assert.ok(calls.every((payload) => /cannot access/.test(payload.content)));

  const auctionCtx = vm.createContext({
    command: 'auction', args: ['bid', '1', '10'], userId, PREFIX: '.', QUIET_BANNED_USER_ID: userId,
    auctions: { settle: () => assert.fail('Auctions must not be accessed'), bid: () => assert.fail('Bids must not be placed') },
    message: { reply: (text) => text },
  });
  vm.runInContext(`async function run() { ${extract(index, "    if (command === 'auction' || command === 'auc') {", "\n    if (command === 'market' || command === 'm')")} }`, auctionCtx);
  assert.match(await auctionCtx.run(), /cannot access/);
});

test('the user cannot register for World Boss in configured servers, other servers, or DMs', async () => {
  const branch = extract(index, "      if (subCommand === 'register') {", "\n      if (subCommand === 'update') {");
  const ctx = vm.createContext({
    subCommand: 'register', userId, QUIET_BANNED_USER_ID: userId, PREFIX: '.',
    WORLD_BOSS_GUILD_IDS: new Set(['configured']),
    boss: { id: 1, name: 'Boss', registration_ends_at: 0 },
    getUserTeam: () => assert.fail('Registration must not read the team'),
    registerWorldBossPlayer: () => assert.fail('Registration must not run'),
    message: { author: { id: userId }, client: { user: {} }, reply: (text) => text },
  });
  vm.runInContext(`async function run() { ${branch} }`, ctx);
  for (const guildId of ['configured', 'other-server', undefined]) {
    ctx.message.guildId = guildId;
    assert.match(await ctx.run(), /cannot access/);
  }
});

test('the user cannot spawn a World Boss in a server or DM even with a Boss Coin', async () => {
  const ctx = vm.createContext({
    QUIET_BANNED_USER_ID: userId,
    getActiveWorldBoss: () => assert.fail('The user must not access World Bosses'),
    takeUserItem: () => assert.fail('A Boss Coin must not be consumed'),
    spawnWorldBoss: () => assert.fail('The user must not spawn a World Boss'),
  });
  vm.runInContext(extract(index, 'async function spawnWorldBossForUser(', '\nfunction createWorldBossEmbed('), ctx);
  for (const guild of [{ id: 'guild' }, undefined]) {
    const message = { guild, author: { username: 'QuietTrainer' }, reply: (text) => text };
    assert.match(await ctx.spawnWorldBossForUser(message, userId, 'Boss'), /cannot access/);
  }
});

test('admin give normalizes currencies, items, and Pokémon for the requested user', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract(index, 'function normalizeAdminGiveArgs(', '\nasync function getBannedCommandTargetName('), ctx);
  const resolvePokemon = (query) => ['Pikachu', '25'].includes(query) ? { name: query } : null;
  const normalize = (args, mentioned = null) => Array.from(ctx.normalizeAdminGiveArgs(args, mentioned, resolvePokemon) || []);
  assert.deepEqual(normalize(['give', userId, '100']), ['coins', userId, '100']);
  assert.deepEqual(normalize(['give', userId, 'coins', '2k']), ['coins', userId, '2k']);
  assert.deepEqual(normalize(['give', userId, 'token', '3']), ['token', userId, '3']);
  assert.deepEqual(normalize(['give', userId, 'fishing', 'tokens', '3']), ['item', userId, 'fishing', 'tokens', '3']);
  assert.deepEqual(normalize(['give', userId, 'item', 'rare', 'candy', '2']), ['item', userId, 'rare', 'candy', '2']);
  assert.deepEqual(normalize(['give', 'pokemon', userId, 'Pikachu', '2', 'shiny']), ['pokemon', userId, 'Pikachu', '2', 'shiny']);
  assert.deepEqual(normalize(['give', userId, 'pokemon', 'Pikachu']), ['pokemon', userId, 'Pikachu']);
  assert.deepEqual(normalize(['give', userId, 'Pikachu', '2', 'shiny']), ['pokemon', userId, 'Pikachu', '2', 'shiny']);
  assert.deepEqual(normalize(['give', userId, 'shiny', '25']), ['pokemon', userId, 'shiny', '25']);
  const mention = `<@${userId}>`;
  assert.deepEqual(normalize(['give', 'rare', 'candy', '2', mention], userId), ['item', mention, 'rare', 'candy', '2']);
  assert.deepEqual(normalize(['give', 'pokemon']), []);
});

test('admin and admingive grant currency and items to the user without a ban check', async () => {
  const replies = [];
  const grants = [];
  const balances = { coins: 100, patreon_tokens: 5, pokeballs: 1 };
  const ctx = vm.createContext({
    command: 'admin', args: [], userId: 'admin', PREFIX: '.',
    QUIET_BANNED_USER_ID: userId,
    isBotAdmin: () => true,
    getUser: () => balances,
    incrementUser: (id, changes) => {
      grants.push([id, Object.fromEntries(Object.entries(changes))]);
      for (const [field, amount] of Object.entries(changes)) balances[field] += amount;
      return balances;
    },
    parseAmount: require('../amounts').parseAmount,
    EMOJIS: { pokecoin: 'coin', patreonToken: 'token' },
    message: {
      mentions: { users: { first: () => null } },
      reply: (reply) => { replies.push(reply); return reply; },
    },
  });
  vm.runInContext(extract(index, 'function normalizeAdminGiveArgs(', '\nasync function getBannedCommandTargetName('), ctx);
  vm.runInContext(`async function run() { ${extract(index, '    adminCommands: if (command ===', "\n    if (command === 'worldboss' || command === 'wb')")} }`, ctx);
  for (const [command, args] of [
    ['admin', ['give', userId, '100']],
    ['admingive', ['give', userId, 'token', '2']],
    ['admin', ['give', userId, 'pokeballs', '3']],
  ]) {
    ctx.command = command;
    ctx.args = args;
    await ctx.run();
  }
  assert.deepEqual(grants, [[userId, { coins: 100 }], [userId, { patreon_tokens: 2 }], [userId, { pokeballs: 3 }]]);
  assert.equal(replies.length, 3);
  assert.ok(replies.every((reply) => /Granted|Added/.test(reply)));
});
