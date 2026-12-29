const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const owner = '1514082847609061541';
const builtIn = '537500331953881088';
const restricted = '426946381098254336';
const target = '123456789012345678';
const configured = '234567890123456789';

function extract(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function loadDb(db) {
  const context = vm.createContext({ db });
  vm.runInContext(extract(dbSource, 'function getBotAdminPermission(', '\nfunction isPokemonVariantRemoved('), context);
  return context;
}

function loadCommands(db, env = {}) {
  const context = loadDb(db);
  context.process = { env };
  context.PREFIX = '.';
  vm.runInContext(extract(index, 'function isConfiguredBotAdminId(', '\nconst EXTRA_CHANNEL_BOOSTER_IDS'), context);
  vm.runInContext(extract(index, 'function isBotAdmin(', '\nfunction getClanMemberCatchDisplay('), context);
  vm.runInContext(extract(index, 'function isAdminCommand(', '\nfunction normalizeAdminGiveArgs('), context);
  vm.runInContext(extract(index, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), context);
  return context;
}

function message(context, actor, args) {
  return context.handleOwnerCommand({
    author: { id: actor },
    reply: (text) => text,
  }, args);
}

test('owner-only grants and removals work for mentions and raw IDs and take effect immediately', () => {
  const db = new Database(':memory:');
  try {
    db.exec(extract(dbSource, '  CREATE TABLE IF NOT EXISTS bot_admin_permissions (', '\n  CREATE TABLE IF NOT EXISTS removed_pokemon_variants'));
    const context = loadCommands(db, { ADMIN_IDS: configured });
    assert.equal(context.isConfiguredBotAdminId(target), false);
    for (const actor of [configured, builtIn, restricted, target]) {
      assert.match(message(context, actor, ['grant', 'admin', target]), /Only the bot owner/);
      assert.match(message(context, actor, []), /Only the bot owner/);
    }
    assert.match(message(context, owner, []), /owner grant admin.*owner remove admin/);
    assert.match(message(context, owner, ['grant', 'admin']), /Usage/);
    assert.match(message(context, owner, ['grant', 'role', target]), /Usage/);
    assert.match(message(context, owner, ['revoke', 'admin', target]), /Usage/);
    assert.match(message(context, owner, ['grant', 'admin', target, 'extra']), /Usage/);
    assert.match(message(context, owner, ['grant', 'admin', 'invalid']), /Usage/);
    assert.match(message(context, owner, ['remove', 'admin', target]), /does not have/);
    assert.match(message(context, owner, ['grant', 'admin', `<@!${target}>`]), /Granted/);
    assert.equal(context.isConfiguredBotAdminId(target), true);
    assert.equal(context.isBotAdmin({ author: { id: target } }), true);
    assert.match(message(context, owner, ['GRANT', 'ADMIN', target]), /already has/);
    assert.match(message(context, owner, ['remove', 'admin', `<@${target}>`]), /Removed/);
    assert.equal(context.isConfiguredBotAdminId(target), false);
    assert.equal(context.isBotAdmin({ author: { id: target } }), false);
    assert.match(message(context, owner, ['remove', 'admin', target]), /does not have/);
    assert.match(message(context, owner, ['grant', 'admin', target]), /Granted/);
    assert.equal(context.isConfiguredBotAdminId(target), true);
    assert.match(message(context, owner, ['remove', 'admin', owner]), /owner cannot/);
    assert.equal(context.isBotOwnerId(owner), true);
    assert.match(message(context, owner, ['grant', 'admin', owner]), /Granted/);
    assert.equal(context.isConfiguredBotAdminId(owner), true);
  } finally { db.close(); }
});

test('revoking configured and built-in IDs overrides their sources across database reopen', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-admin-permissions-'));
  const filename = path.join(directory, 'permissions.sqlite');
  let db = new Database(filename);
  try {
    db.exec(extract(dbSource, '  CREATE TABLE IF NOT EXISTS bot_admin_permissions (', '\n  CREATE TABLE IF NOT EXISTS removed_pokemon_variants'));
    let context = loadCommands(db, { ADMIN_IDS: configured });
    for (const id of [configured, builtIn, restricted]) {
      assert.equal(context.isConfiguredBotAdminId(id), true);
      assert.match(message(context, owner, ['remove', 'admin', id]), /Removed/);
      assert.equal(context.isConfiguredBotAdminId(id), false);
    }
    assert.throws(() => context.setBotAdminPermission('invalid', true), /Invalid bot admin user ID/);
    assert.throws(() => context.setBotAdminPermission(target, 1), /must be a boolean/);
    assert.equal(context.getBotAdminPermission(target), null);
    db.close();
    db = new Database(filename);
    context = loadCommands(db, { ADMIN_IDS: configured });
    for (const id of [configured, builtIn, restricted]) {
      assert.equal(context.isConfiguredBotAdminId(id), false);
      assert.match(message(context, owner, ['grant', 'admin', id]), /Granted/);
      assert.equal(context.isConfiguredBotAdminId(id), true);
    }
    db.close();
    db = new Database(filename);
    context = loadCommands(db, { ADMIN_IDS: '' });
    assert.equal(context.isConfiguredBotAdminId(configured), true);
    assert.equal(context.isConfiguredBotAdminId(builtIn), true);
    assert.equal(context.isConfiguredBotAdminId(restricted), true);
  } finally {
    db.close();
    fs.unlinkSync(filename);
    fs.rmdirSync(directory);
  }
});

test('owner commands are logged and can target banned users without hitting the normal target gate', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(extract(dbSource, '  CREATE TABLE IF NOT EXISTS bot_admin_permissions (', '\n  CREATE TABLE IF NOT EXISTS removed_pokemon_variants'));
    const context = loadCommands(db);
    context.isUserBanned = () => assert.fail('Owner commands must bypass the banned-target gate');
    assert.equal(context.isAdminCommand('owner', ['grant', 'admin', target]), true);
    assert.equal(context.isAdminCommand('owner', []), true);
    const result = await context.getBannedCommandTargetName({ mentions: { users: new Map() } },
      `.owner remove admin ${target}`, 'owner', ['remove', 'admin', target]);
    assert.equal(result, null);
    assert.match(index, /if \(command === 'owner'\) return handleOwnerCommand\(message, args\)/);
    assert.match(index, /\{ name: 'owner', description: .*user: true, adminOnly: true \}/);
  } finally { db.close(); }
});

test('wiping player data does not clear owner-managed admin permissions', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE bot_admin_permissions (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
      CREATE TABLE clan_members (user_id TEXT);
      CREATE TABLE clan_activity_periods (user_id TEXT);
      CREATE TABLE catches (user_id TEXT);
      CREATE TABLE users (id TEXT PRIMARY KEY);
      INSERT INTO users VALUES ('${target}');
    `);
    const context = loadDb(db);
    context.auctions = { settle() {}, cancelLeadingBids() {}, confiscate() { return 0; } };
    vm.runInContext(extract(dbSource, 'function wipeUserData(', '\nfunction deleteClanByName('), context);
    context.setBotAdminPermission(target, false);
    context.wipeUserData(target);
    assert.equal(db.prepare('SELECT 1 FROM users WHERE id = ?').get(target), undefined);
    assert.equal(context.getBotAdminPermission(target), false);
    context.setBotAdminPermission(target, true);
    context.wipeUserData(target);
    assert.equal(context.getBotAdminPermission(target), true);
  } finally { db.close(); }
});
