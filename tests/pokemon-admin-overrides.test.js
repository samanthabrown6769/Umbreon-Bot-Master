const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { Collection } = require('discord.js');

const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

test('Iron Bundle uses the requested normal and shiny sprite URLs', () => {
  const record = require('../pokemon-database').loadPokemonDatabase().get('iron-bundle');
  const normal = 'https://res.cloudinary.com/apffqia5/image/upload/v1794260477/ezgif.com-resize_2.webp';
  const shiny = 'https://res.cloudinary.com/apffqia5/image/upload/v1794260477/ezgif.com-resize_3.webp';
  assert.equal(record.sprite, normal);
  assert.equal(record.animated, normal);
  assert.equal(record.shinySprite, shiny);
  assert.equal(record.shinyAnimated, shiny);
});

test('admin sprite and emoji overrides survive a database reopen and catalog refresh', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-overrides-'));
  const filename = path.join(directory, 'test.sqlite');
  let db = new Database(filename);
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, sprite TEXT, shiny_sprite TEXT, species_id INTEGER, is_default INTEGER);
      CREATE TABLE pokemon_admin_sprites (slug TEXT PRIMARY KEY, normal_url TEXT NOT NULL, shiny_url TEXT);
      CREATE TABLE pokemon_admin_sprite_variants (slug TEXT NOT NULL, variant TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (slug, variant));
      CREATE TABLE pokemon_admin_emojis (slug TEXT NOT NULL, variant TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_forms VALUES (1, 'iron-bundle', 'Iron Bundle', 'catalog-normal', 'catalog-shiny', 991, 1);
    `);
    let animated;
    const records = new Map([['iron-bundle', { slug: 'iron-bundle', animated: 'catalog-animated', shinyAnimated: 'catalog-shiny-animated' }]]);
    const makeContext = () => {
      const context = vm.createContext({
        db, URL, loadPokemonDatabase: () => records, setSpriteOverrides: (value) => { animated = value; },
        setGoldenSpriteOverrides: () => {},
        getPokemonDexNumbers: () => new Map([[1, { dexNumber: 991, shinyDexNumber: 1991 }]]),
        getGoldenDexNumber: () => 9991,
      });
      vm.runInContext(extract(dbSource, 'function updatePokemonSpriteLinks(', '\nconst pokemonMovesPath'), context);
      return context;
    };
    let context = makeContext();
    assert.throws(() => context.updatePokemonSpriteLinks(1, 'http://example.test/invalid'), /HTTPS/);
    context.updatePokemonSpriteLinks(1, 'https://example.test/normal', 'https://example.test/shiny');
    context.updatePokemonSpriteLinks(1, 'https://example.test/new-normal');
    assert.equal(animated.get('iron-bundle').shiny, 'https://example.test/shiny');
    context.setPokemonSpriteEmoji(1, 'normal', '<:IronBundle:123456789012345678>');
    context.setPokemonSpriteEmoji(1, 'shiny', '<a:ShinyBundle:123456789012345679>');
    context.setPokemonSpriteEmoji(1, 'golden', '<:GoldenBundle:123456789012345680>');
    assert.throws(() => context.setPokemonSpriteEmoji(1, 'normal', 'not-an-emoji'), /custom Discord emoji/);
    db.close();

    db = new Database(filename);
    db.prepare('UPDATE pokemon_forms SET sprite = ?, shiny_sprite = ? WHERE id = 1').run('new-catalog', 'new-shiny');
    context = makeContext();
    context.applyPokemonAdminSpriteOverrides();
    context.refreshPokemonSpriteOverrides();
    assert.deepEqual(db.prepare('SELECT sprite, shiny_sprite FROM pokemon_forms WHERE id = 1').get(), {
      sprite: 'https://example.test/new-normal', shiny_sprite: 'https://example.test/shiny',
    });
    assert.equal(animated.get('iron-bundle').normal, 'https://example.test/new-normal');
    assert.equal(animated.get('iron-bundle').shiny, 'https://example.test/shiny');
    const rows = context.getPokemonSpriteEmojiOverrides();
    assert.equal(rows.length, 3);
    assert.equal(rows.find((row) => row.variant === 'normal').emoji, '<:0991:123456789012345678>');
    assert.equal(rows.find((row) => row.variant === 'shiny').emoji, '<a:1991:123456789012345679>');
    assert.equal(rows.find((row) => row.variant === 'golden').emoji, '<:9991:123456789012345680>');
    assert.equal(db.prepare("SELECT emoji FROM pokemon_admin_emojis WHERE variant = 'shiny'").get().emoji,
      '<a:ShinyBundle:123456789012345679>');
    for (const [number, label] of [[1, '0001'], [999, '0999'], [1000, '1000']]) {
      context.getPokemonDexNumbers = () => new Map([[1, { dexNumber: number, shinyDexNumber: 1991 }]]);
      assert.equal(context.getPokemonSpriteEmojiOverrides().find((row) => row.variant === 'normal').emoji,
        `<:${label}:123456789012345678>`);
    }
  } finally {
    db.close();
    fs.unlinkSync(filename);
    fs.rmdirSync(directory);
  }
});

test('Dex variant sprite overrides are independent, immediate and persistent', () => {
  const { getGoldenSpriteUrl, setGoldenSpriteOverrides } = require('../golden-pokemon');
  const { getPokemonShowdownSprite, setSpriteOverrides } = require('../pokemon-sprites');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-variants-'));
  const filename = path.join(directory, 'test.sqlite');
  let db = new Database(filename);
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, sprite TEXT, shiny_sprite TEXT, species_id INTEGER, is_default INTEGER);
      CREATE TABLE pokemon_admin_sprites (slug TEXT PRIMARY KEY, normal_url TEXT NOT NULL, shiny_url TEXT);
      CREATE TABLE pokemon_admin_sprite_variants (slug TEXT NOT NULL, variant TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_forms VALUES (1, 'bulbasaur', 'Bulbasaur', 'catalog-normal', 'catalog-shiny', 1, 1);
      INSERT INTO pokemon_forms VALUES (2, 'vulpix-alola', 'Alolan Vulpix', 'regional-normal', 'regional-shiny', 37, 0);
      INSERT INTO pokemon_admin_sprites VALUES ('bulbasaur', 'https://example.test/legacy', 'https://example.test/legacy-shiny');
    `);
    const ctx = vm.createContext({ db, URL, loadPokemonDatabase: () => new Map(),
      setSpriteOverrides, setGoldenSpriteOverrides });
    vm.runInContext(extract(dbSource, 'function updatePokemonSpriteLinks(', '\nconst pokemonMovesPath'), ctx);
    ctx.applyPokemonAdminSpriteOverrides();
    ctx.refreshPokemonSpriteOverrides();
    const legacy = getPokemonShowdownSprite('bulbasaur');
    const legacyShiny = getPokemonShowdownSprite('bulbasaur', true);
    ctx.updatePokemonSpriteVariants(1, { golden: 'https://example.test/golden' });
    assert.equal(getGoldenSpriteUrl(1, 'bulbasaur'), 'https://example.test/golden');
    assert.equal(getGoldenSpriteUrl(1), 'https://example.test/golden');
    assert.equal(getPokemonShowdownSprite('bulbasaur'), legacy);
    assert.equal(getPokemonShowdownSprite('bulbasaur', true), legacyShiny);
    ctx.updatePokemonSpriteVariants(1, { shiny: 'https://example.test/shiny' });
    assert.equal(getPokemonShowdownSprite('bulbasaur'), legacy);
    assert.equal(getPokemonShowdownSprite('bulbasaur', true), 'https://example.test/shiny');
    ctx.updatePokemonSpriteVariants(1, { normal: 'https://example.test/normal' });
    ctx.updatePokemonSpriteVariants(2, { golden: 'https://example.test/regional' });
    assert.equal(getGoldenSpriteUrl(37, 'vulpix-alola'), 'https://example.test/regional');
    assert.notEqual(getGoldenSpriteUrl(37), 'https://example.test/regional');
    assert.throws(() => ctx.updatePokemonSpriteVariants(1, { golden: 'http://example.test/no' }), /HTTPS/);
    assert.throws(() => ctx.updatePokemonSpriteVariants(1, { invalid: 'https://example.test/no' }), /variant/);
    db.close();
    db = new Database(filename);
    ctx.db = db;
    db.prepare('UPDATE pokemon_forms SET sprite = ?, shiny_sprite = ? WHERE id = 1').run('fresh-catalog', 'fresh-shiny');
    setSpriteOverrides(new Map());
    setGoldenSpriteOverrides([]);
    ctx.applyPokemonAdminSpriteOverrides();
    ctx.refreshPokemonSpriteOverrides();
    assert.deepEqual(db.prepare('SELECT sprite, shiny_sprite FROM pokemon_forms WHERE id = 1').get(),
      { sprite: 'https://example.test/normal', shiny_sprite: 'https://example.test/shiny' });
    assert.equal(getPokemonShowdownSprite('bulbasaur'), 'https://example.test/normal');
    assert.equal(getPokemonShowdownSprite('bulbasaur', true), 'https://example.test/shiny');
    assert.equal(getGoldenSpriteUrl(1), 'https://example.test/golden');
  } finally {
    setSpriteOverrides(new Map());
    setGoldenSpriteOverrides([]);
    db.close();
    fs.unlinkSync(filename);
    fs.rmdirSync(directory);
  }
});

