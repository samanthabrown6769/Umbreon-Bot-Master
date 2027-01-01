const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');

const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function setupDatabase() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE world_boss (id INTEGER PRIMARY KEY, name TEXT, current_hp INTEGER, max_hp INTEGER,
      is_active INTEGER, rewards_claimed INTEGER DEFAULT 0, spawned_by TEXT);
    CREATE TABLE boss_damage (user_id TEXT PRIMARY KEY, damage INTEGER, last_hit INTEGER);
    CREATE TABLE world_boss_contributions (boss_id INTEGER, user_id TEXT, boss_name TEXT,
      damage INTEGER, PRIMARY KEY (boss_id, user_id));
    CREATE TABLE world_boss_rewards (boss_id INTEGER, user_id TEXT, boss_name TEXT, max_hp INTEGER,
      damage INTEGER, rank INTEGER, total_players INTEGER, coins INTEGER, claimed INTEGER DEFAULT 0,
      items_json TEXT DEFAULT '', pokemon_drop INTEGER DEFAULT 0, coins_awarded INTEGER, bonus_pokemon_json TEXT DEFAULT '[]',
      PRIMARY KEY (boss_id, user_id));
    CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  return db;
}

test('only the granted trainer and bot admins can run the admin World Boss spawn commands', async () => {
  const grantedUser = '492362849566457877';
  const permissions = new Map();
  const ctx = vm.createContext({
    process: { env: { ADMIN_IDS: 'configured-admin' } },
    getBotAdminPermission: (id) => permissions.get(id) ?? null,
    WORLD_BOSS_POOL: [
      { id: 1, name: 'Boss' },
      { id: 10202, name: 'Gengar Gmax' },
      { id: 110202, name: 'Shiny Gengar Gmax', isShiny: true },
    ],
    PREFIX: '.', console: { error() {} },
    getWorldBossStaffRoles: async () => ({ staff: false }),
    spawnWorldBoss: (boss, userId) => ({ ...boss, userId }),
    scheduleWorldBossRegistrationClose: () => {},
    announceWorldBossEverywhere: async (boss) => [boss],
  });
  vm.runInContext(extract(indexSource, 'function isConfiguredBotAdminId(', '\nconst EXTRA_CHANNEL_BOOSTER_IDS'), ctx);
  vm.runInContext(extract(indexSource, 'function isBotAdmin(', '\nfunction getClanMemberCatchDisplay('), ctx);
  vm.runInContext(extract(indexSource, 'const WORLD_BOSS_SPAWN_ALLOWED_USER_IDS', '\nasync function getWorldBossStaffRoles('), ctx);
  vm.runInContext(extract(indexSource, 'function findAdminWorldBossTemplate(', '\n// Falls back'), ctx);
  vm.runInContext(`async function run(command, args, userId) {
    const message = { author: { id: userId, username: 'Trainer' }, reply: (text) => text };
    if (
    ${extract(indexSource, "      command === 'adminboss'", '    adminCommands: if (command')}
    return 'other admin commands';
  }`, ctx);

  for (const [command, args] of [
    ['adminboss', []], ['admin', ['boss']], ['admingive', ['boss']],
  ]) {
    const granted = await ctx.run(command, args, grantedUser);
    assert.match(granted, /spawned/);
    assert.match(await ctx.run(command, args, 'configured-admin'), /spawned/);
    assert.match(await ctx.run(command, args, '426946381098254336'), /spawned/);
    permissions.set('configured-admin', false);
    assert.match(await ctx.run(command, args, 'configured-admin'), /Only a configured bot admin/);
    permissions.delete('configured-admin');
    assert.match(await ctx.run(command, args, 'other-user'), /Only a configured bot admin/);
  }
  assert.match(await ctx.run('admin', ['boss', 'shiny', 'gengar'], grantedUser), /Shiny Gengar Gmax.*spawned/);
  assert.equal(ctx.isConfiguredBotAdminId(grantedUser), false);
  assert.equal(ctx.isConfiguredBotAdminId('configured-admin'), true);
  assert.equal(vm.runInContext("WORLD_BOSS_SPAWN_ALLOWED_USER_IDS.has('other-user')", ctx), false);
});

test('Gengar World Boss names and queries consistently select the requested variant', () => {
  const ctx = vm.createContext({
    db: { prepare: () => ({ all: () => [
      { id: 10202, name: 'Gengar Gmax', slug: 'gengar-gmax', rarity: 'Gmax' },
      { id: 10196, name: 'Charizard Gmax', slug: 'charizard-gmax', rarity: 'Gmax' },
    ] }) },
  });
  vm.runInContext(extract(dbSource, 'const WORLD_BOSS_OVERRIDES =', '\nfunction getActiveWorldBoss('), ctx);
  vm.runInContext(extract(indexSource, 'function findAdminWorldBossTemplate(', '\n// Falls back'), ctx);
  const pool = vm.runInContext('WORLD_BOSS_POOL', ctx);
  assert.equal(pool.find((boss) => boss.formSlug === 'gengar-gmax' && !boss.isShiny).name, 'Gengar Gmax');
  assert.equal(pool.find((boss) => boss.formSlug === 'gengar-gmax' && boss.isShiny).name, 'Shiny Gengar Gmax');
  for (const query of ['gengar', 'gengar gmax', 'gigantamax gengar', 'Gengar-Gmax', 'geng']) {
    assert.equal(ctx.findAdminWorldBossTemplate(query).name, 'Gengar Gmax', query);
  }
  for (const query of ['shiny gengar', 'shiny gengar gmax', 'shiny gigantamax gengar', 'shiny Gengar-Gmax', 'shiny geng']) {
    assert.equal(ctx.findAdminWorldBossTemplate(query).name, 'Shiny Gengar Gmax', query);
  }
  assert.equal(ctx.findAdminWorldBossTemplate('10202').name, 'Gengar Gmax');
  assert.equal(ctx.findAdminWorldBossTemplate('110202').name, 'Shiny Gengar Gmax');
  assert.equal(ctx.findAdminWorldBossTemplate('shiny charizard').name, 'Shiny Charizard Gmax');
  assert.equal(ctx.findAdminWorldBossTemplate('unknown'), null);
});

test('old Gengar boss names migrate without changing other history', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE world_boss (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE world_boss_contributions (id INTEGER PRIMARY KEY, boss_name TEXT);
      CREATE TABLE world_boss_rewards (id INTEGER PRIMARY KEY, boss_name TEXT);
      INSERT INTO world_boss VALUES (1, 'Gigantamax Gengar'), (2, 'Shiny Gigantamax Gengar'), (3, 'Charizard Gmax');
      INSERT INTO world_boss_contributions SELECT * FROM world_boss;
      INSERT INTO world_boss_rewards SELECT * FROM world_boss;
    `);
    const migration = extract(dbSource, 'db.exec(`\n  UPDATE world_boss SET name', '\nconst worldBossPostPrimaryKey');
    vm.runInNewContext(migration, { db });
    vm.runInNewContext(migration, { db });
    for (const table of ['world_boss', 'world_boss_contributions', 'world_boss_rewards']) {
      assert.deepEqual(db.prepare(`SELECT ${table === 'world_boss' ? 'name' : 'boss_name'} AS name FROM ${table} ORDER BY id`).all(),
        [{ name: 'Gengar Gmax' }, { name: 'Shiny Gengar Gmax' }, { name: 'Charizard Gmax' }]);
    }
  } finally { db.close(); }
});

