const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { getDexReleaseAllowlist } = require('../dex-availability');

const forms = [
  { id: 1, species_id: 25, name: 'Pikachu', slug: 'pikachu', is_default: 1 },
  { id: 2, species_id: 25, name: 'Pikachu Cosplay', slug: 'pikachu-cosplay', is_default: 0 },
  { id: 3, species_id: 26, name: 'Raichu', slug: 'raichu', is_default: 1 },
];

test('only releases Golden entries from promos, checklists, faction shops, or distribution', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    promos: [{ speciesId: 25, name: 'Golden Pikachu' }],
    pastPromos: [{ name: 'Golden Raichu' }],
    factionTeams: [{ goldenPokemon: 'Pikachu' }],
    distributedGoldenForms: [{ id: 3, species_id: 26, is_default: 1 }],
  });

  assert.deepEqual([...releases.goldenSpeciesIds].sort(), [25, 26]);
  assert.deepEqual([...releases.goldenFormIds].sort(), [1, 3]);
});

test('only checklist or reward forms are released into the dex', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    events: [{
      pokemon: [{ name: 'Pikachu Cosplay', matchNames: ['Pikachu Cosplay'] }],
      rewards: { full: { pokemonSlug: 'pikachu-cosplay' } },
    }],
  });

  assert.deepEqual([...releases.formIds], [2]);
});

test('future event checklists do not release forms early', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    events: [{
      startsAt: '2999-01-01T00:00:00.000Z',
      pokemon: [{ name: 'Pikachu Cosplay', matchNames: ['Pikachu Cosplay'] }],
    }],
  });

  assert.deepEqual([...releases.formIds], []);
});

test('a Golden alternate form does not release its base species Golden entry', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    events: [{
      rewards: { full: { pokemonSlug: 'pikachu-cosplay', golden: true } },
    }],
  });

  assert.deepEqual([...releases.goldenSpeciesIds], []);
  assert.deepEqual([...releases.goldenFormIds], [2]);

  const promoReleases = getDexReleaseAllowlist({
    forms,
    promos: [{ speciesId: 25, name: 'Golden Pikachu Cosplay' }],
  });
  assert.deepEqual([...promoReleases.goldenSpeciesIds], []);
  assert.deepEqual([...promoReleases.goldenFormIds], [2]);
});

test('lottery and distributed Golden species release their entire evolution family only', () => {
  const familyForms = [
    { id: 133, species_id: 133, name: 'Eevee', slug: 'eevee', is_default: 1, evolution_chain_id: 67 },
    { id: 134, species_id: 134, name: 'Vaporeon', slug: 'vaporeon', is_default: 1, evolution_chain_id: 67 },
    { id: 135, species_id: 135, name: 'Jolteon', slug: 'jolteon', is_default: 1, evolution_chain_id: 67 },
    { id: 300, species_id: 300, name: 'Skitty', slug: 'skitty', is_default: 1, evolution_chain_id: 148 },
    { id: 301, species_id: 301, name: 'Delcatty', slug: 'delcatty', is_default: 1, evolution_chain_id: 148 },
    { id: 132, species_id: 132, name: 'Ditto', slug: 'ditto', is_default: 1, evolution_chain_id: 66 },
    { id: 1, species_id: 1, name: 'Bulbasaur', slug: 'bulbasaur', is_default: 1, evolution_chain_id: 1 },
  ];
  const releases = getDexReleaseAllowlist({
    forms: familyForms,
    lotteryGoldenSpeciesIds: [133, 132],
    distributedGoldenForms: [{ id: 301, species_id: 301, is_default: 1 }],
  });
  assert.deepEqual([...releases.goldenSpeciesIds].sort((a, b) => a - b), [132, 133, 134, 135, 300, 301]);
});

