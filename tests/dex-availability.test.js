const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { getDexReleaseAllowlist, isPaldeaDexVariantReleased } = require('../dex-availability');
const { getPokedexRegion, isPokemonInPokedexRegion } = require('../pokemon-regions');
const {
  getPokemonDexNumbers, getGoldenDexNumber, getGoldenSpeciesId, isGoldenDexNumber, isGoldenFormSupported, isMega,
} = require('../pokemon-dex-numbers');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, PermissionsBitField } = require('discord.js');

const forms = [
  { id: 1, species_id: 25, name: 'Pikachu', slug: 'pikachu', is_default: 1 },
  { id: 2, species_id: 25, name: 'Pikachu Cosplay', slug: 'pikachu-cosplay', is_default: 0 },
  { id: 3, species_id: 26, name: 'Raichu', slug: 'raichu', is_default: 1 },
];

test('Gem forms are released into the permanent Pokédex', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const slugs = ['topaz-ursaring', 'turquoise-corvisquire', 'turquoise-corviknight'];
  const gemForms = slugs.map((slug) => catalog.find((form) => form.slug === slug));
  const releases = getDexReleaseAllowlist({ forms: gemForms, events: [], chambers: [] });
  const numbers = getPokemonDexNumbers(catalog);

  assert.ok(gemForms.every((form) => releases.formIds.has(form.id)));
  assert.ok(gemForms.every((form) => isPaldeaDexVariantReleased(form, false, releases)));
  assert.deepEqual(
    gemForms.map((form) => numbers.get(form.id).dexNumber),
    [10217, 10822, 10823]
  );
});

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

