const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { getExclusiveEvolutionSpecies } = require('../exclusive-evolutions');

test('only descendants of exclusive variants are reserved, including branching and item evolutions', () => {
  const { regular, shiny } = getExclusiveEvolutionSpecies({
    regularNames: ['Happiny', 'Rockruff', 'Pancham'],
    shinyNames: ['Gible', 'Tyrogue', 'Perrserker'],
    shinyIds: [1],
  });
  for (const name of ['Chansey', 'Blissey', 'Lycanroc', 'Pangoro']) assert.ok(regular.includes(name), name);
  for (const name of ['Gabite', 'Garchomp', 'Hitmonlee', 'Hitmonchan', 'Hitmontop', 'Ivysaur', 'Venusaur']) {
    assert.ok(shiny.includes(name), name);
    assert.ok(!regular.includes(name), name);
  }
  for (const name of ['Happiny', 'Rockruff', 'Pancham', 'Gible', 'Tyrogue', 'Perrserker', 'Bulbasaur', 'Meowth', 'Garchomp']) {
    assert.ok(!regular.includes(name), name);
  }
  for (const name of ['Gible', 'Tyrogue', 'Perrserker', 'Meowth', 'Bulbasaur', 'Chansey']) {
    assert.ok(!shiny.includes(name), name);
  }
});

test('configured exclusive roots reserve only their matching evolution variants in ordinary spawns', () => {
  const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');
  const from = source.indexOf('const exploreShinyIds =');
  const to = source.indexOf('\nconst { createTopggWebhookServer', from);
  const context = vm.createContext({
    getExclusiveEvolutionSpecies,
    db: { prepare: () => ({ all: () => [] }) },
    EXPLORE_EXCLUSIVE_SHINY_IDS: new Set([1]),
    BASE_SPAWN_RESERVED_SPECIES: ['Base exclusive'],
    EGG_ONLY_SPECIES: ['Happiny'],
    EGG_HATCH_POOLS: { early: ['Happiny'], late: [] },
    EGG_RARE_HATCHES: [{ name: 'Floette Eternal', eventOnly: 'event' }, { name: 'Gible', isShiny: true }],
    EGG_ONLY_SHINY_SPECIES: ['Gible'], SWAP_ONLY_SHINY_SPECIES: [], FISH_ONLY_SHINY_SPECIES: [],
    BOX_ONLY_SHINY_SPECIES: [], PALDEA_LEGENDARY_SPECIES: [], RESEARCH_SHARD_BY_SPECIES: new Map(),
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(['gible']),
  });
  vm.runInContext(source.slice(from, to), context);
  const reserved = vm.runInContext('SPECIAL_SPAWN_RESERVED_SPECIES', context);
  assert.ok(reserved.includes('Chansey'));
  assert.ok(reserved.includes('Blissey'));
  assert.ok(!reserved.includes('Gabite'));
  assert.ok(!reserved.includes('Florges'));
  assert.ok(context.EGG_ONLY_SHINY_SPECIES_KEYS.has('gabite'));
  assert.ok(context.EGG_ONLY_SHINY_SPECIES_KEYS.has('garchomp'));
  assert.ok(context.EGG_ONLY_SHINY_SPECIES_KEYS.has('ivysaur'));
  assert.ok(!context.EGG_ONLY_SHINY_SPECIES_KEYS.has('chansey'));
});

test('ordinary spawn SQL excludes regular evolutions but exact event checklist IDs bypass exclusions', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT,
        evolution_chain_id INTEGER, is_default INTEGER, rarity TEXT, is_water INTEGER, types TEXT, is_legendary INTEGER, is_mythical INTEGER);
      INSERT INTO pokemon_forms VALUES
        (440, 440, 'Happiny', 'Happiny', 'happiny', 51, 1, 'Common', 0, '[]', 0, 0),
        (113, 113, 'Chansey', 'Chansey', 'chansey', 51, 1, 'Common', 0, '[]', 0, 0),
        (242, 242, 'Blissey', 'Blissey', 'blissey', 51, 1, 'Common', 0, '[]', 0, 0),
        (1, 1, 'Bulbasaur', 'Bulbasaur', 'bulbasaur', 1, 1, 'Common', 0, '[]', 0, 0);
    `);
    const source = fs.readFileSync(require.resolve('../db.js'), 'utf8');
    const from = source.indexOf('function getRandomPokemon(');
    const to = source.indexOf('\nlet raritySettingsCache', from);
    const context = vm.createContext({
      db, randomPokemonCache: new Map(), RANDOM_POKEMON_CACHE_MS: 30000, STARTER_SPAWN_WEIGHT: 1,
      getStarterChainIds: () => new Set(),
      getCachedPokemonForm: (id) => db.prepare('SELECT * FROM pokemon_forms WHERE id = ?').get(id),
      pickWeighted: (rows) => rows[0],
    });
    vm.runInContext(source.slice(from, to), context);
    const regular = getExclusiveEvolutionSpecies({ regularNames: ['Happiny'] }).regular;
    assert.equal(context.getRandomPokemon('Common', false, true, true, [], ['Happiny', ...regular]).id, 1);
    assert.equal(context.getRandomPokemon(null, false, true, true, null, [], [113]).id, 113);
    assert.equal(context.getRandomPokemon(null, false, true, true, null, [], [242]).id, 242);
  } finally { db.close(); }
});
