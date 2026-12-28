const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const catalog = require('../data/pokemon-catalog.json');
const rarities = require('../data/pokemon-rarities.json');
const referenceForms = require('../pokemon-database/formes.json');
const { appendCustomPokemonForms } = require('../scripts/pokemon-custom-forms');
const { getPokemonDexNumbers, getGoldenDexNumber } = require('../pokemon-dex-numbers');
const { getPokemonShowdownSprite } = require('../pokemon-sprites');
const { loadPokemonDatabase } = require('../pokemon-database');

const seasonalForms = [
  ['deerling-summer', 6321],
  ['sawsbuck-summer', 6323],
  ['deerling-autumn', 6325],
  ['sawsbuck-autumn', 6327],
  ['deerling-winter', 6329],
  ['sawsbuck-winter', 6331],
];

test('seasonal forms resolve all requested normal and shiny Dex numbers and sprites', () => {
  const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');
  const start = source.indexOf('function resolvePokemonForm(');
  const end = source.indexOf('\nfunction getHuntTargetSprite(', start);
  assert.ok(start >= 0 && end > start);
  const ctx = vm.createContext({
    db: { prepare: () => ({ all: () => catalog }) },
    getPokemonDexNumbers,
    getGoldenDexNumber,
  });
  vm.runInContext(source.slice(start, end), ctx);

  const numbers = getPokemonDexNumbers(catalog);
  for (const [slug, dexNumber] of seasonalForms) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.ok(form, `Missing ${slug}`);
    const values = numbers.get(form.id);
    assert.equal(values.dexNumber, dexNumber);
    assert.equal(values.shinyDexNumber, dexNumber + 1);
    for (const [number, shiny] of [[dexNumber, false], [dexNumber + 1, true]]) {
      const matches = catalog.filter((entry) => {
        const dex = numbers.get(entry.id);
        return dex.dexNumber === number || dex.shinyDexNumber === number;
      });
      assert.deepEqual(matches.map((entry) => entry.slug), [slug]);
      assert.equal(ctx.resolvePokemonForm(String(number)).slug, slug);
      assert.equal(
        getPokemonShowdownSprite(slug, shiny),
        `https://play.pokemonshowdown.com/sprites/${shiny ? 'ani-shiny' : 'ani'}/${slug}.gif`,
      );
    }
    const rarity = rarities.find((entry) => entry.id === form.id);
    const reference = referenceForms.find((entry) => entry.slug === slug);
    assert.equal(rarity.dex_number, dexNumber);
    assert.equal(rarity.shiny_dex_number, dexNumber + 1);
    assert.equal(reference.dex_number, dexNumber);
    assert.equal(reference.shiny_dex_number, dexNumber + 1);
    assert.equal(reference.animated_sprite, getPokemonShowdownSprite(slug));
    assert.equal(reference.shiny_animated_sprite, getPokemonShowdownSprite(slug, true));
  }
});

test('summer, autumn and winter Deerling and Sawsbuck remain Super Rare after import and regeneration', () => {
  const definitions = require('../data/custom-pokemon-forms.json');
  const customSlugs = new Set(definitions.map((entry) => entry.slug));
  const regenerated = catalog.filter((entry) => !customSlugs.has(entry.slug));
  appendCustomPokemonForms(regenerated);
  const imported = loadPokemonDatabase();
  for (const [slug] of seasonalForms) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.equal(form.rarity, 'Super Rare', slug);
    assert.equal(rarities.find((entry) => entry.id === form.id).rarity, 'Super Rare', slug);
    assert.equal(referenceForms.find((entry) => entry.slug === slug).rarity, 'Super Rare', slug);
    assert.equal(imported.get(slug).rarity, 'Super Rare', slug);
    assert.equal(regenerated.find((entry) => entry.slug === slug).rarity, 'Super Rare', slug);
  }
});

test('new seasonal forms survive catalog regeneration without renumbering existing forms', () => {
  const additions = new Set([
    'deerling-summer', 'sawsbuck-summer', 'deerling-winter', 'sawsbuck-winter',
  ]);
  const baseline = catalog.filter((entry) => !additions.has(entry.slug));
  const oldNumbers = getPokemonDexNumbers(baseline);
  const newNumbers = getPokemonDexNumbers(catalog);
  for (const entry of baseline) {
    assert.deepEqual(newNumbers.get(entry.id), oldNumbers.get(entry.id), entry.slug);
  }

  const definitions = require('../data/custom-pokemon-forms.json');
  const customSlugs = new Set(definitions.map((entry) => entry.slug));
  const regenerated = catalog.filter((entry) => !customSlugs.has(entry.slug));
  appendCustomPokemonForms(regenerated);
  for (const slug of additions) {
    assert.deepEqual(regenerated.find((entry) => entry.slug === slug), catalog.find((entry) => entry.slug === slug));
  }
});