test('released regional Golden evolutions do not unlock unrelated forms or base Goldens', () => {
  const regionalForms = [
    { id: 263, species_id: 263, name: 'Zigzagoon', slug: 'zigzagoon', is_default: 1, evolution_chain_id: 134 },
    { id: 264, species_id: 264, name: 'Linoone', slug: 'linoone', is_default: 1, evolution_chain_id: 134 },
    { id: 10174, species_id: 263, name: 'Galarian Zigzagoon', slug: 'zigzagoon-galar', is_default: 0, evolution_chain_id: 134 },
    { id: 10175, species_id: 264, name: 'Galarian Linoone', slug: 'linoone-galar', is_default: 0, evolution_chain_id: 134 },
    { id: 100, species_id: 263, name: 'Zigzagoon Special', slug: 'zigzagoon-special', is_default: 0, evolution_chain_id: 134 },
  ];
  const releases = getDexReleaseAllowlist({
    forms: regionalForms,
    factionTeams: [{ goldenPokemon: 'Galarian Zigzagoon' }],
  });
  assert.deepEqual([...releases.goldenFormIds].sort((a, b) => a - b), [10174, 10175]);
  assert.deepEqual([...releases.goldenSpeciesIds], []);
  assert.equal(releases.formIds.has(10175), false);
});

test('real lottery prizes include their historical and current evolution families', () => {
  const chains = require('../data/pokemon-evolution-chains.json');
  const catalog = require('../data/pokemon-catalog.json').map((form) => ({
    ...form, evolution_chain_id: chains[form.species_id],
  }));
  const releases = getDexReleaseAllowlist({
    forms: catalog,
    lotteryGoldenSpeciesIds: [999, 132, 300, 133, 570],
  });
  for (const speciesId of [999, 1000, 132, 300, 301, 133, 134, 135, 136, 196, 197, 470, 471, 700, 570, 571]) {
    assert.ok(releases.goldenSpeciesIds.has(speciesId), `Golden species ${speciesId}`);
  }
  assert.equal(releases.goldenSpeciesIds.has(1), false);
});

test('dex release calculation uses the live lottery schedule and recorded prize history', () => {
  const root = path.join(__dirname, '..');
  const dbSource = fs.readFileSync(path.join(root, 'db.js'), 'utf8');
  const scheduleStart = dbSource.indexOf('const LOTTERY_SCHEDULE = {');
  const scheduleEnd = dbSource.indexOf('\n', dbSource.indexOf('const LOTTERY_PAST_GOLDEN_PRIZES = ', scheduleStart));
  assert.ok(scheduleStart >= 0 && scheduleEnd > scheduleStart);
  const schedule = vm.runInNewContext(`${dbSource.slice(scheduleStart, scheduleEnd)}
    ({ LOTTERY_SCHEDULE, LOTTERY_PAST_GOLDEN_PRIZES })`);

  const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  const helperStart = indexSource.indexOf('function getCurrentDexReleases(');
  const helperEnd = indexSource.indexOf('\nfunction getPokedexEntryEmojis(', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const context = vm.createContext({
    ...schedule,
    getDexReleaseAllowlist,
    ALL_EVENTS: [],
    FACTION_TEAMS: {},
    getActivePromos: () => [],
    getPastPromos: () => [],
    SWAP_GOLDEN_EXCLUSIVE: 'Goomy',
    FISH_EXCLUSIVE_GOLDENS: ['Poliwag', 'Tentacool', 'Wailmer', 'Kyogre'],
    CATCHBOT_GOLDEN_EXCLUSIVES: [{ name: 'Aron' }, { name: 'Swablu' }],
    WORLD_BOSS_BONUS_POKEMON: [{ id: 95, golden: true }],
    db: { prepare: (sql) => ({ all: () =>
      sql.includes('lottery_golden_prize_history') ? [{ species_id: 25 }] : [] }) },
  });
  vm.runInContext(indexSource.slice(helperStart, helperEnd), context);
  const chains = require('../data/pokemon-evolution-chains.json');
  const catalog = require('../data/pokemon-catalog.json').map((form) => ({
    ...form, evolution_chain_id: chains[form.species_id],
  }));
  const releases = context.getCurrentDexReleases(catalog);
  for (const speciesId of [
    999, 1000, 132, 300, 301, 133, 134, 570, 571, 25, 26,
    704, 705, 706, 60, 61, 62, 72, 73, 320, 321, 382,
    304, 305, 306, 333, 334, 95, 208,
  ]) {
    assert.ok(releases.goldenSpeciesIds.has(speciesId), `Golden species ${speciesId}`);
  }
});