test('admin sprite command targets the exact Dex variant and retains name-based dual URLs', async () => {
  const writes = [];
  const replies = [];
  const form = { id: 1, name: 'Bulbasaur', slug: 'bulbasaur' };
  const context = vm.createContext({
    command: 'admin', subtype: 'pokemon', action: 'sprite', PREFIX: '.', args: [], URL,
    message: { reply: async (value) => { replies.push(value); return value; } },
    resolvePokemonForm: (query) => ['bulbasaur', '001', '1001', '9001'].includes(query.toLowerCase()) ? form : null,
    getDexQueryMarketVariant: (_form, query) => ({ '001': 'normal', '1001': 'shiny', '9001': 'golden' }[query] || null),
    updatePokemonSpriteVariants: (id, variants) => { writes.push({ id, variants }); return form; },
  });
  vm.runInContext(`async function run() { ${extract(indexSource, "      if (command === 'admin' && subtype === 'pokemon' && action === 'sprite') {", "\n      if (command === 'admin' && subtype === 'pokemon' && action === 'rarity')")} }`, context);
  for (const [query, variant] of [['001', 'normal'], ['1001', 'shiny'], ['9001', 'golden']]) {
    context.args = ['pokemon', 'sprite', query, 'https://example.test/sprite'];
    await context.run();
    assert.deepEqual(Object.keys(writes.at(-1).variants), [variant]);
  }
  context.args = ['pokemon', 'sprite', 'golden', 'bulbasaur', 'https://example.test/gold'];
  await context.run();
  assert.equal(writes.at(-1).variants.golden, 'https://example.test/gold');
  context.args = ['pokemon', 'sprite', 'bulbasaur', 'https://example.test/normal', 'https://example.test/shiny'];
  await context.run();
  assert.deepEqual(Object.keys(writes.at(-1).variants), ['normal', 'shiny']);
  const count = writes.length;
  context.args = ['pokemon', 'sprite', '9001', 'https://example.test/a', 'https://example.test/b'];
  await context.run();
  assert.match(replies.at(-1), /one sprite URL/);
  context.args = ['pokemon', 'sprite', 'shiny', '9001', 'https://example.test/a'];
  await context.run();
  assert.match(replies.at(-1), /does not match/);
  assert.equal(writes.length, count);
});

