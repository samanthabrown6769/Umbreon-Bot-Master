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

function constants() {
  return vm.runInNewContext(`${extract(dbSource, 'const PATREON_TIER_ORDER =', '\nconst BASE_INCENSE_CHARGES')}
    ({ tiers: PATREON_TIER_PERKS });`, {
    NO_PATREON_PERKS: { monthly: null },
  }).tiers;
}

test('the granted Golden tier persists and is returned without a role or a 24-hour wait', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, joined_at INTEGER DEFAULT 0, transfer_account_created_at INTEGER DEFAULT 0,
        patreon_tier TEXT, has_patreon INTEGER DEFAULT 0, patreon_rewards_available_at INTEGER DEFAULT 0);
      INSERT INTO users (id, patreon_tier, has_patreon, patreon_rewards_available_at)
        VALUES ('426946381098254336', 'common', 1, 9999999999999), ('other', null, 0, 123);
    `);
    const ctx = vm.createContext({ db, legacyUserIdColumn: false, Date, assertUserId: () => {} });
    vm.runInContext(extract(dbSource, 'const PATREON_TIER_OVERRIDES =', '\n// One-time fix:'), ctx);
    vm.runInContext(extract(dbSource, 'function getPatreonPerks(', '\ndb.exec('), ctx);
    ctx.PATREON_TIER_PERKS = constants();
    ctx.NO_PATREON_PERKS = { monthly: null };
    assert.equal(ctx.getUser(userId).patreon_tier, 'golden');
    assert.equal(ctx.getUser(userId).has_patreon, 1);
    assert.equal(ctx.getUser(userId).patreon_rewards_available_at, 0);
    assert.equal(ctx.getPatreonPerks(userId).goldenBoost, 0.25);
    assert.equal(ctx.getPatreonPerks(userId).dailyTokens, 500);
    assert.deepEqual(db.prepare('SELECT patreon_tier, has_patreon, patreon_rewards_available_at FROM users WHERE id = ?').get(userId),
      { patreon_tier: 'golden', has_patreon: 1, patreon_rewards_available_at: 0 });
    assert.equal(ctx.getUser('other').patreon_tier, null);
    assert.equal(ctx.getUser('other').patreon_rewards_available_at, 123);
  } finally { db.close(); }
});

test('role removal and support-server unavailability cannot clear the granted tier', async () => {
  const roles = [{ key: 'golden', name: 'Golden', roleId: 'golden-role' }];
  const ctx = vm.createContext({
    PATREON_TIER_OVERRIDES: { [userId]: 'golden' }, PATREON_TIER_ROLES: roles,
    getUser: () => ({ has_patreon: 1, patreon_tier: 'golden' }),
    updateUser: () => assert.fail('The granted tier must not be overwritten'),
    patreonTierSyncedAt: new Map(), EMOJIS: { golden: 'gold' },
    client: { guilds: { cache: new Map() } }, console: { warn: () => {} },
    ENCOUNTER_BOOST_GUILD_ID: 'support',
  });
  vm.runInContext(extract(index, 'function syncPatreonTier(', "\nclient.on('guildMemberUpdate'"), ctx);
  assert.equal(ctx.syncPatreonTier(userId, new Set()).key, 'golden');
  assert.equal(ctx.syncPatreonTier(userId, new Set(['other-role'])).key, 'golden');
  assert.equal((await ctx.getPatreonTier(userId)).name, 'gold Golden Patron');
  assert.equal(ctx.patreonTierSyncedAt.has(userId), true);
});

test('monthly rewards include the granted tier without membership and repair an existing snapshot', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE patreon_monthly_snapshots (month_key TEXT PRIMARY KEY, created_at INTEGER);
      CREATE TABLE patreon_monthly_recipients (month_key TEXT, user_id TEXT, tier TEXT, PRIMARY KEY(month_key, user_id));
      INSERT INTO patreon_monthly_snapshots VALUES ('2026-12', 1);
      INSERT INTO patreon_monthly_recipients VALUES ('2026-12', '426946381098254336', 'common');
      INSERT INTO patreon_monthly_recipients VALUES ('2026-12', 'other', 'rare');
    `);
    const ctx = vm.createContext({ db, PATREON_TIER_OVERRIDES: { [userId]: 'golden' } });
    vm.runInContext(extract(dbSource, 'function ensurePatreonMonthlyOverrides(', '\nfunction grantPatreonMonthly('), ctx);
    ctx.ensurePatreonMonthlyOverrides('2026-11');
    ctx.ensurePatreonMonthlyOverrides('2026-12');
    ctx.ensurePatreonMonthlyOverrides('2026-12');
    assert.deepEqual(db.prepare('SELECT user_id, tier FROM patreon_monthly_recipients WHERE month_key = ? ORDER BY user_id').all('2026-12'),
      [{ user_id: userId, tier: 'golden' }, { user_id: 'other', tier: 'rare' }]);
  } finally { db.close(); }
});

