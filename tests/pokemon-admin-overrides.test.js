const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function cacheSpriteEmoji(cache, raw) {
  const [, name, id] = raw.match(/^<:([^:]+):(\d+)>$/);
  cache.set(id, { id, name, available: true, toString: () => raw });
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
    assert.equal(rows.find((row) => row.variant === 'normal').emoji, '<:991:123456789012345678>');
    assert.equal(rows.find((row) => row.variant === 'shiny').emoji, '<a:1991:123456789012345679>');
    assert.equal(rows.find((row) => row.variant === 'golden').emoji, '<:9991:123456789012345680>');
    assert.equal(db.prepare("SELECT emoji FROM pokemon_admin_emojis WHERE variant = 'shiny'").get().emoji,
      '<a:ShinyBundle:123456789012345679>');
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

test('Golden Gimmighoul uses the configured animated sprite', () => {
  const { getGoldenSpriteUrl, setGoldenSpriteOverrides } = require('../golden-pokemon');
  setGoldenSpriteOverrides([]);
  assert.equal(
    getGoldenSpriteUrl(999, 'gimmighoul'),
    'https://res.cloudinary.com/apffqia5/image/upload/v1796667017/golden_gimmighoul.gif'
  );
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
  vm.runInContext(`async function run() { ${extract(indexSource, "      if (command === 'admin' && subtype === 'pokemon' && action === 'sprite') {", "\n      if (command === 'admin' && subtype === 'research' && action === 'points')")} }`, context);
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
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Iron Bundle' }), '<:991:1581369347593609226>');
});

test('new normal sprites cover species 1 to 200 without replacing other variants or forms', () => {
  const context = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const catalog = require('../data/pokemon-catalog.json')
    .filter((pokemon) => pokemon.is_default && pokemon.species_id <= 200);
  assert.equal(catalog.length, 200);
  for (const pokemon of catalog) {
    const number = String(pokemon.species_id).padStart(3, '0');
    assert.match(context.getPokemonSpriteEmoji({ name: pokemon.name, form_slug: pokemon.slug }),
      new RegExp(`^<:${number}:\\d+>$`), pokemon.name);
  }
  for (const [name, expected] of [
    ['Bulbasaur', '<:001:1581334372668416210>'],
    ['Nidoran F', '<:029:1581334322101883043>'],
    ['Graveler', '<:075:1581334213540450406>'],
    ['Golem', '<:076:1581334210239668355>'],
    ['Mr Mime', '<:122:1581334112541872169>'],
    ['Ditto', '<:132:1581334082334363709>'],
    ['Misdreavus', '<:200:1581333903803813979>'],
  ]) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), expected);
  }
  assert.notEqual(context.getPokemonSpriteEmoji({ name: 'Bulbasaur', form_slug: 'bulbasaur-special' }),
    '<:001:1581334372668416210>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Charizard', isShiny: true }), '<:1006:1573352654250184814>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Ivysaur', isGolden: true }), '<:9002:1566263087772991568>');
  context.refreshPokemonSpriteEmojis([
    { slug: 'bulbasaur', name: 'Bulbasaur', variant: 'normal', emoji: '<:custom:123456789012345678>' },
  ]);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Bulbasaur' }), '<:custom:123456789012345678>');
});

test('new normal sprites cover the supplied species from 201 to 500', () => {
  const context = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const catalog = require('../data/pokemon-catalog.json').filter((pokemon) =>
    pokemon.is_default && pokemon.species_id >= 201 && pokemon.species_id <= 500
  );
  assert.equal(catalog.length, 300);
  for (const pokemon of catalog) {
    const expected = new RegExp(`^<:${pokemon.species_id}:158134\\d+>$`);
    for (const lookup of [
      { name: pokemon.name },
      { form_slug: pokemon.slug },
      { name: pokemon.name, form_slug: pokemon.slug },
    ]) {
      assert.match(context.getPokemonSpriteEmoji(lookup), expected, pokemon.name);
    }
  }
  for (const [name, expected] of [
    ['Unown', '<:201:1581344130884304986>'],
    ['Ho-Oh', '<:250:1581345002796220558>'],
    ['Skitty', '<:300:1581348384227336292>'],
    ['Deoxys', '<:386:1581348155797278790>'],
    ['Bastiodon', '<:411:1581348079657812149>'],
    ['Glameow', '<:431:1581348010867171420>'],
    ['Mime Jr.', '<:439:1581347981922410566>'],
    ['Giratina', '<:487:1581349016346820688>'],
    ['Emboar', '<:500:1581348986344968273>'],
  ]) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), expected);
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Deoxys Attack' }), '<:7501:1568037657450389664>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Piplup', isShiny: true }), '<:1393:1573354901101350912>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Piplup', isGolden: true }), '<:9393:1569731123251122196>');
  context.refreshPokemonSpriteEmojis([
    { slug: 'piplup', name: 'Piplup', variant: 'normal', emoji: '<:custom:123456789012345678>' },
  ]);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Piplup' }), '<:custom:123456789012345678>');
});

test('sprites 412 to 430 use the supplied IDs without affecting other variants', () => {
  const context = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const ids = [
    '1581348076096848004', '1581348073647509544', '1581348071323996230',
    '1581348068735852584', '1581348066366328982', '1581348064059326565',
    '1581348061702258829', '1581348058816585789', '1581348056891134112',
    '1581348054320152667', '1581348051732144128', '1581348049601695925',
    '1581348046833193160', '1581348036221739018', '1581348033629786353',
    '1581348031029059614', '1581348028823117824', '1581348024905498654',
    '1581348013111246989',
  ];
  const forms = require('../data/pokemon-catalog.json').filter((pokemon) =>
    pokemon.is_default && pokemon.species_id >= 412 && pokemon.species_id <= 430
  );
  assert.equal(forms.length, ids.length);
  for (const pokemon of forms) {
    const expected = `<:${pokemon.species_id}:${ids[pokemon.species_id - 412]}>`;
    assert.equal(context.getPokemonSpriteEmoji({ name: pokemon.name }), expected, pokemon.name);
    assert.equal(context.getPokemonSpriteEmoji({ form_slug: pokemon.slug }), expected, pokemon.name);
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Wormadam' }), '<:413:1581348073647509544>');
  assert.notEqual(context.getPokemonSpriteEmoji({ name: 'Wormadam Sandy' }), '<:413:1581348073647509544>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Drifloon', isShiny: true }), '<:1425:1562183820562931813>');
});