test('Mega sprites use the matching normal and shiny emojis from the requested server', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const dexNumbers = getPokemonDexNumbers(catalog);
  const serverId = '1581425168943681600';
  const observed = new Set([7004, 7005, 7016, 7017, 7022, 7023, 7031, 7032, 7034, 7035,
    7040, 7041, 7055, 7056, 7070, 7071, 7076, 7077, 7079, 7080, 7091, 7092,
    7109, 7110, 7115, 7116, 7121, 7122, 7124, 7125, 7142, 7143]);
  const emojis = [...observed].map((number) => ({
    name: String(number), id: String(1581425169000000000n + BigInt(number)), guild: { id: serverId },
    toString: () => `<:${number}:${1581425169000000000n + BigInt(number)}>`,
  }));
  const cachedEmojis = new Map(emojis.map((emoji) => [emoji.id, emoji]));
  const context = vm.createContext({
    isMega, PermissionsBitField, getCurrentMegaForms: () => catalog.filter(isMega), getDexNumbersByFormId: () => dexNumbers,
    client: { guilds: { cache: new Map([[serverId, { emojis: { cache: emojis } }]]) },
      emojis: { cache: cachedEmojis }, user: {} },
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = source.indexOf('const POKEMON_SPRITE_EMOJIS =');
  const end = source.indexOf('\nfunction formatFactionFavorites(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end), context);
  const covered = new Set();
  for (const form of catalog.filter(isMega)) {
    const numbers = dexNumbers.get(form.id);
    for (const [isShiny, number] of [[false, numbers.dexNumber], [true, numbers.shinyDexNumber]]) {
      if (!observed.has(number)) continue;
      covered.add(number);
      assert.equal(context.getPokemonSpriteEmoji({ name: form.name, isShiny }),
        `<:${number}:${1581425169000000000n + BigInt(number)}>`, form.name);
    }
  }
  assert.deepEqual(covered, observed);
  assert.match(context.getPokemonSpriteEmoji({ name: 'Charizard X Mega' }), /^<:7004:/);
  assert.match(context.getPokemonSpriteEmoji({ name: 'Nickname', slug: 'charizard-mega-x', is_shiny: 1 }), /^<:7005:/);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Mega Charizard Y' }), '');
  assert.notEqual(context.getPokemonSpriteEmoji({ name: 'Yanmega' }), '');
  const noExternal = { guildId: 'other', permissionsFor: () => ({ has: () => false }) };
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Mega Charizard X' }, noExternal), '');
  assert.match(context.getPokemonSpriteEmoji({ name: 'Mega Charizard X' }, { guildId: serverId }), /^<:7004:/);
  const bossStart = source.indexOf('function getWorldBossPokemonButtonEmoji(');
  const bossEnd = source.indexOf('\nfunction createWorldBossPlayerMoveRows(', bossStart);
  Object.assign(context, { ActionRowBuilder, ButtonBuilder, ButtonStyle, isWorldBossTeamFainted: () => false });
  vm.runInContext(source.slice(bossStart, bossEnd), context);
  const allowed = { guildId: 'other', permissionsFor: () => ({ has: () => true }) };
  const team = [
    { id: 1, team_slot: 1, name: 'Mega Charizard X', form_slug: 'charizard-mega-x' },
    { id: 2, team_slot: 2, name: 'Mega Gengar', form_slug: 'gengar-mega', is_shiny: 1 },
    { id: 3, team_slot: 3, name: 'Mega Charizard Y', form_slug: 'charizard-mega-y' },
  ];
  const buttonNames = (rows) => Array.from(rows).flatMap((row) => row.toJSON().components.map((button) => button.emoji.name));
  assert.deepEqual(buttonNames(context.createWorldBossSelectRows(1, team, allowed)), ['7004', '7041', '❔']);
  assert.deepEqual(buttonNames(context.createWorldBossPlayerSelectRows(1, team, new Set(), new Map(), allowed)),
    ['7004', '7041', '❔']);
  assert.deepEqual(buttonNames(context.createWorldBossSwitchRows(1, team, 1, new Set(), allowed)), ['7041', '❔']);
  assert.equal(context.getWorldBossPokemonButtonEmoji(team[0], noExternal), '❔');

  const custom = { id: '1580000000000000001', name: 'custommega', guild: { id: 'other' },
    toString: () => '<:custommega:1580000000000000001>' };
  cachedEmojis.set(custom.id, custom);
  context.refreshPokemonSpriteEmojis([
    { slug: 'charizard-mega-x', name: 'Mega Charizard X', variant: 'normal', emoji: custom.toString() },
    { slug: 'gengar-mega', name: 'Mega Gengar', variant: 'shiny', emoji: '<:stale:1580000000000000002>' },
  ]);
  assert.equal(context.getWorldBossPokemonButtonEmoji(team[0], allowed), custom.toString());
  assert.match(context.getWorldBossPokemonButtonEmoji(team[1], allowed), /^<:7041:/);
  context.refreshPokemonSpriteEmojis([]);
  Object.assign(context, {
    getDisplayRarity: (rarity) => rarity, RARITY_EMOJIS: { mega: 'M' }, EMOJIS: {},
  });
  const marketStart = source.indexOf('function getMarketListingEmojis(');
  const marketEnd = source.indexOf('\nfunction getCollectionDexNumber(', marketStart);
  vm.runInContext(source.slice(marketStart, marketEnd), context);
  assert.match(context.getMarketListingEmojis({ name: 'Mega Charizard X', rarity: 'Mega' }), /^M <:7004:/);
  const pcStart = source.indexOf('      const lineFor = (pokemon) => {');
  const pcEnd = source.indexOf('\n      const pageEmbed =', pcStart);
  vm.runInContext(`function renderPcLine(pokemon) { ${source.slice(pcStart, pcEnd)} return lineFor(pokemon); }`, context);
  assert.match(context.renderPcLine({ dex_number: 7004, name: 'Mega Charizard X', rarity: 'Mega' }), /M <:7004:/);

  const dbSource = fs.readFileSync(path.join(__dirname, '..', 'db.js'), 'utf8');
  const configStart = dbSource.indexOf('const CHAMBER_CONFIG =');
  const configEnd = dbSource.indexOf('\n// Every Mega Stone', configStart);
  vm.runInContext(`${dbSource.slice(configStart, configEnd)}\nthis.CHAMBER_CONFIG = CHAMBER_CONFIG;`, context);
  const chamberKeys = ['gardevoir', 'garchomp', 'blaziken', 'manectric'];
  Object.assign(context, {
    command: 'mc', args: [], userId: 'trainer', PREFIX: '.', EmbedBuilder,
    isChamberOpen: (chamber) => chamberKeys.includes(chamber.key),
    getUserChambers: () => Object.fromEntries(chamberKeys.map((key) => [key, { sacrifices: 3, clears: 1 }])),
    getChamberRequirement: () => 10,
    formatMegaChamberSacrifices: (count, required) => `${count}/${required}`,
    stoneLabel: (stone) => stone,
    message: { channel: allowed, reply: (payload) => payload },
  });
  const chamberStart = source.indexOf("    if (command === 'mc' || command === 'megachamber') {");
  const chamberEnd = source.indexOf("\n    if (command === 'mega') {", chamberStart);
  vm.runInContext(`function renderChambers() { ${source.slice(chamberStart, chamberEnd)} }`, context);
  const description = context.renderChambers().embeds[0].toJSON().description;
  for (const number of [7022, 7034, 7016, 7091]) {
    assert.ok(description.includes(`<:${number}:${1581425169000000000n + BigInt(number)}>`));
  }
  assert.doesNotMatch(description, /15809842\d+/);
  context.message.channel = noExternal;
  const inaccessible = context.renderChambers().embeds[0].toJSON().description;
  assert.doesNotMatch(inaccessible, /<:\d+:\d+>/);
  assert.match(inaccessible, /\*\*13\. Mega Gardevoir Chamber\*\*/);
  assert.match(inaccessible, /Bank: 3\/10 • Clears: \*\*1\*\*/);
  assert.equal(context.getChamberIcon({ name: 'Mega Charizard Y', icon: custom.toString() }, allowed), custom.toString());
  assert.equal(context.getChamberIcon({ name: 'Mega Charizard Y', icon: '💎' }, noExternal), '💎');
});

test('Pokédex restores released Mega and Gmax variants and keeps other forms event-limited', async () => {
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
    getCurrentDexReleases: () => releases, isPaldeaDexVariantReleased, getPokemonDexNumbers, getGoldenDexNumber, isGoldenFormSupported,
    isPokemonVariantRemoved: () => false,
    getDisplayRarity: (rarity, name, shiny) =>
      `${shiny ? 'Shiny ' : ''}${/mega/i.test(name) ? 'Mega' : /gmax/i.test(name) ? 'Gmax' : rarity}`,
    getPokedexEntryEmojis: () => '', isPokemonInPokedexRegion: () => true,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder,
    RARITY_EMOJIS: { golden: '<:golden:123456789012345671>', silver: '<:silver:123456789012345672>', shadow: '<:shadow:123456789012345673>' }, console,
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf("    const dexPageIndex =");
  const end = source.indexOf("\n    if (command === 'balldex'", start);
  assert.ok(start >= 0 && end > start);
  await vm.runInContext(`(async () => { ${source.slice(start, end)} })()`, context);
  const description = initial.embeds[0].data.description;
  assert.match(description, /\*\*Charizard Mega X\*\*/);
  assert.match(description, /Shiny Charizard Mega X/);
  assert.match(description, /Charizard Gmax/);
  assert.match(description, /Shiny Charizard Gmax/);
  assert.doesNotMatch(description, /Marowak Alola/);
  assert.match(description, /Silver Lapras/);
  assert.match(description, /Shadow Groudon/);
  assert.match(initial.embeds[0].data.footer.text, /Total: 10 • Unique: 2\/10/);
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
  context.isPokemonVariantRemoved = (id, shiny) => id === gmax.id && shiny;
  await vm.runInContext(`(async () => { ${source.slice(start, end)} })()`, context);
  assert.doesNotMatch(initial.embeds[0].data.description, /Shiny Charizard Gmax/);
});

test('Pokédex Undexed filters caught variants, combines with rarity and resets pagination', async () => {
  const bases = Array.from({ length: 19 }, (_, index) => ({
    id: index + 1, species_id: index + 1, name: `Testmon ${index + 1}`, slug: `testmon-${index + 1}`,
    rarity: 'Common', is_default: 1,
  }));
  const alternates = [101, 102, 103].map((id) => ({
    id, species_id: 1, name: `Testmon 1 ${id === 101 ? 'Mega' : id === 102 ? 'Gmax' : 'Gmax Extra'}`,
    slug: `testmon-1-${id === 101 ? 'mega' : id === 102 ? 'gmax' : 'gmax-extra'}`,
    rarity: id === 101 ? 'Mega' : 'Gmax', is_default: 0,
  }));
  const forms = [...bases, ...alternates];
  const caught = [
    { pokemon_id: 1, species_id: 1, is_shiny: 0, is_golden: 0 },
    { pokemon_id: 3, species_id: 3, is_shiny: 0, is_golden: 0 },
    { pokemon_id: 3, species_id: 3, is_shiny: 1, is_golden: 0 },
    { pokemon_id: 3, species_id: 3, is_shiny: 0, is_golden: 1 },
    { pokemon_id: 102, species_id: 1, is_shiny: 0, is_golden: 0 },
    { pokemon_id: 103, species_id: 1, is_shiny: 0, is_golden: 0 },
  ];
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf("    const dexPageIndex =");
  const end = source.indexOf("\n    if (command === 'balldex'", start);
  assert.ok(start >= 0 && end > start);
  const user = { id: 'trainer', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const target = { id: 'target', username: 'Target', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const createHarness = (command, args, mentioned = null, userCaught = caught) => {
    const handlers = {};
    const edits = [];
    let initial;
    const context = vm.createContext({
      command, args, PREFIX: '.', getPokedexRegion, isPokemonInPokedexRegion,
      message: {
        author: user, channel: {}, mentions: { users: { first: () => mentioned } },
        reply: async (payload) => {
          initial = payload;
          return {
            edit: async (payload) => edits.push(payload),
            createMessageComponentCollector: () => ({ on: (event, callback) => { handlers[event] = callback; } }),
          };
        },
      },
      db: { prepare: (sql) => ({ all: (userId) => {
        if (sql.includes('pokemon_user_seen_counts')) return userId === 'trainer'
          ? [{ pokemon_id: 2, is_shiny: 0, is_golden: 0 }, { pokemon_id: 101, is_shiny: 1, is_golden: 0 }]
          : [];
        if (sql.includes('FROM catches')) return userId === 'trainer' ? userCaught : [];
        if (sql.includes('WHERE is_default = 1')) return bases.map((form) => ({ ...form, form_slug: form.slug }));
        if (sql.includes('WHERE is_default = 0')) return alternates.map((form) => ({ ...form, form_slug: form.slug }));
        return forms;
      } }) },
      getCurrentDexReleases: () => ({
        goldenSpeciesIds: new Set([1, 3]), goldenFormIds: new Set(),
        battleFormIds: new Set([101, 102, 103]), normalEventFormIds: new Set(), shinyEventFormIds: new Set(),
      }),
      isPaldeaDexVariantReleased: () => true, isPokemonVariantRemoved: () => false,
      getPokemonDexNumbers: () => new Map(forms.map((form) => [form.id, { dexNumber: form.id, shinyDexNumber: form.id + 1000 }])),
      getGoldenDexNumber, isGoldenFormSupported,
      getDisplayRarity: (rarity, _name, shiny) => shiny ? 'Shiny' : rarity,
      getPokedexEntryEmojis: () => '',
      ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, RARITY_EMOJIS: {}, console,
    });
    return {
      render: () => vm.runInContext(`(async () => { ${source.slice(start, end)} })()`, context),
      initial: () => initial,
      edits,
      click: async (customId) => {
        await handlers.collect({ user, customId, deferUpdate: async () => {} });
        return edits.at(-1);
      },
    };
  };
  const footer = (payload) => payload.embeds[0].data.footer.text;
  const description = (payload) => payload.embeds[0].data.description;
  const undexedButton = (payload) => payload.components.flatMap((row) => row.toJSON().components)
    .find((button) => button.custom_id === 'pokedex:undexed');

  const browser = createHarness('pokedex', []);
  await browser.render();
  assert.match(footer(browser.initial()), /Total: 46 • Unique: 6\/46/);
  assert.match(footer(browser.initial()), /Page: 1\/3/);
  assert.match(description(browser.initial()), /<:caught:1581300188536905848>  \*\*Testmon 1\*\*/);
  assert.equal(undexedButton(browser.initial()).style, ButtonStyle.Secondary);
  assert.equal(undexedButton(browser.initial()).label, 'Undexed');
  assert.match(footer(await browser.click('pokedex:next')), /Page: 2\/3/);

  const filtered = await browser.click('pokedex:undexed');
  assert.equal(undexedButton(filtered).style, ButtonStyle.Success);
  assert.match(footer(filtered), /Total: 46 • Unique: 6\/46/);
  assert.match(footer(filtered), /Page: 1\/2 • Undexed only/);
  assert.doesNotMatch(description(filtered), /<:caught:| \*\*Testmon 1\*\*| \*\*Testmon 3\*\*| \*\*Golden Testmon 3\*\*/);
  assert.match(description(filtered), /<:uncaught:1581300252214829056>  \*\*Testmon 2\*\*/);
  assert.match(description(filtered), /<:empty:1581300194723631164>  \*\*Testmon 4\*\*/);
  assert.match(description(filtered), /<:empty:1581300194723631164>  \*\*Testmon 1 Mega\*\*/);
  assert.doesNotMatch(description(filtered), /Testmon 1 Gmax/);
  assert.match(footer(await browser.click('pokedex:next')), /Page: 2\/2/);
  assert.match(description(browser.edits.at(-1)), /<:uncaught:1581300252214829056>  \*\*Shiny Testmon 1 Mega\*\*/);
  assert.match(description(browser.edits.at(-1)), /\*\*Shiny Testmon 1 Gmax\*\*/);
  assert.match(description(browser.edits.at(-1)), /\*\*Golden Testmon 1\*\*/);

  const mega = await browser.click('pokedex:rarity:mega');
  assert.match(footer(mega), /Page: 1\/1 • Showing: Mega • Undexed only/);
  assert.match(description(mega), /Testmon 1 Mega/);
  const shiny = await browser.click('pokedex:rarity:shiny');
  assert.match(footer(shiny), /Page: 1\/2 • Showing: Shiny • Undexed only/);
  assert.match(description(shiny), /Shiny Testmon 1/);
  assert.doesNotMatch(description(shiny), /Shiny Testmon 3/);
  const sorted = await browser.click('pokedex:sort');
  assert.match(footer(sorted), /Page: 1\/2 • Showing: Shiny • Undexed only/);
  assert.match(description(sorted), /Shiny Testmon 1 Gmax/);
  const all = await browser.click('pokedex:rarity:all');
  assert.match(footer(all), /Page: 1\/2 • Undexed only/);
  assert.equal(undexedButton(all).style, ButtonStyle.Success);
  const unfiltered = await browser.click('pokedex:undexed');
  assert.equal(undexedButton(unfiltered).style, ButtonStyle.Secondary);
  assert.match(footer(unfiltered), /Page: 1\/3$/);
  assert.match(description(unfiltered), /<:caught:1581300188536905848>  \*\*Golden Testmon 3\*\*/);
  assert.match(description(await browser.click('pokedex:next')), /<:caught:1581300188536905848>  \*\*Shiny Testmon 3\*\*/);

  const region = createHarness('dex', ['kanto', 'undexed']);
  await region.render();
  assert.match(footer(region.initial()), /Region: Kanto • Total: 46 • Unique: 6\/46/);
  assert.match(footer(region.initial()), /Page: 1\/2 • Undexed only/);
  const alias = createHarness('dex', ['uncaught', 'kanto', '2']);
  await alias.render();
  assert.match(footer(alias.initial()), /Page: 2\/2 • Undexed only/);
  for (const command of ['dex', 'd', 'pokedex', 'pdex']) {
    const page = createHarness(command, ['page', '2']);
    await page.render();
    assert.match(footer(page.initial()), /Page: 2\/3$/);
    assert.equal(description(page.initial()).split('\n').length, 20);
    assert.match(footer(await page.click('pokedex:next')), /Page: 3\/3$/);
    assert.match(footer(await page.click('pokedex:prev')), /Page: 2\/3$/);
  }
  const regionalPage = createHarness('dex', ['kanto', 'page', '2']);
  await regionalPage.render();
  assert.match(footer(regionalPage.initial()), /Region: Kanto • Total: 46 • Unique: 6\/46/);
  assert.match(footer(regionalPage.initial()), /Page: 2\/3$/);
  const filteredPage = createHarness('d', ['page', '2', 'uncaught', 'kanto']);
  await filteredPage.render();
  assert.match(footer(filteredPage.initial()), /Region: Kanto • Total: 46 • Unique: 6\/46/);
  assert.match(footer(filteredPage.initial()), /Page: 2\/2 • Undexed only/);
  const lastPage = createHarness('dex', ['PAGE', '999']);
  await lastPage.render();
  assert.match(footer(lastPage.initial()), /Page: 3\/3$/);
  assert.equal(lastPage.initial().components[0].toJSON().components.find((button) => button.custom_id === 'pokedex:next').disabled, true);
  const firstPage = createHarness('dex', ['page', '1']);
  await firstPage.render();
  assert.match(footer(firstPage.initial()), /Page: 1\/3$/);
  for (const args of [['page'], ['page', '0'], ['page', '-1'], ['page', 'nope'], ['page', '2.5']]) {
    const invalid = createHarness('dex', args);
    await invalid.render();
    assert.equal(invalid.initial(), 'Usage: `.dex page <number>`. Enter a positive page number.');
  }
  const detail = createHarness('dex', ['2']);
  await detail.render();
  assert.equal(detail.initial(), undefined);
  const targetBrowser = createHarness('pokedex', ['undexed'], target);
  await targetBrowser.render();
  assert.match(footer(targetBrowser.initial()), /Unique: 0\/46/);
  assert.match(description(targetBrowser.initial()), /\*\*Testmon 1\*\*/);
  assert.doesNotMatch(description(targetBrowser.initial()), /<:caught:|<:uncaught:/);
  const targetPage = createHarness('dex', ['page', '2', '<@target>'], target);
  await targetPage.render();
  assert.match(footer(targetPage.initial()), /Page: 2\/3$/);
  assert.match(targetPage.initial().embeds[0].data.author.name, /Target's Pokédex/);
  assert.doesNotMatch(description(targetPage.initial()), /<:caught:|<:uncaught:/);

  const empty = createHarness('pdex', ['undexed']);
  await empty.render();
  const golden = await empty.click('pokedex:rarity:golden');
  assert.match(footer(golden), /Page: 1\/1 • Showing: Golden • Undexed only/);
  assert.match(description(golden), /Golden Testmon 1/);
  assert.doesNotMatch(description(golden), /Golden Testmon 3/);
  const emptyGolden = createHarness('pdex', ['undexed'], null, [
    ...caught, { pokemon_id: 1, species_id: 1, is_shiny: 0, is_golden: 1 },
  ]);
  await emptyGolden.render();
  assert.equal(undexedButton(emptyGolden.initial()).style, ButtonStyle.Success);
  assert.match(footer(emptyGolden.initial()), /Page: 1\/2 • Undexed only/);
  const noGolden = await emptyGolden.click('pokedex:rarity:golden');
  assert.match(footer(noGolden), /Page: 1\/1 • Showing: Golden • Undexed only/);
  assert.equal(description(noGolden), 'No undexed entries.');
  assert.equal(noGolden.components[0].toJSON().components.find((button) => button.custom_id === 'pokedex:next').disabled, true);
});

test('all next event checklist entries resolve to available dex forms', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const event = require('../events/december-2026');
  const numbers = getPokemonDexNumbers(catalog);
  const releases = getDexReleaseAllowlist({
    forms: catalog, events: require('../events').EVENTS, now: Date.parse('2026-12-12T00:00:00Z'),
  });
  const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const entry of event.pokemon) {
    const names = new Set(entry.matchNames.map(normalize));
    const form = catalog.find((candidate) => names.has(normalize(candidate.name)) || names.has(normalize(candidate.slug)));
    assert.ok(form, entry.name);
    assert.ok(form.is_default || releases.checklistFormIds.has(form.id), entry.name);
    assert.ok(form.is_default || releases.formIds.has(form.id), entry.name);
    assert.ok(numbers.get(form.id)?.dexNumber, entry.name);
    if (entry.shiny) assert.ok(numbers.get(form.id)?.shinyDexNumber, entry.name);
  }
});

test('upcoming checklist forms appear only in their specified variant filters', async () => {
  const catalog = require('../data/pokemon-catalog.json');
  const bySlug = (slug) => catalog.find((form) => form.slug === slug);
  const base = bySlug('scream-tail');
  const alternates = ['floette-eternal', 'kyogre-primal', 'articuno-galar', 'necrozma-ultra',
    'arceus-water', 'greninja-ash'].map(bySlug);
  const selected = [base, ...alternates];
  const releases = getDexReleaseAllowlist({
    forms: selected, events: require('../events').EVENTS, now: Date.parse('2026-12-12T00:00:00Z'),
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
          edit: async (value) => edits.push(value),
          createMessageComponentCollector: () => ({ on: (event, callback) => { handlers[event] = callback; } }),
        };
      },
    },
    db: { prepare: (sql) => ({ all: () => {
      if (sql.includes('pokemon_user_seen_counts') || sql.includes('FROM catches')) return [];
      if (sql.includes('WHERE is_default = 1')) return [{ ...base, form_slug: base.slug }];
      if (sql.includes('WHERE is_default = 0')) return alternates.map((form) => ({ ...form, form_slug: form.slug }));
      return selected;
    } }) },
    getCurrentDexReleases: () => releases, isPaldeaDexVariantReleased, getPokemonDexNumbers, getGoldenDexNumber, isGoldenFormSupported,
    isPokemonVariantRemoved: () => false,
    getDisplayRarity: (rarity, _name, shiny) => shiny ? 'Shiny' : rarity,
    getPokedexEntryEmojis: () => '', isPokemonInPokedexRegion: () => true,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, RARITY_EMOJIS: {}, console,
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf("    const dexPageIndex =");
  const end = source.indexOf("\n    if (command === 'balldex'", start);
  assert.ok(start >= 0 && end > start);
  await vm.runInContext(`(async () => { ${source.slice(start, end)} })()`, context);
  for (const form of selected) assert.ok(initial.embeds[0].data.description.includes(form.name), form.slug);
  const click = async (rarity) => {
    await handlers.collect({ user, customId: `pokedex:rarity:${rarity}`, deferUpdate: async () => {} });
    return edits.at(-1).embeds[0].data.description;
  };
  const rare = await click('rare');
  assert.match(rare, /Floette Eternal/);
  assert.doesNotMatch(rare, /Shiny Floette Eternal|Kyogre Primal/);
  const legendary = await click('legendary');
  for (const slug of ['kyogre-primal', 'articuno-galar', 'necrozma-ultra', 'arceus-water']) {
    assert.ok(legendary.includes(bySlug(slug).name), slug);
  }
  assert.doesNotMatch(legendary, /Shiny /);
  assert.match(await click('super rare'), /Greninja Ash/);
  const shiny = await click('shiny');
  assert.match(shiny, /Shiny Greninja Ash/);
  assert.doesNotMatch(shiny, /Shiny Floette Eternal/);
});

test('past, current and all future event entries and rewards release only their exact form variants', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const bySlug = (slug) => catalog.find((form) => form.slug === slug);
  const events = [
    { startsAt: '2020-01-01T00:00:00Z', pokemon: [{ name: 'Deerling Winter', shiny: true }] },
    { startsAt: '2026-01-01T00:00:00Z', pokemon: [{ name: 'Floette Eternal', shiny: false }] },
    { startsAt: '2027-01-01T00:00:00Z', rewards: { full: { pokemonSlug: 'charizard-mega-x', shiny: true } } },
    { startsAt: '2028-01-01T00:00:00Z', pokemon: [{ name: 'Charizard Gmax', shiny: false },
      { name: 'Golden Pikachu Cosplay', golden: true }] },
  ];
  const releases = getDexReleaseAllowlist({ forms: catalog, events, now: Date.parse('2026-12-13T00:00:00Z') });
  assert.ok(releases.shinyEventFormIds.has(bySlug('deerling-winter').id));
  assert.equal(releases.normalEventFormIds.has(bySlug('deerling-winter').id), false);
  assert.ok(releases.normalEventFormIds.has(bySlug('floette-eternal').id));
  assert.equal(releases.shinyEventFormIds.has(bySlug('floette-eternal').id), false);
  assert.ok(releases.shinyEventFormIds.has(bySlug('charizard-mega-x').id));
  assert.equal(releases.normalEventFormIds.has(bySlug('charizard-mega-x').id), false);
  assert.ok(releases.normalEventFormIds.has(bySlug('charizard-gmax').id));
  assert.equal(releases.normalEventFormIds.has(bySlug('pikachu-cosplay').id), false);
  assert.equal(releases.shinyEventFormIds.has(bySlug('pikachu-cosplay').id), false);
});

test('Paldea Dex listings honor exact Shiny checklist entries, including evolved species', async () => {
  const catalog = require('../data/pokemon-catalog.json');
  const bySlug = (slug) => catalog.find((form) => form.slug === slug);
  const selected = ['wooper', 'wooper-paldea', 'sprigatito', 'meowscarada', 'tarountula', 'spidops',
    'koraidon', 'miraidon', 'walking-wake', 'girafarig', 'farigiraf', 'bisharp', 'kingambit']
    .map(bySlug);
  const numbers = getPokemonDexNumbers(catalog);
  const events = [
    { startsAt: '2020-01-01T00:00:00Z', pokemon: [
      { name: 'Meowscarada', shiny: false },
      { name: 'Shiny Tarountula', matchNames: ['Tarountula'], shiny: true },
    ] },
    { startsAt: '2026-01-01T00:00:00Z', pokemon: [{ name: 'Shiny Koraidon', matchNames: ['Koraidon'], shiny: true }] },
    { startsAt: '2027-01-01T00:00:00Z', pokemon: [{ name: 'Shiny Paldean Wooper', matchNames: ['Paldean Wooper'], shiny: true }] },
    { startsAt: '2028-01-01T00:00:00Z',
      pokemon: [{ name: 'Shiny Sprigatito', matchNames: ['Sprigatito'], shiny: true }],
      rewards: { full: { pokemonSlug: 'miraidon', shiny: false } } },
  ];
  const releases = getDexReleaseAllowlist({
    forms: selected, events, now: Date.parse('2026-12-13T00:00:00Z'),
    promos: [{ speciesId: 1008, name: 'Golden Miraidon' }],
  });
  const user = { id: 'trainer', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  let initial;
  const context = vm.createContext({
    command: 'pokedex', args: [], requestedDexRegion: null, PREFIX: '.', userId: user.id,
    message: {
      author: user, channel: {}, mentions: { users: { first: () => null } },
      reply: async (payload) => {
        initial = payload;
        if (typeof payload === 'string') return payload;
        return { createMessageComponentCollector: () => ({ on: () => {} }) };
      },
    },
    db: { prepare: (sql) => ({
      all: () => {
        if (sql.includes('pokemon_user_seen_counts') || sql.includes('FROM catches')) return [];
        if (sql.includes('WHERE is_default = 1')) return selected.filter((form) => form.is_default);
        if (sql.includes('WHERE is_default = 0')) return selected.filter((form) => !form.is_default);
        return selected;
      },
      get: (speciesId) => sql.includes('MAX(species_id)')
        ? { maximum: 1025 }
        : selected.find((form) => form.species_id === speciesId && form.is_default),
    }) },
    getCurrentDexReleases: () => releases, isPaldeaDexVariantReleased,
    getPokemonDexNumbers: () => numbers, getGoldenDexNumber, getGoldenSpeciesId, isGoldenDexNumber,
    isGoldenFormSupported, getDexIndexOffset: () => 1000,
    isPokemonVariantRemoved: () => false, loadPokemonDatabase: () => new Map(),
    findPokemonForms: (name) => selected.filter((form) => form.name.toLowerCase() === name.toLowerCase()),
    getDisplayRarity: (rarity, _name, shiny) => shiny ? 'Shiny' : rarity,
    getPokedexEntryEmojis: () => '', isPokemonInPokedexRegion: () => true,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, RARITY_EMOJIS: {},
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const listStart = source.indexOf("    const dexPageIndex =");
  const listEnd = source.indexOf("\n    if (command === 'balldex'", listStart);
  await vm.runInContext(`(async () => { ${source.slice(listStart, listEnd)} })()`, context);
  const description = initial.embeds[0].data.description;
  for (const name of ['Wooper', 'Shiny Wooper', 'Sprigatito', 'Shiny Sprigatito',
    'Meowscarada', 'Shiny Tarountula', 'Shiny Koraidon',
    'Shiny Paldean Wooper']) {
    assert.ok(description.includes(`**${name}**`), name);
  }
  assert.ok(releases.goldenSpeciesIds.has(1008));
  for (const name of ['Paldean Wooper', 'Koraidon', 'Miraidon',
    'Shiny Miraidon', 'Walking Wake', 'Shiny Walking Wake', 'Shiny Meowscarada', 'Shiny Spidops']) {
    assert.ok(!description.includes(`**${name}**`), name);
  }

  const start = source.indexOf("    if (command === 'dex' || command === 'd') {");
  const end = source.indexOf('      const formById =', start);
  vm.runInContext(`async function search() { ${source.slice(start, end)}
    return { selectedPokemon, shinyEntry, goldenEntry, relatedForms }; } }`, context);
  context.command = 'dex';
  for (const [slug, shiny] of [
    ['sprigatito', false], ['sprigatito', true], ['meowscarada', false],
    ['farigiraf', false], ['kingambit', false],
    ['koraidon', true], ['wooper-paldea', true], ['wooper', true],
  ]) {
    const form = bySlug(slug);
    for (const args of [
      [...(shiny ? ['shiny'] : []), ...form.name.split(' ')],
      [String(shiny ? numbers.get(form.id).shinyDexNumber : numbers.get(form.id).dexNumber)],
    ]) {
      context.args = args;
      const result = await context.search();
      assert.equal(result.selectedPokemon.slug, slug, args.join(' '));
      assert.equal(result.shinyEntry, shiny);
    }
  }
  for (const [slug, shiny] of [
    ['koraidon', false], ['miraidon', false], ['miraidon', true],
    ['walking-wake', false], ['wooper-paldea', false], ['meowscarada', true],
    ['farigiraf', true], ['kingambit', true], ['spidops', true],
  ]) {
    const form = bySlug(slug);
    for (const args of [
      [...(shiny ? ['shiny'] : []), ...form.name.split(' ')],
      [String(shiny ? numbers.get(form.id).shinyDexNumber : numbers.get(form.id).dexNumber)],
    ]) {
      context.args = args;
      assert.match(await context.search(), /No Pokémon or form found|out of range/, args.join(' '));
    }
  }
  context.args = ['golden', 'miraidon'];
  assert.equal((await context.search()).goldenEntry, true);
  context.args = ['1917'];
  const tarountula = await context.search();
  assert.equal(tarountula.relatedForms.some((form) => form.slug === 'spidops'), false);
  assert.equal(numbers.get(bySlug('spidops').id).shinyDexNumber, 1918);
  context.args = ['1918'];
  assert.match(await context.search(), /No Pokémon or form found/);
  for (const [slug, evolution] of [['girafarig', 'farigiraf'], ['bisharp', 'kingambit']]) {
    context.args = ['shiny', slug];
    const result = await context.search();
    assert.equal(result.relatedForms.some((form) => form.slug === evolution), false, evolution);
  }
});

test('evolved Paldea default species keep normal entries, but all Paldea Shinies require exact checklist entries', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const releases = getDexReleaseAllowlist({ forms: catalog });
  const evolved = catalog.filter((form) => form.is_default && form.species_id >= 906
    && form.species_id <= 1025 && form.evolution_stage > 0);
  assert.ok(evolved.length > 30);
  for (const form of evolved) {
    assert.equal(isPaldeaDexVariantReleased(form, false, releases), true, form.name);
    assert.equal(isPaldeaDexVariantReleased(form, true, releases), false, `Shiny ${form.name}`);
  }
  for (const slug of ['annihilape', 'clodsire', 'farigiraf', 'dudunsparce-two-segment', 'kingambit',
    'dipplin', 'archaludon', 'hydrapple', 'spidops']) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.equal(isPaldeaDexVariantReleased(form, true, releases), false, slug);
  }
  for (const slug of ['sprigatito', 'fuecoco', 'quaxly', 'charcadet', 'frigibax', 'koraidon', 'walking-wake',
    'palafin-hero', 'maushold-family-of-three']) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.equal(isPaldeaDexVariantReleased(form, true, releases), false, slug);
  }
  for (const slug of ['koraidon', 'walking-wake']) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.equal(isPaldeaDexVariantReleased(form, false, releases), false, slug);
  }
  assert.equal(isPaldeaDexVariantReleased(catalog.find((form) => form.slug === 'sprigatito'), false, releases), true);

  const checklist = getDexReleaseAllowlist({
    forms: catalog,
    events: [{ pokemon: [
      { name: 'Shiny Farigiraf', matchNames: ['Farigiraf'], shiny: true },
      { name: 'Shiny Kingambit', matchNames: ['Kingambit'], shiny: true },
      { name: 'Spidops', matchNames: ['Spidops'], shiny: false },
    ] }],
  });
  for (const slug of ['farigiraf', 'kingambit']) {
    const form = catalog.find((entry) => entry.slug === slug);
    assert.equal(isPaldeaDexVariantReleased(form, true, checklist), true, slug);
  }
  const spidops = catalog.find((entry) => entry.slug === 'spidops');
  assert.equal(isPaldeaDexVariantReleased(spidops, false, checklist), true);
  assert.equal(isPaldeaDexVariantReleased(spidops, true, checklist), false);
});

