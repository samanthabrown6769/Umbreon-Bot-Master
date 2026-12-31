const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { Collection, EmbedBuilder } = require('discord.js');
const catalog = require('../data/pokemon-catalog.json');
const event = require('../events/january-2027');
const december = require('../events/december-2026');
const { EVENTS, getCurrentEvent } = require('../events');
const { getPokemonDexNumbers } = require('../pokemon-dex-numbers');

const index = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function catalogDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE pokemon_forms (
    id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT, is_default INTEGER, rarity TEXT
  )`);
  const insert = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const form of catalog) {
    insert.run(form.id, form.species_id, form.species_name, form.name, form.slug, form.is_default, form.rarity);
  }
  return db;
}

const slugs = [
  'sharpedo', 'heracross', 'furfrou', 'trubbish', 'makuhita', 'farigiraf', 'spheal', 'snom',
  'diancie', 'zapdos-galar', 'chien-pao', 'vulpix-alola', 'sandshrew-alola', 'mew', 'latias', 'diancie',
];

test('January event starts at the December boundary and has 16 checklist entries and separate rewards', () => {
  assert.equal(event.startsAt, '2027-01-06T05:00:00.000Z');
  assert.equal(event.startsAt, december.endsAt);
  assert.equal(event.endsAt, '2027-01-27T05:00:00.000Z');
  assert.equal(Date.parse(event.endsAt) - Date.parse(event.startsAt), 21 * 24 * 60 * 60 * 1000);
  assert.equal(getCurrentEvent(Date.parse(event.startsAt) - 1).id, december.id);
  assert.equal(getCurrentEvent(Date.parse(event.startsAt)).id, event.id);
  assert.equal(getCurrentEvent(Date.parse(event.endsAt) - 1).id, event.id);
  assert.equal(EVENTS.includes(event), true);
  assert.deepEqual(event.checklistTargets, { regular: 10, full: 16 });
  assert.equal(event.pokemon.length, 16);
  assert.equal(new Set(event.pokemon.map((entry) => entry.key)).size, 16);
  assert.deepEqual(event.shinyChecklistKeys, event.pokemon.slice(0, 8).map((entry) => entry.key));
  assert.deepEqual(event.pokemon.map((entry) => entry.shiny), [
    true, true, true, true, true, true, true, true, false, false, false, false, false, true, true, true,
  ]);
  assert.deepEqual(event.pokemon.filter((entry) => entry.patreonOnly).map((entry) => entry.key), ['s_snom']);
  assert.deepEqual(event.pokemon.filter((entry) => entry.fish || entry.fishOnly || entry.eggOnly), []);
  assert.deepEqual(event.rewards.regular, {
    pokemonSlug: 'silver-lugia', shiny: false, rarity: 'Silver', displayName: 'Silver Lugia',
    announcementName: 'Silver Lugia', emoji: '<:20249:1587169442452865034>',
  });
  assert.deepEqual(event.rewards.full, {
    pokemonSlug: 'shadow-entei', shiny: false, rarity: 'Shadow', displayName: 'Shadow Entei',
    announcementName: 'Shadow Entei', emoji: '<:10244:1587169435892977694>',
  });
});

test('January checklist matches exact catalog forms, shiny variants, and Patreon eligibility', () => {
  const db = catalogDb();
  try {
    const context = vm.createContext({
      db, halloweenEvent: event, eventSpawnFormIds: [], eventSpawnEntries: [],
      EVENT_FISH_SPECIES: new Set(), EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [],
    });
    vm.runInContext(extract(dbSource, 'function findPokemonForms(', '\nconst SPECIAL_SPAWN_RESERVED_SPECIES'), context);
    vm.runInContext(extract(index, 'const eventSpeciesName =', '\ndb.exec(`CREATE TABLE IF NOT EXISTS active_event_state'), context);
    vm.runInContext(extract(index, 'function getEventPokemonKey(', '\nfunction getRarityInfo('), context);
    context.buildEventSpawnData(event);
    assert.equal(context.eventSpawnEntries.length, 16);
    const expectedEmojis = [
      '1319', '1214', '1676', '1568', '1296', '1981', '1363', '1872',
      '719', '7753', '7946', '7717', '7648', '1151', '1380', '1719',
    ];
    for (const [i, slug] of slugs.entries()) {
      const form = catalog.find((entry) => entry.slug === slug);
      const entry = event.pokemon[i];
      assert.deepEqual(Array.from(context.eventSpawnEntries[i].ids), [form.id], slug);
      assert.equal(context.getEventPokemonKey({ name: form.name, isShiny: entry.shiny }), entry.key);
      assert.equal(context.eventSpawnEntries[i].patreonOnly, entry.key === 's_snom');
      assert.ok(entry.checklistDisplay.startsWith(`<:${expectedEmojis[i]}:`), entry.key);
      if (slug !== 'diancie') assert.equal(context.getEventPokemonKey({ name: form.name, isShiny: !entry.shiny }), null);
    }
    assert.equal(context.getEventPokemonKey({ name: 'Diancie', isShiny: false }), 'diancie');
    assert.equal(context.getEventPokemonKey({ name: 'Diancie', isShiny: true }), 's_diancie');
    assert.equal(context.getEventPokemonKey({ name: 'Chien-Pao', isShiny: false }), 'chien_pao');
    assert.deepEqual(Array.from(context.eventSpawnFormIds).sort((a, b) => a - b),
      [10170, 10103, 10101].sort((a, b) => a - b));
    assert.deepEqual(Array.from(context.EVENT_FISH_SPAWN_FORM_IDS), []);
  } finally {
    db.close();
  }
});

