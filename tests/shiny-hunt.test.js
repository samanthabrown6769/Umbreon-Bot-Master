const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

test('shiny hunt selection accepts default species and rejects unavailable shiny variants', () => {
  const removed = new Set();
  const forms = {
    pikachu: { id: 25, species_id: 25, species_name: 'Pikachu', is_default: 1 },
    magikarp: { id: 129, species_id: 129, species_name: 'Magikarp', is_default: 1 },
    mew: { id: 151, species_id: 151, species_name: 'Mew', is_default: 1 },
    mega: { id: 7001, species_id: 6, species_name: 'Charizard', is_default: 0 },
    gible: { id: 443, species_id: 443, species_name: 'Gible', is_default: 1 },
    darkrai: { id: 491, species_id: 491, species_name: 'Darkrai', is_default: 1 },
    rowlet: { id: 722, species_id: 722, species_name: 'Rowlet', is_default: 1 },
  };
  const context = vm.createContext({
    resolvePokemonForm: (query) => forms[query],
    SPECIAL_SPAWN_RESERVED_SPECIES: ['Darkrai'],
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(['gible']),
    EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    isPokemonVariantRemoved: (id) => removed.has(id),
  });
  vm.runInContext(extract(index, 'function getShinyHuntTarget(', '\nfunction recordShinyHuntCatch('), context);
  for (const name of ['pikachu', 'magikarp', 'mew']) {
    assert.equal(context.getShinyHuntTarget(name).form.id, forms[name].id);
  }
  assert.equal(context.getShinyHuntTarget('missing').error, 'not_found');
  assert.equal(context.getShinyHuntTarget('mega').error, 'alternate_form');
  for (const name of ['gible', 'darkrai', 'rowlet']) {
    assert.equal(context.getShinyHuntTarget(name).error, 'unavailable', name);
  }
  removed.add(25);
  assert.equal(context.getShinyHuntTarget('pikachu').error, 'unavailable');
});