test('staff role lookup distinguishes display-only and free-spawn roles', async () => {
  const roles = new Set();
  let fetchError;
  const ctx = vm.createContext({
    WORLD_BOSS_GUILD_ID: 'guild', WORLD_BOSS_STAFF_ROLE_ID: 'staff', WORLD_BOSS_FREE_SPAWN_ROLE_ID: 'free',
    client: { guilds: { cache: new Map([['guild', {
      members: { fetch: async (options) => {
        assert.equal(options.user, 'trainer');
        if (fetchError) throw fetchError;
        return { roles: { cache: roles } };
      } },
    }]]) } },
  });
  vm.runInContext(extract(indexSource, 'async function getWorldBossStaffRoles(', '\nfunction formatWorldBossSpawner('), ctx);
  const getRoles = async () => ({ ...await ctx.getWorldBossStaffRoles('trainer') });
  assert.deepEqual(await getRoles(), { staff: false, freeSpawns: false });
  roles.add('staff');
  assert.deepEqual(await getRoles(), { staff: true, freeSpawns: false });
  roles.add('free');
  assert.deepEqual(await getRoles(), { staff: true, freeSpawns: true });
  roles.clear();
  roles.add('free');
  assert.deepEqual(await getRoles(), { staff: true, freeSpawns: true });
  fetchError = { code: 10007 };
  assert.deepEqual(await getRoles(), { staff: false, freeSpawns: false });
  fetchError = new Error('Discord unavailable');
  await assert.rejects(ctx.getWorldBossStaffRoles('trainer'), /Discord unavailable/);
});

test('staff free spawns persist per trainer and reset at 05:00 UTC', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE staff_world_boss_daily_spawns (
      user_id TEXT NOT NULL, reset_day INTEGER NOT NULL,
      spawns INTEGER NOT NULL DEFAULT 0 CHECK (spawns BETWEEN 0 AND 2), PRIMARY KEY (user_id, reset_day)
    )`);
    const ctx = vm.createContext({ db, assertUserId: () => {}, getDailyResetDay: (timestamp) =>
      Math.floor((timestamp - 5 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000)) });
    vm.runInContext(extract(dbSource, 'function getStaffWorldBossSpawnCount(', '\nconst WORLD_BOSS_REGISTRATION_DURATION_MS'), ctx);
    const before = Date.parse('2026-12-21T04:59:59.999Z');
    const after = Date.parse('2026-12-21T05:00:00.000Z');
    assert.equal(ctx.getStaffWorldBossSpawnCount('alice', before), 0);
    assert.equal(ctx.claimStaffWorldBossSpawn('alice', before), true);
    assert.equal(ctx.claimStaffWorldBossSpawn('alice', before), true);
    assert.equal(ctx.claimStaffWorldBossSpawn('alice', before), false);
    assert.equal(ctx.getStaffWorldBossSpawnCount('alice', before), 2);
    assert.equal(ctx.getStaffWorldBossSpawnCount('bob', before), 0);
    assert.equal(ctx.getStaffWorldBossSpawnCount('alice', after), 0);
    assert.equal(ctx.claimStaffWorldBossSpawn('alice', after), true);
  } finally { db.close(); }
});

test('World Boss spawns persist the staff marker for later announcement updates', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE world_boss (id INTEGER PRIMARY KEY, name TEXT, current_hp INTEGER, max_hp INTEGER,
        image_url TEXT, is_active INTEGER, spawned_by TEXT, spawned_by_name TEXT,
        registration_ends_at INTEGER, spawned_by_staff INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE boss_damage (user_id TEXT);
      CREATE TABLE world_boss_announcement_posts (boss_id INTEGER);
      CREATE TABLE world_boss_registrations (boss_id INTEGER);
    `);
    const ctx = vm.createContext({
      db, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss', maxHp: 100, img: 'image' }],
      WORLD_BOSS_REGISTRATION_DURATION_MS: 120000, Date,
    });
    vm.runInContext(extract(dbSource, 'function spawnWorldBoss(', '\nfunction validateWorldBossTeamIds('), ctx);
    const staff = ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[0], 'trainer', 'Trainer', true);
    assert.equal(staff.spawned_by_staff, 1);
    assert.equal(db.prepare('SELECT spawned_by_staff FROM world_boss WHERE id = ?').get(staff.id).spawned_by_staff, 1);
    const normal = ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[0], 'other', 'Other');
    assert.equal(normal.spawned_by_staff, 0);
    assert.equal(db.prepare('SELECT spawned_by_staff FROM world_boss WHERE id = ?').get(staff.id).spawned_by_staff, 1);
  } finally { db.close(); }
});