test('January checklist prefers supplied accessible sprites and displays reward emojis', async () => {
  const db = catalogDb();
  try {
    const pokemon = event.pokemon[0];
    const supplied = pokemon.checklistDisplay.match(/^<:(\d+):(\d+)>/);
    const cache = new Collection([[supplied[2], {
      name: supplied[1], guild: { id: 'home' }, available: true,
      toString: () => supplied[0],
    }]]);
    const context = vm.createContext({
      db, halloweenEvent: event, EmbedBuilder, EVENT_EMBED_COLOR: 0x123456,
      client: { emojis: { cache }, user: { displayAvatarURL: () => 'https://example.com/avatar.png' } },
      getUser: () => ({ event_ticket: 1, event_gold_claimed: 0 }),
      getUserEventProgress: () => new Set(), getUserEventCatchCounts: () => new Map(),
      isEventOpen: () => true, createEventLinkRow: () => null,
      getPokemonSpriteEmoji: () => '<:fallback:1>',
      canUseCachedEmoji: (emoji) => Boolean(emoji?.available),
    });
    vm.runInContext(extract(dbSource, 'function findPokemonForms(', '\nconst SPECIAL_SPAWN_RESERVED_SPECIES'), context);
    vm.runInContext(extract(index, 'function getEventChecklistTitle(', '\nlet eventChecklistAnnouncementInProgress'), context);
    vm.runInContext(extract(index, 'async function handleEventCommand(', '\nasync function getUsernameById('), context);
    const payload = await context.handleEventCommand({ channel: { guildId: 'home' }, reply: (value) => value }, 'user', ['cl']);
    const description = payload.embeds[0].toJSON().description;
    assert.match(description, /<:1319:1581685461116522497> Shiny Sharpedo/);
    assert.match(description, /<:fallback:1> Shiny Heracross/);
    assert.match(description, /<:20249:1587169442452865034> \*\*Silver Lugia/);
    assert.match(description, /<:10244:1587169435892977694> \*\*Shadow Entei/);
  } finally {
    db.close();
  }
});