test('Shadow Mewtwo and Pink Rhyhorn retain their requested Dex numbers, stats and sprites', () => {
  const definitions = require('../data/custom-pokemon-forms.json');
  const customSlugs = new Set(definitions.map((entry) => entry.slug));
  const regenerated = catalog.filter((entry) => !customSlugs.has(entry.slug));
  appendCustomPokemonForms(regenerated);
  const numbers = getPokemonDexNumbers(catalog);
  const baseUrl = 'https://res.cloudinary.com/apffqia5/image/upload/v1796215397/';
  const expected = [
    ['shadow-mewtwo', 7982, 7983, 'Legendary', '7982.gif', '7983.gif'],
    ['pink-rhyhorn', 8301, undefined, 'Super Rare', '8301.gif', null],
  ];
  for (const [slug, normalDex, shinyDex, rarity, normalSprite, shinySprite] of expected) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.deepEqual(regenerated.find((entry) => entry.slug === slug), form);
    assert.equal(form.rarity, rarity);
    assert.equal(rarities.find((entry) => entry.id === form.id).rarity, rarity);
    assert.deepEqual(numbers.get(form.id), shinyDex === undefined
      ? { dexNumber: normalDex }
      : { dexNumber: normalDex, shinyDexNumber: shinyDex });
    const reference = referenceForms.find((entry) => entry.slug === slug);
    assert.equal(reference.dex_number, normalDex);
    assert.equal(reference.shiny_dex_number, shinyDex);
    assert.equal(reference.animated_sprite, baseUrl + normalSprite);
    assert.equal(getPokemonShowdownSprite(slug), baseUrl + normalSprite);
    if (shinySprite) {
      assert.equal(reference.shiny_animated_sprite, baseUrl + shinySprite);
      assert.equal(getPokemonShowdownSprite(slug, true), baseUrl + shinySprite);
    }
    for (const dexNumber of [normalDex, shinyDex].filter((value) => value !== undefined)) {
      assert.deepEqual(catalog.filter((entry) => {
        const dex = numbers.get(entry.id);
        return dex.dexNumber === dexNumber || dex.shinyDexNumber === dexNumber
          || getGoldenDexNumber(entry.species_id, entry.slug) === dexNumber;
      }).map((entry) => entry.slug), [slug]);
    }
  }
  const shadow = catalog.find((entry) => entry.slug === 'shadow-mewtwo');
  assert.deepEqual(
    [shadow.base_hp, shadow.base_atk, shadow.base_def, shadow.base_spa, shadow.base_spdef, shadow.base_spd, shadow.base_stat_total],
    [106, 132, 72, 185, 72, 130, 697]
  );
  const archaludon = catalog.find((entry) => entry.slug === 'archaludon');
  assert.equal(numbers.get(archaludon.id).shinyDexNumber, 8171);
  assert.equal(rarities.find((entry) => entry.id === archaludon.id).shiny_dex_number, 8171);
  assert.equal(require('../pokemon-database/shiny-dex.json').find((entry) => entry.slug === 'archaludon').dex_number, 8171);

  const withoutPink = catalog.filter((entry) => entry.slug !== 'pink-rhyhorn');
  const oldNumbers = getPokemonDexNumbers(withoutPink);
  for (const form of withoutPink) assert.deepEqual(numbers.get(form.id), oldNumbers.get(form.id), form.slug);

  const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');
  const start = source.indexOf('const POKEMON_SPRITE_EMOJIS =');
  const end = source.indexOf('\nfunction formatFactionFavorites(', start);
  const ctx = vm.createContext({});
  vm.runInContext(source.slice(start, end), ctx);
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Shadow Mewtwo' }), '<:7982:1577665750867382474>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Shiny Shadow Mewtwo' }), '<:7983:1577665434747150460>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Pink Rhyhorn' }), '<:8301:1577665983617835108>');
});