test('new normal sprites cover species 501 to 999 and preserve forms and variants', () => {
  const context = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const catalog = require('../data/pokemon-catalog.json').filter((pokemon) =>
    pokemon.is_default && pokemon.species_id >= 501 && pokemon.species_id <= 999
  );
  assert.equal(catalog.length, 499);
  for (const pokemon of catalog) {
    const expected = new RegExp(`^<:${pokemon.species_id}:158\\d+>$`);
    for (const lookup of [
      { name: pokemon.name },
      { name: pokemon.species_name },
      { form_slug: pokemon.slug },
      { name: pokemon.name, form_slug: pokemon.slug },
    ]) {
      assert.match(context.getPokemonSpriteEmoji(lookup), expected, pokemon.name);
    }
  }
  for (const [name, expected] of [
    ['Oshawott', '<:501:1581366885671239801>'],
    ['Basculin', '<:550:1581367010372362272>'],
    ['Keldeo Ordinary', '<:647:1581368339765264579>'],
    ['Flabebe', '<:669:1581368402251878496>'],
    ['Type: Null', '<:772:1581368690316681316>'],
    ["Sirfetch'd", '<:865:1581368973616746596>'],
    ['Mr. Rime', '<:866:1581368976041316372>'],
    ['Tatsugiri', '<:978:1581369313204375633>'],
    ['Dudunsparce', '<:982:1581369323656577134>'],
    ['Gimmighoul', '<:999:1581369376458801312>'],
  ]) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), expected, name);
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Keldeo Resolute' }), '<:7600:1568037585685577728>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Keldeo Ordinary', isShiny: true }), '<:1647:1562188366391541903>');
  assert.equal(context.getPokemonSpriteEmoji({ form_slug: 'pumpkaboo-average', isGolden: true }), '<:9710:1566263123948609618>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Litten', isGolden: true }), '<:9725:1569731124777717823>');
  context.refreshPokemonSpriteEmojis([
    { slug: 'oshawott', name: 'Oshawott', variant: 'normal', emoji: '<:custom:123456789012345678>' },
  ]);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Oshawott' }), '<:custom:123456789012345678>');
});

test('supplied sprite emojis appear in Dex entries without replacing other variants or forms', () => {
  const cache = new (require('discord.js').Collection)();
  const context = vm.createContext({
    client: { emojis: { cache } },
    EMOJIS: { golden: '[golden]' }, RARITY_EMOJIS: { common: '[common]', shiny: '[shiny]' },
    getDisplayRarity: (_rarity, _name, shiny) => shiny ? 'Shiny' : 'Common',
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getPokedexEntryEmojis(', '\nfunction getRarityEmojis('), context);
  const sprites = [
    ['Ivysaur', 2, '<:002:1581334390540083421>'],
    ['Venusaur', 3, '<:003:1581334381174464532>'],
    ['Charmeleon', 5, '<:005:1581334376896012438>'],
    ['Charizard', 6, '<:006:1581334374853509320>'],
    ['Wartortle', 8, '<:008:1581334368968908930>'],
    ['Blastoise', 9, '<:009:1581334365387100301>'],
    ['Caterpie', 10, '<:010:1581334363604254760>'],
    ['Metapod', 11, '<:011:1581334361524011111>'],
    ['Butterfree', 12, '<:012:1581334358953033728>'],
    ['Weedle', 13, '<:013:1581334356918665277>'],
    ['Kakuna', 14, '<:014:1581334355136090153>'],
    ['Beedrill', 15, '<:015:1581334352732753920>'],
    ['Pidgey', 16, '<:016:1581334350346059786>'],
    ['Pidgeotto', 17, '<:017:1581334348563480708>'],
    ['Pidgeot', 18, '<:018:1581334346718117978>'],
    ['Rattata', 19, '<:019:1581334344130232340>'],
    ['Raticate', 20, '<:020:1581334341982752798>'],
    ['Gastly', 92, '<:092:1581334175221420073>'],
    ['Haunter', 93, '<:093:1581334173342507079>'],
    ['Gengar', 94, '<:094:1581334170494312560>'],
    ['Dragonair', 148, '<:148:1581334036595482795>'],
    ['Girafarig', 203, '<:203:1581344125901611179>'],
    ['Feebas', 349, '<:349:1581348250882150561>'],
    ['Carbink', 703, '<:703:1581368488927174666>'],
    ['Toxel', 848, '<:848:1581368911356493966>'],
    ['Charcadet', 935, '<:935:1581369202000793620>'],
    ['Armarouge', 936, '<:936:1581369204597063873>'],
    ['Ceruledge', 937, '<:937:1581369206841151498>'],
  ];
  for (const [, , emoji] of sprites) cacheSpriteEmoji(cache, emoji);
  cacheSpriteEmoji(cache, '<:1148:1576986260751515781>');
  for (const [name, dex_number, emoji] of sprites) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), emoji, name);
    assert.equal(context.getPokedexEntryEmojis({ name, rarity: 'Common', dex_number }), `[common] ${emoji}`, name);
  }
  const shinyDragonair = { name: 'Dragonair', rarity: 'Common', is_shiny: 1, dex_number: 1148 };
  assert.equal(context.getPokedexEntryEmojis(shinyDragonair), '[shiny] <:1148:1576986260751515781>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Ivysaur', isGolden: true }), '<:9002:1566263087772991568>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Charizard', isShiny: true }), '<:1006:1573352654250184814>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Gastly', isShiny: true }), '<:1092:1573347794121523250>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Caterpie', isShiny: true }), '<:1010:1567600502542176386>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Weedle', isGolden: true }), '<:9013:1566263091010871337>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Venusaur Mega' }), '');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Gengar Mega' }), '');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Blastoise Mega' }), '');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Beedrill Mega' }), '');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Rattata Alola' }), '');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Raticate Alola' }), '');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Butterfree Gmax' }), '<:7166:1581359678917709824>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Gengar Gmax' }), '<:7151:1581359287806992525>');
});