test('only the next upcoming checklist releases forms, which remain listed afterward', () => {
  const laterForm = { id: 4, species_id: 25, name: 'Pikachu Costume', slug: 'pikachu-costume', is_default: 0 };
  const events = [
    { startsAt: '2027-01-01T00:00:00Z', pokemon: [{ name: 'Pikachu Cosplay' }] },
    { startsAt: '2028-01-01T00:00:00Z', pokemon: [{ name: 'Pikachu Costume' }] },
  ];
  const options = { forms: [...forms, laterForm], events };
  const upcoming = getDexReleaseAllowlist({ ...options, now: Date.parse('2026-12-12T00:00:00Z') });
  assert.deepEqual([...upcoming.formIds], [2]);
  assert.deepEqual([...upcoming.checklistFormIds], [2]);
  const active = getDexReleaseAllowlist({ ...options, now: Date.parse('2027-01-01T00:00:00Z') });
  assert.deepEqual([...active.checklistFormIds], [2, 4]);
});

test('upcoming event Golden and Silver/Shadow rewards remain visible alongside next checklist forms', () => {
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
  assert.equal(releases.formIds.has(bySlug('pikachu-cosplay').id), true);
  assert.equal(releases.checklistFormIds.has(bySlug('pikachu-cosplay').id), true);
});

