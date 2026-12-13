const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');

test('Topaz Ursaring and Turquoise forms resolve to their requested Dex numbers', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const rarities = require('../data/pokemon-rarities.json');
  const { getPokemonDexNumbers } = require('../pokemon-dex-numbers');
  const numbers = getPokemonDexNumbers(catalog);

  for (const [slug, dexNumber] of [
    ['topaz-ursaring', 10217],
    ['turquoise-corvisquire', 10822],
    ['turquoise-corviknight', 10823],
  ]) {
    const pokemon = catalog.find((entry) => entry.slug === slug);
    assert.equal(numbers.get(pokemon.id).dexNumber, dexNumber);
    assert.equal(rarities.find((entry) => entry.id === pokemon.id).dex_number, dexNumber);
  }
});

test('Pink and Purple Shards are research shop items with the existing shard price', () => {
  const researchData = require('../research-data');
  const pink = researchData.RESEARCH_SHOP_ITEMS_BY_NAME.get('pinkshard');
  const purple = researchData.RESEARCH_SHOP_ITEMS_BY_NAME.get('purpleshard');

  assert.deepEqual(pink.unlocks, ['Mew']);
  assert.equal(pink.price, 50);
  assert.equal(pink.emoji, '<:pinkshard:1581764265172541611>');
  assert.equal(pink.unlocksShiny, true);
  assert.deepEqual(purple.unlocks, ['Mewtwo']);
  assert.equal(purple.price, 50);
  assert.equal(purple.emoji, '<:purpleshard:1581764278791311500>');
  assert.equal(purple.unlocksShiny, true);
  assert.ok(researchData.RESEARCH_HOLDABLE_ITEM_NAMES.includes('Pink Shard'));
  assert.ok(researchData.RESEARCH_HOLDABLE_ITEM_NAMES.includes('Purple Shard'));
});

test('Dex 6143 database records are Super Rare', () => {
  const baseEntries = require('../pokemon-database/base-dex.json');
  const formeEntries = require('../pokemon-database/formes.json');
  const entries = [
    baseEntries.find((entry) => entry.slug === 'maushold-family-of-four'),
    formeEntries.find((entry) => entry.slug === 'unown-c'),
  ];

  assert.ok(entries.every((entry) => entry?.dex_number === 6143));
  assert.ok(entries.every((entry) => entry.rarity === 'Super Rare'));
});

test('requested late species Dex numbers resolve uniquely without renumbering other variants', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const rarities = require('../data/pokemon-rarities.json');
  const baseEntries = require('../pokemon-database/base-dex.json');
  const { getPokemonDexNumbers, getGoldenDexNumber } = require('../pokemon-dex-numbers');
  const numbers = getPokemonDexNumbers(catalog);
  for (const [slug, oldNumber, dexNumber, shinyNumber] of [
    ['archaludon', 8300, 8170, 8171],
    ['hydrapple', 8302, 8173, 8303],
    ['raging-bolt', 8304, 8179, 8305],
    ['iron-boulder', 8306, 8182, 8307],
    ['iron-crown', 8308, 8185, 8309],
    ['terapagos', 8310, 8188, 8311],
  ]) {
    const pokemon = catalog.find((entry) => entry.slug === slug);
    assert.deepEqual(numbers.get(pokemon.id), { dexNumber, shinyDexNumber: shinyNumber });
    assert.equal(getGoldenDexNumber(pokemon.species_id, slug), 9000 + pokemon.species_id);
    assert.equal(rarities.find((entry) => entry.id === pokemon.id).dex_number, dexNumber);
    assert.equal(baseEntries.find((entry) => entry.slug === slug).dex_number, dexNumber);
    assert.deepEqual(catalog.filter((entry) => {
      const dex = numbers.get(entry.id);
      return dex.dexNumber === dexNumber || dex.shinyDexNumber === dexNumber
        || getGoldenDexNumber(entry.species_id, entry.slug) === dexNumber;
    }).map((entry) => entry.slug), [slug]);
    assert.equal([...numbers.values()].some((dex) => dex.dexNumber === oldNumber || dex.shinyDexNumber === oldNumber), false);
  }
});