test('Shadow Entei and Silver Lugia retain their supplied Dex numbers and sprites without shiny variants', () => {
  const definitions = require('../data/custom-pokemon-forms.json');
  const customSlugs = new Set(definitions.map((entry) => entry.slug));
  const regenerated = catalog.filter((entry) => !customSlugs.has(entry.slug));
  appendCustomPokemonForms(regenerated);
  const numbers = getPokemonDexNumbers(catalog);
  const previous = getPokemonDexNumbers(catalog.filter((entry) => !['shadow-entei', 'silver-lugia'].includes(entry.slug)));
  for (const entry of catalog.filter((form) => previous.has(form.id))) {
    assert.deepEqual(numbers.get(entry.id), previous.get(entry.id), entry.slug);
  }
  const expected = [
    ['shadow-entei', 20134, 244, 'Entei', 10244, 'Shadow', 'Shadow_Entei.gif'],
    ['silver-lugia', 20135, 249, 'Lugia', 20249, 'Silver', 'Silver_Lugia.gif'],
  ];
  for (const [slug, id, speciesId, baseSlug, dexNumber, rarity, filename] of expected) {
    const form = catalog.find((entry) => entry.slug === slug);
    const base = catalog.find((entry) => entry.slug === baseSlug.toLowerCase());
    const sprite = `https://res.cloudinary.com/apffqia5/image/upload/v1798481179/${filename}`;
    assert.equal(form.id, id);
    assert.equal(form.species_id, speciesId);
    assert.equal(form.name, `${rarity} ${baseSlug}`);
    assert.equal(form.rarity, rarity);
    assert.equal(form.sprite, sprite);
    assert.equal(form.shiny_sprite, null);
    assert.equal(getPokemonShowdownSprite(slug), sprite);
    assert.deepEqual(regenerated.find((entry) => entry.slug === slug), form);
    assert.deepEqual(numbers.get(id), { dexNumber });
    assert.deepEqual(catalog.filter((entry) => {
      const dex = numbers.get(entry.id);
      return dex.dexNumber === dexNumber || dex.shinyDexNumber === dexNumber;
    }).map((entry) => entry.slug), [slug]);
    assert.equal(rarities.find((entry) => entry.id === id).dex_number, dexNumber);
    assert.equal(rarities.find((entry) => entry.id === id).shiny_dex_number, undefined);
    assert.equal(referenceForms.find((entry) => entry.slug === slug).sprite, sprite);
    assert.equal(referenceForms.find((entry) => entry.slug === slug).shiny_dex_number, undefined);
    for (const field of ['base_hp', 'base_atk', 'base_def', 'base_spa', 'base_spdef', 'base_spd', 'base_stat_total']) {
      assert.equal(form[field], base[field], field);
    }
    const releases = require('../dex-availability').getDexReleaseAllowlist({ forms: [form], events: [], chambers: [] });
    assert.equal(releases.formIds.has(id), true);
  }
});

test('ordinary Legendary encounters never select Shadow Mewtwo', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE pokemon_forms (
      id INTEGER, species_id INTEGER, slug TEXT, name TEXT, species_name TEXT,
      rarity TEXT, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER,
      sprite TEXT, shiny_sprite TEXT, types TEXT, is_default INTEGER, is_legendary INTEGER,
      is_mythical INTEGER, generation TEXT
    )`);
    const form = catalog.find((entry) => entry.slug === 'shadow-mewtwo');
    db.prepare(`INSERT INTO pokemon_forms VALUES (
      @id, @species_id, @slug, @name, @species_name, @rarity, @base_hp, @base_atk,
      @base_def, @base_spd, @sprite, @shiny_sprite, @types, @is_default,
      @is_legendary, @is_mythical, @generation
    )`).run(form);
    const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');
    const start = source.indexOf('function getRandomLegendaryFromGenerations(');
    const end = source.indexOf('\nfunction consumeLegendaryResearchShard(', start);
    const ctx = vm.createContext({
      db, RESEARCH_SHARD_BY_SPECIES: new Map(), SPECIAL_SPAWN_RESERVED_SPECIES: [],
      pickWeighted: (candidates) => candidates[0],
    });
    vm.runInContext(source.slice(start, end), ctx);
    assert.throws(() => ctx.getRandomLegendaryFromGenerations(['generation-i']), /No ordinary Legendary/);
  } finally {
    db.close();
  }
});