test('dex promos include configured promotions independently of their schedule', () => {
  const { getDexPromos } = require('../promo');
  assert.deepEqual(getDexPromos().map((promo) => promo.name), ['Golden Groudon', 'Golden Delibird', 'Golden Jirachi']);
});

test('dex search resolves upcoming Goldens and special forms by name and number', async () => {
  const catalog = require('../data/pokemon-catalog.json');
  const numbers = getPokemonDexNumbers(catalog);
  const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const releaseContext = vm.createContext({
    db: { prepare: () => ({ all: () => [] }) },
    getDexReleaseAllowlist: (options) => getDexReleaseAllowlist({ ...options, now: Date.parse('2026-12-12T00:00:00Z') }),
    ALL_EVENTS: require('../events').EVENTS,
    CHAMBER_CONFIG: { sableye: { pokemonId: 302 }, charizard: { pokemonId: 6, megaSlug: 'charizard-mega-x' } },
    getCurrentMegaForms: () => [], getDexPromos: require('../promo').getDexPromos, getPastPromos: () => [],
    FACTION_TEAMS: {}, SWAP_GOLDEN_EXCLUSIVE: 'None', FISH_EXCLUSIVE_GOLDENS: [],
    CATCHBOT_GOLDEN_EXCLUSIVES: [], EGG_RARE_HATCHES: [{ name: 'Happiny', isGolden: true }],
    WORLD_BOSS_BONUS_POKEMON: [], LOTTERY_PAST_GOLDEN_PRIZES: [], LOTTERY_SCHEDULE: {}, EXPLORE_GOLDENS: {},
  });
  const releaseStart = indexSource.indexOf('function getCurrentDexReleases(');
  const releaseEnd = indexSource.indexOf('\nfunction getPokedexEntryEmojis(', releaseStart);
  vm.runInContext(indexSource.slice(releaseStart, releaseEnd), releaseContext);
  const releases = releaseContext.getCurrentDexReleases(catalog);
  const start = indexSource.indexOf("    if (command === 'dex' || command === 'd') {");
  const end = indexSource.indexOf('      const formById =', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    command: 'dex', args: [], PREFIX: '.',
    message: { reply: async (text) => text },
    getDexIndexOffset: () => 1000, getCurrentDexReleases: () => releases, isPaldeaDexVariantReleased,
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
    ['jirachi', ['golden', 'jirachi']],
    ['jirachi', [String(getGoldenDexNumber(385))]],
    ['shadow-entei', ['shadow', 'entei']],
    ['shadow-entei', ['10244']],
    ['silver-lugia', ['silver', 'lugia']],
    ['silver-lugia', ['20249']],
    ['happiny', ['golden', 'happiny']],
    ['timburr', ['golden', 'timburr']],
    ['timburr', [String(getGoldenDexNumber(532))]],
    ['silver-lapras', [String(numbers.get(catalog.find((form) => form.slug === 'silver-lapras').id).dexNumber)]],
    ['shadow-groudon', ['shadow', 'groudon']],
    ['floette-eternal', ['floette', 'eternal']],
    ['kyogre-primal', [String(numbers.get(catalog.find((form) => form.slug === 'kyogre-primal').id).dexNumber)]],
    ['greninja-ash', ['shiny', 'greninja', 'ash']],
    ['deerling-winter', ['shiny', 'deerling', 'winter']],
    ['deerling-winter', [String(numbers.get(catalog.find((form) => form.slug === 'deerling-winter').id).shinyDexNumber)]],
    ['sableye-mega', ['sableye', 'mega']],
    ['charizard-gmax', ['shiny', 'charizard', 'gmax']],
    ['charizard-gmax', [String(numbers.get(catalog.find((form) => form.slug === 'charizard-gmax').id).dexNumber)]],
    ['charizard-gmax', [String(numbers.get(catalog.find((form) => form.slug === 'charizard-gmax').id).shinyDexNumber)]],
  ]) {
    context.args = args;
    const result = await context.search();
    assert.equal(result.selectedPokemon.slug, slug);
    if (['groudon', 'delibird', 'jirachi', 'happiny', 'timburr'].includes(slug)) assert.equal(result.goldenEntry, true);
    if (slug === 'greninja-ash') assert.equal(result.shinyEntry, true);
  }
  context.args = ['shiny', 'silver', 'lapras'];
  assert.match(await context.search(), /No Pokémon or form found/);
  for (const args of [
    ['shiny', 'floette', 'eternal'],
    ['deerling', 'winter'],
    [String(numbers.get(catalog.find((form) => form.slug === 'deerling-winter').id).dexNumber)],
    ['charizard', 'mega', 'y'],
  ]) {
    context.args = args;
    assert.match(await context.search(), /No Pokémon or form found|out of range/, args.join(' '));
  }
  context.args = ['charizard'];
  const normalCharizard = await context.search();
  assert.equal(normalCharizard.relatedForms.some((form) => form.slug === 'charizard-gmax'), true);
  assert.equal(normalCharizard.relatedForms.some((form) => form.slug === 'charizard-mega-x'), true);
  assert.equal(normalCharizard.relatedForms.some((form) => form.slug === 'charizard-mega-y'), false);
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
    EXPLORE_GOLDENS: require('../exploreData').EXPLORE_GOLDENS,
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
    252, 253, 254, 725, 726, 727, 393, 394, 395, 261, 262,
  ]) {
    assert.ok(releases.goldenSpeciesIds.has(speciesId), `Golden species ${speciesId}`);
  }
  const exploreGoldenSpeciesIds = new Set(Object.values(require('../exploreData').EXPLORE_GOLDENS));
  for (const form of catalog.filter((pokemon) => isMega(pokemon)
      && exploreGoldenSpeciesIds.has(pokemon.species_id))) {
    assert.equal(releases.goldenFormIds.has(form.id), false, form.slug);
  }
  for (const slug of ['silver-lapras', 'shadow-groudon']) {
    assert.ok(releases.formIds.has(catalog.find((form) => form.slug === slug).id), slug);
  }
});
