const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function setup() {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
    CREATE TABLE banned_users (user_id TEXT PRIMARY KEY, banned_at INTEGER);
    CREATE TABLE temporary_banned_users (user_id TEXT PRIMARY KEY, banned_at INTEGER);
    CREATE TABLE users (id TEXT PRIMARY KEY, clan TEXT);
    CREATE TABLE clans (id INTEGER PRIMARY KEY, name TEXT, leader_id TEXT, co_leader_id TEXT, co_leader_ids TEXT, bonus_catches INTEGER DEFAULT 0);
    CREATE TABLE clan_members (user_id TEXT PRIMARY KEY, clan_id INTEGER REFERENCES clans(id) ON DELETE CASCADE,
      catches INTEGER DEFAULT 0, fishes INTEGER DEFAULT 0, joined_at INTEGER DEFAULT 0);
    CREATE TABLE clan_activity_periods (clan_id INTEGER REFERENCES clans(id) ON DELETE CASCADE, user_id TEXT);
    INSERT INTO users VALUES ('owner','Team'), ('co','Team'), ('other','Team'), ('solo','Solo'), ('outside','Other');
    INSERT INTO clans VALUES (1, 'Team', 'owner', 'co', '["co"]', 10), (2, 'Solo', 'solo', NULL, NULL, 0),
      (3, 'Other', 'unrelated', NULL, NULL, 0);
    INSERT INTO clan_members VALUES ('owner',1,20,5,1), ('other',1,4,1,2), ('co',1,6,2,3), ('solo',2,2,0,1);
    INSERT INTO clan_activity_periods VALUES (1,'owner');
  `);
  const ctx = vm.createContext({
    db, Date,
    auctions: { settle() {}, cancelLeadingBids() {}, getEligibility: () => ({}), confiscate: () => 0 },
    reindexClanIds: () => {},
  });
  for (const [start, end] of [
    ['function getClanCoLeaderIds(', '\n// targetUserId null'],
    ['function preserveClanMemberCatches(', '\nfunction leaveClan('],
    ['function removeBannedClanMember(', '\nfunction wipeUserData('],
  ]) vm.runInContext(extract(dbSource, start, end), ctx);
  return { db, ctx };
}

test('permanent and temporary bans remove clan membership, preserve catches and do not rejoin on unban', () => {
  const { db, ctx } = setup();
  try {
    ctx.banUser('co');
    assert.equal(ctx.isUserBanned('co'), true);
    assert.equal(db.prepare("SELECT clan FROM users WHERE id = 'co'").get().clan, 'None');
    assert.equal(db.prepare("SELECT 1 FROM clan_members WHERE user_id = 'co'").get(), undefined);
    assert.equal(db.prepare('SELECT bonus_catches FROM clans WHERE id = 1').get().bonus_catches, 18);
    assert.equal(db.prepare('SELECT leader_id FROM clans WHERE id = 1').get().leader_id, 'owner');
    assert.deepEqual(Array.from(ctx.getClanCoLeaderIds(db.prepare('SELECT * FROM clans WHERE id = 1').get())), []);
    ctx.unbanUser('co');
    assert.equal(db.prepare("SELECT 1 FROM clan_members WHERE user_id = 'co'").get(), undefined);
    assert.equal(ctx.tempBanUser('other'), true);
    assert.equal(ctx.tempBanUser('other'), false);
    assert.equal(db.prepare("SELECT clan FROM users WHERE id = 'other'").get().clan, 'None');
    assert.equal(db.prepare('SELECT bonus_catches FROM clans WHERE id = 1').get().bonus_catches, 23);
    assert.equal(ctx.tempBanUser('outside'), true);
    assert.equal(db.prepare("SELECT clan FROM users WHERE id = 'outside'").get().clan, 'None');
    assert.ok(db.prepare('SELECT 1 FROM clans WHERE id = 3').get());
  } finally { db.close(); }
});

test('banned leaders transfer to an eligible co-owner or oldest member, and empty clans are disbanded', () => {
  const { db, ctx } = setup();
  try {
    ctx.banUser('owner');
    const clan = db.prepare('SELECT * FROM clans WHERE id = 1').get();
    assert.equal(clan.leader_id, 'co');
    assert.deepEqual(Array.from(ctx.getClanCoLeaderIds(clan)), []);
    assert.equal(clan.bonus_catches, 35);
    assert.ok(db.prepare("SELECT 1 FROM clan_activity_periods WHERE user_id = 'owner'").get());
    ctx.tempBanUser('co');
    assert.equal(db.prepare('SELECT leader_id FROM clans WHERE id = 1').get().leader_id, 'other');
    ctx.banUser('other');
    assert.equal(db.prepare('SELECT 1 FROM clans WHERE id = 1').get(), undefined);
    ctx.tempBanUser('solo');
    assert.equal(db.prepare('SELECT 1 FROM clans WHERE id = 2').get(), undefined);
    assert.equal(db.prepare("SELECT clan FROM users WHERE id = 'solo'").get().clan, 'None');
  } finally { db.close(); }
});

test('the backfill removes existing permanent and temporary banned members once without promoting another banned member', () => {
  const { db, ctx } = setup();
  try {
    db.exec(`
      INSERT INTO banned_users VALUES ('owner', 1);
      INSERT INTO temporary_banned_users VALUES ('co', 2);
    `);
    ctx.migrateBannedClanMemberships();
    assert.equal(db.prepare('SELECT leader_id FROM clans WHERE id = 1').get().leader_id, 'other');
    assert.deepEqual(db.prepare('SELECT user_id FROM clan_members WHERE clan_id = 1').all(), [{ user_id: 'other' }]);
    assert.equal(db.prepare('SELECT bonus_catches FROM clans WHERE id = 1').get().bonus_catches, 43);
    db.prepare("INSERT INTO clan_members VALUES ('owner', 1, 3, 0, 4)").run();
    ctx.migrateBannedClanMemberships();
    assert.ok(db.prepare("SELECT 1 FROM clan_members WHERE user_id = 'owner'").get());
  } finally { db.close(); }
});

test('targeted commands report banned mentions and IDs but not role or channel mentions', async () => {
  const bannedId = '123456789012345678';
  const temporaryId = '234567890123456789';
  const ctx = vm.createContext({
    isUserBanned: (id) => id === bannedId || id === temporaryId,
    isUserTemporarilyBanned: (id) => id === temporaryId,
    client: { users: { cache: new Map(), fetch: async () => ({ username: 'Trainer' }) } },
    console,
  });
  vm.runInContext(extract(indexSource, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  const message = { mentions: { users: new Map() } };
  for (const command of ['profile', 'stats', 'trade', 'gift', 'clan kick', 'admin item', 'give']) {
    for (const target of [bannedId, `<@${bannedId}>`, `<@!${bannedId}>`]) {
      const input = `.${command} ${target}`;
      const targetName = await ctx.getBannedCommandTargetName(message, input, command.split(' ')[0], []);
      assert.equal(targetName.name, 'Trainer');
      assert.equal(targetName.temporary, false);
    }
  }
  for (const target of [`<@&${bannedId}>`, `<#${bannedId}>`]) {
    assert.equal(await ctx.getBannedCommandTargetName(message, `.giveaway ${target}`, 'giveaway', []), null);
  }
  assert.equal((await ctx.getBannedCommandTargetName(message, `.trade ${temporaryId}`, 'trade', [])).temporary, true);
  assert.equal(await ctx.getBannedCommandTargetName(message, `.admin unban ${bannedId}`, 'admin', ['unban', bannedId]), null);
});

test('slash mentions still report a ban when Discord cannot fetch the target', async () => {
  const bannedId = '123456789012345678';
  const errors = [];
  const ctx = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, Collection: require('discord.js').Collection,
    isUserBanned: (id) => id === bannedId, isUserTemporarilyBanned: () => false,
    isCommandThrottled: () => false, ignoreImplicitReplyMention: () => {},
    client: { users: { cache: new Map(), fetch: async () => { throw new Error('unavailable'); } } },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  vm.runInContext(`${extract(indexSource, 'async function handleMessageCreate(message)', "\n  if (command === 'mbuy')")}\n  return 'allowed';\n}`, ctx);
  vm.runInContext(extract(indexSource, 'async function handleSlashCommand(', '\nasync function handleInteractionCreate('), ctx);
  const replies = [];
  await ctx.handleSlashCommand({
    commandName: 'trade', user: { id: 'viewer' }, channel: { send: () => {} },
    options: { getString: () => `<@${bannedId}>`, getUser: () => null },
    deferReply: async () => {}, editReply: async (text) => replies.push(text),
  });
  assert.deepEqual(replies, [`<@${bannedId}> is permanently banned from the game`]);
  assert.equal(errors.length, 1);
});