test('January rewards claim at 10 and 16 catches and each can only be claimed once', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, event_ticket INTEGER, event_reg_claimed INTEGER, event_gold_claimed INTEGER);
      CREATE TABLE event_catches (event_id TEXT, user_id TEXT, pokemon_key TEXT);
      INSERT INTO users VALUES ('user', 1, 0, 0);
    `);
    const rewards = [];
    const context = vm.createContext({
      db, halloweenEvent: event, PREFIX: '.',
      getUser: () => db.prepare('SELECT * FROM users WHERE id = ?').get('user'),
      getUserEventProgress: () => new Set(db.prepare('SELECT pokemon_key FROM event_catches').all().map((row) => row.pokemon_key)),
      getUserEventCatchCounts: () => new Map(),
      isEventOpen: () => true, createEventLinkRow: () => null, isPokemonVariantRemoved: () => false,
      getPokemonFormBySlug: (slug) => catalog.find((form) => form.slug === slug),
      updateUser: (_id, fields) => {
        for (const [key, value] of Object.entries(fields)) db.prepare(`UPDATE users SET ${key} = ?`).run(value);
      },
      saveCatch: (_id, pokemon, shiny) => rewards.push({ name: pokemon.name, rarity: pokemon.rarity, shiny }),
      announceEventChecklistCompletion: async () => {}, notifyAdminIfRareGrant: async () => {},
      formatPokemonReward: (pokemon) => pokemon.name,
    });
    vm.runInContext(extract(index, 'async function handleEventCommand(', '\nasync function getUsernameById('), context);
    const message = { guild: {}, author: {}, channel: {}, reply: (value) => value };
    const claim = () => context.handleEventCommand(message, 'user', ['claim'], true);
    const insert = db.prepare('INSERT INTO event_catches VALUES (?, ?, ?)');
    for (const entry of event.pokemon.slice(0, 9)) insert.run(event.id, 'user', entry.key);
    assert.match(await claim(), /No checklist reward is ready/);
    insert.run(event.id, 'user', event.pokemon[9].key);
    assert.match(await claim(), /Silver Lugia/);
    assert.match(await claim(), /No checklist reward is ready/);
    for (const entry of event.pokemon.slice(10, 15)) insert.run(event.id, 'user', entry.key);
    assert.match(await claim(), /No checklist reward is ready/);
    insert.run(event.id, 'user', event.pokemon[15].key);
    assert.match(await claim(), /Shadow Entei/);
    assert.match(await claim(), /No checklist reward is ready/);
    assert.deepEqual(rewards, [
      { name: 'Silver Lugia', rarity: 'Silver', shiny: false },
      { name: 'Shadow Entei', rarity: 'Shadow', shiny: false },
    ]);
  } finally {
    db.close();
  }
});

test('January Mega Chambers have the supplied sprites and open only for that event', () => {
  const context = vm.createContext({ ALL_EVENTS: [december, event] });
  vm.runInContext(`${extract(dbSource, 'const CHAMBER_CONFIG =', '\n// Every Mega Stone')}
    this.chambers = CHAMBER_CONFIG;`, context);
  vm.runInContext(extract(index, 'function isChamberOpen(', '\nconst { parseAmount }'), context);
  const expected = [
    ['latias', 17, 380, 'latias-mega', 'Latiasite', '<:7139:1587160608422240369>', 7140],
    ['diancie', 18, 719, 'diancie-mega', 'Diancite', '<:7106:1587160621739282524>', 7107],
    ['sharpedo', 19, 319, 'sharpedo-mega', 'Sharpedonite', '<:7103:1587160617352044676>', 7104],
    ['heracross', 20, 214, 'heracross-mega', 'Heracronite', '<:7064:1587160612553883709>', 7065],
  ];
  const numbers = getPokemonDexNumbers(catalog);
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  for (const [key, id, species, slug, stone, icon, shinyDex] of expected) {
    const chamber = context.chambers[key];
    const form = catalog.find((entry) => entry.slug === slug);
    assert.equal(chamber.id, id);
    assert.equal(chamber.pokemonId, species);
    assert.equal(chamber.megaSlug, slug);
    assert.equal(chamber.rewardStone, stone);
    assert.equal(chamber.icon, icon);
    assert.equal(numbers.get(form.id).shinyDexNumber, shinyDex);
    assert.equal(context.isChamberOpen(chamber, start - 1), false);
    assert.equal(context.isChamberOpen(chamber, start), true);
    assert.equal(context.isChamberOpen(chamber, end - 1), true);
    assert.equal(context.isChamberOpen(chamber, end), false);
  }
  assert.equal(context.isChamberOpen(context.chambers.gardevoir, start), false);
});
