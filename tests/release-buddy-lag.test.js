const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');

const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');

function extract(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function buddySetup(fetchPokemonAbilities, ability = null) {
  const replies = [];
  const edits = [];
  const errors = [];
  const pokemon = {
    id: 1, pokemon_id: 25, form_id: 25, name: 'Pikachu', slug: 'pikachu', ability,
    level: 10, experience: 7500, types: '[]', atk_iv: 1, def_iv: 1, hp_iv: 1,
    spa_iv: 1, spdef_iv: 1, spd_iv: 1,
  };
  const infoMessage = {
    createMessageComponentCollector: () => ({ on: () => {} }),
    edit: async (payload) => { edits.push(payload); },
  };
  const context = vm.createContext({
    PREFIX: '.', userId: 'user', buddyProfileOwnerId: 'user', buddyProfileAdminView: false,
    args: ['info', 'Pikachu'], findUserPokemonMatches: () => [{ id: 1, ever_buddy: 1 }],
    getUserBuddy: () => pokemon, fetchPokemonAbilities, experienceForNextLevel: () => 10000,
    getPatreonPerks: () => ({}), getEvolutionRoute: () => [], getPokemonShowdownSprite: () => null,
    getRarityEmojis: () => '', getTypeEmoji: () => '', EMOJIS: { abilityCapsule: '🧪' }, EV_STATS: [], EV_TOTAL_LIMIT: 510,
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    console: { error: (...args) => errors.push(args) },
    message: { author: { id: 'user', username: 'User' }, reply: async (payload) => {
      replies.push(payload);
      return infoMessage;
    } },
  });
  const buddy = index.slice(index.indexOf("    if (command === 'buddy' || command === 'bud') {"));
  const block = extract(buddy, "      if (action === 'info') {", "\n      if (action === 'rr')");
  vm.runInContext(`async function run() { const action = 'info'; ${block} }`, context);
  return { context, replies, edits, errors };
}

test('buddy info replies before PokéAPI resolves and fills in the ability afterward', async () => {
  let resolve;
  let calls = 0;
  const pending = new Promise((done) => { resolve = done; });
  const state = buddySetup((id) => { calls += 1; assert.equal(id, 25); return pending; });
  await state.context.run();
  assert.equal(calls, 1);
  assert.equal(state.replies.length, 1);
  assert.match(state.replies[0].embeds[0].toJSON().description, /Current: \*\*Loading\.\.\.\*\*/);
  assert.equal(state.edits.length, 0);
  resolve([{ name: 'Lightning Rod', hidden: true }, { name: 'Static', hidden: false }]);
  await new Promise((done) => setImmediate(done));
  assert.match(state.edits[0].embeds[0].toJSON().description, /Current: \*\*Static\*\*/);
});

test('buddy info keeps its response on ability failure and skips fetching stored abilities', async () => {
  let reject;
  const pending = new Promise((_resolve, fail) => { reject = fail; });
  const state = buddySetup(() => pending);
  await state.context.run();
  reject(new Error('network unavailable'));
  await new Promise((done) => setImmediate(done));
  assert.match(state.edits[0].embeds[0].toJSON().description, /Current: \*\*Unknown\*\*/);
  assert.match(state.errors[0][0], /Failed to load ability/);

  const stored = buddySetup(() => assert.fail('Stored ability must not fetch'), 'Static');
  await stored.context.run();
  assert.match(stored.replies[0].embeds[0].toJSON().description, /Current: \*\*Static\*\*/);
  assert.equal(stored.edits.length, 0);
});

test('release and buddy name lookups narrow SQL rows without losing aliases or buddy filtering', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('user', null);
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, slug TEXT, name TEXT, is_default INTEGER, rarity TEXT);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT,
        is_shiny INTEGER, is_golden INTEGER, in_team INTEGER, ever_buddy INTEGER);
      INSERT INTO pokemon_forms VALUES (122, 122, 'Mr. Mime', 'mr-mime', 'Mr. Mime', 1, 'Rare'),
        (25, 25, 'Pikachu', 'pikachu', 'Pikachu', 1, 'Uncommon');
      INSERT INTO catches VALUES (1, 'user', 122, 'Mr. Mime', 'Rare', 0, 0, 0, 0),
        (2, 'user', 122, 'Mr. Mime', 'Rare', 0, 0, 0, 1),
        (3, 'other', 122, 'Mr. Mime', 'Rare', 0, 0, 0, 1),
        (4, 'user', 25, 'Pikachu', 'Uncommon', 0, 0, 0, 1);
    `);
    const context = vm.createContext({
      db, assertUserId: () => {},
      sortedNameWords: (value) => `${value || ''}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' '),
    });
    vm.runInContext(extract(dbSource, 'function findOwnedPokemonRows(', '\nfunction setUserPokemonLockByQuery('), context);
    const originalPrepare = db.prepare.bind(db);
    let parameters;
    db.prepare = (sql) => {
      const statement = originalPrepare(sql);
      return {
        all: (...args) => { parameters = args; return statement.all(...args); },
        iterate: (...args) => { parameters = args; return statement.iterate(...args); },
      };
    };
    assert.deepEqual(Array.from(context.findOwnedPokemonRows('user', 'mr mime'), (row) => row.id), [2, 1]);
    assert.deepEqual(parameters, ['user', 'user', '%mime%', '%mime%', '%mime%', '%mime%']);
    assert.deepEqual(Array.from(context.findUserPokemonMatches('user', 'mr-mime', { everBuddy: true }), (row) => row.id), [2]);
    assert.deepEqual(parameters, ['user', '%mime%', '%mime%', '%mime%', '%mime%']);
  } finally { db.close(); }
});

test('release reuses category matches and counts unlocked rows without loading all catches when no categories exist', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, is_locked INTEGER);
      CREATE TABLE release_category_locks (user_id TEXT, category TEXT);
      INSERT INTO catches VALUES (1, 'user', 1), (2, 'user', 0), (3, 'other', 1);
    `);
    const context = vm.createContext({ db, getPatreonPerks: () => ({ releaseLocks: 0 }) });
    vm.runInContext(extract(index, 'function getReleaseLockCount(', '\nfunction getReleaseProtectionReason('), context);
    assert.equal(context.getReleaseLockCount('user'), 1);
    const empty = context.syncReleaseCategoryLocks('user');
    assert.equal(empty.categories.length, 0);
    assert.equal(empty.ids.size, 0);
    db.exec("INSERT INTO release_category_locks VALUES ('user', 'exact:25:base')");
    const categoryIds = new Set([1]);
    assert.equal(context.getReleaseLockCount('user', ['exact:25:base'], categoryIds), 1);
  } finally { db.close(); }
});