test('Dex entries retain supplied sprites when names have multiple aliases', () => {
  const cache = new (require('discord.js').Collection)();
  const context = vm.createContext({
    client: { emojis: { cache } },
    EMOJIS: { golden: '[golden]' },
    RARITY_EMOJIS: { common: '[common]', shiny: '[shiny]' },
    getDisplayRarity: (rarity, name, shiny) => shiny ? 'Shiny' : rarity,
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getPokedexEntryEmojis(', '\nfunction getRarityEmojis('), context);
  for (const [name, shiny, expected] of [
    ['Smeargle', true, '<:1235:1580946077043916930>'],
    ['Kyogre Primal', false, '<:7583:1580946072501616770>'],
    ['Primal Kyogre', false, '<:7583:1580946072501616770>'],
    ['Greninja Ash', true, '<:7541:1580946063097860146>'],
    ['Ash Greninja', true, '<:7541:1580946063097860146>'],
  ]) {
    cacheSpriteEmoji(cache, expected);
    const rarity = shiny ? '[shiny]' : '[common]';
    assert.equal(context.getPokedexEntryEmojis({ name, rarity: 'Common', is_shiny: shiny }), `${rarity} ${expected}`);
  }
});

test('World Boss buttons recognize local Discord.js guild emojis without external emoji permission', () => {
  const { Client, Collection, GuildEmoji, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField } = require('discord.js');
  const discordClient = new Client({ intents: [] });
  const makeEmoji = (name, id, guildId, available = true) =>
    new GuildEmoji(discordClient, { name, id, available }, { id: guildId });
  const muk = makeEmoji('89', '1581334182553067631', 'home');
  const externalSmeargle = makeEmoji('235', '1580000000000000001', 'other');
  const localSmeargle = makeEmoji('235', '1580000000000000002', 'home');
  const override = makeEmoji('custommuk', '1580000000000000003', 'home');
  const cache = new Collection([muk, externalSmeargle, localSmeargle, override].map((emoji) => [emoji.id, emoji]));
  const context = vm.createContext({
    client: { user: {}, emojis: { cache } }, PermissionsBitField, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    getPokemonSpriteDexNumber: (pokemon) => pokemon.pokemon_id,
    isWorldBossTeamFainted: () => false,
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getWorldBossPokemonButtonEmoji(', '\nfunction createWorldBossPlayerMoveRows('), context);
  const channel = { guildId: 'home', permissionsFor: () => ({ has: () => false }) };
  const team = [
    { id: 1, team_slot: 1, pokemon_id: 89, name: 'Muk' },
    { id: 2, team_slot: 2, pokemon_id: 235, name: 'Smeargle' },
  ];
  const emojis = (rows) => rows[0].toJSON().components.map((button) => button.emoji.id);
  assert.deepEqual(emojis(context.createWorldBossSelectRows(1, team, channel)), [muk.id, localSmeargle.id]);
  assert.deepEqual(emojis(context.createWorldBossPlayerSelectRows(1, team, new Set(), new Map(), channel)), [muk.id, localSmeargle.id]);
  assert.deepEqual(emojis(context.createWorldBossSwitchRows(1, team, 1, new Set(), channel)), [localSmeargle.id]);
  context.refreshPokemonSpriteEmojis([{ slug: 'muk', name: 'Muk', variant: 'normal', emoji: override.toString() }]);
  assert.equal(context.getWorldBossPokemonButtonEmoji(team[0], channel), override.toString());
  localSmeargle.available = false;
  assert.equal(context.getWorldBossPokemonButtonEmoji(team[1], channel), '❔');
  const externalAllowed = { ...channel, permissionsFor: () => ({ has: () => true }) };
  assert.equal(context.getWorldBossPokemonButtonEmoji(team[1], externalAllowed), externalSmeargle.toString());
  discordClient.destroy();
});

test('World Boss buttons use existing application emojis when server sprites are unavailable', () => {
  const { Collection, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField } = require('discord.js');
  const emoji = (name, id) => ({ id, name, available: true, toString: () => `<:${name}:${id}>` });
  const appEmojis = new Collection([
    ['1580000000000000010', emoji('001', '1580000000000000010')],
    ['1580000000000000011', emoji('1001', '1580000000000000011')],
    ['1580000000000000012', emoji('9001', '1580000000000000012')],
  ]);
  const context = vm.createContext({
    client: { user: {}, emojis: { cache: new Collection() }, application: { emojis: { cache: appEmojis } } },
    PermissionsBitField, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    getPokemonSpriteDexNumber: (_pokemon, shiny, golden) => golden ? 9001 : shiny ? 1001 : 1,
    isWorldBossTeamFainted: () => false,
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getWorldBossPokemonButtonEmoji(', '\nfunction createWorldBossPlayerMoveRows('), context);
  const channel = { guildId: 'home', permissionsFor: () => ({ has: () => false }) };
  const team = [
    { id: 1, pokemon_id: 1, team_slot: 1, name: 'Bulbasaur' },
    { id: 2, pokemon_id: 1, team_slot: 2, name: 'Bulbasaur', is_shiny: 1 },
    { id: 3, pokemon_id: 1, team_slot: 3, name: 'Bulbasaur', is_golden: 1 },
  ];
  const ids = (rows) => rows[0].toJSON().components.map((button) => button.emoji.id);
  assert.deepEqual(ids(context.createWorldBossSelectRows(1, team, channel)), ['1580000000000000010', '1580000000000000011', '1580000000000000012']);
  assert.deepEqual(ids(context.createWorldBossPlayerSelectRows(1, team, new Set(), new Map(), channel)), ['1580000000000000010', '1580000000000000011', '1580000000000000012']);
  assert.deepEqual(ids(context.createWorldBossSwitchRows(1, team, 1, new Set(), channel)), ['1580000000000000011', '1580000000000000012']);
  appEmojis.get('1580000000000000011').available = false;
  assert.equal(context.getWorldBossPokemonButtonEmoji(team[1], channel), '❔');
});

test('World Boss application emoji refresh shares requests and removes deleted emojis', async () => {
  const { Collection } = require('discord.js');
  const cache = new Collection([['old', { id: 'old' }], ['current', { id: 'current' }]]);
  let fetches = 0;
  let finish;
  let now = 1_000_000;
  const context = vm.createContext({
    client: { application: { emojis: { cache, fetch: () => {
      fetches++;
      return new Promise((resolve) => { finish = resolve; });
    } } } },
    Date: { now: () => now }, console,
  });
  vm.runInContext(extract(indexSource, 'let worldBossApplicationEmojiFetch =',
    '\nasync function startWorldBossBattle('), context);
  const first = context.refreshWorldBossApplicationEmojis();
  const second = context.refreshWorldBossApplicationEmojis();
  assert.equal(fetches, 1);
  finish(new Collection([['current', cache.get('current')]]));
  await Promise.all([first, second]);
  assert.equal(cache.has('old'), false);
  await context.refreshWorldBossApplicationEmojis();
  assert.equal(fetches, 1);
  now += 5 * 60 * 1000;
  const next = context.refreshWorldBossApplicationEmojis();
  assert.equal(fetches, 2);
  finish(new Collection([['current', cache.get('current')]]));
  await next;
});

test('Dex and World Boss resolve uploaded sprites by variant and prefer usable local emojis', () => {
  const { Collection, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField } = require('discord.js');
  const emoji = (name, id, guildId, available = true) => ({
    name, id, guild: { id: guildId }, available, toString: () => `<:${name}:${id}>`,
  });
  const cache = new Collection([
    ['10', emoji('001', '10', 'other')],
    ['1581334372668416210', emoji('001', '1581334372668416210', 'home')],
    ['12', emoji('1001', '12', 'home')],
    ['1562255800372699228', emoji('9001', '1562255800372699228', 'home')],
    ['14', emoji('7001', '14', 'home')],
    ['15', emoji('7002', '15', 'home', false)],
    ['1581359809788383424', emoji('7241', '1581359809788383424', 'home')],
    ['1581359812250435624', emoji('7242', '1581359812250435624', 'home')],
    ['1581403354322702467', emoji('7241', '1581403354322702467', 'home')],
    ['1581403352363962418', emoji('7242', '1581403352363962418', 'home')],
  ]);
  const channel = { guildId: 'home', permissionsFor: () => ({ has: () => false }) };
  const context = vm.createContext({
    client: { user: {}, emojis: { cache } },
    PermissionsBitField, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    EMOJIS: { golden: '[golden]' },
    RARITY_EMOJIS: { common: '[common]', shiny: '[shiny]' },
    getDisplayRarity: (rarity, name, shiny) => shiny ? 'Shiny' : rarity,
    getPokemonDexNumbers: () => new Map([
      [1, { dexNumber: 1, shinyDexNumber: 1001 }],
      [10001, { dexNumber: 7001, shinyDexNumber: 7002 }],
    ]),
    getGoldenDexNumber: (speciesId, slug) => speciesId === 1 && slug === 'bulbasaur' ? 9001 : null,
    db: { prepare: (sql) => sql.includes('WHERE id = ?')
      ? { get: (id) => id === 1 ? { species_id: 1, slug: 'bulbasaur' } : { species_id: 1, slug: 'bulbasaur-mega' } }
      : { all: () => [] } },
    getItemEmoji: () => '',
    isWorldBossTeamFainted: () => false,
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getPokedexEntryEmojis(', '\nfunction getRarityEmojis('), context);
  vm.runInContext(extract(indexSource, 'let marketDexNumbersByFormId =', '\nfunction getMarketListingEmojis('), context);
  vm.runInContext(extract(indexSource, 'function getWorldBossPokemonButtonEmoji(', '\nfunction createWorldBossPlayerMoveRows('), context);

  const pokemon = { pokemon_id: 1, name: 'Bulbasaur', form_slug: 'bulbasaur', rarity: 'Common', team_slot: 1 };
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, dex_number: 1 }, channel),
    '[common] <:001:1581334372668416210>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }, channel), '[shiny] <:1001:12>');
  assert.equal(context.getWorldBossPokemonButtonEmoji({ ...pokemon, is_shiny: 1 }, channel), '<:1001:12>');
  assert.equal(context.getWorldBossPokemonButtonEmoji({ ...pokemon, is_golden: 1 }, channel),
    '<:9001:1562255800372699228>');
  const form = { pokemon_id: 10001, name: 'Unknown Mega', form_slug: 'bulbasaur-mega' };
  assert.equal(context.getWorldBossPokemonButtonEmoji(form, channel), '❔');
  assert.equal(context.getWorldBossPokemonButtonEmoji({ ...form, is_shiny: 1 }, channel), '❔');
  cache.set('1580000000000000016', emoji('7002', '1580000000000000016', 'home'));
  const [row] = context.createWorldBossSelectRows(42, [{ ...form, is_shiny: 1, team_slot: 1 }], channel);
  assert.equal(row.toJSON().components[0].emoji.name, '❔');
  const appletun = { name: 'Appletun Gmax', form_slug: 'appletun-gmax', rarity: 'Common', dex_number: 7241 };
  assert.equal(context.getPokedexEntryEmojis(appletun, channel), '[common] <:7241:1581403354322702467>');
  assert.equal(context.getWorldBossPokemonButtonEmoji(appletun, channel), '<:7241:1581403354322702467>');
  const shinyAppletun = { ...appletun, dex_number: 7242, is_shiny: 1 };
  assert.equal(context.getPokedexEntryEmojis(shinyAppletun, channel), '[shiny] <:7242:1581403352363962418>');
  assert.equal(context.getWorldBossPokemonButtonEmoji(shinyAppletun, channel), '<:7242:1581403352363962418>');

  cache.set('99', emoji('override', '99', 'home'));
  context.refreshPokemonSpriteEmojis([
    { slug: 'bulbasaur', name: 'Bulbasaur', variant: 'shiny', emoji: '<:override:99>' },
    { slug: 'bulbasaur', name: 'Bulbasaur', variant: 'normal', emoji: '<:stale:999>' },
  ]);
  assert.equal(context.getPokemonSpriteEmoji({ ...pokemon, is_shiny: 1 }, channel), '<:override:99>');
  assert.equal(context.getWorldBossPokemonButtonEmoji({ ...pokemon, is_shiny: 1 }, channel), '<:override:99>');
  assert.equal(context.getWorldBossPokemonButtonEmoji(pokemon, channel), '<:001:1581334372668416210>');
});

test('Pokédex entries display rarity before the correct variant sprite', () => {
  const { Collection } = require('discord.js');
  const cachedEmojis = new Collection([
    ['001', '111'], ['1001', '222'], ['9001', '333'], ['9999', '444'],
    ['override', '555'], ['7239', '1581359807255027854'], ['7176', '1581359694314741780'],
    ['7146', '1581359281809268776'], ['7151', '1581359287806992525'],
  ].map(([name, id]) => [id, {
    name, id, available: name !== '9999', toString: () => `<:${name}:${id}>`,
  }]));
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
    ['Hatterene Gmax', true, 7239, '[shiny gmax] <:7239:1581359807255027854>'],
    ['Lapras Gmax', true, 7176, '[shiny gmax] <:7176:1581359694314741780>'],
    ['Charizard Gmax', true, 7146, '[shiny gmax] <:7146:1581359281809268776>'],
    ['Gengar Gmax', false, 7151, '[gmax] <:7151:1581359287806992525>'],
  ]) {
    assert.equal(context.getPokedexEntryEmojis({ name, rarity: 'Common', is_shiny: shiny, dex_number: number }), expected);
  }
  const pokemon = { name: 'Unmapped', rarity: 'Common' };
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, dex_number: 1 }), '[common] <:001:111>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <:1001:222>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_golden: 1, dex_number: 9001 }), '[golden] <:9001:333>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, dex_number: 9999 }), '[common]');
  context.refreshPokemonSpriteEmojis([
    { slug: 'unmapped', name: 'Unmapped', variant: 'shiny', emoji: '<:override:555>' },
  ]);
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 1001 }), '[shiny] <:override:555>');
  assert.equal(context.getPokedexEntryEmojis({ ...pokemon, is_shiny: 1, dex_number: 8888 }), '[shiny] <:override:555>');
  Object.assign(context, {
    entries: [{ name: 'Hatterene Gmax', rarity: 'Common', species_id: 858, id: 10221,
      is_form: 1, is_shiny: 1, dex_number: 7239 }],
    caughtForms: new Set(), caughtByEntry: new Map(), seenEntries: new Set(),
    message: { channel: null },
  });
  vm.runInContext(extract(indexSource, '      const isDexEntryCaught =', '\n      const visibleDexEntries'), context);
  vm.runInContext(`function renderEntries() {
    ${extract(indexSource, '        const description = entries.map((pokemon) => {', '\n        const completionEntries =')}
    return description;
  }`, context);
  assert.equal(context.renderEntries(),
    '`7239` <:empty:1581300194723631164> [shiny gmax] <:7239:1581359807255027854> **Shiny Hatterene Gmax**');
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

test('reported Dex sprite migration replaces only known old normal overrides', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_admin_emojis VALUES
        ('spidops', 'normal', '<:918:1576030764955336704>'),
        ('gengar', 'normal', '<:094:1575284376072364062>'),
        ('eevee', 'normal', '<:133:1576363236935078041>'),
        ('eevee', 'shiny', '<:1133:1576984821329170494>'),
        ('joltik', 'normal', '<:custom:123456789012345678>');
    `);
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateReportedDexSpriteEmojis()', '\nmigrateReportedDexSpriteEmojis();'), ctx);
    ctx.migrateReportedDexSpriteEmojis();
    const get = db.prepare('SELECT emoji FROM pokemon_admin_emojis WHERE slug = ? AND variant = ?');
    assert.equal(get.get('spidops', 'normal').emoji, '<:918:1581369157805408326>');
    assert.equal(get.get('gengar', 'normal').emoji, '<:094:1581334170494312560>');
    assert.equal(get.get('eevee', 'normal').emoji, '<:133:1581334079058481203>');
    assert.equal(get.get('eevee', 'shiny').emoji, '<:1133:1576984821329170494>');
    assert.equal(get.get('joltik', 'normal').emoji, '<:custom:123456789012345678>');
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE slug = 'eevee' AND variant = 'normal'")
      .run('<:newcustom:123456789012345679>');
    ctx.migrateReportedDexSpriteEmojis();
    assert.equal(get.get('eevee', 'normal').emoji, '<:newcustom:123456789012345679>');
  } finally {
    db.close();
  }
});

test('Topaz and Turquoise sprite migration replaces only the previous emoji IDs', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_admin_emojis VALUES
        ('topaz-teddiursa', 'normal', '<:oldname:1573347758558023860>'),
        ('topaz-ursaring', 'normal', '<:10217:1573347754678296596>'),
        ('turquoise-rookidee', 'normal', '<:10821:1573347766271352903>'),
        ('turquoise-corvisquire', 'normal', '<:10822:1573347764157415474>'),
        ('turquoise-corviknight', 'normal', '<:10823:1573347761972060220>'),
        ('turquoise-rookidee', 'shiny', '<:custom:123456789012345678>');
    `);
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateTopazTurquoiseSpriteEmojis()', '\nmigrateTopazTurquoiseSpriteEmojis();'), ctx);
    ctx.migrateTopazTurquoiseSpriteEmojis();
    const get = db.prepare('SELECT emoji FROM pokemon_admin_emojis WHERE slug = ? AND variant = ?');
    for (const [slug, emoji] of [
      ['topaz-teddiursa', '<:10216:1581434243853328478>'],
      ['topaz-ursaring', '<:10217:1581434247988781257>'],
      ['turquoise-rookidee', '<:10821:1581434246139088997>'],
      ['turquoise-corvisquire', '<:10822:1581434239168155688>'],
      ['turquoise-corviknight', '<:10823:1581434241940586728>'],
    ]) assert.equal(get.get(slug, 'normal').emoji, emoji);
    assert.equal(get.get('turquoise-rookidee', 'shiny').emoji, '<:custom:123456789012345678>');
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE slug = 'topaz-ursaring' AND variant = 'normal'")
      .run('<:custom:123456789012345679>');
    ctx.migrateTopazTurquoiseSpriteEmojis();
    assert.equal(get.get('topaz-ursaring', 'normal').emoji, '<:custom:123456789012345679>');
    db.exec('DELETE FROM migration_flags');
    ctx.migrateTopazTurquoiseSpriteEmojis();
    assert.equal(get.get('topaz-ursaring', 'normal').emoji, '<:custom:123456789012345679>');
  } finally {
    db.close();
  }
});

test('new late species sprites resolve without changing other variants or Ogerpon forms', () => {
  const context = vm.createContext({
    EMOJIS: { golden: '[golden]' }, RARITY_EMOJIS: { legendary: '[legendary]' },
    getDisplayRarity: (rarity) => rarity,
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(extract(indexSource, 'function getPokedexEntryEmojis(', '\nfunction getRarityEmojis('), context);
  for (const [name, number, emoji] of [
    ['Munkidori', 8161, '<:8161:1581438656156012635>'],
    ['Fezandipiti', 8164, '<:8164:1581438676284612688>'],
    ['Ogerpon', 8167, '<:8167:1581438701328932966>'],
    ['Gouging Fire', 8176, '<:8176:1581438727446864012>'],
    ['Raging Bolt', 8179, '<:8179:1581438746279153796>'],
    ['Iron Boulder', 8182, '<:8182:1581438795830792255>'],
    ['Iron Crown', 8185, '<:8185:1581438828579782696>'],
    ['Terapagos', 8188, '<:8188:1581441180758188173>'],
  ]) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), emoji);
    assert.equal(context.getPokedexEntryEmojis({ name, rarity: 'Legendary', dex_number: number }), `[legendary] ${emoji}`);
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Raging Bolt', is_shiny: 1 }), '<:8305:1568037636113965236>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Iron Boulder', is_shiny: 1 }), '<:8307:1567600532833706005>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Ogerpon Wellspring Mask' }), '');
});

test('late species sprite migration replaces only known old normal overrides', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_admin_emojis VALUES
        ('raging-bolt', 'normal', '<:old:1568037638592663633>'),
        ('iron-boulder', 'normal', '<:8306:1567600534184001680>'),
        ('terapagos', 'normal', '<:8310:1562208130325151744>'),
        ('raging-bolt', 'shiny', '<:old:1568037638592663633>'),
        ('iron-crown', 'normal', '<:custom:123456789012345678>');
    `);
    const context = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateLateSpeciesSpriteEmojis()', '\nmigrateLateSpeciesSpriteEmojis();'), context);
    context.migrateLateSpeciesSpriteEmojis();
    const get = db.prepare('SELECT emoji FROM pokemon_admin_emojis WHERE slug = ? AND variant = ?');
    assert.equal(get.get('raging-bolt', 'normal').emoji, '<:8179:1581438746279153796>');
    assert.equal(get.get('iron-boulder', 'normal').emoji, '<:8182:1581438795830792255>');
    assert.equal(get.get('terapagos', 'normal').emoji, '<:8188:1581441180758188173>');
    assert.equal(get.get('raging-bolt', 'shiny').emoji, '<:old:1568037638592663633>');
    assert.equal(get.get('iron-crown', 'normal').emoji, '<:custom:123456789012345678>');
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE slug = 'terapagos' AND variant = 'normal'")
      .run('<:custom:123456789012345679>');
    context.migrateLateSpeciesSpriteEmojis();
    assert.equal(get.get('terapagos', 'normal').emoji, '<:custom:123456789012345679>');
  } finally {
    db.close();
  }
});

test('saved late species overrides migrate to supplied emojis without replacing custom variants', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
    `);
    const entries = [
      ['munkidori', '8161', '1576861775117287594', '<:8161:1581438656156012635>'],
      ['fezandipiti', '8164', '1576861823880274030', '<:8164:1581438676284612688>'],
      ['ogerpon', '8167', '1576861869376012299', '<:8167:1581438701328932966>'],
      ['gouging-fire', '8176', '1576861891014430760', '<:8176:1581438727446864012>'],
      ['raging-bolt', '8304', '1576120082680127649', '<:8179:1581438746279153796>'],
      ['iron-boulder', '8306', '1576984136210579627', '<:8182:1581438795830792255>'],
      ['iron-crown', '8308', '1576866790523277416', '<:8185:1581438828579782696>'],
    ];
    const insert = db.prepare('INSERT INTO pokemon_admin_emojis VALUES (?, ?, ?)');
    for (const [slug, number, oldId] of entries) insert.run(slug, 'normal', `<:${number}:${oldId}>`);
    insert.run('munkidori', 'shiny', '<:custom:123456789012345678>');
    insert.run('terapagos', 'normal', '<:custom:123456789012345679>');
    const context = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateLateSpeciesSavedSpriteEmojis()', '\nmigrateLateSpeciesSavedSpriteEmojis();'), context);
    context.migrateLateSpeciesSavedSpriteEmojis();
    const get = db.prepare('SELECT emoji FROM pokemon_admin_emojis WHERE slug = ? AND variant = ?');
    vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
    context.refreshPokemonSpriteEmojis(entries.map(([slug]) => ({
      slug, name: slug.replace(/-/g, ' '), variant: 'normal', emoji: get.get(slug, 'normal').emoji,
    })));
    for (const [slug, , , emoji] of entries) {
      assert.equal(get.get(slug, 'normal').emoji, emoji);
      assert.equal(context.getPokemonSpriteEmoji({ name: slug.replace(/-/g, ' ') }), emoji);
    }
    assert.equal(get.get('munkidori', 'shiny').emoji, '<:custom:123456789012345678>');
    assert.equal(get.get('terapagos', 'normal').emoji, '<:custom:123456789012345679>');
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE slug = 'munkidori' AND variant = 'normal'")
      .run('<:custom:123456789012345680>');
    db.exec('DELETE FROM migration_flags');
    context.migrateLateSpeciesSavedSpriteEmojis();
    assert.equal(get.get('munkidori', 'normal').emoji, '<:custom:123456789012345680>');
  } finally {
    db.close();
  }
});