test('sprite emoji overrides apply by variant and retain built-in fallbacks', () => {
  const context = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  context.refreshPokemonSpriteEmojis([
    { slug: 'sprigatito', name: 'Sprigatito', variant: 'normal', emoji: '<:NewSprigatito:123456789012345678>' },
    { slug: 'iron-bundle', name: 'Iron Bundle', variant: 'shiny', emoji: '<a:Bundle:123456789012345679>' },
  ]);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Sprigatito' }), '<:NewSprigatito:123456789012345678>');
  assert.match(context.getPokemonSpriteEmoji({ name: 'Sprigatito', isShiny: true }), /1567588638194409512/);
  assert.equal(context.getPokemonSpriteEmoji({ form_slug: 'iron-bundle', isShiny: true }), '<a:Bundle:123456789012345679>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Iron Bundle' }), '');
});

test('market sprite fallback finds four-digit Dex emoji names', () => {
  const cachedEmojis = new Collection([
    ['1', { name: '0001', toString: () => '<:0001:1>' }],
  ]);
  const context = vm.createContext({
    db: { prepare: () => ({ all: () => [] }) },
    getPokemonDexNumbers: () => new Map([[1, { dexNumber: 1 }]]),
    getPokemonSpriteEmoji: () => '',
    getDisplayRarity: () => 'Common',
    EMOJIS: {}, RARITY_EMOJIS: { common: '[common]' }, MEGA_SPECIES_EMOJIS: {},
    client: { emojis: { cache: cachedEmojis } },
  });
  vm.runInContext(extract(indexSource, 'let marketDexNumbersByFormId =', '\nfunction getCollectionDexNumber('), context);
  assert.equal(context.getMarketListingEmojis({ id: 1, name: 'Bulbasaur' }), '[common] <:0001:1> ');
  cachedEmojis.get('1').name = '1';
  cachedEmojis.get('1').toString = () => '<:1:1>';
  assert.equal(context.getMarketListingEmojis({ id: 1, name: 'Bulbasaur' }), '[common] <:1:1> ');
});

