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

test('the bot admin migration clears the old ban once and preserves other bans and player data', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE banned_users (user_id TEXT PRIMARY KEY, banned_at INTEGER);
      CREATE TABLE temporary_banned_users (user_id TEXT PRIMARY KEY, banned_at INTEGER);
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE catches (user_id TEXT, name TEXT);
      INSERT INTO migration_flags VALUES ('permanent_ban_user_426946381098254336');
      INSERT INTO temporary_banned_users VALUES ('426946381098254336', 1);
      INSERT INTO banned_users VALUES ('426946381098254336', 1), ('other', 2);
      INSERT INTO temporary_banned_users VALUES ('temporary-other', 3);
      INSERT INTO catches VALUES ('426946381098254336', 'Pikachu');
    `);
    const ctx = vm.createContext({ db, Date });
    vm.runInContext(extract(dbSource, 'function unbanUser(', '\nfunction wipeUserData('), ctx);
    ctx.migrateBotAdminAccess();
    assert.equal(ctx.isUserBanned(userId), false);
    assert.equal(ctx.isUserTemporarilyBanned(userId), false);
    assert.equal(ctx.isUserBanned('other'), true);
    assert.equal(ctx.isUserTemporarilyBanned('temporary-other'), true);
    assert.equal(db.prepare('SELECT name FROM catches').get().name, 'Pikachu');
    assert.equal(db.prepare("SELECT 1 FROM migration_flags WHERE name = 'restore_bot_admin_access_426946381098254336'").get()[1], 1);
    db.prepare('INSERT INTO banned_users VALUES (?, ?)').run(userId, 4);
    ctx.migrateBotAdminAccess();
    assert.equal(ctx.isUserBanned(userId), true);
    ctx.unbanUser(userId);
    assert.equal(ctx.isUserBanned(userId), false);
    db.prepare('DELETE FROM migration_flags').run();
    ctx.migrateBotAdminAccess();
    assert.equal(ctx.isUserBanned(userId), false);
  } finally { db.close(); }
});

test('profile and stats report banned targets without exposing their data or allowing other targeted commands', async () => {
  const ctx = vm.createContext({
    isUserBanned: (id) => id === userId || id === '234567890123456789',
    isUserTemporarilyBanned: (id) => id === '234567890123456789',
    client: { users: { cache: new Map(), fetch: async () => ({ username: 'Trainer' }) } },
    console,
  });
  vm.runInContext(extract(index, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  const message = (mention = false) => ({
    author: { id: 'viewer' },
    mentions: { users: new Map(mention ? [[userId, { username: 'Trainer' }]] : []) },
  });
  for (const [command, args] of [
    ['profile', [userId]], ['pr', [userId]], ['pro', [userId]], ['stats', [userId]], ['s', [userId]],
    ['wb', ['stats', userId]], ['worldboss', ['s', userId]],
  ]) {
    for (const mention of [false, true]) {
      const input = `.${command} ${mention ? `<@${userId}>` : args.join(' ')}`;
      const target = await ctx.getBannedCommandTargetName(message(mention), input, command, args);
      assert.deepEqual({ name: target.name, temporary: target.temporary }, { name: 'Trainer', temporary: false });
    }
  }
  const tempProfile = await ctx.getBannedCommandTargetName(message(), '.profile 234567890123456789', 'profile', ['234567890123456789']);
  assert.equal(tempProfile.temporary, true);
  const trade = await ctx.getBannedCommandTargetName(message(), `.trade ${userId}`, 'trade', [userId]);
  assert.deepEqual({ name: trade.name, temporary: trade.temporary }, { name: 'Trainer', temporary: false });
  const temporary = await ctx.getBannedCommandTargetName(message(), '.trade 234567890123456789', 'trade', ['234567890123456789']);
  assert.equal(temporary.temporary, true);
  assert.equal(await ctx.getBannedCommandTargetName(message(), `.admin unban ${userId}`, 'admin', ['unban', userId]), null);

  const stats = vm.createContext({
    PREFIX: '.', resolveCommandUser: async () => ({ user: { id: userId, username: 'Trainer' } }),
    isUserBanned: (id) => id === userId, isUserTemporarilyBanned: () => false,
    db: { prepare: () => assert.fail('Banned stats must not be queried') },
  });
  vm.runInContext(extract(index, 'async function handleStatsCommand(', "\nclient.on('interactionCreate'"), stats);
  assert.equal(await stats.handleStatsCommand({ author: { id: 'viewer' }, reply: (text) => text }, []),
    'Trainer is permanently banned from the game');
  stats.isUserTemporarilyBanned = () => true;
  assert.equal(await stats.handleStatsCommand({ author: { id: 'viewer' }, reply: (text) => text }, []),
    '⛔ Trainer is temporarily banned from the game. Please contact the staff team if you believe this is a mistake.');
  stats.isUserBanned = () => false;
  stats.db = { prepare: () => ({ get: () => undefined }) };
  assert.equal(await stats.handleStatsCommand({ author: { id: 'viewer' }, reply: (text) => text }, []),
    `<@${userId}> does not have a profile.`);

  const profile = vm.createContext({
    resolved: { user: { id: userId, username: 'Trainer' } },
    isUserBanned: (id) => id === userId, isUserTemporarilyBanned: () => false,
    getUser: (id) => `profile data for ${id}`,
  });
  vm.runInContext(`function run(message) {
    ${extract(index, '      const profileTarget = resolved.user;', '\n      // Badge row:')}
    return user;
  }`, profile);
  assert.equal(profile.run({ author: { id: 'viewer' }, reply: (text) => text }), 'Trainer is permanently banned from the game');
  profile.isUserTemporarilyBanned = () => true;
  assert.equal(profile.run({ author: { id: 'viewer' }, reply: (text) => text }),
    '⛔ Trainer is temporarily banned from the game. Please contact the staff team if you believe this is a mistake.');
  profile.isUserBanned = () => false;
  assert.equal(profile.run({ author: { id: 'viewer' }, reply: (text) => text }), `profile data for ${userId}`);

  const gate = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, isUserBanned: (id) => id === userId,
    isUserTemporarilyBanned: () => false, ignoreImplicitReplyMention: () => {},
    isCommandThrottled: () => false, getBannedCommandTargetName: ctx.getBannedCommandTargetName,
  });
  vm.runInContext(`${extract(index, 'async function handleMessageCreate(message)', "\n  if (command === 'mbuy')")}\n  return 'allowed';\n}`, gate);
  for (const command of ['stats', 's', 'profile', 'pr', 'pro', 'wb stats', 'worldboss s']) {
    const response = await gate.handleMessageCreate({
      author: { id: 'viewer', bot: false }, content: `.${command} ${userId}`,
      mentions: { users: new Map() }, reply: (text) => text,
    });
    assert.equal(response, 'Trainer is permanently banned from the game', command);
  }
});

test('the standard ban blocks commands and buttons, including World Boss and auctions', async () => {
  const tracked = [];
  const ctx = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, isUserBanned: (id) => id === userId,
    isUserTemporarilyBanned: () => false, ignoreImplicitReplyMention: () => {},
    isCommandThrottled: () => false, getBannedCommandTargetName: async () => null,
    trackAutoSpawnMessage: (message) => tracked.push(message.author.id),
  });
  const gate = extract(index, 'async function handleMessageCreate(message)', "\n  if (command === 'mbuy')");
  vm.runInContext(`${gate}\n  return 'allowed';\n}`, ctx);
  for (const command of ['p', 'stats', 'auction', 'auc bid 1 10', 'wb', 'worldboss register', 'wb spawn', 'adminboss', 'admin boss', 'admingive boss', 'use boss coin', 'use bosscoin', 'admin auction start']) {
    const message = { author: { id: userId, username: 'Trainer', bot: false }, content: `.${command}`, reply: (text) => text };
    assert.equal(await ctx.handleMessageCreate(message), 'Trainer is permanently banned from the game', command);
  }
  const ordinary = { author: { id: 'other', username: 'Other', bot: false }, content: '.p', reply: (text) => text };
  assert.equal(await ctx.handleMessageCreate(ordinary), 'allowed');
  await ctx.handleMessageCreate({ author: { id: userId, bot: false }, content: 'chat' });
  await ctx.handleMessageCreate({ author: { id: 'other', bot: false }, content: 'chat' });
  assert.deepEqual(tracked, ['other']);

  const handlers = {};
  const calls = [];
  const interactionCtx = vm.createContext({
    isUserBanned: (id) => id === userId, isUserTemporarilyBanned: () => false,
    client: { on: (name, handler) => { handlers[name] = handler; } },
    discordRestMonitor: { interaction: () => {}, buttonThrottled: () => {} },
    handleInteractionCreate: async () => 'allowed',
    MessageFlags: { Ephemeral: 64 },
  });
  vm.runInContext(extract(index, "client.on('interactionCreate'", '\nasync function handleSlashEncounter('), interactionCtx);
  for (const customId of ['worldboss:choose:1:1', 'wbregister:previous', 'auction:next', 'auctionqueue:start', 'wbstats:basic', 'other:button']) {
    handlers.interactionCreate({
      user: { id: userId }, customId, isButton: () => true, isRepliable: () => true,
      reply: (payload) => { calls.push(payload); return Promise.resolve(); },
    });
  }
  for (const commandName of ['worldboss', 'auction', 'stats']) {
    handlers.interactionCreate({
      user: { id: userId }, commandName, isChatInputCommand: () => true, isButton: () => false,
      isRepliable: () => true,
      reply: (payload) => { calls.push(payload); return Promise.resolve(); },
    });
  }
  assert.equal(calls.length, 9);
  assert.ok(calls.every((payload) => payload.content === '⛔ You are banned from this bot.' && payload.flags === 64));
});

test('rare spawn logs include historical and future entries without a user-specific filter', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE rare_spawn_log (id INTEGER PRIMARY KEY, user_id TEXT, username TEXT, guild_id TEXT,
        pokemon_id INTEGER, pokemon_name TEXT, rarity TEXT, is_shiny INTEGER, is_golden INTEGER, caught_at INTEGER);
      INSERT INTO rare_spawn_log (user_id, pokemon_name) VALUES ('426946381098254336', 'Historic'), ('other', 'Visible');
    `);
    const ctx = vm.createContext({ db, Date });
    vm.runInContext(extract(dbSource, 'function logRareSpawn(', '\nfunction getDailyBall('), ctx);
    assert.deepEqual(Array.from(ctx.getRareSpawnLog(), (row) => row.pokemon_name), ['Visible', 'Historic']);
    assert.deepEqual(Array.from(ctx.getRareSpawnLog({ userId }), (row) => row.pokemon_name), ['Historic']);
    ctx.logRareSpawn({ userId, pokemonName: 'New' });
    assert.deepEqual(Array.from(ctx.getRareSpawnLog({ userId, limit: 1 }), (row) => row.pokemon_name), ['New']);
    assert.deepEqual(Array.from(ctx.getRareSpawnLog(), (row) => row.pokemon_name), ['New', 'Visible', 'Historic']);
  } finally { db.close(); }
});