test('Mew, Golden Gholdengo and Golden Porygon use their supplied Dex sprite emojis', () => {
  const cache = new (require('discord.js').Collection)();
  for (const emoji of ['<:151:1581334030593433710>', '<:7942:1581395818630484000>',
    '<:9137:1581409645631897762>']) cacheSpriteEmoji(cache, emoji);
  const ctx = vm.createContext({
    client: { emojis: { cache } },
    getDisplayRarity: (rarity) => rarity,
    EMOJIS: { golden: '[golden]' }, RARITY_EMOJIS: { common: '[common]' },
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  vm.runInContext(extract(indexSource, 'function getPokedexEntryEmojis(', '\nfunction getRarityEmojis('), ctx);
  assert.equal(ctx.getPokedexEntryEmojis({ name: 'Mew', form_slug: 'mew', rarity: 'Common', dex_number: 151 }),
    '[common] <:151:1581334030593433710>');
  assert.equal(ctx.getPokedexEntryEmojis({ name: 'Gholdengo', form_slug: 'gholdengo', is_golden: 1, dex_number: 7942 }),
    '[golden] <:7942:1581395818630484000>');
  assert.equal(ctx.getPokedexEntryEmojis({ name: 'Porygon', form_slug: 'porygon', is_golden: 1, dex_number: 9137 }),
    '[golden] <:9137:1581409645631897762>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Porygon', form_slug: 'porygon' }), '<:137:1581334063816638515>');
});

