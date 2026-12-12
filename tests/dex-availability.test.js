const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { getDexReleaseAllowlist } = require('../dex-availability');
const {
  getPokemonDexNumbers, getGoldenDexNumber, getGoldenSpeciesId, isGoldenDexNumber, isGoldenFormSupported, isMega,
} = require('../pokemon-dex-numbers');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');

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

test('only configured and owned Mega forms are released; Gmax forms remain available', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const bySlug = (slug) => catalog.find((form) => form.slug === slug);
  const events = [
    { id: 'past', startsAt: '2020-01-01T00:00:00Z' },
    { id: 'next', startsAt: '2099-01-01T00:00:00Z', pokemon: [{ name: 'Sceptile Mega' }] },
    { id: 'later', startsAt: '2999-01-01T00:00:00Z',
      pokemon: [{ name: 'Golden Blaziken Mega', golden: true }] },
  ];
  const chambers = [
    { pokemonId: 302 },
    { pokemonId: 6, megaSlug: 'charizard-mega-x', eventId: 'past' },
    { pokemonId: 282, megaSlug: 'gardevoir-mega', eventId: 'next' },
    { pokemonId: 257, megaSlug: 'blaziken-mega', eventId: 'later' },
  ];
  const releases = getDexReleaseAllowlist({
    forms: catalog, events, chambers, ownedMegaFormIds: [bySlug('metagross-mega').id],
  });
  const numbers = getPokemonDexNumbers(catalog);
  for (const slug of ['sableye-mega', 'charizard-mega-x', 'gardevoir-mega', 'sceptile-mega',
    'metagross-mega', 'charizard-gmax', 'eternatus-eternamax']) {
    const form = bySlug(slug);
    assert.ok(releases.formIds.has(form.id), slug);
    assert.ok(numbers.get(form.id)?.dexNumber, slug);
    assert.ok(numbers.get(form.id)?.shinyDexNumber, slug);
    assert.equal(releases.goldenFormIds.has(form.id), false, slug);
  }
  assert.equal(releases.formIds.has(bySlug('blaziken-mega').id), false);
  assert.equal(releases.goldenFormIds.has(bySlug('blaziken-mega').id), false);
  assert.equal(releases.formIds.has(bySlug('charizard-mega-y').id), false);
  assert.equal(releases.formIds.has(catalog.find((form) => form.slug === 'pikachu-cosplay').id), false);
  assert.equal(releases.goldenSpeciesIds.size, 0);
});