test('selected Golden base entries use their normal Dex number plus two without collisions', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const { getPokemonDexNumbers, getGoldenDexNumber, getGoldenSpeciesId, isGoldenDexNumber } = require('../pokemon-dex-numbers');
  const numbers = getPokemonDexNumbers(catalog);
  for (const slug of [
    'gholdengo', 'poltchageist', 'sinistcha', 'okidogi', 'munkidori', 'fezandipiti', 'ogerpon', 'gouging-fire', 'pecharunt',
  ]) {
    const pokemon = catalog.find((entry) => entry.slug === slug);
    const golden = numbers.get(pokemon.id).dexNumber + 2;
    assert.equal(getGoldenDexNumber(pokemon.species_id), golden, slug);
    assert.equal(getGoldenDexNumber(pokemon.species_id, slug), golden, slug);
    assert.equal(getGoldenSpeciesId(golden), pokemon.species_id, slug);
    assert.equal(isGoldenDexNumber(golden), true, slug);
    assert.equal(getGoldenSpeciesId(9000 + pokemon.species_id), null, slug);
    for (const other of catalog) {
      const otherNumbers = numbers.get(other.id);
      assert.notEqual(otherNumbers.dexNumber, golden, `${slug} conflicts with ${other.slug} normal`);
      assert.notEqual(otherNumbers.shinyDexNumber, golden, `${slug} conflicts with ${other.slug} shiny`);
      if (other.slug !== slug) {
        assert.notEqual(getGoldenDexNumber(other.species_id, other.slug), golden, `${slug} conflicts with ${other.slug} golden`);
      }
    }
  }
  for (const slug of ['archaludon', 'hydrapple', 'raging-bolt', 'iron-boulder', 'iron-crown', 'terapagos']) {
    const pokemon = catalog.find((entry) => entry.slug === slug);
    assert.equal(getGoldenDexNumber(pokemon.species_id), 9000 + pokemon.species_id, slug);
  }
});

test('Golden Gholdengo resolves by its new Dex number in the catalog and references', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const { getGoldenDexNumber, getGoldenSpeciesId, isGoldenDexNumber, getPokemonDexNumbers } = require('../pokemon-dex-numbers');
  const goldenEntries = require('../pokemon-database/golden-dex.json');
  assert.equal(getGoldenDexNumber(1000), 7942);
  assert.equal(getGoldenDexNumber(1000, 'gholdengo'), 7942);
  assert.equal(getGoldenSpeciesId(7942), 1000);
  assert.equal(isGoldenDexNumber(7942), true);
  assert.equal(getGoldenSpeciesId(10000), null);
  assert.equal(goldenEntries.find((entry) => entry.slug === 'gholdengo').dex_number, 7942);

  const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  const start = indexSource.indexOf('function resolvePokemonForm(');
  const end = indexSource.indexOf('\nfunction getHuntTargetSprite(', start);
  assert.ok(start >= 0 && end > start);
  const resolver = vm.createContext({
    db: { prepare: () => ({ all: () => catalog }) }, getPokemonDexNumbers, getGoldenDexNumber,
  });
  vm.runInContext(indexSource.slice(start, end), resolver);
  assert.equal(resolver.resolvePokemonForm('7942').slug, 'gholdengo');
  assert.equal(resolver.resolvePokemonForm('10000'), null);
});