test('additional reported Dex sprite migration preserves unrelated overrides', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_admin_emojis VALUES
        ('galvantula', 'normal', '<:596:1575290595142926566>'),
        ('dreepy', 'normal', '<:885:1577235645812842528>'),
        ('dreepy', 'shiny', '<:custom:123456789012345678>');
    `);
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateAdditionalReportedDexSpriteEmojis()', '\nmigrateAdditionalReportedDexSpriteEmojis();'), ctx);
    ctx.migrateAdditionalReportedDexSpriteEmojis();
    const get = db.prepare('SELECT emoji FROM pokemon_admin_emojis WHERE slug = ? AND variant = ?');
    assert.equal(get.get('galvantula', 'normal').emoji, '<:596:1581367152869511331>');
    assert.equal(get.get('dreepy', 'normal').emoji, '<:885:1581369048900440165>');
    assert.equal(get.get('dreepy', 'shiny').emoji, '<:custom:123456789012345678>');
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE slug = 'dreepy' AND variant = 'normal'")
      .run('<:newcustom:123456789012345679>');
    ctx.migrateAdditionalReportedDexSpriteEmojis();
    assert.equal(get.get('dreepy', 'normal').emoji, '<:newcustom:123456789012345679>');
  } finally {
    db.close();
  }
});

test('reported Dex entries retain their supplied normal sprite IDs', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  for (const [name, number, id] of [
    ['Mew', '151', '1581334030593433710'],
    ['Galvantula', '596', '1581367152869511331'],
    ['Zorua', '570', '1581367088256123033'],
    ['Amaura', '698', '1581368474356285642'],
    ['Goomy', '704', '1581368491204939928'],
    ['Dreepy', '885', '1581369048900440165'],
    ['Farigiraf', '981', '1581369321081536573'],
  ]) {
    assert.equal(ctx.getPokemonSpriteEmoji({ name, dex_number: Number(number) }), `<:${number}:${id}>`);
  }
});

test('remaining reported Dex sprite migration replaces only the four normal overrides', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_admin_emojis VALUES
        ('zorua', 'normal', '<:old:123456789012345670>'),
        ('amaura', 'normal', '<:old:123456789012345671>'),
        ('goomy', 'normal', '<:old:123456789012345672>'),
        ('farigiraf', 'normal', '<:farigiraf:1578850525397389454>'),
        ('farigiraf', 'shiny', '<:custom:123456789012345678>'),
        ('porygon', 'normal', '<:custom:123456789012345678>');
    `);
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function migrateRemainingReportedDexSpriteEmojis()', '\nmigrateRemainingReportedDexSpriteEmojis();'), ctx);
    ctx.migrateRemainingReportedDexSpriteEmojis();
    const get = db.prepare('SELECT emoji FROM pokemon_admin_emojis WHERE slug = ? AND variant = ?');
    assert.equal(get.get('zorua', 'normal').emoji, '<:570:1581367088256123033>');
    assert.equal(get.get('amaura', 'normal').emoji, '<:698:1581368474356285642>');
    assert.equal(get.get('goomy', 'normal').emoji, '<:704:1581368491204939928>');
    assert.equal(get.get('farigiraf', 'normal').emoji, '<:981:1581369321081536573>');
    assert.equal(get.get('farigiraf', 'shiny').emoji, '<:custom:123456789012345678>');
    assert.equal(get.get('porygon', 'normal').emoji, '<:custom:123456789012345678>');
    vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
    ctx.refreshPokemonSpriteEmojis(db.prepare('SELECT slug, slug AS name, variant, emoji FROM pokemon_admin_emojis').all());
    for (const [slug, expected] of [
      ['zorua', '<:570:1581367088256123033>'],
      ['amaura', '<:698:1581368474356285642>'],
      ['goomy', '<:704:1581368491204939928>'],
      ['farigiraf', '<:981:1581369321081536573>'],
    ]) assert.equal(ctx.getPokemonSpriteEmoji({ name: slug, form_slug: slug }), expected);
    db.prepare("UPDATE pokemon_admin_emojis SET emoji = ? WHERE slug = 'farigiraf' AND variant = 'normal'")
      .run('<:newcustom:123456789012345679>');
    ctx.migrateRemainingReportedDexSpriteEmojis();
    assert.equal(get.get('farigiraf', 'normal').emoji, '<:newcustom:123456789012345679>');
  } finally {
    db.close();
  }
});