test('Mega sprite overrides are removed and cannot appear through cache or listing fallbacks', () => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, name TEXT, slug TEXT, is_default INTEGER);
      CREATE TABLE catches (pokemon_id INTEGER);
      CREATE TABLE market (pokemon_id INTEGER, amount INTEGER);
      CREATE TABLE pokemon_gifts (pokemon_id INTEGER);
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_forms VALUES
        (1, 6, 'Mega Charizard X', 'charizard-mega-x', 0),
        (2, 6, 'Mega Charizard Y', 'charizard-mega-y', 0),
        (3, 376, 'Mega Metagross', 'metagross-mega', 0);
      INSERT INTO catches VALUES (1), (3);
      INSERT INTO pokemon_admin_emojis VALUES
        ('charizard-mega-x', 'normal', '<:7004:123456789012345679>'),
        ('charizard-mega-y', 'normal', '<:7007:123456789012345678>'),
        ('metagross-mega', 'shiny', '<:7137:123456789012345676>'),
        ('pikachu', 'normal', '<:025:123456789012345677>');
    `);
    const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const start = source.indexOf('const POKEMON_SPRITE_EMOJIS =');
    const end = source.indexOf('\nfunction formatFactionFavorites(', start);
    const megaStart = source.indexOf('function getCurrentMegaForms(');
    const megaEnd = source.indexOf('\nfunction getCurrentDexReleases(', megaStart);
    assert.ok(start >= 0 && end > start && megaStart >= 0 && megaEnd > megaStart);
    const context = vm.createContext({
      db, isMega,
      getPokemonSpriteEmojiOverrides: () => db.prepare(`
        SELECT e.slug, f.name, e.variant, e.emoji FROM pokemon_admin_emojis e
        JOIN pokemon_forms f ON f.slug = e.slug
      `).all(),
    });
    vm.runInContext(`${source.slice(start, end)}\n${source.slice(megaStart, megaEnd)}`, context);
    assert.equal(db.prepare("SELECT count(*) AS n FROM pokemon_admin_emojis WHERE slug LIKE '%-mega%'").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM pokemon_admin_emojis WHERE slug = 'pikachu'").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM migration_flags WHERE name = 'remove_all_mega_sprite_emojis'").get().n, 1);
    context.removeMegaEmojiOverrides();
    context.refreshPokemonSpriteEmojis([
      { slug: 'charizard-mega-x', name: 'Mega Charizard X', variant: 'normal', emoji: '<:7004:123456789012345679>' },
      { slug: 'charizard-mega-y', name: 'Mega Charizard Y', variant: 'normal', emoji: '<:7007:123456789012345678>' },
    ]);
    assert.equal(context.getPokemonSpriteEmoji({ name: 'Mega Charizard X' }), '');
    assert.equal(context.getPokemonSpriteEmoji({ name: 'Mega Charizard Y' }), '');
    assert.equal(context.getPokemonSpriteEmoji({ name: 'Charizard Mega Y', isShiny: true }), '');
    assert.equal(context.getPokemonSpriteEmoji({ name: 'Nickname', slug: 'charizard-mega-x' }), '');
    assert.equal(context.getPokemonSpriteEmoji({ name: 'Mega Metagross', isShiny: true }), '');
    assert.notEqual(context.getPokemonSpriteEmoji({ name: 'Yanmega' }), '');
    db.exec('INSERT INTO market VALUES (2, 1)');
    assert.equal(context.getPokemonSpriteEmoji({ name: 'Mega Charizard Y' }), '');

    Object.assign(context, {
      getDexNumbersByFormId: () => new Map([[1, { dexNumber: 7004 }]]),
      getDisplayRarity: (rarity) => rarity,
      RARITY_EMOJIS: { mega: 'M', common: 'C' }, EMOJIS: {},
      MEGA_SPECIES_EMOJIS: { gengar: 'G' },
      client: { emojis: { cache: { find: () => ({ toString: () => 'cached' }) } } },
    });
    const marketStart = source.indexOf('function getMarketListingEmojis(');
    const marketEnd = source.indexOf('\nfunction getCollectionDexNumber(', marketStart);
    vm.runInContext(source.slice(marketStart, marketEnd), context);
    assert.equal(context.getMarketListingEmojis({ pokemon_id: 1, name: 'Mega Gengar', rarity: 'Mega' }), 'M ');
    const pcStart = source.indexOf('      const lineFor = (pokemon) => {');
    const pcEnd = source.indexOf('\n      const pageEmbed =', pcStart);
    vm.runInContext(`function renderPcLine(pokemon) { ${source.slice(pcStart, pcEnd)} return lineFor(pokemon); }`, context);
    context.getPokemonSpriteEmoji = () => '';
    assert.doesNotMatch(context.renderPcLine({ dex_number: 7004, name: 'Mega Gengar', rarity: 'Mega' }), / M G /);
    assert.match(context.renderPcLine({ dex_number: 94, name: 'Gengar', rarity: 'Common' }), / C G /);
  } finally {
    db.close();
  }
});

test('Pokédex lists forms once and filters Mega, Gmax, Golden, Silver and Shadow', async () => {
  const catalog = require('../data/pokemon-catalog.json');
  const selected = ['charizard', 'charizard-mega-x', 'charizard-gmax', 'marowak-alola',
    'silver-lapras', 'shadow-groudon', 'shadow-kyogre', 'shadow-lugia']
    .map((slug) => catalog.find((form) => form.slug === slug));
  const [base, mega, gmax, regional, ...specialForms] = selected;
  const releases = getDexReleaseAllowlist({
    forms: selected,
    chambers: [{ pokemonId: 6, megaSlug: 'charizard-mega-x' }],
    events: [{ pokemon: [{ name: regional.name, golden: true }] }],
  });
  const handlers = {};
  const edits = [];
  let initial;
  const user = { id: 'trainer', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const context = vm.createContext({
    command: 'pokedex', args: [], requestedDexRegion: null,
    message: {
      author: user, channel: {}, mentions: { users: { first: () => null } },
      reply: async (payload) => {
        initial = payload;
        return {
          edit: async (payload) => edits.push(payload),
          createMessageComponentCollector: () => ({ on: (event, callback) => { handlers[event] = callback; } }),
        };
      },
    },
    db: { prepare: (sql) => ({ all: () => {
      if (sql.includes('pokemon_user_seen_counts')) return [];
      if (sql.includes('SELECT DISTINCT pokemon_id')) return [{ pokemon_id: mega.id, is_shiny: 1, is_golden: 0 }];
      if (sql.includes('FROM catches')) return [{ species_id: base.species_id, is_shiny: 1, is_golden: 0 }];
      if (sql.includes('WHERE is_default = 1')) return [base].map((form) => ({ ...form, form_slug: form.slug }));
      if (sql.includes('WHERE is_default = 0')) return [mega, gmax, regional, ...specialForms].map((form) => ({ ...form, form_slug: form.slug }));
      return selected;
    } }) },
    getCurrentDexReleases: () => releases, getPokemonDexNumbers, getGoldenDexNumber, isGoldenFormSupported,
    isPokemonVariantRemoved: (id, shiny) => id === gmax.id && shiny,
    getDisplayRarity: (rarity, name, shiny) =>
      `${shiny ? 'Shiny ' : ''}${/mega/i.test(name) ? 'Mega' : /gmax/i.test(name) ? 'Gmax' : rarity}`,
    getPokedexEntryEmojis: () => '', isPokemonInPokedexRegion: () => true,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder,
    RARITY_EMOJIS: { golden: '<:golden:123456789012345671>', silver: '<:silver:123456789012345672>', shadow: '<:shadow:123456789012345673>' }, console,
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf("    if (\n      command === 'pokedex'");
  const end = source.indexOf("\n    if (command === 'balldex'", start);
  assert.ok(start >= 0 && end > start);
  await vm.runInContext(`(async () => { ${source.slice(start, end)} })()`, context);
  const description = initial.embeds[0].data.description;
  assert.match(description, /Charizard Mega X/);
  assert.match(description, /Shiny Charizard Mega X/);
  assert.match(description, /Charizard Gmax/);
  assert.doesNotMatch(description, /Shiny Charizard Gmax/);
  assert.match(description, /Silver Lapras/);
  assert.match(description, /Shadow Groudon/);
  assert.match(initial.embeds[0].data.footer.text, /Total: 9 • Unique: 2\/9/);
  const buttons = initial.components.flatMap((row) => row.toJSON().components);
  for (const [rarity, id] of [['golden', '123456789012345671'], ['silver', '123456789012345672'], ['shadow', '123456789012345673']]) {
    assert.equal(buttons.find((button) => button.custom_id === `pokedex:rarity:${rarity}`).emoji.id, id);
  }
  const click = async (rarity) => handlers.collect({
    user, customId: `pokedex:rarity:${rarity}`, deferUpdate: async () => {},
  });
  await click('mega');
  assert.match(edits.at(-1).embeds[0].data.description, /Shiny Charizard Mega X/);
  await click('gmax');
  assert.match(edits.at(-1).embeds[0].data.description, /Charizard Gmax/);
  await click('golden');
  assert.equal((edits.at(-1).embeds[0].data.description.match(/Golden /g) || []).length, 1);
  await click('silver');
  assert.match(edits.at(-1).embeds[0].data.description, /Silver Lapras/);
  assert.doesNotMatch(edits.at(-1).embeds[0].data.description, /Shadow Groudon|Shiny Silver/);
  await click('shadow');
  for (const name of ['Shadow Groudon', 'Shadow Kyogre', 'Shadow Lugia']) {
    assert.ok(edits.at(-1).embeds[0].data.description.includes(name), name);
  }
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

test('upcoming event Golden and Silver/Shadow rewards are visible without releasing other forms', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const bySlug = (slug) => catalog.find((form) => form.slug === slug);
  const releases = getDexReleaseAllowlist({
    forms: catalog,
    events: [{
      startsAt: '2999-01-01T00:00:00.000Z',
      pokemon: [
        { name: 'Golden Pikachu', matchNames: ['Pikachu'], golden: true },
        { name: 'Pikachu Cosplay' },
      ],
      rewards: {
        silver: { pokemonSlug: 'silver-lapras', rarity: 'Silver' },
        shadow: { pokemonSlug: 'shadow-groudon', rarity: 'Shadow' },
      },
    }],
  });
  assert.ok(releases.goldenSpeciesIds.has(25));
  for (const slug of ['silver-lapras', 'shadow-groudon', 'shadow-kyogre', 'shadow-lugia']) {
    assert.ok(releases.formIds.has(bySlug(slug).id), slug);
  }
  assert.equal(releases.formIds.has(bySlug('pikachu-cosplay').id), false);
});

test('dex promos include configured promotions independently of their schedule', () => {
  const { getDexPromos } = require('../promo');
  assert.deepEqual(getDexPromos().map((promo) => promo.name), ['Golden Groudon', 'Golden Delibird']);
});

test('dex search resolves upcoming Goldens and special forms by name and number', async () => {
  const catalog = require('../data/pokemon-catalog.json');
  const numbers = getPokemonDexNumbers(catalog);
  const releases = getDexReleaseAllowlist({
    forms: catalog,
    promos: require('../promo').getDexPromos(),
    releasedGoldenNames: ['Happiny'],
  });
  const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = indexSource.indexOf("    if (command === 'dex' || command === 'd') {");
  const end = indexSource.indexOf('      const formById =', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    command: 'dex', args: [], PREFIX: '.',
    message: { reply: async (text) => text },
    getDexIndexOffset: () => 1000, getCurrentDexReleases: () => releases,
    getPokemonDexNumbers, getGoldenDexNumber, getGoldenSpeciesId, isGoldenDexNumber, isGoldenFormSupported,
    isPokemonVariantRemoved: () => false, loadPokemonDatabase: () => new Map(),
    findPokemonForms: (name) => catalog.filter((form) => form.name.toLowerCase() === name.toLowerCase()),
    db: { prepare: (sql) => ({
      all: () => catalog,
      get: (speciesId) => sql.includes('MAX(species_id)')
        ? { maximum: 1025 }
        : catalog.find((form) => form.species_id === speciesId && form.is_default),
    }) },
  });
  vm.runInContext(`async function search() { ${indexSource.slice(start, end)}
    return { selectedPokemon, shinyEntry, goldenEntry, relatedForms }; } }`, context);
  for (const [slug, args] of [
    ['groudon', ['golden', 'groudon']],
    ['delibird', [String(getGoldenDexNumber(225))]],
    ['happiny', ['golden', 'happiny']],
    ['silver-lapras', [String(numbers.get(catalog.find((form) => form.slug === 'silver-lapras').id).dexNumber)]],
    ['shadow-groudon', ['shadow', 'groudon']],
  ]) {
    context.args = args;
    const result = await context.search();
    assert.equal(result.selectedPokemon.slug, slug);
    if (['groudon', 'delibird', 'happiny'].includes(slug)) assert.equal(result.goldenEntry, true);
  }
  context.args = ['shiny', 'silver', 'lapras'];
  assert.match(await context.search(), /No Pokémon or form found/);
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
    CHAMBER_CONFIG: {},
    getCurrentMegaForms: () => [],
    ALL_EVENTS: [{ ...require('../events/december-2026'), startsAt: '2999-01-01T00:00:00Z' }],
    FACTION_TEAMS: {},
    getDexPromos: () => require('../promo').getDexPromos(),
    getPastPromos: () => [],
    EGG_RARE_HATCHES: vm.runInNewContext(
      `${indexSource.slice(indexSource.indexOf('const EGG_RARE_HATCHES ='), indexSource.indexOf('// Regular egg rewards are reserved'))}\nEGG_RARE_HATCHES`
    ),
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
    304, 305, 306, 333, 334, 95, 208, 383, 225, 440, 113, 242, 360, 202,
  ]) {
    assert.ok(releases.goldenSpeciesIds.has(speciesId), `Golden species ${speciesId}`);
  }
  for (const slug of ['silver-lapras', 'shadow-groudon']) {
    assert.ok(releases.formIds.has(catalog.find((form) => form.slug === slug).id), slug);
  }
});