test('Pokédex entries display rarity before the correct variant sprite', () => {
  const cachedEmojis = new Collection();
  const addEmoji = (id, name, available = true, animated = false) => {
    const emoji = { name, available, toString: () => `<${animated ? 'a' : ''}:${emoji.name}:${id}>` };
    cachedEmojis.set(id, emoji);
    return emoji;
  };
  const firstEmoji = addEmoji('111', '0001');
  addEmoji('222', '1001');
  addEmoji('333', '9001');
  addEmoji('444', '9999', false);
  addEmoji('1566263070613839973', '7239');
  addEmoji('1566263068650897459', '7176');
  addEmoji('1566263067334021150', '7146');
  addEmoji('1562192194914361455', '7151');
  const context = vm.createContext({
    client: { emojis: { cache: cachedEmojis } },
    EMOJIS: { golden: '[golden]' },
    RARITY_EMOJIS: { common: '[common]', shiny: '[shiny]', gmax: '[gmax]', 'shiny gmax': '[shiny gmax]' },
    getDisplayRarity: (rarity, name, shiny) =>
      /gmax/i.test(name) ? (shiny ? 'Shiny Gmax' : 'Gmax') : (shiny ? 'Shiny' : rarity),
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getPokedexEntryEmojis(', '\nfunction getRarityEmojis('), context);
  for (const [name, shiny, number, expected] of [
    ['Hatterene Gmax', true, 7239, '[shiny gmax] <:7239:1566263070613839973>'],
    ['Lapras Gmax', true, 7176, '[shiny gmax] <:7176:1566263068650897459>'],
    ['Charizard Gmax', true, 7146, '[shiny gmax] <:7146:1566263067334021150>'],
    ['Gengar Gmax', false, 7151, '[gmax] <:7151:1562192194914361455>'],
  ]) {
    assert.equal(context.getPokedexEntryEmojis({ name, rarity: 'Common', is_shiny: shiny, dex_number: number }), expected);
  }
  const pokemon = { name: 'Unmapped', rarity: 'Common' };
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, dex_number: 1 }), '[common] <:0001:111>');
  firstEmoji.name = '001';
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, dex_number: 1 }), '[common] <:001:111>');
  firstEmoji.name = '0001';
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <:1001:222>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_golden: 1, dex_number: 9001 }), '[golden] <:9001:333>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, dex_number: 9999 }), '[common]');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon }), '[common]');
  context.refreshPokemonSpriteEmojis([
    { slug: 'unmapped', name: 'Unmapped', variant: 'shiny', emoji: '<:override:555>' },
  ]);
  const override = addEmoji('555', '1001', true, true);
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <a:1001:555>');
  override.name = 'wrong';
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <:1001:222>');
  override.name = '1001';
  override.available = false;
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <:1001:222>');
  cachedEmojis.delete('555');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <:1001:222>');
  cachedEmojis.delete('222');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny]');
  const hatterene = cachedEmojis.get('1566263070613839973');
  addEmoji('666', '7239');
  hatterene.name = '7240';
  assert.equal(context.getPokedexEntryEmojis({
    name: 'Hatterene Gmax', rarity: 'Common', is_shiny: 1, dex_number: 7239,
  }), '[shiny gmax] <:7239:666>');
  cachedEmojis.delete('666');
  hatterene.name = 'Hatterene';
  assert.equal(context.getPokedexEntryEmojis({
    name: 'Hatterene Gmax', rarity: 'Common', is_shiny: 1, dex_number: 7239,
  }), '[shiny gmax]');
  hatterene.name = '07239';
  assert.equal(context.getPokedexEntryEmojis({
    name: 'Hatterene Gmax', rarity: 'Common', is_shiny: 1, dex_number: 7239,
  }), '[shiny gmax] <:07239:1566263070613839973>');
  hatterene.name = '7239';
  Object.assign(context, {
    entries: [{ name: 'Hatterene Gmax', rarity: 'Common', species_id: 858, id: 10221,
      is_form: 1, is_shiny: 1, dex_number: 7239 }],
    caughtForms: new Set(), caughtByEntry: new Map(), seenBySpecies: new Set(),
  });
  vm.runInContext(`function renderEntries() {
    ${extract(indexSource, '        const description = entries.map((pokemon) => {', '\n        const uniqueCount =')}
    return description;
  }`, context);
  assert.equal(context.renderEntries(),
    '`7239` <:empty:1560342156630167764> [shiny gmax] <:7239:1566263070613839973> **Shiny Hatterene Gmax**');
});