test('shiny hunt progress persists independently, ignores other catches and resets only for the target shiny', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, shiny_hunt_target_id INTEGER, shiny_hunt_progress INTEGER, hunt_progress INTEGER);
      INSERT INTO users VALUES ('one', 25, 0, 7), ('two', 25, 3, 4);
    `);
    const context = vm.createContext({
      db, getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
    });
    vm.runInContext(extract(index, 'function recordShinyHuntCatch(', '\n// A numeric query'), context);
    const read = (id = 'one') => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    assert.equal(context.recordShinyHuntCatch('one', { id: 1 }), null);
    assert.equal(context.recordShinyHuntCatch('one', { id: 25, isGolden: true }), null);
    assert.equal(context.recordShinyHuntCatch('one', { id: 25, isEventSpawn: true }), null);
    assert.equal(context.recordShinyHuntCatch('one', { id: 25 }).progress, 1);
    assert.equal(context.recordShinyHuntCatch('one', { id: 25, isShiny: false }).progress, 2);
    assert.equal(read().hunt_progress, 7);
    assert.equal(read('two').shiny_hunt_progress, 3);
    assert.equal(context.recordShinyHuntCatch('one', { id: 25, isShiny: true }).shiny, true);
    assert.equal(read().shiny_hunt_progress, 0);
    assert.equal(read().shiny_hunt_target_id, 25);
    assert.equal(context.recordShinyHuntCatch('one', { id: 25 }).progress, 1);
    db.prepare("UPDATE users SET shiny_hunt_target_id = 0 WHERE id = 'one'").run();
    assert.equal(context.recordShinyHuntCatch('one', { id: 25 }), null);
  } finally {
    db.close();
  }
  assert.match(dbSource, /shiny_hunt_target_id: 'INTEGER NOT NULL DEFAULT 0'/);
  assert.match(dbSource, /shiny_hunt_progress: 'INTEGER NOT NULL DEFAULT 0'/);
});

test('shiny hunt command sets, shows and clears a separate persistent target', async () => {
  const user = { shiny_hunt_target_id: 0, shiny_hunt_progress: 0, hunt_target_id: 1, hunt_progress: 3 };
  let reply;
  const context = vm.createContext({
    command: 'hunt', args: [], userId: 'trainer', PREFIX: '.',
    message: { reply: async (value) => { reply = value; } },
    getUser: () => user,
    getShinyHuntTarget: (query) => ({
      Pikachu: { form: { id: 25, species_name: 'Pikachu' } },
      Eevee: { form: { id: 133, species_name: 'Eevee' } },
    }[query] || { error: 'not_found' }),
    updateUser: (_id, updates) => Object.assign(user, updates),
    db: { prepare: () => ({ get: () => ({ species_name: 'Pikachu' }) }) },
  });
  vm.runInContext(`async function run() { ${extract(index,
    "    if (command === 'hunt' || command === 'h' || command === 'target' || command === 'hunts') {",
    "\n    if (command === 'quest' || command === 'q') {")} }`, context);
  context.args = ['shiny'];
  await context.run();
  assert.match(reply, /No Shiny Hunt selected/);
  context.args = ['shiny', 'Pikachu'];
  await context.run();
  assert.equal(user.shiny_hunt_target_id, 25);
  assert.match(reply, /Pikachu.*normal catch adds.*1% base shiny chance/);
  user.shiny_hunt_progress = 25;
  await context.run();
  assert.equal(user.shiny_hunt_progress, 25);
  context.args = ['shiny'];
  await context.run();
  assert.match(reply, /Pikachu.*\nNormal catches: \*\*25\*\*.*\+25%/);
  assert.match(reply, /Wild, fishing and Explore catches count/);
  context.args = ['shiny', 'Eevee'];
  await context.run();
  assert.equal(user.shiny_hunt_target_id, 133);
  assert.equal(user.shiny_hunt_progress, 0);
  context.args = ['shiny', 'clear'];
  await context.run();
  assert.equal(user.shiny_hunt_target_id, 0);
  assert.equal(user.shiny_hunt_progress, 0);
  assert.equal(user.hunt_progress, 3);
  assert.match(reply, /Daily Hunt is unchanged/);
});

test('successful land, fishing and Explore catches report shiny hunt progress and resets', () => {
  const calls = [];
  const context = vm.createContext({
    userId: 'trainer', target: { id: 25 }, huntRewardText: '',
    recordShinyHuntCatch: (_user, pokemon) => {
      calls.push(pokemon.id);
      return pokemon.isShiny ? { shiny: true, progress: 0 } : { shiny: false, progress: 3 };
    },
  });
  vm.runInContext(`function recordCatch() { ${extract(index,
    "    if (counterSource === 'explore' || (['pokemon', 'fishing'].includes(counterSource)",
    '\n    const catchFaction = getUserFaction(userId);')} return huntRewardText; }`, context);
  for (const counterSource of ['pokemon', 'fishing', 'explore']) {
    context.counterSource = counterSource;
    context.target = { id: 25, isExplore: counterSource === 'explore' };
    assert.match(context.recordCatch(), /Shiny Hunt: 3 caught.*\+3%/);
  }
  context.target = { id: 25, isShiny: true, isExplore: true };
  assert.match(context.recordCatch(), /Shiny Hunt complete.*progress has reset/);
  context.counterSource = null;
  context.recordCatch();
  assert.deepEqual(calls, [25, 25, 25, 25]);
});

test('Explore shiny odds use the matching hunt progress without affecting other targets or Golden encounters', () => {
  let roll = 0.015;
  let canShiny = true;
  let pokemonId = 25;
  const math = Object.create(Math);
  math.random = () => roll;
  const user = { shiny_hunt_target_id: 25, shiny_hunt_progress: 100 };
  const context = vm.createContext({
    Math: math, getUser: () => user, getPatreonPerks: () => ({ shinyRatePct: 0, goldenBoost: 0 }),
    getTotalEffectiveShinyBonus: () => 0, BASE_SHINY_RATE: 0.01, EXPLORE_GOLDEN_CHANCE: 1 / 5000,
    getExplorePoolType: () => 'grass', EXPLORE_GOLDENS: {},
    getExploreLegendaryEntries: () => [],
    rollExploreExclusive: () => ({
      pokemon: { id: pokemonId, speciesId: pokemonId, speciesName: 'Pikachu', rarity: 'Common' }, canShiny,
    }),
    getExplorePokemonByDex: () => ({ id: 25, speciesId: 25, speciesName: 'Pikachu', rarity: 'Golden' }),
    isPaldeaEventOnlyEncounter: () => false, isPokemonVariantRemoved: () => false,
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
  });
  vm.runInContext(extract(index, 'function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract(index, 'function rollExploreEncounter(', '\nfunction getEventPokemonKey('), context);
  assert.equal(context.rollExploreEncounter('trainer', 'grass').isShiny, true);
  user.shiny_hunt_progress = 0;
  assert.equal(context.rollExploreEncounter('trainer', 'grass').isShiny, false);
  user.shiny_hunt_progress = 100;
  pokemonId = 1;
  assert.equal(context.rollExploreEncounter('trainer', 'grass').isShiny, false);
  pokemonId = 25;
  canShiny = false;
  assert.equal(context.rollExploreEncounter('trainer', 'grass').isShiny, false);
  context.EXPLORE_GOLDENS = { grass: 25 };
  roll = 0;
  const golden = context.rollExploreEncounter('trainer', 'grass');
  assert.equal(golden.isGolden, true);
  assert.equal(golden.isShiny, false);
});

test('shiny hunt boosts only the selected species in ordinary land and fishing spawns', () => {
  let rolls = [];
  const math = Object.create(Math);
  math.random = () => rolls.shift() ?? 0.9;
  const user = { shiny_hunt_target_id: 25, shiny_hunt_progress: 100, has_patreon: 0 };
  let pokemonId = 25;
  const context = vm.createContext({
    Math: math, getUser: () => user, halloweenEvent: {}, eventSpawnEntries: [],
    consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isEventOpen: () => false, getClanPerkMultipliers: () => ({ erBonus: 0 }),
    getTotalEffectiveShinyBonus: () => 0, consumeEncounterModifier: () => 'normal',
    getChamberSpawnSpecies: () => [], getRaritySettings: () => [{ name: 'Common', spawn_weight: 1, pokemon_count: 1 }],
    rollSpecialLegendarySpawn: () => null, getActiveHuntTarget: () => null,
    chooseEncounterRarity: () => 'Common', getEncounterRarityRate: () => 1,
    getRandomPokemon: () => ({ id: pokemonId, speciesId: pokemonId, speciesName: 'Test', name: 'Test', rarity: 'Common', types: [] }),
    isPaldeaEventOnlyEncounter: () => false, getEventPokemonKey: () => null,
    isEventShinyTarget: () => false, isEventChecklistSpawn: () => false,
    getPatreonPerks: () => ({ shinyRatePct: 0 }), isPokemonVariantRemoved: () => false,
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(), FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
    EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [], eventSpawnFormIds: [],
    DAILY_HUNT_SPAWN_BOOST_CHANCE: 0.1, BASE_SHINY_RATE: 1 / 3000, LEGENDARY_BASE_CHANCE: 0,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 1 / 500 } }, INCENSE_BOOST: 1.1,
  });
  vm.runInContext(extract(index, 'function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS'), context);
  vm.runInContext(extract(index, 'function rollSpawn(', '\nfunction isEventChecklistSpawn('), context);
  const land = (shinyRoll) => { rolls = [0.9, shinyRoll]; return context.rollSpawn('land', 'trainer'); };
  const fishing = (shinyRoll) => {
    rolls = [0.9, shinyRoll];
    return context.rollSpawn('water', 'trainer', { enablesLegendary: false, enablesShiny: true, baseShinyRate: 1 / 1250 });
  };
  assert.equal(land(0.0005).isShiny, true);
  assert.equal(land(0.0007).isShiny, false);
  user.shiny_hunt_progress = 0;
  assert.equal(land(0.0005).isShiny, false);
  user.shiny_hunt_progress = 100;
  pokemonId = 1;
  assert.equal(land(0.0005).isShiny, false);
  pokemonId = 25;
  assert.equal(fishing(0.0015).isShiny, true);
  assert.equal(fishing(0.002).isShiny, false);
  user.shiny_hunt_progress = 0;
  assert.equal(fishing(0.0015).isShiny, false);
});