test('Mew never substitutes another emoji named 151 when its configured ID is unavailable', () => {
  const { Collection, PermissionsBitField } = require('discord.js');
  const wrong = { name: '151', guild: { id: 'home' }, available: true, toString: () => '<:151:1567608125257941102>' };
  const warnings = [];
  const ctx = vm.createContext({
    client: { user: {}, isReady: () => true, emojis: { cache: new Collection([['1567608125257941102', wrong]]) } },
    PermissionsBitField,
    console: { warn: (message) => warnings.push(message) },
  });
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  const channel = { guildId: 'home' };
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Mew', dex_number: 151 }, channel),
    '<:151:1581334030593433710>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Mew', dex_number: 151 }, channel),
    '<:151:1581334030593433710>');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /1581334030593433710/);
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
    "\n      if (command === 'admin' && (subtype === 'help' || args.length === 0))");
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

test('admin emoji multi matches pasted dex-named emojis and validates the whole batch', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, slug TEXT, name TEXT);
      CREATE TABLE pokemon_admin_emojis (slug TEXT, variant TEXT, emoji TEXT, PRIMARY KEY (slug, variant));
      INSERT INTO pokemon_forms VALUES (1, 'bulbasaur', 'Bulbasaur'), (2, 'iron-bundle', 'Iron Bundle');
    `);
    const forms = {
      1: { id: 1, name: 'Bulbasaur' },
      1001: { id: 1, name: 'Bulbasaur' },
      9991: { id: 2, name: 'Iron Bundle' },
    };
    const replies = [];
    let refreshes = 0;
    const errors = [];
    const ctx = vm.createContext({
      command: 'admin', PREFIX: '.', args: [], db,
      console: { error: (...args) => errors.push(args) },
      message: { reply: async (value) => { replies.push(value); return value; } },
      resolvePokemonForm: (number) => forms[Number(number)] || null,
      getDexQueryMarketVariant: (_form, number) => Number(number) === 1001 ? 'shiny'
        : Number(number) === 9991 ? 'golden' : 'normal',
      getPokemonSpriteEmojiOverrides: () => [],
      refreshPokemonSpriteEmojis: () => { refreshes++; },
    });
    vm.runInContext(extract(dbSource, 'function setPokemonSpriteEmoji(', '\nfunction getPokemonSpriteEmojiOverrides('), ctx);
    const code = extract(indexSource,
      "      if (command === 'admin' && subtype === 'emoji' && action === 'multi')",
      "\n      if (command === 'admin' && args.length >= 2");
    vm.runInContext(`async function run() {
      const subtype = args[0]?.toLowerCase(); const action = args[1]?.toLowerCase(); ${code}
    }`, ctx);
    const normal = '<:001:123456789012345678>';
    const shiny = '<a:1001:123456789012345679>';
    const golden = '<:9991:123456789012345680>';
    ctx.args = ['emoji', 'multi', `${normal}${shiny},`, golden];
    await ctx.run();
    assert.deepEqual(db.prepare('SELECT slug, variant, emoji FROM pokemon_admin_emojis ORDER BY variant').all(), [
      { slug: 'iron-bundle', variant: 'golden', emoji: golden },
      { slug: 'bulbasaur', variant: 'normal', emoji: normal },
      { slug: 'bulbasaur', variant: 'shiny', emoji: shiny },
    ]);
    assert.equal(refreshes, 1);
    assert.match(replies.at(-1), /Updated \*\*3\*\*/);

    for (const [input, error] of [
      ['', /Usage/],
      [`${normal} <:Bulbasaur:123456789012345678>`, /Usage/],
      [`${normal} <:888888:123456789012345678>`, /No Pokémon form/],
      [`${normal} <:01:123456789012345679>`, /More than one emoji/],
      ['<:00:123456789012345678>', /Invalid Pokédex number/],
    ]) {
      ctx.args = ['emoji', 'multi', input];
      await ctx.run();
      assert.match(replies.at(-1), error);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM pokemon_admin_emojis').get().count, 3);
      assert.equal(db.prepare("SELECT emoji FROM pokemon_admin_emojis WHERE variant = 'normal'").get().emoji, normal);
      assert.equal(refreshes, 1);
    }

    db.exec(`CREATE TRIGGER reject_shiny BEFORE UPDATE ON pokemon_admin_emojis
      WHEN NEW.variant = 'shiny' BEGIN SELECT RAISE(ABORT, 'rejected'); END;`);
    ctx.args = ['emoji', 'multi', '<:001:123456789012345681>', shiny];
    await ctx.run();
    assert.match(replies.at(-1), /No emojis were updated/);
    assert.match(errors[0][1].message, /rejected/);
    assert.equal(db.prepare("SELECT emoji FROM pokemon_admin_emojis WHERE variant = 'normal'").get().emoji, normal);
    assert.equal(refreshes, 1);
  } finally {
    db.close();
  }
});

test('admin emoji command resolves names, variants, and dex numbers', async () => {
  const writes = [];
  const replies = [];
  const form = { id: 1, name: 'Iron Bundle', slug: 'iron-bundle' };
  const megaForm = { id: 2, name: 'Mega Gengar', slug: 'gengar-mega' };
  const context = vm.createContext({
    command: 'admin', PREFIX: '.', args: [],
    message: { reply: async (value) => { replies.push(value); return value; } },
    resolvePokemonForm: (query) => query === 'Mega Gengar' ? megaForm
      : ['Iron Bundle', '991', '1991', '9991'].includes(query) ? form : null,
    isMega: require('../pokemon-dex-numbers').isMega,
    getDexQueryMarketVariant: (_form, query) => query === '991' ? 'normal' : query === '1991' ? 'shiny' : query === '9991' ? 'golden' : null,
    setPokemonSpriteEmoji: (id, variant, emoji) => { writes.push({ id, variant, emoji }); return id === 2 ? megaForm : form; },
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
  context.args = ['Mega', 'Gengar', 'emoji', emoji];
  await context.run();
  assert.match(replies.at(-1), /Updated the normal sprite emoji for \*\*Mega Gengar\*\*/);
  context.args = ['golden', '1991', 'emoji', emoji];
  await context.run();
  assert.match(replies.at(-1), /does not match/);
  context.args = ['Iron', 'Bundle', 'emoji', 'nope'];
  await context.run();
  assert.match(replies.at(-1), /Usage/);
  context.args = ['Iron', 'Bundle', 'emoji'];
  await context.run();
  assert.match(replies.at(-1), /Usage/);
  assert.equal(writes.length, count + 1);
});