test('Primal Groudon migration fixes the old PC override without replacing custom overrides', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_admin_emojis VALUES
        ('groudon-primal', 'shiny', '<:sprimalgroudon:1569882139158384680>'),
        ('groudon-primal', 'normal', '<:custom:123456789012345678>');
    `);
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateShinyPrimalGroudonEmoji()', '\nmigrateShinyPrimalGroudonEmoji();'), ctx);
    vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
    ctx.migrateShinyPrimalGroudonEmoji();
    const rows = db.prepare('SELECT slug, variant, emoji FROM pokemon_admin_emojis').all()
      .map((row) => ({ ...row, name: 'Groudon Primal' }));
    ctx.refreshPokemonSpriteEmojis(rows);
    for (const name of ['Primal Groudon', 'Groudon Primal']) {
      assert.equal(ctx.getPokemonSpriteEmoji({ name, form_slug: 'groudon-primal', is_shiny: 1 }),
        '<:7574:1562183791110393917>');
    }
    Object.assign(ctx, {
      getDisplayRarity: (rarity) => rarity,
      EMOJIS: {}, RARITY_EMOJIS: {}, MEGA_SPECIES_EMOJIS: {},
    });
    vm.runInContext(`function renderPcLine(pokemon) {
      ${extract(indexSource, '      const lineFor = (pokemon) => {', '\n      const pageEmbed =')}
      return lineFor(pokemon);
    }`, ctx);
    assert.match(ctx.renderPcLine({
      name: 'Primal Groudon', form_slug: 'groudon-primal', is_shiny: 1,
      rarity: 'Shiny', dex_number: 7574, count: 1,
    }), /7574 .*<:7574:1562183791110393917>/);
    assert.equal(ctx.getPokemonSpriteEmoji({ form_slug: 'groudon-primal' }), '<:custom:123456789012345678>');
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE variant = 'shiny'")
      .run('<:newcustom:123456789012345679>');
    ctx.migrateShinyPrimalGroudonEmoji();
    assert.equal(db.prepare("SELECT emoji FROM pokemon_admin_emojis WHERE variant = 'shiny'").get().emoji,
      '<:newcustom:123456789012345679>');
    db.exec('DELETE FROM migration_flags');
    ctx.migrateShinyPrimalGroudonEmoji();
    assert.equal(db.prepare("SELECT emoji FROM pokemon_admin_emojis WHERE variant = 'shiny'").get().emoji,
      '<:newcustom:123456789012345679>');
  } finally {
    db.close();
  }
});

test('admin factionpoints adds and removes points without overdrawing', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE user_factions (user_id TEXT PRIMARY KEY, points INTEGER NOT NULL);');
  const id = '123456789012345678';
  db.prepare('INSERT INTO user_factions VALUES (?, ?)').run(id, 5000);
  const replies = [];
  const ctx = vm.createContext({
    command: 'admin',
    subtype: 'factionpoints',
    args: [],
    PREFIX: '.',
    db,
    parseAmount: require('../amounts').parseAmount,
    getUserFaction: (userId) => {
      const row = db.prepare('SELECT points FROM user_factions WHERE user_id = ?').get(userId);
      return row && { ...row, team: { emoji: 'team' } };
    },
    message: { reply: async (reply) => { replies.push(reply); return reply; } },
  });
  const code = extract(indexSource,
    "      if (command === 'admin' && subtype === 'factionpoints')",
    "\n      if (command === 'admin' && subtype === 'servers')");
  vm.runInContext(`async function run() { ${code} }`, ctx);
  try {
    ctx.args = ['factionpoints', `<@${id}>`, '-2k'];
    await ctx.run();
    assert.equal(db.prepare('SELECT points FROM user_factions WHERE user_id = ?').get(id).points, 3000);
    assert.match(replies.at(-1).content, /Removed \*\*2,000 faction points\*\*/);
    ctx.args = ['factionpoints', id, '-3001'];
    await ctx.run();
    assert.match(replies.at(-1), /Maximum removable: \*\*3,000 faction points\*\*/);
    assert.equal(db.prepare('SELECT points FROM user_factions WHERE user_id = ?').get(id).points, 3000);
    ctx.args = ['factionpoints', id, '-3000'];
    await ctx.run();
    assert.equal(db.prepare('SELECT points FROM user_factions WHERE user_id = ?').get(id).points, 0);
    ctx.args = ['factionpoints', id, '1k'];
    await ctx.run();
    assert.match(replies.at(-1).content, /Added \*\*1,000 faction points\*\*/);
    ctx.args = ['factionpoints', id, '0'];
    await ctx.run();
    assert.match(replies.at(-1), /Usage/);
    ctx.args = ['factionpoints', '987654321098765432', '-1'];
    await ctx.run();
    assert.match(replies.at(-1), /must join a faction/);
  } finally {
    db.close();
  }
});

test('admin currency removals reject overdrafts and report the maximum', async () => {
  const balances = { coins: 1200, patreon_tokens: 4, vote_coins: 7 };
  const replies = [];
  const id = '123456789012345678';
  const ctx = vm.createContext({
    subtype: '', action: '', args: [], target: { id }, rawTargetId: id,
    PREFIX: '.', EMOJIS: { pokecoin: 'coin', patreonToken: 'token', votecoin: 'vote' },
    getUser: () => balances,
    incrementUser: (_id, increments) => {
      for (const [field, value] of Object.entries(increments)) balances[field] += value;
      return balances;
    },
    parseAmount: require('../amounts').parseAmount,
    message: { reply: async (reply) => { replies.push(reply); return reply; } },
  });
  const code = extract(indexSource,
    "      if (['coin', 'coins', 'pkc'].includes(subtype))",
    "\n      if (subtype === 'item')");
  vm.runInContext(`async function run() { ${code} }`, ctx);
  for (const [subtype, action, field, amount, expected] of [
    ['coins', '', 'coins', '-1201', '1,200 PokéCoins'],
    ['token', '', 'patreon_tokens', '-5', '4 Patreon tokens'],
    ['vote', 'coin', 'vote_coins', '-8', '7 Vote Coins'],
  ]) {
    ctx.subtype = subtype;
    ctx.action = action;
    ctx.args = subtype === 'vote' ? ['vote', 'coin', id, amount] : [subtype, id, amount];
    const before = balances[field];
    await ctx.run();
    assert.match(replies.at(-1), /Maximum removable/);
    assert.ok(replies.at(-1).includes(expected));
    assert.equal(balances[field], before);
    ctx.args[ctx.args.length - 1] = `-${before}`;
    await ctx.run();
    assert.equal(balances[field], 0);
  }
});

test('admin research and item currency removals report the available amount', async () => {
  const balances = { research_points: 9, fishing_tokens: 3 };
  const replies = [];
  const id = '123456789012345678';
  const ctx = vm.createContext({
    command: 'admin', subtype: 'research', action: 'points', args: [],
    target: { id }, PREFIX: '.', EMOJIS: {}, RESEARCH_POINT_EMOJI: 'research',
    getUser: () => balances,
    incrementUser: (_id, increments) => {
      for (const [field, value] of Object.entries(increments)) balances[field] += value;
      return balances;
    },
    parseAmount: require('../amounts').parseAmount,
    message: { mentions: { users: { first: () => null } }, reply: async (reply) => { replies.push(reply); return reply; } },
  });
  const research = extract(indexSource,
    "      if (command === 'admin' && subtype === 'research' && action === 'points')",
    "\n      if (command === 'admin' && subtype === 'balance')");
  const item = extract(indexSource,
    "      if (subtype === 'item')",
    "\n      if (['pokemon', 'mon', 'p'].includes(subtype))");
  vm.runInContext(`async function research() { ${research} } async function item() { ${item} }`, ctx);
  ctx.args = ['research', 'points', id, '-10'];
  await ctx.research();
  assert.match(replies.at(-1), /Maximum removable: \*\*9 Research Points\*\*/);
  assert.equal(balances.research_points, 9);
  ctx.subtype = 'item';
  ctx.args = ['item', id, 'fishingtoken', '-4'];
  await ctx.item();
  assert.match(replies.at(-1), /Maximum removable: \*\*3x fishingtoken\*\*/);
  assert.equal(balances.fishing_tokens, 3);
});

test('admin emoji command resolves names, variants, and dex numbers', async () => {
  const writes = [];
  const replies = [];
  const form = { id: 1, name: 'Iron Bundle', slug: 'iron-bundle' };
  const context = vm.createContext({
    command: 'admin', PREFIX: '.', args: [],
    message: { reply: async (value) => { replies.push(value); return value; } },
    resolvePokemonForm: (query) => ['Iron Bundle', '991', '1991', '9991'].includes(query) ? form : null,
    getDexQueryMarketVariant: (_form, query) => query === '991' ? 'normal' : query === '1991' ? 'shiny' : query === '9991' ? 'golden' : null,
    setPokemonSpriteEmoji: (id, variant, emoji) => { writes.push({ id, variant, emoji }); return form; },
    getPokemonSpriteEmojiOverrides: () => [],
    refreshPokemonSpriteEmojis: () => {},
  });
  const code = extract(indexSource,
    "      if (command === 'admin' && args.length >= 2",
    "\n      if (command === 'admin' && subtype === 'factionpoints')");
  vm.runInContext(`async function run() {
    const subtype = args[0]?.toLowerCase(); const action = args[1]?.toLowerCase(); ${code}
  }`, context);
  const emoji = '<:Bundle:123456789012345678>';
  for (const [args, variant] of [
    [['Iron', 'Bundle', 'emoji', emoji], 'normal'],
    [['shiny', 'Iron', 'Bundle', 'emoji', emoji], 'shiny'],
    [['shiny', '991', 'emoji', emoji], 'shiny'],
    [['1991', 'emoji', emoji], 'shiny'],
    [['9991', 'emoji', emoji], 'golden'],
  ]) {
    context.args = args;
    await context.run();
    assert.equal(writes.at(-1).variant, variant);
  }
  const count = writes.length;
  context.args = ['golden', '1991', 'emoji', emoji];
  await context.run();
  assert.match(replies.at(-1), /does not match/);
  context.args = ['Iron', 'Bundle', 'emoji', 'nope'];
  await context.run();
  assert.match(replies.at(-1), /Usage/);
  context.args = ['Iron', 'Bundle', 'emoji'];
  await context.run();
  assert.match(replies.at(-1), /Usage/);
  assert.equal(writes.length, count);
});