test('dex updates persist by variant across reload and dex regeneration', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-dex-admin-'));
  try {
    for (const file of ['pokemon-database.js', 'pokemon-dex-numbers.js', 'golden-pokemon.js', 'pokemon-names.js']) {
      fs.copyFileSync(path.join(root, file), path.join(directory, file));
    }
    fs.cpSync(path.join(root, 'data'), path.join(directory, 'data'), { recursive: true });
    fs.cpSync(path.join(root, 'pokemon-database'), path.join(directory, 'pokemon-database'), { recursive: true });
    fs.mkdirSync(path.join(directory, 'scripts'));
    fs.copyFileSync(path.join(root, 'scripts', 'build-pokemon-database.js'),
      path.join(directory, 'scripts', 'build-pokemon-database.js'));

    const database = require(path.join(directory, 'pokemon-database.js'));
    const dex = require(path.join(directory, 'pokemon-dex-numbers.js'));
    const catalogFile = path.join(directory, 'data', 'pokemon-catalog.json');
    const catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
    const gholdengo = catalog.find((entry) => entry.slug === 'gholdengo');
    const initial = dex.getPokemonDexNumbers(catalog).get(gholdengo.id);
    const initialBuild = spawnSync(process.execPath, [path.join(directory, 'scripts', 'build-pokemon-database.js')], {
      cwd: directory, encoding: 'utf8',
    });
    assert.equal(initialBuild.status, 0, initialBuild.stderr);
    const initialGolden = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', 'golden-dex.json'), 'utf8'));
    assert.equal(initialGolden.find((entry) => entry.slug === 'gholdengo').dex_number, 7942);
    database.updatePokemonDexFiles('gholdengo', 'normal', 200001);
    database.updatePokemonDexFiles('gholdengo', 'shiny', 200002);
    database.updatePokemonDexFiles('gholdengo', 'golden', 200003);
    const updated = dex.getPokemonDexNumbers(catalog).get(gholdengo.id);
    assert.equal(updated.dexNumber, 200001);
    assert.equal(updated.shinyDexNumber, 200002);
    assert.equal(dex.getGoldenDexNumber(1000), 200003);
    assert.equal(dex.getGoldenSpeciesId(200003), 1000);
    assert.equal(dex.isGoldenDexNumber(200003), true);
    assert.equal(dex.getGoldenSpeciesId(10000), null);
    assert.notEqual(initial.dexNumber, updated.dexNumber);
    const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
    const start = indexSource.indexOf('function resolvePokemonForm(');
    const end = indexSource.indexOf('\nfunction getHuntTargetSprite(', start);
    assert.ok(start >= 0 && end > start);
    const resolver = vm.createContext({
      db: { prepare: () => ({ all: () => catalog }) },
      getPokemonDexNumbers: dex.getPokemonDexNumbers,
      getGoldenDexNumber: dex.getGoldenDexNumber,
    });
    vm.runInContext(indexSource.slice(start, end), resolver);
    for (const number of [200001, 200002, 200003]) {
      assert.equal(resolver.resolvePokemonForm(String(number)).slug, 'gholdengo');
    }
    for (const number of [initial.dexNumber, initial.shinyDexNumber, 10000]) {
      assert.equal(resolver.resolvePokemonForm(String(number)), null);
    }
    const saved = JSON.parse(fs.readFileSync(catalogFile, 'utf8')).find((p) => p.slug === 'gholdengo');
    assert.equal(saved.id, gholdengo.id);
    assert.equal(saved.species_id, gholdengo.species_id);
    assert.equal(saved.dex_number, 200001);
    assert.equal(saved.shiny_dex_number, 200002);
    assert.equal(saved.golden_dex_number, 200003);

    const build = spawnSync(process.execPath, [path.join(directory, 'scripts', 'build-pokemon-database.js')], {
      cwd: directory, encoding: 'utf8',
    });
    assert.equal(build.status, 0, build.stderr);
    for (const [file, number] of [
      ['base-dex.json', 200001], ['shiny-dex.json', 200002], ['golden-dex.json', 200003],
    ]) {
      const entries = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', file), 'utf8'));
      assert.equal(entries.find((entry) => entry.slug === 'gholdengo').dex_number, number);
    }
    const newForms = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', 'formes.json'), 'utf8'));
    const shadow = newForms.find((entry) => entry.slug === 'shadow-mewtwo');
    const pink = newForms.find((entry) => entry.slug === 'pink-rhyhorn');
    assert.equal(shadow.dex_number, 7982);
    assert.equal(shadow.shiny_dex_number, 7983);
    assert.equal(shadow.animated_sprite, 'https://res.cloudinary.com/apffqia5/image/upload/v1796215397/7982.gif');
    assert.equal(shadow.shiny_animated_sprite, 'https://res.cloudinary.com/apffqia5/image/upload/v1796215397/7983.gif');
    assert.equal(pink.dex_number, 8301);
    assert.equal(pink.shiny_dex_number, undefined);
    assert.equal(pink.animated_sprite, 'https://res.cloudinary.com/apffqia5/image/upload/v1796215397/8301.gif');
    const rebuiltShinies = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', 'shiny-dex.json'), 'utf8'));
    assert.equal(rebuiltShinies.find((entry) => entry.slug === 'archaludon').dex_number, 8171);

    const regional = catalog.find((entry) => entry.slug === 'vulpix-alola');
    const originalGolden = dex.getGoldenDexNumber(regional.species_id, regional.slug);
    const originalShiny = dex.getPokemonDexNumbers(catalog).get(regional.id).shinyDexNumber;
    database.updatePokemonDexFiles(regional.slug, 'normal', 200004);
    assert.equal(dex.getPokemonDexNumbers(catalog).get(regional.id).shinyDexNumber, originalShiny);
    database.updatePokemonDexFiles(regional.slug, 'shiny', 200005);
    database.updatePokemonDexFiles(regional.slug, 'golden', 200006);
    assert.equal(dex.getGoldenDexNumber(regional.species_id, regional.slug), 200006);
    assert.equal(dex.isGoldenDexNumber(200006), true);
    assert.equal(dex.isGoldenDexNumber(originalGolden), false);
    const forms = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', 'formes.json'), 'utf8'));
    const entry = forms.find((form) => form.slug === regional.slug);
    assert.equal(entry.dex_number, 200004);
    assert.equal(entry.shiny_dex_number, 200005);
    const rebuild = spawnSync(process.execPath, [path.join(directory, 'scripts', 'build-pokemon-database.js')], {
      cwd: directory, encoding: 'utf8',
    });
    assert.equal(rebuild.status, 0, rebuild.stderr);
    const rebuiltForms = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', 'formes.json'), 'utf8'));
    assert.equal(rebuiltForms.find((form) => form.slug === regional.slug).dex_number, 200004);
    assert.equal(rebuiltForms.find((form) => form.slug === regional.slug).shiny_dex_number, 200005);
    const rebuiltGolden = JSON.parse(fs.readFileSync(path.join(directory, 'pokemon-database', 'golden-dex.json'), 'utf8'));
    assert.equal(rebuiltGolden.find((form) => form.slug === regional.slug).dex_number, 200006);
    assert.equal(rebuiltGolden.find((form) => form.slug === 'pecharunt').dex_number, 8314);
    database.updatePokemonDexFiles('pecharunt', 'golden', 200010);
    assert.equal(dex.getGoldenDexNumber(1025), 200010);
    assert.equal(dex.getGoldenSpeciesId(200010), 1025);
    assert.equal(dex.getGoldenSpeciesId(8314), null);
    const before = fs.readFileSync(catalogFile, 'utf8');
    assert.throws(() => database.updatePokemonDexFiles('not-in-catalog', 'normal', 200007), /missing from the catalog/);
    assert.equal(fs.readFileSync(catalogFile, 'utf8'), before);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('admin dex command validates numbers, collisions, and exact variants', async () => {
  const source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  const start = source.indexOf("      if (command === 'admin' && action === 'update') {");
  const end = source.indexOf("\n      if (command === 'admin' && subtype === 'remove')", start);
  assert.ok(start >= 0 && end > start);
  const form = { id: 1, species_id: 1, slug: 'bulbasaur', name: 'Bulbasaur', is_default: 1 };
  const calls = [];
  const replies = [];
  const refreshed = [];
  const context = vm.createContext({
    command: 'admin', action: 'update', args: [], PREFIX: '.',
    db: { prepare: () => ({ all: () => [form] }) },
    getPokemonDexNumbers: () => new Map([[1, { dexNumber: 1, shinyDexNumber: 1001 }]]),
    getGoldenDexNumber: () => 9001,
    isGoldenFormSupported: () => true,
    updatePokemonDexFiles: (...args) => calls.push(args),
    getPokemonSpriteEmojiOverrides: () => ['overrides'],
    refreshPokemonSpriteEmojis: (rows) => refreshed.push(rows),
    message: { reply: async (value) => replies.push(value) },
    marketDexNumbersByFormId: new Map(),
    console,
  });
  vm.runInContext(`async function run() { ${source.slice(start, end)} }`, context);
  for (const [old, variant] of [['1', 'normal'], ['1001', 'shiny'], ['9001', 'golden']]) {
    context.args = [old, 'update', '200001'];
    await context.run();
    assert.deepEqual(calls.at(-1), ['bulbasaur', variant, 200001]);
    assert.equal(context.marketDexNumbersByFormId, null);
    assert.deepEqual(refreshed.at(-1), ['overrides']);
  }
  const count = calls.length;
  for (const args of [
    ['1', 'update', '1001'], ['1', 'update', '0'], ['1', 'update', '1.5'],
    ['999999', 'update', '200001'], ['1', 'update', '9007199254740992'],
  ]) {
    context.args = args;
    await context.run();
    assert.match(replies.at(-1), /❌|Usage/);
  }
  assert.equal(calls.length, count);
  context.getPokemonDexNumbers = () => new Map([[1, { dexNumber: 1, shinyDexNumber: 1 }]]);
  context.args = ['1', 'update', '200001'];
  await context.run();
  assert.match(replies.at(-1), /ambiguous/);
  assert.equal(calls.length, count);
});
