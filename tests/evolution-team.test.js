const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { EVOLUTION_ITEMS, findEvolutionItem } = require('../evolution-items');

const source = fs.readFileSync(require.resolve('../db.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function fixture() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER, team_exp_share INTEGER DEFAULT 0,
      double_xp_charges INTEGER DEFAULT 0, buddy_exp INTEGER DEFAULT 0, rare_candies INTEGER DEFAULT 10,
      rare_candies_used INTEGER DEFAULT 0);
    INSERT INTO users (id, buddy_catch_id) VALUES ('user', 1);
    CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO bot_settings VALUES ('buddy_nickname:user:1', 'My buddy');
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT,
      rarity TEXT, is_default INTEGER, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER,
      base_spa INTEGER, base_spdef INTEGER, types TEXT, sprite TEXT, shiny_sprite TEXT
    );
    INSERT INTO pokemon_forms (id,species_id,species_name,name,slug,rarity,is_default,base_hp,base_atk,base_def,base_spd,base_spa,base_spdef,types) VALUES
      (281,281,'Kirlia','Kirlia','kirlia','Rare',1,38,35,35,50,65,55,'["psychic"]'),
      (282,282,'Gardevoir','Gardevoir','gardevoir','Super Rare',1,68,65,65,80,125,115,'["psychic"]'),
      (133,133,'Eevee','Eevee','eevee','Rare',1,55,55,50,55,45,65,'["normal"]'),
      (134,134,'Vaporeon','Vaporeon','vaporeon','Rare',1,130,65,60,65,110,95,'["water"]'),
      (3,3,'Venusaur','Venusaur','venusaur','Rare',1,80,82,83,80,100,100,'["grass"]'),
      (10003,3,'Venusaur','Mega Venusaur','venusaur-mega','Mega',0,80,100,123,80,122,120,'["grass"]');
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER DEFAULT 0,
      is_golden INTEGER DEFAULT 0, rarity TEXT, held_item TEXT, level INTEGER DEFAULT 1, experience INTEGER DEFAULT 0,
      hp_iv INTEGER DEFAULT 5, atk_iv INTEGER DEFAULT 5, def_iv INTEGER DEFAULT 5, spa_iv INTEGER DEFAULT 5,
      spdef_iv INTEGER DEFAULT 5, spd_iv INTEGER DEFAULT 5, ev_hp INTEGER DEFAULT 0, ev_atk INTEGER DEFAULT 0,
      ev_def INTEGER DEFAULT 0, ev_spa INTEGER DEFAULT 0, ev_spdef INTEGER DEFAULT 0, ev_spe INTEGER DEFAULT 0,
      hp INTEGER DEFAULT 10, max_hp INTEGER DEFAULT 10, atk INTEGER DEFAULT 10, def INTEGER DEFAULT 10,
      spd INTEGER DEFAULT 10, friendship INTEGER DEFAULT 0, moves TEXT DEFAULT '[]',
      sketched_moves TEXT DEFAULT '[]', ability TEXT, in_team INTEGER DEFAULT 0, team_slot INTEGER,
      ever_buddy INTEGER DEFAULT 0
    );
    CREATE TABLE user_pokemon_state_snapshots (
      user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER
    );
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
    CREATE TABLE mega_stones (user_id TEXT, stone_name TEXT, amount INTEGER);
  `);
  const ctx = vm.createContext({
    db, assertUserId: () => {}, EVOLUTION_ITEMS, findEvolutionItem, calculateStat: () => 10,
    carryOverEvolutionMoves: () => {}, recordPokemonSeen: () => {},
    syncEvolvedCatchState: () => false, parseSketchedMoves: (raw) => JSON.parse(raw || '[]'),
    getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
    incrementUser: (id, changes) => {
      for (const [key, amount] of Object.entries(changes)) {
        db.prepare(`UPDATE users SET ${key} = ${key} + ? WHERE id = ?`).run(amount, id);
      }
    },
    isPlayerBonusActive: () => false, sortedNameWords: (value) => String(value || '').toLowerCase(),
    isPokemonVariantRemoved: () => false, levelEvolutionRules: new Map(),
    friendshipEvolutionRules: new Map(), TIME_LEVEL_EVOLUTIONS: {},
    getMegaStoneForForm: (form) => form.slug === 'venusaur-mega' ? 'Venusaurite' : null,
    getPokemonDexNumbersForForms: () => new Map([[10003, { dexNumber: 10003 }]]),
    takeUserItem: (id, name) => db.prepare('UPDATE user_items SET amount = amount - 1 WHERE user_id = ? AND item_name = ? AND amount > 0')
      .run(id, name).changes > 0,
  });
  for (const [start, end] of [
    ['const DUPLICATE_CATCH_STATE_FIELDS', '\n// Startup self-heal'],
    ['function megaEvolvePokemon(', '\nconst ROTOM_ITEMS'],
    ['function resolveSpeciesEvolution(', '\n// Equipped moves'],
    ['function prepareEvolutionHeldItems(', '\nfunction findUserPokemonMatches('],
    ['function evolvePokemonWithItem(', '\n// Compact next-step evolution options'],
    ['function evolvePokemonByLevel(', '\nconst moveInfoData'],
    ['function getUserTeam(', '\nfunction getUserBuddy('],
    ['function getUserBuddy(', '\nfunction getPokemonDexNumbersForForms('],
    ['function experienceForNextLevel(', '\n// Feeds Exp. Candies'],
  ]) vm.runInContext(extract(start, end), ctx);
  const rules = require('../data/pokemon-evolution-rules.json');
  for (const rule of rules) {
    const group = ctx.levelEvolutionRules.get(rule.fromSpeciesId) || [];
    group.push(rule);
    ctx.levelEvolutionRules.set(rule.fromSpeciesId, group);
  }
  return { db, ctx };
}

function addPokemon(db, id, formId, name, { shiny = 0, team = 0, slot = null, level = 1, experience = 0 } = {}) {
  db.prepare(`
    INSERT INTO catches (id,user_id,pokemon_id,name,rarity,is_shiny,in_team,team_slot,level,experience,ever_buddy)
    VALUES (?,'user',?,?,'Rare',?,?,?, ?, ?,?)
  `).run(id, formId, name, shiny, team, slot, level, experience, id === 1 ? 1 : 0);
}

function team(db) {
  return db.prepare('SELECT id, name, team_slot FROM catches WHERE in_team = 1 ORDER BY team_slot').all();
}

function buddy(db) {
  return db.prepare('SELECT catches.id, catches.name FROM users JOIN catches ON catches.id = users.buddy_catch_id WHERE users.id = ?').get('user');
}

test('EXP battle leveling and Rare Candy evolve the team copy and move the buddy to it', () => {
  for (const method of ['exp', 'candy']) {
    const { db, ctx } = fixture();
    try {
      addPokemon(db, 1, 281, 'Kirlia', { level: 29, experience: 67499 });
      addPokemon(db, 2, 281, 'Kirlia', { team: 1, slot: 2, level: 29, experience: 67499 });
      addPokemon(db, 3, 133, 'Eevee', { team: 1, slot: 1 });
      assert.equal(ctx.evolvePokemonByLevel('user', 'kirlia').requiredLevel, 30);
      if (method === 'exp') {
        db.prepare('UPDATE users SET team_exp_share = 1 WHERE id = ?').run('user');
        ctx.awardCatchExperience('user', 1);
      } else {
        assert.equal(ctx.useRareCandy('user', 1).level, 30);
      }
      assert.equal(db.prepare('SELECT level FROM catches WHERE id = 2').get().level, 30);
      assert.equal(ctx.evolvePokemonByLevel('user', 'kirlia').to, 'Gardevoir');
      assert.deepEqual(team(db), [
        { id: 3, name: 'Eevee', team_slot: 1 }, { id: 2, name: 'Gardevoir', team_slot: 2 },
      ]);
      assert.deepEqual(buddy(db), { id: 2, name: 'Gardevoir' });
      assert.equal(db.prepare('SELECT ever_buddy FROM catches WHERE id = 2').get().ever_buddy, 1);
      assert.equal(db.prepare('SELECT value FROM bot_settings WHERE key = ?').get('buddy_nickname:user:2').value, 'My buddy');
      assert.deepEqual(db.prepare('SELECT name, level, experience, in_team FROM catches WHERE id = 1').get(),
        { name: 'Kirlia', level: 1, experience: 0, in_team: 0 });
      assert.equal(ctx.useRareCandy('user', 1).pokemon.name, 'Gardevoir');
    } finally { db.close(); }
  }
});

test('level and item evolution prefer the team copy without affecting other variants or unrelated buddies', () => {
  for (const item of [false, true]) {
    const { db, ctx } = fixture();
    try {
      if (item) {
        addPokemon(db, 1, 133, 'Eevee');
        addPokemon(db, 2, 133, 'Eevee', { team: 1, slot: 3 });
        db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', 'Water Stone');
        assert.equal(ctx.evolvePokemonWithItem('user', 'eevee', 'water stone').to, 'Vaporeon');
        assert.equal(db.prepare('SELECT amount FROM user_items').get().amount, 0);
        assert.deepEqual(team(db), [{ id: 2, name: 'Vaporeon', team_slot: 3 }]);
      } else {
        addPokemon(db, 1, 281, 'Kirlia', { level: 30 });
        addPokemon(db, 2, 281, 'Kirlia', { team: 1, slot: 3, level: 30 });
        assert.equal(ctx.evolvePokemonByLevel('user', 'kirlia').to, 'Gardevoir');
        assert.deepEqual(team(db), [{ id: 2, name: 'Gardevoir', team_slot: 3 }]);
      }
      assert.equal(buddy(db).id, 2);
    } finally { db.close(); }
  }
  const { db, ctx } = fixture();
  try {
    addPokemon(db, 1, 281, 'Kirlia', { shiny: 1, level: 30 });
    addPokemon(db, 2, 281, 'Kirlia', { team: 1, slot: 1, level: 30 });
    assert.equal(ctx.evolvePokemonByLevel('user', 'kirlia').to, 'Gardevoir');
    assert.deepEqual(buddy(db), { id: 1, name: 'Kirlia' });
    assert.deepEqual(team(db), [{ id: 2, name: 'Gardevoir', team_slot: 1 }]);
  } finally { db.close(); }
});

test('evolving a buddy on the team keeps its existing catch and slot', () => {
  const { db, ctx } = fixture();
  try {
    addPokemon(db, 1, 281, 'Kirlia', { team: 1, slot: 1, level: 30 });
    addPokemon(db, 2, 281, 'Kirlia', { level: 30 });
    assert.equal(ctx.evolvePokemonByLevel('user', 'kirlia').to, 'Gardevoir');
    assert.deepEqual(team(db), [{ id: 1, name: 'Gardevoir', team_slot: 1 }]);
    assert.deepEqual(buddy(db), { id: 1, name: 'Gardevoir' });
    assert.equal(db.prepare('SELECT level FROM catches WHERE id = 2').get().level, 1);
  } finally { db.close(); }
});

test('Mega Evolution also prefers the active team copy and moves a matching buddy', () => {
  const { db, ctx } = fixture();
  try {
    addPokemon(db, 1, 3, 'Venusaur', { level: 30 });
    addPokemon(db, 2, 3, 'Venusaur', { team: 1, slot: 2, level: 30 });
    db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', 'Mega Bracelet');
    db.prepare('INSERT INTO mega_stones VALUES (?,?,1)').run('user', 'Venusaurite');
    assert.equal(ctx.megaEvolvePokemon('user', 'venusaur').pokemon.name, 'Mega Venusaur');
    assert.deepEqual(team(db), [{ id: 2, name: 'Mega Venusaur', team_slot: 2 }]);
    assert.deepEqual(buddy(db), { id: 2, name: 'Mega Venusaur' });
    assert.equal(db.prepare('SELECT level FROM catches WHERE id = 1').get().level, 1);
  } finally { db.close(); }
});

test('evolution scans owned copies once and resolves a shared target only once', () => {
  for (const explicitItem of [false, true]) {
    const { db, ctx } = fixture();
    try {
      db.exec(source.match(/CREATE INDEX IF NOT EXISTS catches_user_variant_idx[^;]+;/)[0]);
      for (let id = 1; id <= 300; id += 1) addPokemon(db, id, explicitItem ? 133 : 281, explicitItem ? 'Eevee' : 'Kirlia');
      const statements = [];
      let rowsRead = 0;
      const originalPrepare = db.prepare.bind(db);
      db.prepare = (sql) => {
        const owned = /FROM catches\s+JOIN pokemon_forms/.test(sql);
        if (owned) statements.push('owned');
        if (/SELECT slug FROM pokemon_forms/.test(sql)) statements.push('default');
        if (/SELECT \* FROM pokemon_forms WHERE slug/.test(sql)) statements.push('target');
        if (/SELECT 1 FROM user_items/.test(sql)) statements.push('inventory');
        if (/SELECT DISTINCT rarity FROM catches/.test(sql)) statements.push('rarities');
        const statement = originalPrepare(sql);
        if (!owned) return statement;
        return { iterate: function* (...args) {
          for (const row of statement.iterate(...args)) {
            rowsRead += 1;
            yield row;
          }
        } };
      };
      const count = (kind) => statements.filter((entry) => entry === kind).length;
      if (explicitItem) {
        db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', 'Water Stone');
        assert.equal(ctx.evolvePokemonWithItem('user', 'eevee', 'water stone', true).to, 'Vaporeon');
        assert.equal(count('inventory'), 1);
        assert.equal(count('default'), 2);
        assert.equal(count('target'), 1);
        assert.equal(db.prepare('SELECT amount FROM user_items').get().amount, 0);
      } else {
        assert.equal(ctx.evolvePokemonWithItem('user', 'kirlia', null, true).requiredLevel, 30);
        assert.equal(count('default'), 2);
        assert.equal(count('target'), 1);
      }
      assert.equal(count('owned'), 1);
      assert.equal(count('rarities'), explicitItem ? 1 : 0);
      assert.equal(rowsRead, explicitItem ? 1 : 300);
      const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM catches WHERE user_id = ? AND is_golden = 0 AND is_shiny = 0')
        .all('user');
      assert.ok(plan.some((entry) => entry.detail.includes('catches_user_variant_idx')));
    } finally { db.close(); }
  }
});

test('evolution resets duplicate copies in one update per rarity and leaves other variants alone', () => {
  const { db, ctx } = fixture();
  try {
    addPokemon(db, 1, 281, 'Kirlia', { level: 30 });
    addPokemon(db, 2, 281, 'Kirlia', { team: 1, slot: 2, level: 30 });
    for (let id = 3; id <= 300; id += 1) {
      addPokemon(db, id, 281, 'Kirlia', { level: 20, experience: 100 });
      if (id % 2 === 0) db.prepare("UPDATE catches SET rarity = 'Silver' WHERE id = ?").run(id);
    }
    addPokemon(db, 301, 281, 'Kirlia', { shiny: 1, level: 20, experience: 100 });
    const updates = [];
    const originalPrepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      const statement = originalPrepare(sql);
      if (!/UPDATE catches\s+SET level = 1/.test(sql)) return statement;
      return { run: (...args) => { updates.push(sql); return statement.run(...args); } };
    };
    assert.equal(ctx.evolvePokemonByLevel('user', 'kirlia').to, 'Gardevoir');
    assert.equal(updates.length, 2);
    assert.deepEqual(db.prepare('SELECT COUNT(*) AS count, MIN(level) AS min, MAX(level) AS max, MAX(experience) AS xp FROM catches WHERE pokemon_id = 281 AND is_shiny = 0').get(),
      { count: 299, min: 1, max: 1, xp: 0 });
    assert.deepEqual(db.prepare('SELECT level, experience FROM catches WHERE id = 301').get(), { level: 20, experience: 100 });
    assert.equal(db.prepare('SELECT level FROM catches WHERE id = 2').get().level, 30);
  } finally { db.close(); }
});

test('bare evolve skips the buddy Dex mapping and uses one fallback-capable command call', async () => {
  const { db, ctx } = fixture();
  try {
    addPokemon(db, 1, 281, 'Kirlia', { level: 30 });
    ctx.getPokemonDexNumbersForForms = () => { throw new Error('Unexpected Dex mapping'); };
    assert.equal(ctx.getUserBuddy('user', null, false).name, 'Kirlia');
    const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
    const start = index.indexOf("    if (command === 'evolve'");
    const end = index.indexOf("    if (command === 'hold')", start);
    const replies = [];
    const command = vm.createContext({
      command: 'evolve', args: [], userId: 'user', PREFIX: '.',
      getUserBuddy: ctx.getUserBuddy, findEvolutionItem,
      parseEvolutionArguments: () => ({ pokemon: null, itemName: null }),
      evolvePokemonWithItem: (...args) => {
        assert.deepEqual(Array.from(args), ['user', 'Kirlia', null, true]);
        return { error: 'level_required', pokemonName: 'Kirlia', requiredLevel: 30 };
      },
      message: { reply: (reply) => replies.push(reply) },
    });
    vm.runInContext(`async function run() { ${index.slice(start, end)} }`, command);
    await command.run();
    assert.match(replies[0], /level \*\*30\*\*/);
  } finally { db.close(); }
});