test('monthly payout snapshots the override even when the user is absent from the support server', async () => {
  let snapshot = null;
  const grants = [];
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return Date.parse('2026-12-01T03:00:00Z'); } },
    PATREON_TIER_OVERRIDES: { [userId]: 'golden' },
    PATREON_TIER_ROLES: [{ key: 'common', name: 'Common', roleId: 'role' }],
    ENCOUNTER_BOOST_GUILD_ID: 'support',
    getPatreonMonthlySnapshot: () => snapshot,
    savePatreonMonthlySnapshot: (_month, recipients) => { snapshot = recipients; },
    ensurePatreonMonthlyOverrides: () => {},
    client: {
      guilds: { cache: new Map([['support', { members: { fetch: async () => new Map([
        ['other', { id: 'other', roles: { cache: new Set(['role']) } }],
      ]) } }]]) },
      users: { fetch: async () => ({ send: async () => {} }) },
      channels: { fetch: async () => ({ send: async () => {} }) },
    },
    grantPatreonMonthly: (id) => { grants.push(id); return { reward: {} }; },
    EmbedBuilder: class {
      setColor() { return this; } setTitle() { return this; } setDescription() { return this; }
    },
    monthlyRewardLines: () => [], console: { error: () => {} },
  });
  vm.runInContext(extract(index, 'const PATREON_PAYOUT_UTC_OFFSET_HOURS', '\nconst MEGA_STONE_EMOJIS'), ctx);
  await ctx.runPatreonMonthlyPayout();
  assert.deepEqual(Array.from(snapshot, (row) => [row.userId, row.tier]), [['other', 'common'], [userId, 'golden']]);
  assert.deepEqual(grants, ['other', userId]);
});

test('monthly payout can grant the override without creating an incomplete role snapshot when the server is unavailable', async () => {
  const grants = [];
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return Date.parse('2026-12-01T03:00:00Z'); } },
    PATREON_TIER_OVERRIDES: { [userId]: 'golden' },
    PATREON_TIER_ROLES: [{ key: 'golden', name: 'Golden', roleId: 'role' }],
    ENCOUNTER_BOOST_GUILD_ID: 'support',
    getPatreonMonthlySnapshot: () => null,
    savePatreonMonthlySnapshot: () => assert.fail('Must not snapshot only the override'),
    ensurePatreonMonthlyOverrides: () => {},
    client: {
      guilds: { cache: new Map() },
      users: { fetch: async () => ({ send: async () => {} }) },
      channels: { fetch: async () => ({ send: async () => {} }) },
    },
    grantPatreonMonthly: (id) => { grants.push(id); return { reward: {} }; },
    EmbedBuilder: class {
      setColor() { return this; } setTitle() { return this; } setDescription() { return this; }
    },
    monthlyRewardLines: () => [], console: { error: () => {} },
  });
  vm.runInContext(extract(index, 'const PATREON_PAYOUT_UTC_OFFSET_HOURS', '\nconst MEGA_STONE_EMOJIS'), ctx);
  await ctx.runPatreonMonthlyPayout();
  assert.deepEqual(grants, [userId]);
});

test('the override can receive monthly rewards without a role snapshot, but ordinary users cannot', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE patreon_monthly_snapshots (month_key TEXT PRIMARY KEY);
      CREATE TABLE patreon_monthly_recipients (month_key TEXT, user_id TEXT, tier TEXT);
      CREATE TABLE patreon_monthly_sent (user_id TEXT, month_key TEXT, PRIMARY KEY(user_id, month_key));
    `);
    const grants = [];
    const ctx = vm.createContext({
      db, PATREON_TIER_OVERRIDES: { [userId]: 'golden' }, assertUserId: () => {},
      PATREON_TIER_PERKS: { golden: { monthly: { coins: 10, masterballs: 1, rare_candies: 1, eggs: 1 } } },
      getUser: () => ({}), incrementUser: (id) => grants.push(id), addUserItem: () => {},
    });
    vm.runInContext(extract(dbSource, 'function grantPatreonMonthly(', '\nfunction getPatreonUserIds('), ctx);
    assert.equal(ctx.grantPatreonMonthly('other', '2026-12').error, 'not_in_snapshot');
    assert.equal(ctx.grantPatreonMonthly(userId, '2026-12').reward.coins, 10);
    assert.equal(ctx.grantPatreonMonthly(userId, '2026-12').error, 'already_sent');
    assert.deepEqual(grants, [userId]);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM patreon_monthly_snapshots').get().count, 0);
  } finally { db.close(); }
});