test('announcements no longer suppress this account', async () => {
  const calls = [];
  const ctx = vm.createContext({
    BOT_LOG_CHANNEL_ID: 'log', getEventPokemonKey: () => 'event',
    halloweenEvent: { id: 'event' },
    resolveAnnouncementChannels: async () => { calls.push('channels'); return []; },
    getAllEventAnnouncementChannels: () => { calls.push('event'); return []; },
    resolveRareSpawnAnnouncementChannels: async () => { calls.push('rare'); return []; },
    notifyAdminOfRareSpawn: async () => { calls.push('notify'); },
    logRareSpawn: () => { calls.push('log'); },
    getBattleIconTrainerWins: () => { calls.push('wins'); return 1; },
    getRareSpawnNameHidden: () => false,
    sendRareSpawnChannelEmbed: async () => { calls.push('promo'); },
    EmbedBuilder: class {
      setColor() { return this; } setAuthor() { return this; } setDescription() { return this; }
      setThumbnail() { return this; } setFooter() { return this; } setTimestamp() { return this; }
      setImage() { return this; }
    },
    RARITY_COLORS: { golden: 1 }, EMOJIS: { pokecoin: 'coin', golden: 'gold', pokeball: 'ball' },
    client: { user: { username: 'Bot', displayAvatarURL: () => '' } }, PREFIX: '.',
  });
  for (const [start, end] of [
    ['async function announceEventCatch(', '\nasync function announceEventChecklistCompletion('],
    ['async function announceEventChecklistCompletion(', '\nconst BOT_LOG_CHANNEL_ID'],
    ['async function announceRareSpawn(', '\nasync function announceBattleIconDrop('],
    ['async function announceBattleIconDrop(', '\nasync function sendRareSpawnChannelEmbed('],
    ['async function announcePromoItemFound(', '\n// Promo drop odds'],
    ['async function announcePromoClaim(', '\nfunction createEventLinkRow('],
  ]) vm.runInContext(extract(index, start, end), ctx);
  const guild = { id: 'guild' };
  const user = { id: userId, username: 'Trainer' };
  const pokemon = { id: 1, name: 'Pikachu', rarity: 'Shiny', isShiny: true };
  await ctx.announceRareSpawn(guild, user, pokemon, '.p');
  assert.deepEqual(calls, ['notify', 'log', 'rare']);
  await ctx.announceEventCatch(guild, user, pokemon, { added: true });
  await ctx.announceEventChecklistCompletion(guild, user, pokemon, 1);
  await ctx.announceBattleIconDrop(guild, user, 1);
  await ctx.announcePromoItemFound(guild, user, { drops: {} }, 'catch', 1);
  await ctx.announcePromoClaim(guild, user, { costCoins: 1, costItems: 1 });
  assert.deepEqual(calls, ['notify', 'log', 'rare', 'event', 'channels', 'event', 'channels', 'wins', 'rare', 'promo', 'promo']);
});