test('automatic World Boss spawns cannot replace an active raid but admins can', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE world_boss (id INTEGER PRIMARY KEY, name TEXT, current_hp INTEGER, max_hp INTEGER,
        image_url TEXT, is_active INTEGER, spawned_by TEXT, spawned_by_name TEXT,
        registration_ends_at INTEGER, spawned_by_staff INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE boss_damage (user_id TEXT);
      CREATE TABLE world_boss_announcement_posts (boss_id INTEGER);
      CREATE TABLE world_boss_registrations (boss_id INTEGER);
    `);
    const ctx = vm.createContext({
      db, WORLD_BOSS_POOL: [{ id: 1, name: 'First', maxHp: 100, img: 'image' }, { id: 2, name: 'Second', maxHp: 100, img: 'image' }],
      WORLD_BOSS_REGISTRATION_DURATION_MS: 120000, Date,
    });
    vm.runInContext(extract(dbSource, 'function spawnWorldBoss(', '\nfunction validateWorldBossTeamIds('), ctx);
    const first = ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[0]);
    db.exec("INSERT INTO boss_damage VALUES ('trainer'); INSERT INTO world_boss_announcement_posts VALUES (1); INSERT INTO world_boss_registrations VALUES (1)");
    assert.equal(ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[1]), null);
    assert.deepEqual(db.prepare('SELECT id, name, is_active FROM world_boss').all(), [{ id: first.id, name: 'First', is_active: 1 }]);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM boss_damage').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM world_boss_announcement_posts').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM world_boss_registrations').get().count, 1);
    const second = ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[1], 'admin', 'Admin');
    assert.equal(second.name, 'Second');
    assert.deepEqual(db.prepare('SELECT id, is_active FROM world_boss ORDER BY id').all(), [{ id: first.id, is_active: 0 }, { id: second.id, is_active: 1 }]);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM boss_damage').get().count, 0);
    assert.equal(ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[0]), null);
    db.prepare('UPDATE world_boss SET is_active = 0, current_hp = 0 WHERE id = ?').run(second.id);
    assert.equal(ctx.spawnWorldBoss(ctx.WORLD_BOSS_POOL[0]).name, 'First');
  } finally { db.close(); }
});

test('staff spawns are free twice, preserve failed attempts, and show a persistent staff label', async () => {
  const roles = { staff: true, freeSpawns: true };
  let active = null;
  let coins = 1;
  let freeCount = 0;
  let eternamaxClaimed = false;
  const template = { name: 'Boss' };
  const records = [];
  const ctx = vm.createContext({
    getWorldBossStaffRoles: async () => roles,
    getActiveWorldBoss: () => active, WORLD_BOSS_SPAWN_ALLOWED_USER_IDS: new Set(['legacy']),
    WORLD_BOSS_STAFF_FREE_SPAWNS: 2, PREFIX: '.', EMOJIS: { bosscoin: 'coin' }, Date,
    findBossCoinTemplate: () => template, rollBossCoinVariant: (boss) => boss,
    isEternamaxWorldBoss: (boss) => boss.name === 'Eternamax',
    isDailyEternamaxSpawnClaimed: () => eternamaxClaimed, claimDailyEternamaxSpawn: () => { eternamaxClaimed = true; return true; },
    claimStaffWorldBossSpawn: () => { if (freeCount === 2) return false; freeCount++; return true; },
    getStaffWorldBossSpawnCount: () => freeCount,
    takeUserItem: () => { if (!coins) return false; coins--; return true; },
    db: { transaction: (callback) => ({ immediate: callback }) },
    spawnWorldBoss: (boss, userId, username, staff) => {
      const record = { ...boss, spawned_by: userId, spawned_by_name: username, spawned_by_staff: Number(staff) };
      records.push(record);
      return record;
    },
    scheduleWorldBossRegistrationClose: () => {}, announceWorldBossEverywhere: async () => {},
    getTrainerIconEmoji: () => 'icon',
  });
  vm.runInContext(extract(indexSource, 'function formatWorldBossSpawner(', '\nfunction formatHelpDescription('), ctx);
  vm.runInContext(extract(indexSource, 'async function spawnWorldBossForUser(', '\nfunction createWorldBossEmbed('), ctx);
  const message = { guild: {}, author: { username: 'Trainer' }, reply: (text) => text };
  active = { name: 'Active' };
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /already active/);
  assert.equal(freeCount, 0);
  active = null;
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /\[STAFF\] Trainer.*spawned.*1\/2/);
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /2\/2/);
  assert.equal(coins, 1);
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /spent a Boss Coin.*2\/2/);
  assert.equal(coins, 0);
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /need a coin/);
  assert.equal(freeCount, 2);
  assert.equal(ctx.formatWorldBossSpawner(records[0]), 'icon **[STAFF] Trainer**');
  assert.equal(ctx.formatWorldBossSpawner({ spawned_by: null }), 'Natural spawn');
  roles.freeSpawns = false;
  coins = 1;
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /\[STAFF\] Trainer.*spent a Boss Coin/);
  assert.equal(coins, 0);
  roles.staff = false;
  assert.match(await ctx.spawnWorldBossForUser(message, 'legacy', 'Boss'), /spawned/);
  assert.equal(ctx.formatWorldBossSpawner(records.at(-1)), 'icon **Trainer**');
  roles.staff = true;
  roles.freeSpawns = true;
  freeCount = 0;
  template.name = 'Eternamax';
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /spawned/);
  assert.equal(freeCount, 1);
  assert.match(await ctx.spawnWorldBossForUser(message, 'trainer', 'Boss'), /only be spawned once/);
  assert.equal(freeCount, 1);
});

test('hourly and Boss Coin World Bosses use a 30% shiny roll', () => {
  const normal = { name: 'Charizard' };
  const shiny = { name: 'Shiny Charizard', isShiny: true };
  const eternamax = { name: 'Eternamax Eternatus' };
  let roll = 0;
  const ctx = vm.createContext({
    WORLD_BOSS_POOL: [normal, shiny],
    Math: { random: () => roll, floor: Math.floor },
    regularBosses: [normal], shinyBosses: [shiny], eternamaxTemplate: eternamax,
    nowDate: { getUTCHours: () => 1 }, eternamaxHour: 2,
  });
  vm.runInContext(extract(indexSource, 'const WORLD_BOSS_SHINY_CHANCE =', '\nconst isEternamaxWorldBoss'), ctx);
  const selection = extract(indexSource, '        let template = eternamaxTemplate && nowDate.getUTCHours()',
    '\n        const previousBoss = getActiveWorldBoss()');
  vm.runInContext(`function hourly() { ${selection} return template; }`, ctx);
  for (const [value, expected] of [[0, shiny], [0.299999, shiny], [0.3, normal], [0.499999, normal], [0.999999, normal]]) {
    roll = value;
    assert.equal(ctx.rollBossCoinVariant(normal), expected);
    assert.equal(ctx.hourly(), expected);
  }
  ctx.nowDate = { getUTCHours: () => 2 };
  roll = 0;
  assert.equal(ctx.hourly(), eternamax);
  assert.equal(ctx.rollBossCoinVariant({ name: 'No Shiny' }).name, 'No Shiny');
});

test('Eternamax daily spawn claims allow one Boss Coin and one automatic spawn per UTC day', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE eternamax_daily_spawn_claims (
        utc_day TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('boss_coin', 'automatic')),
        PRIMARY KEY (utc_day, source)
      );
    `);
    const ctx = vm.createContext({ db, Date, TypeError });
    vm.runInContext(
      extract(dbSource, 'function getEternamaxSpawnUtcDay(', '\nconst WORLD_BOSS_REGISTRATION_DURATION_MS'),
      ctx
    );
    const beforeUtcMidnight = Date.UTC(2026, 10, 23, 23, 59);
    const afterUtcMidnight = Date.UTC(2026, 10, 24, 0, 1);
    assert.equal(ctx.claimDailyEternamaxSpawn('boss_coin', beforeUtcMidnight), true);
    assert.equal(ctx.claimDailyEternamaxSpawn('boss_coin', beforeUtcMidnight), false);
    assert.equal(ctx.claimDailyEternamaxSpawn('automatic', beforeUtcMidnight), true);
    assert.equal(ctx.isDailyEternamaxSpawnClaimed('boss_coin', beforeUtcMidnight), true);
    assert.equal(ctx.claimDailyEternamaxSpawn('boss_coin', afterUtcMidnight), true);
    assert.throws(() => ctx.claimDailyEternamaxSpawn('admin', afterUtcMidnight), /source must be/);
  } finally { db.close(); }
});

test('historical rewards and the latest raid backfill contributions without duplication', () => {
  const db = setupDatabase();
  try {
    db.exec(`
      INSERT INTO world_boss VALUES (1, 'Old', 0, 100, 0, 1, NULL), (2, 'Current', 50, 100, 1, 0, NULL);
      INSERT INTO world_boss_rewards (boss_id, user_id, boss_name, max_hp, damage, rank, total_players, coins)
        VALUES (1, 'alice', 'Old', 100, 100, 1, 1, 30000);
      INSERT INTO boss_damage VALUES ('alice', 50, 1);
    `);
    const migration = extract(dbSource,
      'db.exec(`\n  INSERT OR IGNORE INTO world_boss_contributions',
      '\nconst worldBossPostPrimaryKey');
    vm.runInNewContext(migration, { db });
    vm.runInNewContext(migration, { db });
    assert.deepEqual(db.prepare('SELECT boss_id, damage FROM world_boss_contributions ORDER BY boss_id').all(),
      [{ boss_id: 1, damage: 100 }, { boss_id: 2, damage: 50 }]);
  } finally { db.close(); }
});

test('bonus Pokémon history migration preserves old rewards and is repeatable', () => {
  const db = new Database(':memory:');
  try {
    db.exec("CREATE TABLE world_boss_rewards (boss_id INTEGER, user_id TEXT); INSERT INTO world_boss_rewards VALUES (1, 'alice')");
    const migration = extract(dbSource, "if (!worldBossRewardColumns.has('bonus_pokemon_json')) {",
      '\ndb.exec(`\n  INSERT OR IGNORE INTO world_boss_contributions');
    for (let i = 0; i < 2; i++) {
      const worldBossRewardColumns = new Set(db.prepare('PRAGMA table_info(world_boss_rewards)').all().map((column) => column.name));
      vm.runInNewContext(migration, { db, worldBossRewardColumns });
    }
    assert.equal(db.prepare('SELECT bonus_pokemon_json FROM world_boss_rewards').get().bonus_pokemon_json, '[]');
  } finally { db.close(); }
});

test('damage contributions survive raid replacement and roll back with failed attacks', () => {
  const db = setupDatabase();
  try {
    db.exec("INSERT INTO world_boss VALUES (1, 'Charizard Gmax', 100, 100, 1, 0, NULL)");
    const ctx = vm.createContext({ db, assertUserId: () => {} });
    vm.runInContext(extract(dbSource, 'function recordWorldBossFight(', '\nconst WORLD_BOSS_BONUS_POKEMON'), ctx);
    vm.runInContext(extract(dbSource, 'function getWorldBossStats(', '\n// XS, S and M only'), ctx);
    ctx.recordWorldBossFight('bob', 1);
    ctx.recordWorldBossFight('bob', 1);
    assert.equal(ctx.getWorldBossStats('bob').contributions[0].fights, 1);
    assert.equal(ctx.getWorldBossStats('bob').contributions[0].damage, 0);
    assert.throws(() => ctx.recordWorldBossFight('bob', 99), /does not exist/);
    assert.equal(ctx.applyWorldBossDamage('alice', 1, 40, 1).damage, 20);
    assert.equal(ctx.applyWorldBossDamage('alice', 1, 20, 2).damage, 10);
    db.exec(`
      UPDATE world_boss SET is_active = 0 WHERE id = 1;
      DELETE FROM boss_damage;
      INSERT INTO world_boss VALUES (2, 'Shiny Charizard Gmax', 100, 100, 1, 0, NULL);
    `);
    ctx.applyWorldBossDamage('alice', 2, 20, 3);
    assert.equal(ctx.getWorldBossStats('alice').contributions.reduce((sum, row) => sum + row.damage, 0), 40);
    assert.equal(ctx.getWorldBossStats('alice').contributions.length, 2);
    db.exec("CREATE TRIGGER reject_contribution BEFORE UPDATE ON world_boss_contributions BEGIN SELECT RAISE(ABORT, 'rejected'); END");
    assert.throws(() => ctx.applyWorldBossDamage('alice', 2, 20, 4), /rejected/);
    assert.equal(db.prepare('SELECT current_hp FROM world_boss WHERE id = 2').get().current_hp, 90);
    assert.equal(db.prepare("SELECT damage FROM boss_damage WHERE user_id = 'alice'").get().damage, 10);
  } finally { db.close(); }
});

