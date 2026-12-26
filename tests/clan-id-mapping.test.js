const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function loadReindex(db) {
  const ctx = vm.createContext({ db });
  vm.runInContext(extract(dbSource, 'function reindexClanIds()', '\nreindexClanIds();'), ctx);
  return ctx;
}

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE clans (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at DATETIME NOT NULL);
    CREATE TABLE clan_members (user_id TEXT PRIMARY KEY, clan_id INTEGER NOT NULL REFERENCES clans(id) ON DELETE CASCADE);
    CREATE TABLE clan_activity_periods (
      clan_id INTEGER NOT NULL REFERENCES clans(id) ON DELETE CASCADE, user_id TEXT,
      period TEXT NOT NULL, period_start INTEGER NOT NULL, catches INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (clan_id, user_id, period, period_start)
    );
  `);
  return db;
}

function insertClan(db, id, name, date) {
  db.prepare('INSERT INTO clans (id, name, created_at) VALUES (?, ?, ?)').run(id, name, date);
  db.prepare('INSERT INTO clan_members (user_id, clan_id) VALUES (?, ?)').run(`${name}-member`, id);
  db.prepare('INSERT INTO clan_activity_periods (clan_id, user_id, period, period_start, catches) VALUES (?, ?, ?, ?, ?)')
    .run(id, `${name}-member`, 'daily', 1, 7);
}

test('clan IDs are reindexed by creation date, not name or prior ID, preserving references', () => {
  const db = setup();
  try {
    insertClan(db, 1, 'Ascension', '2026-12-20 00:00:00');
    insertClan(db, 2, 'Shadow Garden', '2026-11-10 00:00:00');
    insertClan(db, 7, 'Mewtwo’s Multiverse', '2026-12-01 00:00:00');
    insertClan(db, 12, 'Feral Faeries', '2026-10-01 00:00:00');
    insertClan(db, 15, 'Newest', '2026-12-21 00:00:00');
    const ctx = loadReindex(db);
    ctx.reindexClanIds();
    assert.deepEqual(db.prepare('SELECT id, name FROM clans ORDER BY id').all(), [
      { id: 1, name: 'Feral Faeries' }, { id: 2, name: 'Shadow Garden' },
      { id: 3, name: 'Mewtwo’s Multiverse' }, { id: 4, name: 'Ascension' }, { id: 5, name: 'Newest' },
    ]);
    assert.deepEqual(db.prepare('SELECT clan_id, user_id, catches FROM clan_activity_periods ORDER BY clan_id').all(), [
      { clan_id: 1, user_id: 'Feral Faeries-member', catches: 7 },
      { clan_id: 2, user_id: 'Shadow Garden-member', catches: 7 },
      { clan_id: 3, user_id: 'Mewtwo’s Multiverse-member', catches: 7 },
      { clan_id: 4, user_id: 'Ascension-member', catches: 7 },
      { clan_id: 5, user_id: 'Newest-member', catches: 7 },
    ]);
    assert.deepEqual(db.prepare('SELECT clan_id FROM clan_members ORDER BY clan_id').all(),
      [1, 2, 3, 4, 5].map((clan_id) => ({ clan_id })));
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    ctx.reindexClanIds();
    assert.deepEqual(db.prepare('SELECT id FROM clans ORDER BY id').all(), [1, 2, 3, 4, 5].map((id) => ({ id })));
    assert.equal(db.prepare("INSERT INTO clans (name, created_at) VALUES ('Future', '2026-12-22 00:00:00')").run().lastInsertRowid, 6);
  } finally { db.close(); }
});

test('equal creation times use prior IDs and numeric timestamps retain their chronological order', () => {
  const db = setup();
  try {
    insertClan(db, 8, 'Later', '2026-12-20T00:00:00.000Z');
    insertClan(db, 2, 'First tie', '2026-12-19 00:00:00');
    insertClan(db, 5, 'Second tie', '2026-12-19T00:00:00.000Z');
    insertClan(db, 12, 'Unix seconds', Date.parse('2026-12-18T00:00:00Z') / 1000);
    insertClan(db, 14, 'Unix milliseconds', Date.parse('2026-12-17T00:00:00Z'));
    const ctx = loadReindex(db);
    ctx.reindexClanIds();
    assert.deepEqual(db.prepare('SELECT id, name FROM clans ORDER BY id').all(), [
      { id: 1, name: 'Unix milliseconds' }, { id: 2, name: 'Unix seconds' },
      { id: 3, name: 'First tie' }, { id: 4, name: 'Second tie' }, { id: 5, name: 'Later' },
    ]);
  } finally { db.close(); }
});

test('removing the oldest clan reindexes remaining clans and resets the next ID', () => {
  const db = setup();
  try {
    db.exec('CREATE TABLE users (id TEXT, clan TEXT);');
    insertClan(db, 1, 'Oldest', '2026-12-01');
    insertClan(db, 2, 'Middle', '2026-12-02');
    insertClan(db, 3, 'Newest', '2026-12-03');
    const ctx = loadReindex(db);
    vm.runInContext(extract(dbSource, 'function deleteClanByName(', '\nfunction trackClanActivity('), ctx);
    assert.equal(ctx.deleteClanByName('Oldest').name, 'Oldest');
    assert.deepEqual(db.prepare('SELECT id, name FROM clans ORDER BY id').all(), [{ id: 1, name: 'Middle' }, { id: 2, name: 'Newest' }]);
    assert.deepEqual(db.prepare('SELECT clan_id FROM clan_members ORDER BY clan_id').all(), [{ clan_id: 1 }, { clan_id: 2 }]);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.equal(db.prepare("INSERT INTO clans (name, created_at) VALUES ('Future', '2026-12-04')").run().lastInsertRowid, 3);
    ctx.deleteClanByName('Newest');
    assert.deepEqual(db.prepare('SELECT id, name FROM clans ORDER BY id').all(), [{ id: 1, name: 'Middle' }, { id: 2, name: 'Future' }]);
  } finally { db.close(); }
});

test('clan invitations resolve the current ID without joining a recreated clan', () => {
  const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
  const branch = extract(index, 'const currentClan = getClanByName(playerClan.name);', "\n            if (result.error === 'already_member')");
  const joins = [];
  let current = { id: 2, name: 'Clan', created_at: '2026-12-01' };
  const ctx = vm.createContext({
    playerClan: { id: 9, name: 'Clan', created_at: '2026-12-01' },
    target: { id: 'trainer' },
    getClanByName: () => current,
    joinClan: (user, id) => { joins.push([user, id]); return { clan: current }; },
  });
  vm.runInContext(`function resolve() { ${branch} return result; }`, ctx);
  assert.equal(ctx.resolve().clan.id, 2);
  assert.deepEqual(joins, [['trainer', 2]]);
  current = { id: 2, name: 'Clan', created_at: '2026-12-20' };
  assert.equal(ctx.resolve().error, 'not_found');
  current = null;
  assert.equal(ctx.resolve().error, 'not_found');
  assert.equal(joins.length, 1);
});