test('admin give still normalizes currencies, items, and Pokémon for a user ID', () => {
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

test('admin and admingive still grant currency and items when called directly', async () => {
  const replies = [];
  const grants = [];
  const balances = { coins: 100, patreon_tokens: 5, pokeballs: 1 };
  const ctx = vm.createContext({
    command: 'admin', args: [], userId: 'admin', PREFIX: '.',
    isBotAdmin: () => true, getUser: () => balances,
    incrementUser: (id, changes) => {
      grants.push([id, Object.fromEntries(Object.entries(changes))]);
      for (const [field, amount] of Object.entries(changes)) balances[field] += amount;
      return balances;
    },
    parseAmount: require('../amounts').parseAmount, EMOJIS: { pokecoin: 'coin', patreonToken: 'token' },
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

test('the restored admin cannot add clan catches but can remove them; other admins can add and remove', async () => {
  const calls = [];
  const replies = [];
  const ctx = vm.createContext({
    command: 'admin', subtype: 'clan', PREFIX: '.',
    message: { author: { id: userId }, reply: (text) => { replies.push(text); return text; } },
    parseAmount: require('../amounts').parseAmount,
    adjustClanCatchTotal: (name, amount) => {
      calls.push([name, amount]);
      if (name === 'Missing') return { error: 'clan_not_found' };
      if (amount < -50) return { error: 'insufficient_catches', total: 50 };
      return { clan: { name }, totalCatches: 50 + amount };
    },
  });
  vm.runInContext(extract(index, 'const RESTRICTED_BOT_ADMIN_USER_ID =', '\nconst EXTRA_CHANNEL_BOOSTER_IDS'), ctx);
  vm.runInContext(`async function run() { ${extract(index, "      if (command === 'admin' && subtype === 'clan') {", "\n      if (command === 'admin' && subtype === 'clan' && action === 'perks')")} }`, ctx);
  const run = (id, args) => {
    ctx.message.author.id = id;
    ctx.args = args;
    return ctx.run();
  };

  for (const args of [
    ['clan', 'Test', 'Clan', 'catches', 'add', '10'],
    ['clan', 'Test', 'Clan', 'CATCHES', 'ADD', '2k'],
    ['clan', 'Test', 'Clan', 'catches', 'add', 'invalid'],
  ]) {
    assert.match(await run(userId, args), /do not have permission to add clan catches/);
  }
  assert.deepEqual(calls, []);

  assert.match(await run(userId, ['clan', 'Test', 'Clan', 'catches', 'remove', '10']), /Removed \*\*10\*\* catches from \*\*Test Clan\*\*/);
  assert.match(await run('other-admin', ['clan', 'Test', 'Clan', 'catches', 'add', '10']), /Added \*\*10\*\* catches to \*\*Test Clan\*\*/);
  assert.match(await run('other-admin', ['clan', 'Test', 'Clan', 'catches', 'remove', '10']), /Removed \*\*10\*\* catches/);
  assert.match(await run(userId, ['clan', 'Missing', 'catches', 'remove', '10']), /No clan named/);
  assert.match(await run(userId, ['clan', 'Test', 'Clan', 'catches', 'remove', '60']), /only has \*\*50\*\* catches/);
  assert.match(await run(userId, ['clan', 'Test', 'Clan', 'catches', 'remove', '0']), /Usage/);
  assert.deepEqual(calls, [
    ['Test Clan', -10], ['Test Clan', 10], ['Test Clan', -10], ['Missing', -10], ['Test Clan', -60],
  ]);
});