test('reward stats store base coins without Amulet Coins and include the spawner bonus exactly once', () => {
  const db = setupDatabase();
  try {
    db.exec(`
      INSERT INTO world_boss VALUES (1, 'Charizard Gmax', 0, 100000, 0, 0, 'bob');
      INSERT INTO boss_damage VALUES ('alice', 60000, 1), ('bob', 40000, 2);
    `);
    const math = Object.create(Math);
    math.random = () => 0.99;
    const awards = [];
    const ctx = vm.createContext({
      db, Math: math, assertUserId: () => {},
      isPokemonVariantRemoved: () => false,
      WORLD_BOSS_POOL: [{ name: 'Charizard Gmax', catchName: 'Charizard Gmax', formId: 1, rarity: 'Gmax' }],
      BOXES: {}, trackClanActivity: () => {}, recordPokemonSeen: () => {}, addFactionPoints: () => 0,
      incrementUser: () => {},
      awardCoinsWithBoost: (_id, amount, options) => {
        awards.push([amount, options?.applyAmuletBoost]);
        return { finalAmount: amount * (options?.applyAmuletBoost === false ? 1 : 2) };
      },
      isPlayerBonusActive: () => false, rollWorldBossExtraDrops: () => [],
    });
    vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\nfunction getUnclaimedWorldBossReward('), ctx);
    ctx.distributeWorldBossRewards(1);
    assert.deepEqual(db.prepare('SELECT user_id, rank, coins, coins_awarded FROM world_boss_rewards ORDER BY rank').all(), [
      { user_id: 'alice', rank: 1, coins: 30000, coins_awarded: 30000 },
      { user_id: 'bob', rank: 2, coins: 12000, coins_awarded: 30000 },
    ]);
    assert.deepEqual(awards, [[30000, false], [12000, false], [18000, false]]);
    assert.equal(ctx.distributeWorldBossRewards(1), null);
  } finally { db.close(); }
});

test('World Boss rewards qualify at exactly 25k or 75k and exclude all other trainers', () => {
  for (const [bossName, minimum] of [
    ['Charizard Gmax', 25000], ['Shiny Charizard Gmax', 25000],
    ['Eternatus-Eternamax', 75000], ['Shiny Eternatus-Eternamax', 75000],
  ]) {
    const db = setupDatabase();
    try {
      db.prepare('INSERT INTO world_boss VALUES (1, ?, 0, 1000000, 0, 0, ?)').run(bossName, 'below');
      const insertDamage = db.prepare('INSERT INTO boss_damage VALUES (?, ?, ?)');
      insertDamage.run('mvp', minimum + 1, 1);
      insertDamage.run('exact', minimum, 2);
      insertDamage.run('below', minimum - 1, 3);
      insertDamage.run('low', 1, 4);
      const insertContribution = db.prepare('INSERT INTO world_boss_contributions VALUES (1, ?, ?, ?)');
      for (const [id, damage] of [['mvp', minimum + 1], ['exact', minimum], ['below', minimum - 1], ['low', 1], ['zero', 0]]) {
        insertContribution.run(id, bossName, damage);
      }
      const rewarded = [];
      const seen = [];
      const math = Object.create(Math);
      math.random = () => 0.99;
      const ctx = vm.createContext({
        db, Math: math, assertUserId: () => {},
        WORLD_BOSS_POOL: [{ name: bossName, catchName: bossName, formId: 1, rarity: 'Gmax' }],
        BOXES: {}, trackClanActivity: (id) => rewarded.push(['clan', id]),
        recordPokemonSeen: (id) => seen.push(id), isPokemonVariantRemoved: () => false,
        addFactionPoints: (id) => { rewarded.push(['faction', id]); return 0; },
        incrementUser: (id) => rewarded.push(['items', id]),
        awardCoinsWithBoost: (id, amount) => { rewarded.push(['coins', id]); return { finalAmount: amount }; },
        isPlayerBonusActive: () => false, rollWorldBossExtraDrops: () => [],
      });
      vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\nfunction getUnclaimedWorldBossReward('), ctx);
      assert.equal(ctx.getWorldBossMinimumDamage({ name: bossName }), minimum);
      const result = ctx.distributeWorldBossRewards(1);
      assert.deepEqual(Array.from(result.leaderboard, (entry) => entry.user_id), ['mvp', 'exact']);
      assert.equal(result.mvp.user_id, 'mvp');
      assert.equal(result.participants, 5);
      assert.equal(result.minimumDamage, minimum);
      assert.deepEqual(db.prepare('SELECT user_id, rank FROM world_boss_rewards ORDER BY rank').all(),
        [{ user_id: 'mvp', rank: 1 }, { user_id: 'exact', rank: 2 }]);
      assert.ok(rewarded.every(([, id]) => ['mvp', 'exact'].includes(id)));
      assert.deepEqual(seen, ['mvp', 'exact', 'below', 'low']);
      assert.equal(ctx.distributeWorldBossRewards(1), null);
      assert.equal(ctx.getWorldBossRewardDisqualification('exact'), null);
      assert.equal(ctx.getWorldBossRewardDisqualification('mvp'), null);
      for (const [id, damage] of [['below', minimum - 1], ['low', 1], ['zero', 0]]) {
        const failed = ctx.getWorldBossRewardDisqualification(id);
        assert.equal(failed.damage, damage);
        assert.equal(failed.minimumDamage, minimum);
        assert.equal(failed.boss.id, 1);
      }
      assert.equal(ctx.getWorldBossRewardDisqualification('outsider'), null);
    } finally { db.close(); }
  }
});

test('a defeated raid with no qualified trainers grants nothing and still closes', () => {
  const db = setupDatabase();
  try {
    db.exec(`
      INSERT INTO world_boss VALUES (1, 'Charizard Gmax', 0, 100000, 0, 0, NULL);
      INSERT INTO boss_damage VALUES ('alice', 100, 1);
      INSERT INTO world_boss_contributions VALUES (1, 'alice', 'Charizard Gmax', 100);
    `);
    const ctx = vm.createContext({
      db, assertUserId: () => {}, WORLD_BOSS_POOL: [{ name: 'Charizard Gmax', formId: 1 }],
      isPokemonVariantRemoved: () => false, recordPokemonSeen: () => {},
    });
    vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\nfunction getUnclaimedWorldBossReward('), ctx);
    const result = ctx.distributeWorldBossRewards(1);
    assert.equal(result.mvp, null);
    assert.equal(result.leaderboard.length, 0);
    assert.equal(result.participants, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM world_boss_rewards').get().count, 0);
    assert.equal(db.prepare('SELECT rewards_claimed FROM world_boss').get().rewards_claimed, 1);
    const indexCtx = vm.createContext({
      EmbedBuilder, WORLD_BOSS_POOL: [], getRarityEmojis: () => '', EMOJIS: { pokecoin: '🪙' },
      getWorldBossRewardDisqualification: (id) => ctx.getWorldBossRewardDisqualification(id),
    });
    vm.runInContext(extract(indexSource, 'function createWorldBossAttackResult(', '\nconst WORLD_BOSS_OHKO_MOVES'), indexCtx);
    const embed = indexCtx.createWorldBossAttackResult({ defeated: true, boss: result.boss }, result);
    assert.match(embed.toJSON().description, /0 \/ 1 players qualified/);
    assert.match(embed.toJSON().description, /No trainer met the minimum damage threshold\. No rewards were granted/);
    assert.match(indexCtx.withWorldBossRewardDisqualification(embed, 'alice', 1).toJSON().fields[0].value,
      /didn't meet the minimum damage threshold.*100 \/ 25,000 DMG.*No rewards have been granted/);
  } finally { db.close(); }
});

test('claim explains disqualification without granting or consuming any rewards', async () => {
  const replies = [];
  const ctx = vm.createContext({
    command: 'wb', args: ['claim'], userId: 'alice', PREFIX: '.',
    message: { reply: (value) => replies.push(value) },
    claimWorldBossReward: () => null,
    getWorldBossRewardDisqualification: (id) => id === 'alice'
      ? { boss: { name: 'Eternatus-Eternamax' }, damage: 74999, minimumDamage: 75000 } : null,
  });
  vm.runInContext(extract(indexSource, 'function formatWorldBossRewardDisqualification(', '\nfunction withWorldBossRewardDisqualification('), ctx);
  const branch = extract(indexSource, "    if (command === 'worldboss' || command === 'wb') {",
    "      if (subCommand === 'spawn')") + '    }\n';
  await vm.runInContext(`(async () => {\n${branch}\n})()`, ctx);
  assert.match(replies[0], /didn't meet the minimum damage threshold.*74,999 \/ 75,000 DMG.*No rewards have been granted/);
  ctx.userId = 'outsider';
  await vm.runInContext(`(async () => {\n${branch}\n})()`, ctx);
  assert.match(replies[1], /no World Boss rewards to claim/);
});

test('overlapping World Boss clicks are isolated per trainer and release their lock', async () => {
  const pending = [];
  let started = 0;
  const ctx = vm.createContext({
    boss: { id: 42 }, activeWorldBossInteractions: new Set(),
    processWorldBossInteraction: () => { started += 1; return new Promise((resolve) => { pending.push(resolve); }); },
  });
  const wrapper = extract(indexSource, '  const handler = (interaction) => {', '\n  const processWorldBossInteraction = async');
  vm.runInContext(`${wrapper}\nthis.run = handler;`, ctx);
  const replies = [];
  const interaction = (id) => ({ user: { id }, reply: async (value) => replies.push(value) });
  const first = ctx.run(interaction('alice'));
  await ctx.run(interaction('alice'));
  assert.equal(started, 1);
  assert.match(replies[0].content, /previous World Boss action is still processing/);
  assert.equal(replies[0].ephemeral, true);
  const second = ctx.run(interaction('bob'));
  assert.equal(started, 2);
  pending.splice(0).forEach((finish) => finish());
  await Promise.all([first, second]);
  assert.equal(ctx.activeWorldBossInteractions.size, 0);
  const third = ctx.run(interaction('alice'));
  assert.equal(started, 3);
  pending.splice(0).forEach((finish) => finish());
  await third;
});

test('specified users cannot receive normal or shiny Eternamax boss drops', () => {
  const excluded = ['681156125395124360', '793793055495946251'];
  const previouslyEligible = ['983343425225105408', '865912695621681152', '1382212053778960414', '130226338769403904'];
  const players = [...excluded, ...previouslyEligible, '412568898177728512', 'eligible'];
  for (const [bossName, isShiny, isEternamax] of [
    ['Eternatus-Eternamax', false, true],
    ['Shiny Eternatus-Eternamax', true, true],
    ['Charizard Gmax', false, false],
  ]) {
    const db = setupDatabase();
    try {
      db.prepare('INSERT INTO world_boss VALUES (1, ?, 0, 1000000, 0, 0, ?)').run(bossName, players[0]);
      const insertDamage = db.prepare('INSERT INTO boss_damage VALUES (?, ?, ?)');
      players.forEach((id, index) => insertDamage.run(id, 100000 - index, index));
      let rolls = 0;
      const math = Object.create(Math);
      math.random = () => rolls++ % 14 === 1 ? 0 : 0.99;
      const saved = [];
      const seen = [];
      const ctx = vm.createContext({
        db, Math: math,
        isPokemonVariantRemoved: () => false,
        WORLD_BOSS_POOL: [{
          name: bossName, catchName: isEternamax ? 'Eternatus-Eternamax' : 'Charizard Gmax',
          formId: isEternamax ? 10190 : 1, rarity: 'Gmax', catchRarity: 'Gmax', isShiny,
        }],
        BOXES: {}, trackClanActivity: () => {}, recordPokemonSeen: (...args) => seen.push(args),
        addFactionPoints: () => 0, incrementUser: () => {},
        awardCoinsWithBoost: (_id, amount) => ({ finalAmount: amount }),
        isPlayerBonusActive: () => false, rollWorldBossExtraDrops: () => [],
        saveCatch: (id, pokemon, shiny) => saved.push({ id, formId: pokemon.id, shiny }),
      });
      vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\nfunction getUnclaimedWorldBossReward('), ctx);
      const result = ctx.distributeWorldBossRewards(1);
      const expectedDrops = players.filter((id) => !isEternamax || !excluded.includes(id));
      assert.deepEqual(Array.from(result.drops), expectedDrops);
      assert.deepEqual(saved.map(({ id }) => id), expectedDrops);
      assert.ok(saved.every((entry) => entry.shiny === isShiny));
      assert.equal(seen.length, players.length);
      const rewards = db.prepare('SELECT user_id, pokemon_drop, coins_awarded FROM world_boss_rewards ORDER BY rank').all();
      assert.deepEqual(rewards.map((reward) => reward.pokemon_drop), players.map((id) => Number(expectedDrops.includes(id))));
      assert.deepEqual(rewards.map((reward) => reward.coins_awarded),
        players.map((_, index) => index === 0 ? 30000 : 12000));
    } finally { db.close(); }
  }
});

test('the formerly restricted user has normal boss Pokémon drop chances across roles and bonuses', () => {
  const formerlyRestricted = '130226338769403904';
  const run = (userId, role, bonus, roll) => {
    const db = setupDatabase();
    try {
      const isMvp = role === 'mvp' || role === 'mvp-spawner';
      const isSpawner = role === 'spawner' || role === 'mvp-spawner';
      db.prepare("INSERT INTO world_boss VALUES (1, 'Charizard Gmax', 0, 100000, 0, 0, ?)")
        .run(isSpawner ? userId : null);
      db.prepare('INSERT INTO boss_damage VALUES (?, ?, ?)').run(userId, isMvp ? 100000 : 50000, 1);
      if (!isMvp) db.prepare("INSERT INTO boss_damage VALUES ('other', 100000, 0)").run();
      const rolls = [];
      if (!isMvp) rolls.push(0.99, 0.99, ...Array(12).fill(0.99));
      rolls.push(0.99, roll, ...Array(11).fill(0.99), ...Array(role === 'spawner' ? 5 : 1).fill(0.99));
      const math = Object.create(Math);
      math.random = () => {
        assert.ok(rolls.length, 'Unexpected random roll');
        return rolls.shift();
      };
      const ctx = vm.createContext({
        db, Math: math,
        WORLD_BOSS_POOL: [{ name: 'Charizard Gmax', catchName: 'Charizard Gmax', formId: 1, rarity: 'Gmax' }],
        BOXES: {}, trackClanActivity: () => {}, recordPokemonSeen: () => {},
        isPokemonVariantRemoved: () => false, addFactionPoints: () => 0, incrementUser: () => {},
        awardCoinsWithBoost: (_id, amount) => ({ finalAmount: amount }),
        isPlayerBonusActive: () => bonus, rollWorldBossExtraDrops: () => [], saveCatch: () => {},
      });
      vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\nfunction getUnclaimedWorldBossReward('), ctx);
      ctx.distributeWorldBossRewards(1);
      assert.equal(rolls.length, 0);
      return db.prepare('SELECT pokemon_drop FROM world_boss_rewards WHERE user_id = ?').get(userId).pokemon_drop;
    } finally { db.close(); }
  };
  for (const [role, baseChance] of [
    ['mvp', 0.12 * 0.8],
    ['mvp-spawner', 0.12 * 0.8 * 1.25],
    ['spawner', 0.12 * 1.8 * 0.8],
    ['participant', 0.03 * 0.8],
  ]) {
    for (const bonus of [false, true]) {
      const chance = baseChance * (bonus ? 1.25 : 1);
      for (const user of [formerlyRestricted, 'unaffected']) {
        assert.equal(run(user, role, bonus, chance * 0.999), 1);
        assert.equal(run(user, role, bonus, chance * 1.001), 0);
      }
    }
  }
});

test('bonus Pokémon roll independently with MVP and World Boss bonuses and persist for claims', () => {
  const db = setupDatabase();
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, rarity TEXT,
        base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER, is_default INTEGER);
      INSERT INTO world_boss VALUES (1, 'Charizard Gmax', 0, 100000, 0, 0, NULL);
      INSERT INTO boss_damage VALUES ('alice', 60000, 1), ('bob', 40000, 2);
    `);
    const formIds = [95, 131, 187, 216, 241, 335, 336, 357, 415, 433, 599];
    const insertForm = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, 40, 50, 60, 70, 1)');
    for (const id of formIds) insertForm.run(id, `Pokemon ${id}`, `pokemon-${id}`, 'Common');
    const randomValues = [
      0.99, 0.99, 0.000375, 0.00075, ...Array(9).fill(0.000749), 0.99,
      0.99, 0.99, 0.000124, 0.000249, ...Array(9).fill(0.00025), 0.99,
    ];
    const math = Object.create(Math);
    math.random = () => {
      assert.ok(randomValues.length, 'Unexpected random roll');
      return randomValues.shift();
    };
    const saved = [];
    const seen = [];
    const ctx = vm.createContext({
      db, Math: math, assertUserId: () => {},
      isPokemonVariantRemoved: () => false,
      WORLD_BOSS_POOL: [{ name: 'Charizard Gmax', catchName: 'Charizard Gmax', formId: 1, rarity: 'Gmax' }],
      BOXES: {}, trackClanActivity: () => {}, recordPokemonSeen: (...args) => seen.push(args),
      addFactionPoints: () => 0, incrementUser: () => ({ world_bosses_fought: 1 }),
      awardCoinsWithBoost: (_id, amount) => ({ finalAmount: amount }),
      isPlayerBonusActive: () => true, rollWorldBossExtraDrops: () => [],
      saveGoldenCatch: (userId, pokemon) => saved.push({ userId, pokemon, variant: 'golden' }),
      saveCatch: (userId, pokemon, shiny) => saved.push({ userId, pokemon, variant: shiny ? 'shiny' : 'normal' }),
    });
    vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\n// XS, S and M only'), ctx);
    vm.runInContext(extract(dbSource, 'function claimWorldBossReward(', '\ndb.exec(`\n  CREATE TABLE IF NOT EXISTS pokemon_gifts'), ctx);
    const result = ctx.distributeWorldBossRewards(1);
    assert.equal(randomValues.length, 0);
    assert.equal(result.drops.length, 0);
    assert.equal(result.bonusPokemonDrops.length, 11);
    assert.deepEqual(saved.filter((entry) => entry.userId === 'alice').map((entry) => entry.pokemon.id), formIds.slice(2));
    assert.deepEqual(saved.filter((entry) => entry.userId === 'bob').map((entry) => [entry.pokemon.id, entry.variant]),
      [[95, 'golden'], [131, 'shiny']]);
    assert.equal(saved[0].pokemon.baseDef, 60);
    assert.ok(seen.some(([id, formId, shiny, golden]) => id === 'bob' && formId === 95 && !shiny && golden));
    const claim = ctx.claimWorldBossReward('bob');
    const recorded = JSON.parse(claim.record.bonus_pokemon_json);
    assert.deepEqual(recorded.map((entry) => [entry.id, entry.isGolden, entry.isShiny]),
      [[95, true, false], [131, false, true]]);
    assert.equal(ctx.claimWorldBossReward('bob'), null);
    assert.equal(saved.length, 11);
  } finally { db.close(); }
});

test('a missing bonus form rolls back the entire World Boss reward', () => {
  const db = setupDatabase();
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, rarity TEXT,
        base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER, is_default INTEGER);
      CREATE TABLE saved_pokemon (user_id TEXT, pokemon_id INTEGER);
      INSERT INTO pokemon_forms VALUES (95, 'Onix', 'onix', 'Rare', 35, 45, 160, 70, 1);
      INSERT INTO world_boss VALUES (1, 'Charizard Gmax', 0, 100000, 0, 0, NULL);
      INSERT INTO boss_damage VALUES ('alice', 100000, 1);
    `);
    const rolls = [0.99, 0.99, 0, 0];
    const math = Object.create(Math);
    math.random = () => rolls.shift();
    const ctx = vm.createContext({
      db, Math: math, assertUserId: () => {},
      isPokemonVariantRemoved: () => false,
      WORLD_BOSS_POOL: [{ name: 'Charizard Gmax', catchName: 'Charizard Gmax', formId: 1, rarity: 'Gmax' }],
      BOXES: {}, trackClanActivity: () => {}, recordPokemonSeen: () => {}, addFactionPoints: () => 0,
      incrementUser: () => {}, awardCoinsWithBoost: (_id, amount) => ({ finalAmount: amount }),
      isPlayerBonusActive: () => false,
      saveGoldenCatch: (id, pokemon) => db.prepare('INSERT INTO saved_pokemon VALUES (?, ?)').run(id, pokemon.id),
    });
    vm.runInContext(extract(dbSource, 'function getBossLeaderboard(', '\nfunction getUnclaimedWorldBossReward('), ctx);
    assert.throws(() => ctx.distributeWorldBossRewards(1), /Missing World Boss bonus Pokémon form 131/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM saved_pokemon').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM world_boss_rewards').get().count, 0);
    assert.equal(db.prepare('SELECT rewards_claimed FROM world_boss').get().rewards_claimed, 0);
  } finally { db.close(); }
});

test('provided World Boss reward sprite emojis preserve variant and form distinctions', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  const shiny = {
    lapras: '1573100226305196244', hoppip: '1573100223884951552', teddiursa: '1573100221418709022',
    miltank: '1573100219187597342', zangoose: '1573100217132126348', seviper: '1573100214565216397',
    tropius: '1573100211943772221', combee: '1573100209167405127', chingling: '1573100206138986516',
    klink: '1573100203760951346',
  };
  for (const [name, id] of Object.entries(shiny)) {
    assert.match(ctx.getPokemonSpriteEmoji({ name, isShiny: true }), new RegExp(`:${id}>$`));
  }
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Chingling', isShiny: true }), '<:1433:1573100206138986516>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Klink', isShiny: true }), '<:1599:1573100203760951346>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Onix', isGolden: true }), '<:9095:1573100201831436398>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Lapras Gmax', isShiny: true }),
    '<:7176:1581359694314741780>');
});

test('new Pokémon sprite emojis preserve existing variants', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  const shiny = {
    Magby: '<:1240:1573354894289674260>', Mudkip: '<:1258:1573354896286163114>',
    Aron: '<:1304:1573354898869981304>', Piplup: '<:1393:1573354901101350912>',
    Staraptor: '<:1398:1573354902917222510>', Bronzor: '<:1436:1573354905098256424>',
    Sandile: '<:1551:1573354907572895785>', Ducklett: '<:1580:1573354910433673459>',
    Galvantula: '<:1596:1573354913436799096>', Joltik: '<:1595:1573354915529756833>',
    Shelmet: '<:1616:1573354917760868473>', Larvesta: '<:1636:1573354920055275601>',
    Skitty: '<:1300:1573354922215215246>', Minun: '<:1312:1573354924526403737>',
    Metagross: '<:1376:1573354928511131749>', Metang: '<:1375:1573354930540904589>',
    Beldum: '<:1374:1573354932822741022>', Pancham: '<:1674:1573354935033266236>',
    Buizel: '<:1418:1573354937386012712>', Swadloon: '<:1541:1573354939340689538>',
    Bunnelby: '<:1659:1573354941421191168>', Swirlix: '<:1684:1573354943425945752>',
    'Hakamo-o': '<:1783:1573354945867026432>',
  };
  for (const [name, emoji] of Object.entries(shiny)) {
    assert.equal(ctx.getPokemonSpriteEmoji({ name, isShiny: true }), emoji, name);
  }
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Wynaut', isGolden: true }), '<:9360:1573354947771371601>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Frogadier' }), '<:657:1581368369624383569>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Aron', isGolden: true }), '<:9304:1562208128618209310>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Mudkip' }), '<:258:1581344983464808589>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Piplup' }), '<:393:1581348139447881820>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Piplup', isGolden: true }), '<:9393:1569731123251122196>');
});

test('claim displays and logs the boss and each bonus Pokémon together', async () => {
  const logged = [];
  let payload;
  const bonus = [
    { id: 95, name: 'Onix', slug: 'onix', rarity: 'Golden', isGolden: true, isShiny: false },
    { id: 131, name: 'Lapras', slug: 'lapras', rarity: 'Super Rare', isGolden: false, isShiny: true },
  ];
  const ctx = vm.createContext({
    command: 'wb', args: ['claim'], userId: 'alice', PREFIX: '.', EmbedBuilder,
    EMOJIS: { pokecoin: '🪙' }, HELD_ITEM_EMOJI: '📦', WORLD_BOSS_EMOJI: '⚔️',
    WORLD_BOSS_POOL: [{ name: 'Shiny Charizard Gmax', catchName: 'Charizard Gmax',
      formId: 1, isShiny: true, catchRarity: 'Gmax' }],
    claimWorldBossReward: () => ({
      record: { boss_name: 'Shiny Charizard Gmax', boss_id: 1, coins: 30000, rank: 1,
        total_players: 1, damage: 100, max_hp: 100, bonus_pokemon_json: JSON.stringify(bonus) },
      items: [], bossesFought: 1, pokemonDrop: true,
    }),
    message: { guild: {}, author: { id: 'alice' }, reply: async (value) => { payload = value; } },
    getItemEmoji: () => '', notifyAdminIfRareGrant: async (...args) => logged.push(args),
  });
  vm.runInContext(extract(indexSource, 'function parseWorldBossBonusPokemon(', '\nasync function handleWorldBossStats('), ctx);
  const branch = extract(indexSource,
    "    if (command === 'worldboss' || command === 'wb') {",
    "      if (subCommand === 'spawn')") + '    }\n';
  await vm.runInContext(`(async () => {\n${branch}\n})()`, ctx);
  const description = payload.embeds[0].toJSON().description;
  assert.match(description, /Shiny Charizard Gmax/);
  assert.match(description, /Golden Onix/);
  assert.match(description, /Shiny Lapras/);
  assert.equal(logged.length, 3);
  assert.equal(logged[1][2].rarity, 'Golden');
  assert.equal(logged[1][5], true);
  assert.equal(logged[2][4], true);
});

test('stats pages aggregate rewards, paginate and restrict controls to their owner', async () => {
  const handlers = {};
  const payloads = [];
  const collector = { on: (event, handler) => { handlers[event] = handler; } };
  const sent = { createMessageComponentCollector: () => collector, edit: async (payload) => payloads.push(payload) };
  const forms = Array.from({ length: 33 }, (_, i) => ({
    formId: i + 1, formSlug: `mon${i}-gmax`, name: `Mon${i} Gmax`, catchName: `Mon${i} Gmax`,
  }));
  const pool = forms.flatMap((form) => [form, { ...form, name: `Shiny ${form.name}`, isShiny: true }]);
  const items = Array.from({ length: 15 }, (_, i) => ({ name: `Item ${i}`, amount: 2 }));
  const bonusPokemon = [
    { id: 95, name: 'Onix', slug: 'onix', rarity: 'Golden', isGolden: true, isShiny: false },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: 200 + i, name: `Bonus${i}`, slug: `bonus${i}`, rarity: 'Common', isGolden: false, isShiny: true,
    })),
  ];
  const ctx = vm.createContext({
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, WORLD_BOSS_POOL: pool,
    EMOJIS: { pokecoin: '🪙', gmax: '<:gmax:1558841134996791387>', golden: '<:golden:1559951535062909128>',
      shiny: '<:shiny:1558841136905326784>' },
    HELD_ITEM_EMOJI: '<:helditem:1561412843272937472>',
    getPokemonSpriteEmoji: () => '', getItemEmoji: () => '', console,
    getWorldBossStats: (userId) => {
      requestedUserId = userId;
      return {
        contributions: [
          { boss_name: 'Mon0 Gmax', fights: 2, damage: 40 },
          { boss_name: 'Shiny Mon0 Gmax', fights: 1, damage: 5 },
        ],
        rewards: [
          { boss_name: 'Shiny Mon0 Gmax', rank: 1, coins: 30000, coins_awarded: 45000, pokemon_drop: 1,
            bonus_pokemon_json: JSON.stringify(bonusPokemon),
            items_json: JSON.stringify([...items, { name: 'Metronome', amount: 1 }, { name: 'Faction Points', amount: 100 }]) },
          { boss_name: 'Mon0 Gmax', rank: 2, coins: 12000, coins_awarded: null, pokemon_drop: 1, items_json: '' },
        ],
      };
    },
  });
  vm.runInContext(extract(indexSource, 'function summarizeWorldBossStats(', '\nfunction isBotAdmin('), ctx);
  let requestedUserId;
  await ctx.handleWorldBossStats({ author: { id: 'alice', username: 'Alice' },
    reply: async (payload) => { payloads.push(payload); return sent; } }, 'alice', 'bob', 'Bob');
  const first = payloads[0].embeds[0].toJSON();
  assert.equal(requestedUserId, 'bob');
  assert.equal(first.title, "Bob's Personal World Boss stats");
  assert.match(first.description, /World Bosses fought: 3/);
  assert.match(first.description, /Lifetime DMG dealt: 45/);
  assert.match(first.fields[0].value, /Mon0: 2 \/ 1/);
  assert.equal(first.fields.length, 4);
  assert.ok(first.fields.every((field) => field.value.length <= 1024));
  assert.equal(payloads[0].components[0].toJSON().components.length, 3);
  let denied;
  await handlers.collect({ user: { id: 'other' }, reply: async (payload) => { denied = payload; } });
  assert.equal(denied.ephemeral, true);
  const press = async (action) => handlers.collect({ user: { id: 'alice' }, customId: `wbstats:${action}`,
    update: async (payload) => payloads.push(payload) });
  await press('pokemon');
  const pokemonPage = payloads.at(-1);
  const pokemonDescription = pokemonPage.embeds[0].toJSON().description;
  assert.match(pokemonDescription, /<:gmax:1558841134996791387> Boss Pokémon received: 2/);
  assert.match(pokemonDescription, /<:golden:1559951535062909128> Golden Pokémon received: 1/);
  assert.match(pokemonDescription, /<:shiny:1558841136905326784> Shiny Pokémon received: 13/);
  assert.match(pokemonDescription, /<:caught:1560340176713031711> Total Pokémon received: 15/);
  const pokemonButtons = pokemonPage.components[0].toJSON().components;
  assert.equal(pokemonButtons.length, 5);
  assert.equal(pokemonButtons[1].emoji.id, '1560340176713031711');
  assert.equal(pokemonButtons[2].emoji.id, '1561412843272937472');
  assert.equal(pokemonButtons[3].emoji.name, '◀️');
  assert.equal(pokemonButtons[4].emoji.name, '▶️');
  await press('next');
  assert.match(payloads.at(-1).embeds[0].toJSON().footer.text, /Page 2\/2/);
  await press('items');
  const itemsPage = payloads.at(-1).embeds[0].toJSON();
  assert.match(itemsPage.description, /PokéCoins rewarded: 57,000/);
  assert.match(itemsPage.description, /Items rewarded: 31/);
  assert.match(itemsPage.description, /Mega Rare items rewarded: 1/);
  assert.match(itemsPage.footer.text, /Older coin rewards/);
  assert.match(itemsPage.fields.map((field) => field.value).join('\n'), /Item 14/);
  assert.equal(payloads.at(-1).components[0].toJSON().components.length, 3);
  await press('basic');
  assert.match(payloads.at(-1).embeds[0].toJSON().fields.at(-1).value, /Mon30/);
});

test('both stats aliases work without an active boss', async () => {
  const branch = extract(indexSource,
    "    if (command === 'worldboss' || command === 'wb') {",
    "      if (subCommand === 'claim')") + '    }\n';
  const run = vm.runInNewContext(`(async (command, args, message, userId, handleWorldBossStats) => {\n${branch}\n})`);
  const targetId = '12345678901234567';
  const message = {
    author: { id: 'alice', username: 'Alice' },
    mentions: { users: { get: (id) => (id === targetId ? { username: 'Bob' } : undefined) } },
  };
  const rawIdMessage = {
    author: message.author,
    mentions: { users: { get: () => undefined } },
  };
  const handleStats = (_message, requesterId, userId, name) => `${requesterId}:${userId}:${name}`;
  for (const command of ['wb', 'worldboss']) {
    for (const subcommand of ['stats', 's']) {
      assert.equal(await run(command, [subcommand], message, 'alice', handleStats), 'alice:alice:Alice');
      assert.equal(await run(command, [subcommand, `<@${targetId}>`], message, 'alice', handleStats),
        `alice:${targetId}:Bob`);
      assert.equal(await run(command, [subcommand, targetId], rawIdMessage, 'alice', handleStats),
        `alice:${targetId}:${targetId}`);
    }
  }
});

test('boss columns stay within Discord field limits for long names and large counts', async () => {
  const forms = Array.from({ length: 20 }, (_, i) => ({
    formId: i + 1, formSlug: `mon${i}-gmax`,
    name: `${'Long name '.repeat(8)}${i} Gmax`, catchName: `${'Long name '.repeat(8)}${i} Gmax`,
  }));
  const pool = forms.flatMap((form) => [form, { ...form, name: `Shiny ${form.name}`, isShiny: true }]);
  const handlers = {};
  const payloads = [];
  const ctx = vm.createContext({
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, WORLD_BOSS_POOL: pool,
    EMOJIS: { pokecoin: '🪙' }, HELD_ITEM_EMOJI: '<:helditem:1561412843272937472>',
    getPokemonSpriteEmoji: () => '<:7233:1573093823238897725>',
    getItemEmoji: () => '', console,
    getWorldBossStats: () => ({
      contributions: pool.map((entry) => ({ boss_name: entry.name, fights: 999999999, damage: 1 })), rewards: [],
    }),
  });
  vm.runInContext(extract(indexSource, 'function summarizeWorldBossStats(', '\nfunction isBotAdmin('), ctx);
  await ctx.handleWorldBossStats({ author: { username: 'Alice' }, reply: async (payload) => {
    payloads.push(payload);
    return { createMessageComponentCollector: () => ({ on: (event, handler) => { handlers[event] = handler; } }) };
  } }, 'alice');
  for (const payload of payloads) {
    assert.ok(payload.embeds[0].toJSON().fields.every((field) => field.value.length <= 1024));
  }
  assert.equal(payloads[0].components[0].toJSON().components.length, 3);
});

test('highscores rank independent MVP and damage totals and limit results to 100', () => {
  const db = setupDatabase();
  try {
    const contribution = db.prepare('INSERT INTO world_boss_contributions VALUES (?, ?, ?, ?)');
    const reward = db.prepare(`
      INSERT INTO world_boss_rewards (boss_id, user_id, boss_name, max_hp, damage, rank, total_players, coins)
      VALUES (?, ?, 'Boss', 100, 10, ?, 2, 0)
    `);
    db.transaction(() => {
      for (let i = 0; i < 105; i++) contribution.run(1, `user${String(i).padStart(3, '0')}`, 'Boss', i);
      contribution.run(2, 'user000', 'Boss', 20);
      reward.run(1, 'user000', 1);
      reward.run(2, 'user000', 1);
      reward.run(3, 'user000', 2);
      reward.run(1, 'user001', 1);
      reward.run(2, 'user002', 1);
      reward.run(3, 'no-contribution', 1);
      db.prepare('INSERT INTO bot_settings VALUES (?, ?)').run('hide_highscore:worldboss:user104', 'true');
    })();
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function getWorldBossHighscores(', '\n// XS, S and M only'), ctx);
    const rows = ctx.getWorldBossHighscores();
    assert.equal(rows.length, 100);
    assert.deepEqual(rows.slice(0, 4), [
      { user_id: 'user000', mvps: 2, victories: 3, damage: 20 },
      { user_id: 'user002', mvps: 1, victories: 1, damage: 2 },
      { user_id: 'user001', mvps: 1, victories: 1, damage: 1 },
      { user_id: 'no-contribution', mvps: 1, victories: 1, damage: 0 },
    ]);
    assert.equal(rows[4].user_id, 'user103');
    assert.equal(rows.some((row) => row.user_id === 'user104'), false);
    assert.equal(rows.some((row) => row.user_id === 'user003'), false);
  } finally { db.close(); }
});

test('highscores show ranks and 15-player pages, protect controls, and handle empty results', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    user_id: String(100000000000000000n + BigInt(i)), mvps: 100 - i, victories: 1000 - i, damage: 50000 - i,
  }));
  const handlers = {};
  const payloads = [];
  let currentRows = rows;
  const ctx = vm.createContext({
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, console,
    getWorldBossHighscores: () => currentRows,
    getTrainerIconEmoji: () => '<:longtrainericonxxxxxxxxxxxxxxxxx:12345678901234567890>',
  });
  vm.runInContext(extract(indexSource, 'async function handleWorldBossHighscores(', '\nfunction isBotAdmin('), ctx);
  const message = {
    reply: async (payload) => {
      payloads.push(payload);
      return {
        createMessageComponentCollector: () => ({ on: (event, handler) => { handlers[event] = handler; } }),
        edit: async (next) => payloads.push(next),
      };
    },
  };
  await ctx.handleWorldBossHighscores(message, rows[30].user_id);
  const first = payloads[0].embeds[0].toJSON();
  assert.match(first.description, /#31/);
  assert.match(first.footer.text, /Page 1\/7/);
  assert.equal(first.fields[0].value.split('\n').length, 15);
  assert.ok(first.fields.every((field) => field.value.length <= 1024));
  assert.match(first.fields[1].value, /100 in 1,000 victories/);
  assert.match(first.fields[2].value, /50,000 DMG/);
  let denied;
  await handlers.collect({ user: { id: 'other' }, reply: async (payload) => { denied = payload; } });
  assert.equal(denied.ephemeral, true);
  for (let i = 0; i < 6; i++) {
    await handlers.collect({ user: { id: rows[30].user_id }, customId: 'wbhs:next',
      update: async (payload) => payloads.push(payload) });
  }
  const last = payloads.at(-1).embeds[0].toJSON();
  assert.match(last.footer.text, /Page 7\/7/);
  assert.equal(last.fields[0].value.split('\n').length, 10);
  assert.equal(payloads.at(-1).components[0].toJSON().components[1].disabled, true);
  assert.equal(payloads[0].allowedMentions.parse.length, 0);

  currentRows = [];
  await ctx.handleWorldBossHighscores(message, 'unranked');
  const empty = payloads.at(-1).embeds[0].toJSON();
  assert.match(empty.description, /not ranked/);
  assert.match(empty.fields[0].value, /No World Boss battles/);
});

test('both highscore aliases work without an active boss', async () => {
  const branch = extract(indexSource,
    "    if (command === 'worldboss' || command === 'wb') {",
    "      if (subCommand === 'claim')") + '    }\n';
  const run = vm.runInNewContext(`(async (command, args, message, userId, handleWorldBossHighscores) => {\n${branch}\n})`);
  for (const command of ['wb', 'worldboss']) {
    for (const subcommand of ['hs', 'highscore']) {
      assert.equal(await run(command, [subcommand], {}, 'alice', (_message, id) => `highscores:${id}`), 'highscores:alice');
    }
  }
});
