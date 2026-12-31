const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const Database = require('better-sqlite3');
const data = require('../exploreData');
const { getExclusiveEvolutionSpecies } = require('../exclusive-evolutions');
const renderer = require('../exploreRenderer');
const chests = require('../exploreChests');
const { isPaldeaEventOnlyEncounter } = require('../pokemon-regions');
const testLegacyMaps = (name, fn) => test(name, { skip: !data.EXPLORE_MAPS.fire && 'The standalone maps were replaced by the world map.' }, fn);

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');
function extract(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function patreonPerks() {
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const start = dbSource.indexOf('const NO_PATREON_PERKS =');
  const end = dbSource.indexOf('\nconst BASE_INCENSE_CHARGES', start);
  return vm.runInNewContext(`${dbSource.slice(start, end)}\n({ none: NO_PATREON_PERKS, tiers: PATREON_TIER_PERKS })`);
}

test('Explore chests spawn within reach, last 5–15 movements, and have one-time special rewards', () => {
  for (const value of [0, 0.1, 0.5, 0.999999]) {
    const chest = chests.spawnExploreChest(128, 128, 608, 608, 32, () => value);
    assert.ok(chest.x >= 0 && chest.x <= 608 && chest.y >= 0 && chest.y <= 608);
    assert.ok(Math.max(Math.abs(chest.x - 128), Math.abs(chest.y - 128)) <= 128);
    assert.ok(chest.x !== 128 || chest.y !== 128);
    assert.equal(chest.stepsRemaining, 5 + Math.floor(value * 11));
  }
  const basic = [{ field: 'repels', min: 1, max: 1 }];
  const select = (user, ...rolls) => chests.chooseExploreChestReward(user, basic, () => rolls.shift());
  const specialChance = chests.CHEST_SPECIAL_CHANCE;
  assert.equal(specialChance, 1 / 3000);
  assert.equal(select({}, 0).special, 'shiny');
  assert.equal(select({}, specialChance - Number.EPSILON).special, 'shiny');
  assert.equal(select({}, specialChance).special, 'amulet');
  assert.equal(select({}, 2 * specialChance - Number.EPSILON).special, 'amulet');
  for (const [roll, key, field] of [
    [2 * specialChance, 'scanner', 'explore_scanner'],
    [3 * specialChance, 'ring', 'explore_item_ring'],
    [4 * specialChance, 'dowsing', 'explore_dowsing_machine'],
    [5 * specialChance, 'pack', 'explore_large_pack'],
  ]) {
    assert.equal(select({}, roll).special, key);
    assert.equal(select({}, roll + specialChance - Number.EPSILON).special, key);
    assert.equal(select({ [field]: 1 }, roll, 0, 0).field, 'repels');
  }
  assert.equal(select({}, 6 * specialChance, 0, 0).field, 'repels');
  assert.equal(select({ explore_shiny_charm: 1 }, 0, 0, 0).field, 'repels');
  assert.equal(select({ explore_amulet_coin: 1 }, 0.01, 0, 0).field, 'repels');
});

test('Explore chests spawn fully inside the current viewport', () => {
  const viewport = renderer.getExploreViewport('world', 32, 32, 0);
  for (let i = 0; i < 100; i += 1) {
    const chest = chests.spawnExploreChest(
      32, 32, 608, 448, 32, () => i / 100, null, viewport
    );
    assert.ok(chest.x >= viewport.x && chest.y >= viewport.y);
    assert.ok(chest.x + 32 <= viewport.x + viewport.width);
    assert.ok(chest.y + 32 <= viewport.y + viewport.height);
    assert.ok(Math.max(Math.abs(chest.x - 32), Math.abs(chest.y - 32)) <= 128);
  }
});

test('Explore reward bonuses add to existing Amulet and Shiny totals without modifying shop counts', () => {
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const section = (start, end) => dbSource.slice(dbSource.indexOf(start), dbSource.indexOf(end, dbSource.indexOf(start)));
  const user = { amulet_coins: 10, shiny_charms: 5, explore_amulet_coin: 1, explore_shiny_charm: 1, black_market_charm: 0 };
  const ctx = vm.createContext({
    getUser: () => user, getPlayerClan: () => null,
    getClanPerkMultipliers: () => ({ amuletCoins: 2, srBonus: 3 }),
    getPatreonPerks: () => ({ amuletCoins: 4, shinyCharms: 1 }),
  });
  vm.runInContext(section('function getAmuletCoinBoost(', '\nfunction awardCoinsWithBoost('), ctx);
  vm.runInContext(section('function getTotalEffectiveShinyBonus(', '\n// Amethyst and Onyx split'), ctx);
  assert.equal(ctx.getAmuletCoinBoost('user').totalEffective, 17);
  assert.equal(ctx.getAmuletCoinBoost('user').owned, 10);
  assert.equal(ctx.getTotalEffectiveShinyBonus('user'), 10);
  assert.equal(user.amulet_coins, 10);
  assert.equal(user.shiny_charms, 5);
});

test('Explore unlock fields migrate existing users and persist independently', () => {
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const db = new Database(':memory:');
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY); INSERT INTO users (id) VALUES ('trainer')");
  const ctx = vm.createContext({ db });
  vm.runInContext(
    dbSource.slice(dbSource.indexOf('const userDefinitions ='), dbSource.indexOf('\nconst catchDefinitions ='))
      + '\n' + dbSource.slice(dbSource.indexOf('function ensureColumns('), dbSource.indexOf('\ndb.exec(`', dbSource.indexOf('function ensureColumns(')))
      + '\nensureColumns("users", Object.fromEntries(Object.values(items).map(item => [item.field, userDefinitions[item.field]])));',
    Object.assign(ctx, { items: chests.EXPLORE_ITEMS })
  );
  const fields = Object.values(chests.EXPLORE_ITEMS).map((item) => item.field);
  for (const field of fields) {
    assert.equal(db.prepare(`SELECT ${field} FROM users WHERE id = ?`).get('trainer')[field], 0);
    db.prepare(`UPDATE users SET ${field} = 1 WHERE id = ?`).run('trainer');
  }
  assert.deepEqual(fields.map((field) => db.prepare(`SELECT ${field} FROM users WHERE id = ?`).get('trainer')[field]), [1, 1, 1, 1]);
  db.close();
});

test('Explore unlock item info reports ownership and how each item works', async () => {
  const user = {};
  const ctx = vm.createContext({
    command: 'item', args: [], userId: 'trainer', getUser: () => user,
    EXPLORE_ITEMS: chests.EXPLORE_ITEMS, CHEST_EMOJI: chests.CHEST_EMOJI, EmbedBuilder, PREFIX: '.',
    message: { reply: async (payload) => payload },
  });
  const prefix = extract("    if ((command === 'item' || command === 'i') && args[0]?.toLowerCase() === 'info') {",
    '\n        const vitamin = findVitamin(query);');
  vm.runInContext(`async function info() { ${prefix}\n} } }`, ctx);
  for (const item of Object.values(chests.EXPLORE_ITEMS)) {
    ctx.args = ['info', item.name.replace(/ /g, '').toLowerCase()];
    user[item.field] = 0;
    let embed = (await ctx.info()).embeds[0].toJSON();
    assert.ok(embed.description.includes(`0x ${item.name}`));
    assert.match(embed.description, /\*\*Effect\*\*/);
    assert.ok(embed.description.includes(item.description));
    assert.match(embed.description, /1% chance, one-time unlock/);
    if (item.name === 'Scanner') {
      assert.match(embed.description, /Only trainers who own the Scanner can see the remaining time in Explore/);
      assert.match(embed.description, /below 15 seconds/);
      assert.match(embed.description, /does not extend the session/);
    }
    user[item.field] = 1;
    embed = (await ctx.info()).embeds[0].toJSON();
    assert.ok(embed.description.includes(`1x ${item.name}`));
    assert.ok(embed.description.includes(item.description));
  }
});

test('Egg item info describes the game Egg and current ownership without claiming it can be held by a Pokémon', async () => {
  const eggInfo = extract('        const normalizedEggQuery =', '\n        const normalizedLureQuery =');
  const user = { vote_eggs: 3 };
  const ctx = vm.createContext({
    args: [], userId: 'trainer', getUser: () => user,
    EMOJIS: { pokeEgg: '🥚' }, EmbedBuilder, PREFIX: '.',
    message: { reply: async (payload) => payload },
  });
  vm.runInContext(
    `async function info() { const query = args.slice(1).join(' ').toLowerCase().trim(); ${eggInfo} }`,
    ctx
  );

  for (const query of ['egg', 'eggs']) {
    ctx.args = ['info', query];
    const embed = (await ctx.info()).embeds[0].toJSON();
    assert.equal(embed.author.name, '🥚 Egg — Item information');
    assert.match(embed.description, /\*\*3x Egg\*\*/);
    assert.match(embed.description, /egg hold/);
    assert.match(embed.description, /egg use \[i\/si\] \[amount\/all\]/);
    assert.match(embed.description, /excl egg/);
    assert.doesNotMatch(embed.description, /Can be held by Pokémon/);
  }
});

test('item detail lookup only queries registered items and omits sandwich ingredients', async () => {
  const itemInfo = extract(
    'async function fetchPokemonItemDetails(itemQuery) {',
    '\nfunction startLeagueChallengeWithCooldown'
  );
  const requests = [];
  const context = vm.createContext({
    AbortSignal,
    pokemonItemDetails: new Map(),
    findUserItemName: (query) => query === 'known item' ? 'Known Item' : null,
    fetch: async (url) => {
      requests.push(url);
      assert.match(url, /\/item\/known-item$/);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 700,
          name: 'bacon',
          category: { name: 'sandwich-ingredients' },
          effect_entries: [],
          flavor_text_entries: [],
        }),
      };
    },
  });
  vm.runInContext(`${itemInfo}\nthis.lookup = fetchPokemonItemDetails;`, context);

  assert.equal(await context.lookup('bacon'), null);
  assert.equal(context.pokemonItemDetails.has('bacon'), false);
  assert.deepEqual(requests, []);
  assert.equal(await context.lookup('known item'), null);
  assert.equal(requests.length, 1);
  assert.equal(context.pokemonItemDetails.get('known-item'), null);
});

test('database evolution item info explains its effect, source, and usage', async () => {
  const fallback = extract(
    "        const normalizedQuery = query.replace(/[^a-z0-9]/g, '');",
    '\n        return message.reply('
  );
  const context = vm.createContext({
    PREFIX: '.',
    query: 'fire stone',
    userId: 'trainer',
    findUserItemName: () => 'Fire Stone',
    getUserItems: () => [{ item_name: 'Fire Stone', amount: 2 }],
    getUser: () => ({}),
    getMegaStones: () => [],
    MEGA_STONE_NAMES: [],
    EVOLUTION_ITEMS: { 'Fire Stone': { kind: 'stone', emoji: '🔥', evolutions: [[1, 2]] } },
    ROTOM_ITEMS: [],
    FUN_ITEM_NAMES: [],
    TYPE_BOOSTING_HELD_ITEMS: {},
    BOXES: {},
    VOTE_BOXES: {},
    FUN_ITEM_EMOJIS: {},
    MEGA_STONE_EMOJIS: {},
    db: { prepare: () => ({ all: () => [{ species_name: 'Bulbasaur' }, { species_name: 'Ivysaur' }] }) },
    EmbedBuilder,
    message: { reply: async (payload) => payload },
  });
  vm.runInContext(`async function info() { ${fallback} }`, context);
  const embed = (await context.info()).embeds[0].toJSON();
  assert.match(embed.description, /Bulbasaur → Ivysaur/);
  assert.match(embed.description, /How to use it/);
  assert.match(embed.description, /evolve <Pokémon> fire stone/);
  assert.match(embed.description, /How to obtain it/);
  assert.match(embed.description, /Lootboxes and giveaways/);
});

test('Fishing lure item info reports ownership, active charges, usage, and shop prices', async () => {
  const users = {
    trainer: { active_poke_lures: 42, active_mistys_lures: 18 },
  };
  const userItems = [
    { item_name: 'Poké Lure', amount: 2 },
    { item_name: "Misty's Lure", amount: 3 },
  ];
  const ctx = vm.createContext({
    args: [], userId: 'trainer', getUser: (id) => users[id], getUserItems: () => userItems,
    EMOJIS: { pokeLure: 'poke', mistysLure: 'misty', fishingtoken: 'token' },
    EmbedBuilder, LURE_CHARGES: 50, PREFIX: '.',
    message: { reply: async (payload) => payload },
  });
  const lureInfo = extract('        const normalizedLureQuery =', '\n        const exploreItem =');
  vm.runInContext(`async function info() { const query = args.slice(1).join(' ').toLowerCase().trim(); ${lureInfo} }`, ctx);

  for (const [query, expected] of [
    ['pokelure', { itemName: 'Poké Lure', owned: '2x', active: '42', price: '50', shopId: '20', alias: 'pl' }],
    ['misty lure', { itemName: "Misty's Lure", owned: '3x', active: '18', price: '150', shopId: '21', alias: 'ml' }],
  ]) {
    ctx.args = ['info', query];
    const embed = (await ctx.info()).embeds[0].toJSON();
    assert.equal(embed.author.name, `${expected.itemName} — Item Information`);
    assert.doesNotMatch(embed.author.name, /<:/);
    assert.match(embed.description, /50 successful fishing catches/);
    assert.match(embed.description, /Fishing quests that require this lure/);
    assert.match(embed.description, new RegExp(`\\*\\*${expected.owned} ${expected.itemName}`));
    assert.match(embed.description, new RegExp(`\\*\\*Active charges:\\*\\* ${expected.active}`));
    assert.match(embed.description, new RegExp(`\\*\\*${expected.price} token`));
    assert.match(embed.description, new RegExp(`shop buy ${expected.shopId}`));
    assert.match(embed.description, new RegExp(`use ${expected.alias}`));
  }
});

test('Explore unlocks and their ownership are shown in the utility bag', () => {
  const bagUser = { exp_share_owned: 0, rare_candies: 0, double_xp_charges: 0,
    shiny_charms: 0, quest_reset_scrolls: 0, explore_scanner: 1, explore_item_ring: 0,
    explore_dowsing_machine: 1, explore_large_pack: 0 };
  const ctx = vm.createContext({
    EmbedBuilder, bagUser, ownedItems: new Map(), targetId: 'trainer', totalPages: 6, PREFIX: '.',
    targetUser: { username: 'Trainer', displayAvatarURL: () => 'https://example.test/avatar.png' },
    getAmuletCoinBoost: () => ({ owned: 0, explore: 0 }), EVOLUTION_ITEMS: {},
    FUN_ITEM_EMOJIS: { 'Sitrus Berry': 'berry', Leftovers: 'leftovers' }, RESEARCH_HELD_ITEMS: [],
    BATTLE_HELD_ITEM_DETAILS: [], EMOJIS: { expshare: 'share', rarecandy: 'candy', shinyCharm: 'charm', amuletcoin: 'coin' },
    EXP_CANDY_EMOJIS: {}, ENCOUNTER_ITEM_BAG_ENTRIES: [['Item', 'Item', 'item']], EXPLORE_ITEMS: chests.EXPLORE_ITEMS,
  });
  vm.runInContext(`${extract('      const buildBagEmbed = (page) => {', '\n      const buildBagButtons =')}\nthis.buildBagEmbed = buildBagEmbed;`, ctx);
  const field = ctx.buildBagEmbed(2).toJSON().fields.find((entry) => entry.name === 'Explore');
  for (const item of Object.values(chests.EXPLORE_ITEMS)) {
    assert.ok(field.value.includes(`${item.emoji} **${bagUser[item.field]}x** ${item.name}`));
  }
});

test('Explore catch bonuses include clan, Patreon and channel bonuses', () => {
  const ctx = vm.createContext({ getExploreCatchRate: data.getExploreCatchRate, HELD_ITEM_CATCH_RATES: { Rare: { pb: 25 } },
    PREMIERBALL_RATES: {} });
  vm.runInContext(extract('function getEncounterCatchBonus(', '\nfunction getCatchCoinReward('), ctx);
  const ball = { bonus: 0 };
  const explore = { isExplore: true };
  const ordinary = { isExplore: false };
  assert.equal(ctx.getEncounterCatchBonus(20, 5), 25);
  assert.equal(ctx.getBallCatchRate('pb', ball, explore, 'Rare', 42,
    ctx.getEncounterCatchBonus(20, 5), 3), 70);
  assert.equal(ctx.getBallCatchRate('pb', ball, { isExplore: true, heldItem: 'Seed' }, 'Rare', 42,
    ctx.getEncounterCatchBonus(20, 5), 3), 53);
  assert.equal(ctx.getBallCatchRate('pb', ball, { heldItem: 'Seed' }, 'Rare', 42,
    ctx.getEncounterCatchBonus(20, 5), 3), 53);
  assert.equal(ctx.getBallCatchRate('pb', ball, ordinary, 'Rare', 42,
    ctx.getEncounterCatchBonus(20, 5), 3), 70);
});

test('Explore encounters skip held-item rolls and faction-hunt bonuses without removing base faction points', () => {
  let rolls = 0;
  const ctx = vm.createContext({
    target: { isExplore: true, speciesId: 25 }, userId: 'trainer', mode: 'catch', counterSource: null,
    rollWildHeldItem: () => { rolls += 1; return { name: 'Seed', emoji: '🌱' }; },
    getPokemonFactionTeam: (id) => id === 25 ? { id: 'rocket', emoji: '🚀' } : null,
    getUserFaction: () => ({ faction_key: 'rocket' }),
    getFactionCatchPoints: () => 100,
    selectedBall: 'pb', catchDisplayRarity: 'Common',
    addFactionPoints: (_id, points, options) => { ctx.points = points; ctx.speciesId = options.speciesId; },
  });
  vm.runInContext(extract('  if (!target.isExplore && !target.heldItem && !target.heldItemRolled) {', '\n  const user = getUser(userId);'), ctx);
  assert.equal(rolls, 0);
  assert.equal(ctx.target.heldItem, undefined);
  vm.runInContext(extract('function factionLogoPrefix(', '\nfunction heldItemEncounterHint('), ctx);
  assert.equal(ctx.factionLogoPrefix(ctx.target), '');
  const factionCatch = extract('    const catchFaction = getUserFaction(userId);', '\n    trackClanActivity(');
  vm.runInContext(`{ ${factionCatch} }`, ctx);
  assert.equal(ctx.points, 100);
  assert.equal(ctx.speciesId, null);
  ctx.target = { speciesId: 25 };
  vm.runInContext(extract('  if (!target.isExplore && !target.heldItem && !target.heldItemRolled) {', '\n  const user = getUser(userId);'), ctx);
  assert.equal(rolls, 1);
  assert.equal(ctx.target.heldItem, 'Seed');
  assert.equal(ctx.factionLogoPrefix(ctx.target), '🚀 ');
  vm.runInContext(`{ ${factionCatch} }`, ctx);
  assert.equal(ctx.speciesId, 25);
});

test('rare spawn announcements forward caught Explore rarities and describe swaps accurately', async () => {
  const sent = [];
  const logged = [];
  const adminSources = [];
  const errors = [];
  let hidden = false;
  const ctx = vm.createContext({
    EmbedBuilder, Date,
    console: { error: (...args) => errors.push(args) },
    getEventPokemonKey: () => null,
    notifyAdminOfRareSpawn: async (_guild, _user, _pokemon, source) => { adminSources.push(source); },
    logRareSpawn: (entry) => logged.push(entry),
    resolveAnnouncementChannels: async () => ['channel'],
    resolveRareSpawnAnnouncementChannels: async () => ['channel'],
    getAllRareSpawnAnnouncementChannels: () => ['channel'],
    getDisplayRarity: (rarity) => rarity,
    getPokemonSpriteEmoji: () => ':sprite:',
    getRarityEmojis: () => ':rarity:',
    EMOJIS: { golden: ':golden:' }, EVENT_EMBED_COLOR: 1, RARITY_COLORS: { shiny: 2 },
    getRarityColor: () => 3,
    db: { prepare: () => ({ get: () => ({ count: 2 }) }) },
    client: { user: { username: 'Bot', displayAvatarURL: () => 'https://example.com/avatar.png' } },
    getRareSpawnNameHidden: () => hidden,
    getGoldenSpriteUrl: (id) => `https://example.com/${id}.png`,
    getPokemonShowdownSprite: () => null,
    sendToChannels: async (_channels, payload) => { sent.push(payload.embeds[0].toJSON()); return true; },
  });
  vm.runInContext(extract('async function announceRareSpawn(', '\nasync function announceBattleIconDrop('), ctx);
  const guild = { id: 'guild' };
  const user = { id: 'trainer', username: 'Ash' };
  const pokemon = { id: 5, speciesId: 25, name: 'Pikachu', rarity: 'Uncommon', slug: 'pikachu', isExplore: true };
  for (const variant of [{ isShiny: true }, { rarity: 'Legendary' }, { isGolden: true }]) {
    await ctx.announceRareSpawn(guild, user, { ...pokemon, ...variant }, '.explore', { activity: 'explore' });
    assert.match(sent.at(-1).title, /Ash explored and found/);
  }
  assert.equal(sent.length, 3);
  assert.equal(logged.length, 3);
  assert.deepEqual(adminSources, ['.explore', '.explore', '.explore']);
  assert.equal(sent[2].image.url, 'https://example.com/25.png');
  hidden = true;
  await ctx.announceRareSpawn(guild, user, { ...pokemon, isShiny: true }, '.swap', { activity: 'swap' });
  assert.match(sent.at(-1).title, /somebody swapped for a/);
  hidden = false;
  await ctx.announceRareSpawn(guild, user, { ...pokemon, isShiny: true }, '.p');
  assert.match(sent.at(-1).title, /Ash has found a/);
  for (const [activity, phrase] of [
    ['egg', 'Ash hatched'],
    ['fishing', 'Ash fished out'],
    ['pokemon', 'Ash caught'],
    ['open', 'Ash opened a box and found'],
  ]) {
    await ctx.announceRareSpawn(guild, user, { ...pokemon, isShiny: true }, `.${activity}`, { activity });
    assert.ok(sent.at(-1).title.includes(phrase), activity);
  }
  await ctx.announceRareSpawn(guild, user, pokemon, '.explore', { activity: 'explore' });
  assert.equal(sent.length, 9);
  assert.equal(errors.length, 0);

  const catchFlow = extract('async function askForBall(', '\nconst TYPE_EFFECTIVENESS');
  assert.match(catchFlow, /target\.isExplore \? `\$\{PREFIX\}explore`/);
  assert.match(catchFlow, /isFishing \? `\$\{PREFIX\}f` : `\$\{PREFIX\}p`/);
  assert.match(catchFlow, /activity: target\.isExplore \? 'explore' : isFishing \? 'fishing' : 'pokemon'/);
  assert.match(catchFlow, /You received \*\*\$\{coinsEarned\.toLocaleString\(\)\} PokéCoins\*\* for this catch/);
  assert.match(catchFlow, /if \(inline\?\.onSpawn\) inline\.onSpawn\(embed\)/);
  const swapFlow = extract("    if (command === 'swap'", "\n    if (command === 'collection'");
  assert.match(swapFlow, /activity: 'swap'/);
});

test('rare Pokémon receipt logging does not send messages to a Discord channel', async () => {
  const channelIds = [];
  const messages = [];
  const ctx = vm.createContext({
    client: {
      channels: {
        fetch: async (channelId) => {
          channelIds.push(channelId);
          return {
            isTextBased: () => true,
            send: async (payload) => messages.push(payload),
          };
        },
      },
    },
    console: { error: (...args) => { throw new Error(args.join(' ')); } },
  });
  vm.runInContext(
    extract('const BOT_LOG_CHANNEL_ID', '\nasync function notifyAdminIfRareGrant('),
    ctx
  );
  await ctx.notifyAdminOfRareSpawn(
    { id: 'guild', name: 'Test Server' },
    { id: 'trainer', username: 'Ash' },
    { name: 'Pikachu', rarity: 'Legendary', isShiny: true },
    '.p',
    false
  );
  assert.deepEqual(channelIds, []);
  assert.deepEqual(messages, []);
});

test('Explore map selectors choose the exact map and reject invalid choices', () => {
  for (const [args, mapKey, backgroundIndex] of [
    [[], 'world', 0], [['world'], 'world', 0], [['map'], 'world', 0], [['ALL'], 'world', 0],
  ]) {
    assert.deepEqual(data.selectExploreMap(args), { mapKey, backgroundIndex });
  }
  for (const sector of data.EXPLORE_SECTORS) {
    assert.deepEqual(data.selectExploreMap(['world', sector.type.toUpperCase()]), {
      mapKey: 'world', backgroundIndex: 0, sectorType: sector.type,
    });
  }
  for (const args of [['gm', '1'], ['grass'], ['world', 'missing'], ['world', 'fire', 'extra'], ['__proto__', '1']]) {
    assert.equal(data.selectExploreMap(args), null);
  }
  assert.equal(data.EXPLORE_WORLD.sectorTiles, 50);
  assert.equal(data.EXPLORE_WORLD.sectorWidth, 50 * data.EXPLORE_WORLD.tileSize);
  assert.equal(data.EXPLORE_WORLD.sectorHeight, 50 * data.EXPLORE_WORLD.tileSize);
  assert.deepEqual(renderer.getExploreMapSize('world', 0), { width: 9600, height: 4800 });
  assert.equal(data.getExploreSector('world', 0, 320, 240).type, 'grass');
  assert.equal(data.getExploreSector('world', 0, 1600, 240).type, 'fire');
  assert.equal(data.getExploreSector('world', 0, 9599, 4799).type, 'fairy');
  assert.equal(data.getExploreSector('world', 0, -1, -1).type, 'fairy');
  assert.equal(data.getExploreSector('world', 0, 9600, 4800).type, 'grass');
  assert.deepEqual(data.getExploreSectorStart('fire'), { x: 2400, y: 800 });
  assert.equal(data.getExploreSector('world', 0, 1568, 1568).type, 'grass');
  assert.equal(data.getExploreSector('world', 0, 1600, 1568).type, 'fire');
  assert.equal(data.getExploreSector('world', 0, 1568, 1600).type, 'ground');
});

test('Explore chooses a new starting sector and exposes a different type in every direction', () => {
  for (const previous of data.EXPLORE_SECTORS) {
    for (const roll of [0, 0.3, 0.75, 0.999999]) {
      const next = data.getNextExploreSector(previous.type, () => roll);
      assert.ok(data.EXPLORE_SECTORS.includes(next));
      assert.notEqual(next.type, previous.type);
    }
  }
  assert.equal(data.getNextExploreSector(null, () => 0).type, 'grass');
  assert.equal(data.getNextExploreSector('grass', () => 0).type, 'fire');
  assert.equal(data.getNextExploreSector('invalid', () => 0.999999).type, 'fairy');
  assert.deepEqual(Object.fromEntries(Object.entries(data.getExploreSectorNeighbors('grass')).map(([key, sector]) => [key, sector.type])), {
    up: 'normal', down: 'ground', left: 'rock', right: 'fire',
  });
  assert.deepEqual(Object.fromEntries(Object.entries(data.getExploreSectorNeighbors('rock')).map(([key, sector]) => [key, sector?.type ?? null])), {
    up: 'fairy', down: 'psychic', left: 'ice', right: 'grass',
  });
  assert.deepEqual(Object.fromEntries(Object.entries(data.getExploreSectorNeighbors('fairy')).map(([key, sector]) => [key, sector?.type ?? null])), {
    up: 'psychic', down: 'rock', left: 'dark', right: 'normal',
  });
  for (const sector of data.EXPLORE_SECTORS) {
    const start = data.getExploreSectorStart(sector.type);
    for (const [direction, neighbor] of Object.entries(data.getExploreSectorNeighbors(sector.type))) {
      assert.notEqual(neighbor.type, sector.type);
      const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction];
      let x = start.x;
      let y = start.y;
      for (let step = 0; step < data.EXPLORE_WORLD.sectorTiles / 2 + 2; step += 1) {
        const { x: nextX, y: nextY } = renderer.getExploreMovePosition('world', 0, x, y, dx * 32, dy * 32);
        assert.equal(renderer.isExploreMoveBlocked('world', 0, x, y, nextX, nextY), false, `${sector.type} ${direction}`);
        x = nextX;
        y = nextY;
        if (data.getExploreSector('world', 0, x, y).type === neighbor.type) break;
      }
      assert.equal(data.getExploreSector('world', 0, x, y).type, neighbor.type, `${sector.type} ${direction}`);
    }
  }
});

test('Explore wraps movement and chest reachability at all outer boundaries', () => {
  const { width, height, tileSize } = data.EXPLORE_WORLD;
  const move = (x, y, dx, dy) => renderer.getExploreMovePosition('world', 0, x, y, dx, dy);
  const maxX = width - tileSize;
  const maxY = height - tileSize;
  assert.deepEqual(move(0, 0, -tileSize, -tileSize), { x: maxX, y: maxY });
  assert.deepEqual(move(maxX, maxY, tileSize, tileSize), { x: 0, y: 0 });
  assert.deepEqual(move(0, 0, 0, 0), { x: 0, y: 0 });
  for (const [x, y, dx, dy, sector] of [
    [0, 0, -tileSize, 0, 'rock'], [maxX, 0, tileSize, 0, 'grass'],
    [0, 0, 0, -tileSize, 'normal'], [0, maxY, 0, tileSize, 'grass'],
  ]) {
    const position = move(x, y, dx, dy);
    assert.equal(data.getExploreSector('world', 0, position.x, position.y).type, sector);
    assert.equal(renderer.isExploreMoveBlocked('world', 0, x, y, position.x, position.y), false);
    assert.equal(renderer.isExploreMoveBlocked('world', 0, x, y, x + dx, y + dy), false);
  }
  for (const [x, y] of [[0, 0], [maxX, 0], [0, maxY], [maxX, maxY]]) {
    const viewport = renderer.getExploreViewport('world', x, y);
    const canMove = (fromX, fromY, toX, toY) =>
      !renderer.isExploreMoveBlocked('world', 0, fromX, fromY, toX, toY);
    const chestPositions = new Set();
    for (let i = 0; i < 100; i++) {
      const chest = chests.spawnExploreChest(x, y, maxX, maxY, tileSize, () => i / 100,
        canMove, viewport, true);
      assert.ok(chest.x >= 0 && chest.x <= maxX && chest.y >= 0 && chest.y <= maxY);
      const visibleX = viewport.x + data.wrapExploreCoordinate(chest.x - viewport.x, width);
      const visibleY = viewport.y + data.wrapExploreCoordinate(chest.y - viewport.y, height);
      assert.ok(visibleX >= viewport.x && visibleX + tileSize <= viewport.x + viewport.width);
      assert.ok(visibleY >= viewport.y && visibleY + tileSize <= viewport.y + viewport.height);
      chestPositions.add(`${chest.x},${chest.y}`);
    }
    assert.ok(chestPositions.has(`${x === 0 ? maxX : 0},${y}`));
    assert.ok(chestPositions.has(`${x},${y === 0 ? maxY : 0}`));
  }
});

test('Explore renders the world without an asset and follows trainers across sectors', async () => {
  const originalFetch = global.fetch;
  const icon = createCanvas(4, 4);
  icon.getContext('2d').fillStyle = '#ff00ff';
  icon.getContext('2d').fillRect(0, 0, 4, 4);
  const chest = createCanvas(3, 3);
  chest.getContext('2d').fillStyle = '#00ff00';
  chest.getContext('2d').fillRect(1, 1, 1, 1);
  const requests = [];
  global.fetch = async (url) => {
    requests.push(url);
    return { ok: true, arrayBuffer: async () => (url === chests.CHEST_IMAGE_URL ? chest : icon).toBuffer('image/png') };
  };
  try {
    const render = async (x, y) => {
      const image = await loadImage(await renderer.renderExploreMap('world', x, y, 'https://example.test/world.png'));
      assert.equal(image.width, 640);
      assert.equal(image.height, 480);
      const canvas = createCanvas(640, 480);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return ctx;
    };
    const grass = await render(800, 800);
    const fire = await render(2400, 800);
    const fairy = await render(9568, 4768);
    assert.deepEqual([...grass.getImageData(320, 240, 1, 1).data], [255, 0, 255, 255]);
    assert.deepEqual([...fire.getImageData(320, 240, 1, 1).data], [255, 0, 255, 255]);
    assert.deepEqual([...fairy.getImageData(320, 240, 1, 1).data], [255, 0, 255, 255]);
    assert.notDeepEqual([...grass.getImageData(20, 20, 1, 1).data], [...fire.getImageData(20, 20, 1, 1).data]);
    assert.deepEqual(renderer.getExploreViewport('world', 0, 0), { x: -184, y: -134, width: 400, height: 300 });
    assert.deepEqual(renderer.getExploreViewport('world', 800, 800), { x: 616, y: 666, width: 400, height: 300 });
    assert.deepEqual(renderer.getExploreViewport('world', 9568, 4768), { x: 9384, y: 4634, width: 400, height: 300 });
    assert.equal(requests.length, 1);
    const withChest = await loadImage(await renderer.renderExploreMap('world', 800, 800, 'https://example.test/world.png', 0, { x: 832, y: 800 }));
    const chestCanvas = createCanvas(640, 480);
    const chestCtx = chestCanvas.getContext('2d');
    chestCtx.drawImage(withChest, 0, 0);
    assert.deepEqual([...chestCtx.getImageData(375, 245, 1, 1).data], [0, 255, 0, 255]);
    assert.deepEqual([...chestCtx.getImageData(370, 240, 1, 1).data], [0, 255, 0, 255]);
    assert.notDeepEqual([...chestCtx.getImageData(360, 240, 1, 1).data], [0, 255, 0, 255]);
    const wrappedChest = await loadImage(await renderer.renderExploreMap('world', 0, 0, 'https://example.test/world.png', 0, { x: 9568, y: 0 }));
    const wrappedCanvas = createCanvas(640, 480);
    const wrappedCtx = wrappedCanvas.getContext('2d');
    wrappedCtx.drawImage(wrappedChest, 0, 0);
    assert.deepEqual([...wrappedCtx.getImageData(268, 242, 1, 1).data], [0, 255, 0, 255]);
    assert.deepEqual([...wrappedCtx.getImageData(320, 240, 1, 1).data], [255, 0, 255, 255]);
    assert.match(chests.CHEST_IMAGE_URL, /size=256/);
    await assert.rejects(renderer.renderExploreMap('world', 0, 0, null), /No trainer icon/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Explore terrain is stable and trainer sprites use crisp pixel edges', async () => {
  const originalFetch = global.fetch;
  const icon = createCanvas(3, 3);
  icon.getContext('2d').fillStyle = '#ff00ff';
  icon.getContext('2d').fillRect(1, 1, 1, 1);
  const chest = createCanvas(3, 3);
  chest.getContext('2d').fillStyle = '#00ff00';
  chest.getContext('2d').fillRect(1, 1, 1, 1);
  global.fetch = async (url) => ({
    ok: true, arrayBuffer: async () => (url === chests.CHEST_IMAGE_URL ? chest : icon).toBuffer('image/png'),
  });
  const render = async (x, y) => {
    const png = await renderer.renderExploreMap('world', x, y, 'https://example.test/terrain-detail.png');
    const image = await loadImage(png);
    const canvas = createCanvas(640, 480);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return { png, ctx };
  };
  try {
    const first = await render(184, 134);
    const second = await render(184, 134);
    assert.deepEqual(first.png, second.png);
    const corner = await render(0, 0);
    assert.deepEqual(corner.png, (await render(0, 0)).png);
    assert.deepEqual([...corner.ctx.getImageData(320, 240, 1, 1).data], [255, 0, 255, 255]);
    assert.notDeepEqual([...corner.ctx.getImageData(20, 20, 1, 1).data], [...corner.ctx.getImageData(620, 450, 1, 1).data]);
    const data = first.ctx.getImageData(0, 0, 640, 480).data;
    const colors = new Map();
    for (let i = 0; i < data.length; i += 4) {
      const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
      colors.set(key, (colors.get(key) || 0) + 1);
    }
    for (const color of ['255,240,168', '248,167,183', '238,230,255', '101,158,89', '52,109,65', '236,237,224', '143,184,116']) {
      assert.ok(colors.get(color) >= 10, `Missing terrain detail ${color}`);
    }
    const { ctx } = await render(800, 800);
    const center = [...ctx.getImageData(320, 248, 1, 1).data];
    assert.deepEqual(center, [255, 0, 255, 255]);
    const edge = [...ctx.getImageData(312, 232, 1, 1).data];
    assert.deepEqual(edge, [197, 168, 106, 255]);
    const withChest = await loadImage(await renderer.renderExploreMap('world', 800, 800, 'https://example.test/terrain-detail.png', 0, { x: 832, y: 800 }));
    ctx.drawImage(withChest, 0, 0);
    assert.deepEqual([...ctx.getImageData(371, 243, 1, 1).data], [0, 255, 0, 255]);
    assert.deepEqual([...ctx.getImageData(355, 225, 1, 1).data], [197, 168, 106, 255]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Explore requests high-resolution Discord icons without overriding explicit sizes', async () => {
  const originalFetch = global.fetch;
  const requests = [];
  const icon = createCanvas(4, 4);
  global.fetch = async (url) => {
    requests.push(url);
    return { ok: true, arrayBuffer: async () => icon.toBuffer('image/png') };
  };
  try {
    await renderer.renderExploreMap('world', 0, 0, 'https://cdn.discordapp.com/emojis/123456.png');
    await renderer.renderExploreMap('world', 0, 0, 'https://cdn.discordapp.com/emojis/654321.png?size=64');
    assert.deepEqual(requests, [
      'https://cdn.discordapp.com/emojis/123456.png?size=256',
      'https://cdn.discordapp.com/emojis/654321.png?size=64',
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('Explore sharpens trainer icon edges without changing solid colors or proportions', async () => {
  const originalFetch = global.fetch;
  const icon = createCanvas(3, 3);
  const iconCtx = icon.getContext('2d');
  iconCtx.fillStyle = '#000000';
  iconCtx.fillRect(0, 0, 3, 3);
  iconCtx.fillStyle = '#808080';
  iconCtx.fillRect(1, 1, 1, 1);
  global.fetch = async () => ({ ok: true, arrayBuffer: async () => icon.toBuffer('image/png') });
  try {
    const png = await renderer.renderExploreMap('world', 800, 800, 'https://example.test/sharpen.png');
    const image = await loadImage(png);
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    assert.deepEqual([...ctx.getImageData(309, 237, 1, 1).data], [0, 0, 0, 255]);
    const center = [...ctx.getImageData(320, 240, 1, 1).data];
    assert.ok(center[0] > 128 && center[0] <= 205, `Expected a sharpened center, got ${center}`);
    assert.deepEqual(center.slice(1), [center[0], center[0], 255]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('battle icon previews request high-resolution Discord images and retain fallback sprites', () => {
  const ctx = vm.createContext({
    getNpcChallenge: (index) => index === 0 ? { iconEmoji: '<:trainer:123456>', name: 'Trainer' } : { name: 'Fallback' },
    getNpcTrainerName: (index) => index === 0 ? 'Trainer' : 'Fallback',
    NPC_ICON_ALIASES: {},
  });
  vm.runInContext(extract('function getNpcIconUrl(', '\nfunction scheduleCooldownNotification('), ctx);
  assert.equal(ctx.getNpcIconUrl(0), 'https://cdn.discordapp.com/emojis/123456.png?size=256');
  assert.equal(ctx.getNpcIconUrl(1), 'https://play.pokemonshowdown.com/sprites/trainers/fallback.png');
});

test('Explore diagonal moves pass adjacent obstacles without entering their tiles', () => {
  const tile = data.EXPLORE_WORLD.tileSize;
  const obstacle = data.EXPLORE_WORLD_OBSTACLES.find((entry) =>
    entry.sector === 'grass' && entry.kind === 'rock' && entry.width === tile && entry.height === tile);
  const moves = [
    [0, tile, [-tile, -tile]], [0, tile, [tile, -tile]],
    [0, -tile, [-tile, tile]], [0, -tile, [tile, tile]],
    [tile, 0, [-tile, -tile]], [tile, 0, [-tile, tile]],
    [-tile, 0, [tile, -tile]], [-tile, 0, [tile, tile]],
  ];
  for (const [fromX, fromY, [dx, dy]] of moves) {
    const x = obstacle.x + fromX;
    const y = obstacle.y + fromY;
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x, y, x + dx, y + dy), null);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x + dx, y + dy, x, y), null);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x, y, obstacle.x, obstacle.y), obstacle.kind);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x, y, x - fromX, y - fromY), obstacle.kind);
  }
});

test('Explore world obstacles block movement and chest positions across sectors', () => {
  let rocks = 0;
  let trees = 0;
  for (const sector of data.EXPLORE_SECTORS) {
    const sectorObstacles = data.EXPLORE_WORLD_OBSTACLES.filter((entry) => entry.sector === sector.type);
    assert.ok(sectorObstacles.filter((entry) => entry.kind === 'rock').length >= 20);
    assert.ok(sectorObstacles.filter((entry) => entry.kind === 'tree').length >= 20);
    rocks += sectorObstacles.filter((entry) => entry.kind === 'rock').length;
    trees += sectorObstacles.filter((entry) => entry.kind === 'tree').length;
    const obstacle = data.EXPLORE_WORLD_OBSTACLES.find((entry) => entry.sector === sector.type);
    const x = obstacle.x - 32;
    const y = obstacle.y;
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x, y, x + 32, y), obstacle.kind);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x + 32, y, x, y), obstacle.kind);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, x, y, x, y), null);
    const start = data.getExploreSectorStart(sector.type);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, start.x, start.y, start.x, start.y), null);
  }
  assert.ok(rocks >= 360 && trees >= 360);
  const canMove = (x, y, nextX, nextY) => !renderer.isExploreMoveBlocked('world', 0, x, y, nextX, nextY);
  for (const sector of ['grass', 'fire', 'water', 'fairy']) {
    const start = data.getExploreSectorStart(sector);
    const viewport = renderer.getExploreViewport('world', start.x, start.y);
    const chest = chests.spawnExploreChest(start.x, start.y, 9568, 4768, 32, () => 0.5, canMove, viewport);
    assert.ok(chest.x >= viewport.x && chest.y >= viewport.y);
    assert.ok(chest.x + 32 <= viewport.x + viewport.width && chest.y + 32 <= viewport.y + viewport.height);
    assert.equal(canMove(chest.x, chest.y, chest.x, chest.y), true);
  }
});

test('Explore starts on the movement grid so trainers can go around rocks and trees without entering their tiles', () => {
  const tile = data.EXPLORE_WORLD.tileSize;
  for (const sector of data.EXPLORE_SECTORS) {
    const start = data.getExploreSectorStart(sector.type);
    assert.equal(start.x % tile, 0, sector.type);
    assert.equal(start.y % tile, 0, sector.type);
    assert.equal(renderer.getExploreMoveBlockReason('world', 0, start.x, start.y, start.x, start.y), null);
  }
  const blocked = (x, y, nextX, nextY) => renderer.getExploreMoveBlockReason('world', 0, x, y, nextX, nextY);
  const obstacles = data.EXPLORE_WORLD_OBSTACLES.filter((entry) =>
    entry.sector === 'grass' && ['rock', 'tree'].includes(entry.kind));
  for (const kind of ['rock', 'tree']) {
    const obstacle = obstacles.find((entry) => entry.kind === kind);
    const start = { x: obstacle.x - tile, y: obstacle.y };
    const end = { x: obstacle.x + tile, y: obstacle.y };
    assert.equal(blocked(start.x, start.y, end.x, end.y), kind);
    assert.equal(blocked(start.x, start.y, start.x, start.y), null);
    assert.equal(blocked(end.x, end.y, end.x, end.y), null);
    const key = (point) => `${point.x},${point.y}`;
    const visited = new Set([key(start)]);
    const queue = [start];
    for (let index = 0; index < queue.length; index += 1) {
      const point = queue[index];
      if (key(point) === key(end)) break;
      for (const [dx, dy] of [[0, -tile], [tile, 0], [0, tile], [-tile, 0]]) {
        const next = { x: point.x + dx, y: point.y + dy };
        if (Math.abs(next.x - obstacle.x) > tile * 2 || Math.abs(next.y - obstacle.y) > tile * 2
            || visited.has(key(next)) || blocked(point.x, point.y, next.x, next.y)) continue;
        visited.add(key(next));
        queue.push(next);
      }
    }
    assert.ok(visited.has(key(end)), `can walk around the ${kind}`);
  }
});

test('Explore leaves more walkable grass and small water patches in every sector', () => {
  for (const sector of data.EXPLORE_SECTORS) {
    const obstacles = data.EXPLORE_WORLD_OBSTACLES.filter((entry) => entry.sector === sector.type);
    const water = obstacles.filter((entry) => entry.kind === 'water');
    assert.equal(water.length, ['water', 'ice'].includes(sector.type) ? 2 : 1, sector.type);
    assert.equal(water.reduce((total, entry) => total + entry.width * entry.height, 0),
      ['water', 'ice'].includes(sector.type) ? 5120 : 1024, sector.type);
    assert.ok(water.every((entry) => entry.width <= 64 && entry.height <= 64));
  }
  assert.equal(renderer.getExploreMoveBlockReason('world', 0, 32, 64, 32, 64), 'water');
  assert.equal(renderer.getExploreMoveBlockReason('world', 0, 224, 160, 256, 160), null);
  assert.equal(renderer.getExploreMoveBlockReason('world', 0, 256, 160, 256, 192), null);
  assert.equal(renderer.getExploreMoveBlockReason('world', 0, 3424, 160, 3456, 160), null);
  assert.notEqual(data.EXPLORE_SECTORS.find((sector) => sector.type === 'water').ground, '#4f9caa');
});

test('Explore catalog pools use matching types and exclude special and event-only species', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE pokemon_forms (
    id INTEGER, species_id INTEGER, species_name TEXT, name TEXT, rarity TEXT, types TEXT,
    is_default INTEGER, is_legendary INTEGER, is_mythical INTEGER
  )`);
  const insert = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const row of [
    [1, 1, 'Bulbasaur', 'Bulbasaur', 'Uncommon', '["grass","poison"]', 1, 0, 0],
    [2, 2, 'Oddish', 'Oddish', 'Common', '["grass","poison"]', 1, 0, 0],
    [3, 3, 'Charmander', 'Charmander', 'Uncommon', '["fire"]', 1, 0, 0],
    [4, 4, 'Squirtle', 'Squirtle', 'Uncommon', '["water"]', 1, 0, 0],
    [5, 5, 'Reserved', 'Reserved', 'Common', '["grass"]', 1, 0, 0],
    [6, 6, 'Legend', 'Legend', 'Legendary', '["grass"]', 1, 1, 0],
    [7, 7, 'Mythical', 'Mythical', 'Common', '["grass"]', 1, 0, 1],
    [8, 8, 'Event', 'Event', 'Common', '["grass"]', 1, 0, 0],
    [9, 9, 'Mega', 'Mega', 'Mega', '["grass"]', 1, 0, 0],
    [10, 10, 'Form', 'Form', 'Common', '["grass"]', 0, 0, 0],
    [11, 11, 'Electric', 'Electric', 'Common', '["electric"]', 1, 0, 0],
  ]) insert.run(...row);
  let eventActive = true;
  const context = vm.createContext({
    db, Date, getExplorePoolType: data.getExplorePoolType, SPECIAL_SPAWN_RESERVED_SPECIES: ['Reserved'],
    isEventOpen: () => eventActive, halloweenEvent: {}, getEventPokemonKey: (row) => row.name === 'Event',
  });
  vm.runInContext(extract('const exploreCatalogCache =', '\nconst EXPLORE_GOLDEN_CHANCE'), context);
  const ids = (map) => Array.from(context.getExploreCatalogEntries(map), (row) => row.species_id);
  assert.deepEqual(ids('grass'), [1, 2]);
  assert.deepEqual(ids('fire'), [3]);
  assert.deepEqual(ids('water'), [4]);
  assert.deepEqual(ids('electric'), [11]);
  assert.deepEqual(ids('world'), [1, 2]);
  eventActive = false;
  assert.deepEqual(ids('grass'), [1, 2, 8]);
  assert.throws(() => context.getExploreCatalogEntries('invalid'), /Unknown Explore map/);
  db.close();
});

test('Explore Legendary pools keep the original pools and add matching later-generation sector Legendaries', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE pokemon_forms (
    id INTEGER, species_id INTEGER, species_name TEXT, name TEXT, rarity TEXT, types TEXT,
    is_default INTEGER, is_legendary INTEGER, is_mythical INTEGER
  )`);
  const insert = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const row of require('../data/pokemon-catalog.json')) {
    insert.run(row.id, row.species_id, row.species_name, row.name, row.rarity, row.types,
      row.is_default, row.is_legendary, row.is_mythical);
  }
  const context = vm.createContext({
    db, Date, getExplorePoolType: data.getExplorePoolType, SPECIAL_SPAWN_RESERVED_SPECIES: [],
    EXPLORE_LEGENDARIES: data.EXPLORE_LEGENDARIES,
    isEventOpen: () => false, halloweenEvent: {}, getEventPokemonKey: () => null,
  });
  vm.runInContext(extract('const exploreCatalogCache =', '\nconst EXPLORE_GOLDEN_CHANCE'), context);
  const entries = (map) => Array.from(context.getExploreLegendaryEntries(map));
  assert.deepEqual(entries('grass').map((row) => row.species_id), [640, 787]);
  assert.deepEqual(entries('fire').map((row) => row.species_id), [146, 244, 250, 485]);
  assert.deepEqual(entries('water').map((row) => row.species_id), [245, 382, 484]);
  for (const map of ['grass', 'fire', 'water']) {
    for (const row of entries(map)) {
      assert.equal(row.is_default, 1);
      assert.equal(row.is_mythical, 0);
      assert.ok((row.species_id <= 493 || [640, 787].includes(row.species_id))
        && JSON.parse(row.types).includes(map));
    }
  }
  for (const [map, ids] of Object.entries(data.EXPLORE_LEGENDARIES)) {
    for (const id of ids) {
      const row = entries(map).find((entry) => entry.species_id === id);
      assert.ok(row, `${map}: ${id}`);
      assert.equal(row.is_default, 1);
      assert.equal(row.is_mythical, 0);
      assert.ok(JSON.parse(row.types).includes(map), `${map}: ${id}`);
    }
  }
  assert.deepEqual(entries('bug'), []);
  assert.ok(entries('electric').some((row) => row.species_id === 894));
  assert.ok(entries('normal').some((row) => row.species_id === 773));
  assert.ok(entries('fairy').some((row) => row.species_id === 888));
  assert.ok(!entries('electric').some((row) => row.species_id === 896));
  assert.throws(() => context.getExploreLegendaryEntries('invalid'), /Unknown Explore map/);
  context.SPECIAL_SPAWN_RESERVED_SPECIES.push('Kyogre');
  assert.ok(!entries('water').some((row) => row.species_name === 'Kyogre'));
  context.SPECIAL_SPAWN_RESERVED_SPECIES.push('Regieleki');
  assert.ok(!entries('electric').some((row) => row.species_name === 'Regieleki'));
  db.close();
});

test('all new Explore types feature matching Shinies and do not reserve them from other sources', () => {
  const catalog = require('../data/pokemon-catalog.json');
  const { SPECIAL_SPAWN_RESERVED_SPECIES } = require('../db');
  const reserved = new Set(SPECIAL_SPAWN_RESERVED_SPECIES);
  const shinySources = vm.runInNewContext(`${extract('const EGG_HATCH_POOLS =', '\n// Paldea Legendaries')}
    ; [...EGG_ONLY_SHINY_SPECIES, ...SWAP_ONLY_SHINY_SPECIES, ...FISH_ONLY_SHINY_SPECIES,
      ...BOX_ONLY_SHINY_SPECIES.map((entry) => entry.name)]`);
  const shinyReserved = new Set(shinySources);
  const featured = new Set();
  for (const sector of data.EXPLORE_SECTORS.filter(({ type }) => !data.EXPLORE_EXCLUSIVES[type])) {
    const ids = data.EXPLORE_TYPE_SHINIES[sector.type];
    assert.equal(ids.length, 3, sector.type);
    for (const id of ids) {
      const form = catalog.find((entry) => entry.is_default && entry.species_id === id);
      assert.ok(JSON.parse(form.types).includes(sector.type), `${sector.type}: ${id}`);
      assert.ok(!reserved.has(form.species_name), form.species_name);
      assert.ok(!shinyReserved.has(form.species_name), form.species_name);
      assert.ok(!data.EXPLORE_EXCLUSIVE_SHINY_IDS.has(id), form.species_name);
      featured.add(id);
    }
  }
  assert.ok(featured.size >= 30);
  for (const ids of Object.values(data.EXPLORE_LEGENDARIES)) {
    for (const id of ids) assert.ok(!reserved.has(catalog.find((form) => form.is_default && form.species_id === id).species_name));
  }
});

test('Explore Legendary roll has a 1/333 boundary and allows eligible Shinies', () => {
  const math = Object.create(Math);
  let rolls = [];
  math.random = () => { assert.ok(rolls.length); return rolls.shift(); };
  const legendary = { id: 146, species_id: 146, name: 'Moltres', species_name: 'Moltres',
    rarity: 'Legendary', types: '["fire","flying"]', is_default: 1, is_legendary: 1 };
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, getExplorePoolType: data.getExplorePoolType, EXPLORE_EXCLUSIVES: { fire: [[4, 'Uncommon', false]] },
    EXPLORE_TYPE_SHINIES: data.EXPLORE_TYPE_SHINIES,
    isPokemonVariantRemoved: () => false,
    getExploreLegendaryEntries: () => [legendary], getExploreCatalogEntries: () => [],
    EXPLORE_GOLDENS: {},
    db: { prepare: () => ({ get: () => ({ id: 4, species_id: 4, name: 'Charmander',
      species_name: 'Charmander', rarity: 'Uncommon', types: '["fire"]', is_default: 1 }) }) },
    getUser: () => ({ has_patreon: 0 }), getPatreonPerks: () => ({ shinyRatePct: 0, goldenBoost: 0 }),
    getTotalEffectiveShinyBonus: () => 0, BASE_SHINY_RATE: 0.01, PATREON_SHINY_RATE: 0.02,
    HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    advanceEncounterPity: () => 1, resetEncounterPity: () => {}, FULL_ODDS_SHINY_PITY_LIMIT: 2000,
  });
  vm.runInContext(extract('function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract('const LEGENDARY_BASE_CHANCE =', '\n// A hunt') + '\n'
    + extract('const EXPLORE_GOLDEN_CHANCE', '\nfunction getEventPokemonKey('), ctx);
  rolls = [1 / 333 - 0.0000001, 0, 0];
  const shiny = ctx.rollExploreEncounter('user', 'fire');
  assert.equal(shiny.speciesId, 146);
  assert.equal(shiny.rarity, 'Legendary');
  assert.equal(shiny.isShiny, true);
  assert.equal(shiny.isExplore, true);
  rolls = [1 / 333, 0];
  assert.equal(ctx.rollExploreEncounter('user', 'fire').speciesId, 4);
});

test('battle icon announcements use persisted trainer win counts', async () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE battle_icons (
      user_id TEXT NOT NULL, npc_index INTEGER NOT NULL,
      unlocked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, npc_index)
    );
    CREATE TABLE battle_icon_trainer_wins (
      user_id TEXT NOT NULL, npc_index INTEGER NOT NULL, wins INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, npc_index)
    );
    CREATE TABLE battle_icon_counters (
      user_id TEXT PRIMARY KEY, battles_since INTEGER NOT NULL DEFAULT 0,
      last_icon_index INTEGER, last_icon_at INTEGER
    );
    CREATE TABLE battle_icon_selected (
      user_id TEXT PRIMARY KEY, npc_index INTEGER NOT NULL
    );
  `);
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const start = dbSource.indexOf('function recordBattleIconBattle(');
  const end = dbSource.indexOf('\nconst ICON_DROP_TEST_USER_ID', start);
  const ctx = vm.createContext({ db, assertUserId: (id) => assert.ok(id), Number, Date });
  vm.runInContext(dbSource.slice(start, end), ctx);
  const unlockStart = dbSource.indexOf('function unlockBattleIcon(');
  const unlockEnd = dbSource.indexOf('\nfunction getUnlockedBattleIcons', unlockStart);
  vm.runInContext(dbSource.slice(unlockStart, unlockEnd), ctx);
  ctx.recordBattleIconBattle('user');
  ctx.recordBattleIconBattle('user');
  assert.equal(ctx.getBattleIconDropCounter('user').battles_since, 2);
  assert.equal(ctx.unlockBattleIcon('user', 3), true);
  assert.equal(ctx.getBattleIconDropCounter('user').battles_since, 0);
  assert.equal(ctx.getBattleIconDropCounter('user').last_icon_index, 3);
  ctx.recordBattleIconBattle('user');
  assert.equal(ctx.unlockBattleIcon('user', 3), false);
  assert.equal(ctx.getBattleIconDropCounter('user').battles_since, 1);
  assert.equal(ctx.getBattleIconDropCounter('user').last_icon_index, 3);
  db.prepare('INSERT INTO battle_icons (user_id, npc_index, unlocked_at) VALUES (?, ?, ?)')
    .run('user', 4, '2025-01-02 03:04:05');
  db.prepare('INSERT INTO battle_icon_selected (user_id, npc_index) VALUES (?, ?)')
    .run('user', 3);
  assert.equal(ctx.removeBattleIcon('user', 3), true);
  assert.equal(db.prepare('SELECT 1 FROM battle_icons WHERE user_id = ? AND npc_index = 3').get('user'), undefined);
  assert.equal(db.prepare('SELECT 1 FROM battle_icon_selected WHERE user_id = ?').get('user'), undefined);
  assert.equal(ctx.getBattleIconDropCounter('user').battles_since, 1);
  assert.equal(ctx.getBattleIconDropCounter('user').last_icon_index, 4);
  assert.equal(ctx.removeBattleIcon('user', 3), false);
  db.prepare('INSERT INTO battle_icons (user_id, npc_index, unlocked_at) VALUES (?, ?, ?)')
    .run('legacy-user', 5, '2025-01-02 03:04:05');
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.getBattleIconDropCounter('legacy-user'))),
    {
      battles_since: 0,
      last_icon_index: 5,
      last_icon_at: Date.parse('2025-01-02T03:04:05Z'),
    }
  );
  ctx.recordBattleIconTrainerWin('user', 3);
  ctx.recordBattleIconTrainerWin('user', 3);
  ctx.recordBattleIconTrainerWin('user', 4);
  assert.equal(ctx.getBattleIconTrainerWins('user', 3), 2);
  assert.equal(ctx.getBattleIconTrainerWins('user', 4), 1);
  assert.equal(ctx.getBattleIconTrainerWins('other', 3), 0);
  const payloads = [];
  Object.assign(ctx, {
    EmbedBuilder, Date, console, resolveRareSpawnAnnouncementChannels: async () => ['channel'],
    getNpcTrainerName: () => 'Brock',
    getNpcIconEmojiOrBlank: () => '🪨', getRareSpawnNameHidden: () => false,
    client: { user: { username: 'Bot', displayAvatarURL: () => 'https://example.com/icon.png' } },
    getNpcIconUrl: () => null, sendToChannels: async (_channels, payload) => payloads.push(payload),
  });
  vm.runInContext(extract('async function announceBattleIconDrop(', '\nasync function sendRareSpawnChannelEmbed('), ctx);
  await ctx.announceBattleIconDrop({ id: 'guild' }, { id: 'user', username: 'Ash' }, 3);
  assert.match(payloads[0].embeds[0].toJSON().description, /Battles taken : \*\*2\*\*/);
  const chamber = extract('async function runMegaChamberGauntlet(', '\nasync function run');
  assert.match(chamber, /recordBattleIconTrainerWin\(userId, iconIndex\)/);
  assert.match(chamber, /recordBattleIconBattle\(userId\)/);
  const league = extract('async function runLeagueChallenge(', '\nasync function ');
  assert.match(league, /recordBattleIconTrainerWin\(userId, challengeIconIndex\)/);
  assert.match(league, /recordBattleIconBattle\(userId\)/);
  db.close();
});

test('Explore merges configured map Pokémon with typed catalog entries without duplicates', () => {
  const math = Object.create(Math);
  let roll = 0;
  math.random = () => roll;
  const context = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, getExplorePoolType: data.getExplorePoolType, EXPLORE_EXCLUSIVES: { grass: [[1, 'Uncommon', false]] },
    EXPLORE_TYPE_SHINIES: data.EXPLORE_TYPE_SHINIES,
    getExploreCatalogEntries: () => [
      { species_id: 1, rarity: 'Uncommon' }, { species_id: 2, rarity: 'Common' },
    ],
    db: { prepare: () => ({ get: (id) => ({
      id, species_id: id, slug: `pokemon-${id}`, name: `Pokemon ${id}`, species_name: `Pokemon ${id}`,
      rarity: 'Common', types: '["grass"]', is_default: 1,
    }) }) },
  });
  vm.runInContext(extract('const EXPLORE_GOLDEN_CHANCE', '\nfunction rollExploreEncounter('), context);
  roll = 59 / 140;
  assert.equal(context.rollExploreExclusive('grass').dex, 1);
  roll = 60 / 140;
  const ordinary = context.rollExploreExclusive('grass');
  assert.equal(ordinary.dex, 2);
  assert.equal(ordinary.canShiny, true);
});

test('featured Shinies get triple selection weight without changing ordinary rarity or exclusivity', () => {
  const math = Object.create(Math);
  let roll = 0;
  math.random = () => roll;
  const context = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, getExplorePoolType: data.getExplorePoolType,
    EXPLORE_EXCLUSIVES: {}, EXPLORE_TYPE_SHINIES: { electric: [179] },
    getExploreCatalogEntries: () => [
      { species_id: 100, rarity: 'Common' }, { species_id: 179, rarity: 'Common' },
    ],
    db: { prepare: () => ({ get: (id) => ({
      id, species_id: id, slug: `pokemon-${id}`, name: `Pokemon ${id}`, species_name: `Pokemon ${id}`,
      rarity: 'Common', types: '["electric"]', is_default: 1,
    }) }) },
  });
  vm.runInContext(extract('const EXPLORE_GOLDEN_CHANCE', '\nfunction rollExploreEncounter('), context);
  roll = 0.2;
  assert.equal(context.rollExploreExclusive('electric').dex, 100);
  roll = 0.3;
  const featured = context.rollExploreExclusive('electric');
  assert.equal(featured.dex, 179);
  assert.equal(featured.canShiny, true);
  assert.equal(featured.pokemon.rarity, 'Common');
  assert.equal(data.EXPLORE_EXCLUSIVE_SHINY_IDS.has(179), false);
});

test('provided Pokémon emojis map to the correct normal and Golden variants', () => {
  const context = vm.createContext({});
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const normal = {
    bulbasaur: '1581334372668416210', charmander: '1581334379228307496', squirtle: '1581334370726318282',
    chikorita: '1581334028580298862', cyndaquil: '1581334022108352613', totodile: '1581334016227807503',
    treecko: '1581344998014582844', torchic: '1581344990720819320', mudkip: '1581344983464808589',
    turtwig: '1581348153704321155', chimchar: '1581348147140104243', piplup: '1581348139447881820',
    snivy: '1581348997048700958', tepig: '1581348990417371146', oshawott: '1581366885671239801',
    chespin: '1581368348351135895', fennekin: '1581368356706066493', froakie: '1581368366969659595',
    rowlet: '1581368553607532585', litten: '1581368560771661977', popplio: '1581368567641931876',
    grookey: '1581368808612823070', scorbunny: '1581368815143362560', sobble: '1581368821300854915',
    sprigatito: '1581369120442814475', fuecoco: '1581369127359086672', quaxly: '1581369135835783189',
  };
  const golden = {
    treecko: '1569731127269392447', litten: '1569731124777717823', piplup: '1569731123251122196',
    chinchou: '1569731121153966200', munchlax: '1569731119342030888',
  };
  for (const [name, id] of Object.entries(normal)) assert.match(context.getPokemonSpriteEmoji({ name }), new RegExp(id));
  for (const [name, id] of Object.entries(golden)) assert.match(context.getPokemonSpriteEmoji({ name, isGolden: true }), new RegExp(id));
  const normalNames = {
    bulbasaur: '001', charmander: '004', squirtle: '007', chikorita: '152', cyndaquil: '155', totodile: '158',
    treecko: '252', torchic: '255', mudkip: '258', turtwig: '387', chimchar: '390', piplup: '393',
    snivy: '495', tepig: '498', oshawott: '501', chespin: '650', fennekin: '653', froakie: '656',
    rowlet: '722', litten: '725', popplio: '728', grookey: '810', scorbunny: '813', sobble: '816',
    sprigatito: '906', fuecoco: '909', quaxly: '912',
  };
  for (const [name, number] of Object.entries(normalNames)) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), `<:${number}:${normal[name]}>`);
  }
  const goldenNames = { treecko: '9252', litten: '9725', piplup: '9393', chinchou: '9170', munchlax: '9446' };
  for (const [name, number] of Object.entries(goldenNames)) {
    assert.equal(context.getPokemonSpriteEmoji({ name, isGolden: true }), `<:${number}:${golden[name]}>`);
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Espeon', isGolden: true }), '<:9196:1562183880696529027>');
  assert.match(context.getPokemonSpriteEmoji({ name: 'Sprigatito', isShiny: true }), /1567588638194409512/);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Smeargle' }), '<:235:1581345049189417030>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Smeargle', isShiny: true }), '<:1235:1580946077043916930>');
});

test('updated Legendary and Mythical sprite names retain their variants and forms', () => {
  const context = vm.createContext({});
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const normal = {
    'tornadus therian': '<:7516:1568037745060872273>', zamazenta: '<:889:1581369058975285289>',
    eternatus: '<:890:1581369061500002314>', urshifu: '<:892:1581369066365395117>',
    zarude: '<:893:1581369069205201170>', regieleki: '<:894:1581369072011059230>',
    regidrago: '<:895:1581369074385031200>', glastrier: '<:896:1581369077241225409>',
    spectrier: '<:897:1581369079569064049>', enamorus: '<:905:1581369117804466176>',
    'deoxys attack': '<:7501:1568037657450389664>', 'deoxys defense': '<:7504:1568037655482990775>',
    'kyurem black': '<:7510:1568037654002540575>',
  };
  for (const [name, emoji] of Object.entries(normal)) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), emoji);
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Hoopa', isShiny: true }), '<:1720:1568037686998999090>');
});

test('supplied Dex sprites resolve for default and primal forms without mixing variants', () => {
  const context = vm.createContext({});
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  for (const name of ['Keldeo', 'Keldeo Ordinary', 'keldeo-ordinary']) {
    assert.equal(context.getPokemonSpriteEmoji({ name }), '<:647:1581368339765264579>');
    assert.equal(context.getPokemonSpriteEmoji({ name, isShiny: true }), '<:1647:1562188366391541903>');
  }
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Genesect' }), '<:649:1581368344576270556>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Genesect', isShiny: true }), '<:1649:1562188362717200465>');
  for (const name of ['Primal Groudon', 'Groudon Primal', 'groudon-primal']) {
    assert.match(context.getPokemonSpriteEmoji({ name }), /:1568037603389739098>$/);
    assert.equal(context.getPokemonSpriteEmoji({ name, isShiny: true }), '<:7574:1562183791110393917>');
  }
  assert.notEqual(context.getPokemonSpriteEmoji({ name: 'Keldeo Resolute' }), '<:647:1581368339765264579>');
});

test('Gigantamax sprite emojis resolve for each form and variant without affecting base forms', () => {
  const context = vm.createContext({});
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  const forms = [
    ['charizard', '1581359185440940134', '1581359281809268776'],
    ['cinderace', '1581359283545841764', '1581359285672345770'],
    ['gengar', '1581359287806992525', '1581359290487406823'],
    ['eevee', '1581359292982755560', '1581359295562383501'],
    ['machamp', '1581359297529651283', '1581359299370946590'],
    ['blastoise', '1581359301375828038', '1581359304320094408'],
    ['venusaur', '1581359673150275624', '1581359676321439915'],
    ['butterfree', '1581359678917709824', '1581359680821665832'],
    ['pikachu', '1581359683040575649', '1581359685376942090'],
    ['meowth', '1581359687448662167', '1581359689990410400'],
    ['lapras', '1581359692016390154', '1581359694314741780'],
    ['snorlax', '1581359696277803078', '1581359698219770091'],
    ['kingler', '1581359700111392808', '1581359702103556247'],
    ['corviknight', '1581359705132105758', '1581359707518406736'],
    ['melmetal', '1581359709548585020', '1581359713298423948'],
    ['garbodor', '1581359716183973919', '1581359718373392404'],
    ['alcremie', '1581359720390725722', '1581359723608014919'],
    ['toxtricity', '1581359726053036163', '1581359728414695445'],
    ['toxtricity amped', '1581359726053036163', '1581359728414695445'],
    ['toxtricity low key', '1581359726053036163', '1581359728414695445'],
    ['coalossal', '1581359730109190325', '1581359732789219428'],
    ['grimmsnarl', '1581359735406465166', '1581359737457348649'],
    ['rillaboom', '1581359740024397834', '1581359742729724085'],
    ['sandaconda', '1581359745481318450', '1581359747834187947'],
    ['centiskorch', '1581359750082334840', '1581359759871705290'],
    ['duraludon', '1581359761721532566', '1581359764217004032'],
    ['inteleon', '1581359767065207044', '1581359769489244210'],
    ['orbeetle', '1581359771443925032', '1581359773671096451'],
    ['drednaw', '1581359775789355288', '1581359779463438486'],
    ['copperajah', '1581359784773558282', '1581359787822547054'],
    ['flapple', '1581359790184079470', '1581359792155402280'],
    ['urshifu single strike', '1581359794688761876', '1581359798237266060'],
    ['urshifu rapid strike', '1581359800489611284', '1581359802435633446'],
    ['hatterene', '1581359804629127239', '1581359807255027854'],
    ['appletun', '1581403354322702467', '1581403352363962418'],
  ];
  for (const [name, normal, shiny] of forms) {
    for (const display of [`${name} gmax`, `gmax ${name}`]) {
      assert.match(context.getPokemonSpriteEmoji({ name: display }), new RegExp(`:${normal}>$`));
      assert.match(context.getPokemonSpriteEmoji({ name: display, is_shiny: 1 }), new RegExp(`:${shiny}>$`));
      assert.equal(context.getPokemonSpriteEmoji({ name: display, isGolden: true }), '');
    }
    assert.match(context.getPokemonSpriteEmoji({ form_slug: `${name.replace(/ /g, '-')}-gmax` }), new RegExp(`:${normal}>$`));
  }
  const updatedNames = {
    charizard: ['7145', '7146'], cinderace: ['7148', '7149'], gengar: ['7151', '7152'],
    eevee: ['7154', '7155'], machamp: ['7157', '7158'], blastoise: ['7160', '7161'],
    venusaur: ['7163', '7164'], butterfree: ['7166', '7167'], pikachu: ['7169', '7170'],
    meowth: ['7172', '7173'], lapras: ['7175', '7176'], snorlax: ['7178', '7179'], kingler: ['7181', '7182'],
    corviknight: ['7184', '7185'], melmetal: ['7187', '7188'], garbodor: ['7190', '7191'],
    alcremie: ['7193', '7194'], toxtricity: ['7196', '7197'], 'toxtricity amped': ['7196', '7197'],
    'toxtricity low key': ['7196', '7197'], coalossal: ['7199', '7200'], grimmsnarl: ['7202', '7203'],
    rillaboom: ['7205', '7206'], sandaconda: ['7208', '7209'], centiskorch: ['7211', '7212'],
    duraludon: ['7214', '7215'], inteleon: ['7217', '7218'], orbeetle: ['7220', '7221'],
    drednaw: ['7223', '7224'], copperajah: ['7226', '7227'], flapple: ['7229', '7230'],
    'urshifu single strike': ['7232', '7233'], 'urshifu rapid strike': ['7235', '7236'],
    hatterene: ['7238', '7239'], appletun: ['7241', '7242'],
  };
  for (const [name, normal, shiny] of forms) {
    const names = updatedNames[name];
    if (!names) continue;
    if (names[0]) assert.equal(context.getPokemonSpriteEmoji({ name: `${name} gmax` }), `<:${names[0]}:${normal}>`);
    if (names[1]) assert.equal(context.getPokemonSpriteEmoji({ name: `${name} gmax`, is_shiny: 1 }), `<:${names[1]}:${shiny}>`);
  }
  assert.doesNotMatch(context.getPokemonSpriteEmoji({ name: 'Eevee' }), /1581359292982755560/);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'shiny rillaboom gmax' }), '<:7206:1581359742729724085>');
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Eternatus Eternamax' }), '<:7244:1581359814397792366>');
  assert.equal(context.getPokemonSpriteEmoji({ form_slug: 'eternatus-eternamax', isShiny: true }), '<:7245:1581359816750665729>');
});

test('numeric sprite lookup retains the requested emoji ID over matching names', () => {
  const oldEmoji = { name: '7145', available: true, toString: () => '<:7145:1573093971868254358>' };
  const newEmoji = { name: '7145', available: true, toString: () => '<:7145:1581359185440940134>' };
  const cache = {
    get: (id) => id === '1581359185440940134' ? newEmoji : undefined,
    find: (predicate) => [oldEmoji, newEmoji].find(predicate),
  };
  const context = vm.createContext({ client: { emojis: { cache } } });
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Charizard Gmax' }), newEmoji.toString());
  newEmoji.available = false;
  assert.equal(context.getPokemonSpriteEmoji({ name: 'Charizard Gmax' }), newEmoji.toString());
});

test('Patreon tiers provide the requested Explore limits and Golden bonus', () => {
  const perks = patreonPerks();
  assert.equal(perks.none.exploreSteps, 0);
  assert.equal(perks.none.exploreSeconds, 0);
  for (const [tier, [steps, seconds]] of Object.entries({
    common: [500, 90], uncommon: [2500, 100], rare: [4000, 120], superRare: [4500, 150],
    legendary: [5000, 180], shiny: [5500, 210], golden: [6000, 240],
  })) {
    assert.equal(perks.tiers[tier].exploreSteps, steps);
    assert.equal(perks.tiers[tier].exploreSeconds, seconds);
    assert.equal(perks.tiers[tier].goldenBoost, tier === 'golden' ? 0.25 : 0);
  }
});

test('Explore step status follows the daily reset and current tier', () => {
  const { getDailyResetDay, getNextDailyReset } = require('../db');
  const now = 100000000;
  const user = { has_patreon: 1, explore_steps_today: 600, last_explore_reset: now - 1000 };
  assert.deepEqual(data.getExploreStepStatus(user, { exploreSteps: 500 }, now, getDailyResetDay, getNextDailyReset), {
    limit: 500, used: 600, resetAt: getNextDailyReset(now),
  });
  assert.deepEqual(data.getExploreStepStatus(
    user, { exploreSteps: 2500 }, now + 86400000, getDailyResetDay, getNextDailyReset
  ), {
    limit: 2500, used: 0, resetAt: getNextDailyReset(now + 86400000),
  });
  const beforeReset = Date.parse('2026-11-10T04:59:00Z');
  user.last_explore_reset = Date.parse('2026-11-09T23:00:00Z');
  assert.equal(data.getExploreStepStatus(
    user, { exploreSteps: 500 }, beforeReset, getDailyResetDay, getNextDailyReset
  ).used, 600);
  const afterReset = Date.parse('2026-11-10T05:01:00Z');
  assert.deepEqual(data.getExploreStepStatus(
    user, { exploreSteps: 500 }, afterReset, getDailyResetDay, getNextDailyReset
  ), {
    limit: 500, used: 0, resetAt: Date.parse('2026-11-11T05:00:00Z'),
  });
  assert.equal(data.getExploreStepStatus(user, { exploreSteps: 0 }, now, getDailyResetDay, getNextDailyReset).limit, 0);
  user.has_patreon = 0;
  assert.equal(data.getExploreStepStatus(
    user, { exploreSteps: 500 }, now, getDailyResetDay, getNextDailyReset
  ).limit, 0);
});

test('Explore step counter resets on the daily boundary even before 24 hours elapse', () => {
  const { getDailyResetDay } = require('../db');
  const user = {
    explore_steps_today: 600,
    last_explore_reset: Date.parse('2026-11-09T23:00:00Z'),
  };
  const updates = [];
  let now = Date.parse('2026-11-10T04:59:00Z');
  const context = vm.createContext({
    Date: { now: () => now },
    userId: 'trainer',
    getUser: () => user,
    getDailyResetDay,
    updateUser: (_userId, fields) => {
      updates.push(fields);
      Object.assign(user, fields);
    },
  });
  const readSteps = extract('      const readSteps = () => {', '\n      const startSector =');
  const readStepsFunction = vm.runInContext(`(() => { ${readSteps}; return readSteps; })()`, context);
  readStepsFunction();
  assert.equal(user.explore_steps_today, 600);
  assert.equal(updates.length, 0);

  now = Date.parse('2026-11-10T05:01:00Z');
  assert.equal(readStepsFunction(), 0);
  assert.equal(user.explore_steps_today, 0);
  assert.equal(user.last_explore_reset, now);
});

test('Explore overworld abilities apply their own rates and repel only Common encounters', () => {
  const abilityCtx = vm.createContext({});
  vm.runInContext(extract('function getOverworldEncounterMultiplier(', '\nfunction getFishingAbilityMultiplier('), abilityCtx);
  assert.equal(abilityCtx.getExploreEncounterMultiplier('arena-trap'), 1.1);
  assert.equal(abilityCtx.getExploreEncounterMultiplier('no-guard'), 1.1);
  assert.equal(abilityCtx.getExploreEncounterMultiplier('illuminate'), 2);
  assert.equal(abilityCtx.getExploreEncounterMultiplier('swarm'), 1.5);
  let rolls = [];
  const math = Object.create(Math);
  math.random = () => { assert.ok(rolls.length); return rolls.shift(); };
  const context = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, EXPLORE_EXCLUSIVES: { grass: [[1, 'Common', false], [2, 'Uncommon', false]] },
    EXPLORE_TYPE_SHINIES: data.EXPLORE_TYPE_SHINIES,
    isPokemonVariantRemoved: () => false,
    getExplorePoolType: data.getExplorePoolType, getExploreCatalogEntries: () => [], getExploreLegendaryEntries: () => [],
    EXPLORE_GOLDENS: {}, db: { prepare: () => ({ get: (id) => ({
      id, species_id: id, slug: `pokemon-${id}`, name: `Pokemon ${id}`, species_name: `Pokemon ${id}`,
      rarity: 'Common', types: '["normal"]', is_default: 1,
    }) }) },
    getUser: () => ({ has_patreon: 0 }), getPatreonPerks: () => ({ shinyRatePct: 0, goldenBoost: 0 }),
    getTotalEffectiveShinyBonus: () => 0, BASE_SHINY_RATE: 0.001, PATREON_SHINY_RATE: 0.002,
    HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    advanceEncounterPity: () => { throw new Error('Repelled encounter must not advance shiny pity'); },
    resetEncounterPity: () => {}, FULL_ODDS_SHINY_PITY_LIMIT: 750,
  });
  vm.runInContext(extract('function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract('const EXPLORE_GOLDEN_CHANCE', '\nfunction getEventPokemonKey('), context);
  for (const ability of ['intimidate', 'keen-eye']) {
    rolls = [0, 0.299999];
    assert.equal(context.rollExploreEncounter('user', 'grass', 0, ability), null);
    rolls = [0, 0.3];
    assert.equal(context.rollExploreEncounter('user', 'grass', 0, ability).speciesId, 1);
    rolls = [0.99];
    assert.equal(context.rollExploreEncounter('user', 'grass', 0, ability).speciesId, 2);
  }
  rolls = [0];
  assert.equal(context.rollExploreEncounter('user', 'grass', 0, 'frisk').speciesId, 1);
});

test('Golden Patreon applies a 25% relative bonus to fishing, swap and promo rates', () => {
  let goldenBoost = 0;
  const ctx = vm.createContext({
    getUser: () => ({}), getPatreonPerks: () => ({ goldenBoost }), getPlayerClan: () => null,
    getClanPerkMultipliers: () => ({ prBonus: 0 }), INCENSE_BOOST: 1.1,
    FISH_EXCLUSIVE_GOLDEN_DENOMINATOR: 5000, isPlayerBonusActive: () => false,
    userId: 'trainer', multiplier: 1, goldenBonus: 1, swapBonus: 1,
  });
  vm.runInContext(extract('function getPromoChanceMultiplier(', '\n// Battles and egg hatches'), ctx);
  const fishExpression = extract('const goldenFishingChance =', '\n    let fishingTarget;');
  const swapExpression = extract('const goldenChance = Math.min(1, multiplier * goldenBonus', '\n          const exclusiveShinyHits');
  const rates = () => ({
    fish: vm.runInContext(`(() => { ${fishExpression}\nreturn goldenFishingChance; })()`, ctx),
    swap: vm.runInContext(`${swapExpression}\ngoldenChance`, vm.createContext({
      Math, multiplier: 1, goldenBonus: 1, swapBonus: 1, swapPerks: { goldenBoost },
    })),
    promo: ctx.getPromoChanceMultiplier('trainer', false),
  });
  const baseline = rates();
  assert.equal(baseline.swap, 1 / 2500);
  goldenBoost = 0.25;
  const boosted = rates();
  for (const activity of ['fish', 'swap', 'promo']) {
    assert.ok(Math.abs(boosted[activity] - baseline[activity] * 1.25) < 1e-12, activity);
  }
  const boostedSwap = vm.runInContext(`${swapExpression}\ngoldenChance`, vm.createContext({
    Math, multiplier: 1.1, goldenBonus: 1, swapBonus: 1.25, swapPerks: { goldenBoost: 0.25 },
  }));
  assert.ok(Math.abs(boostedSwap - (1.1 * 1.25 * 1.25 / 2500)) < 1e-12);
});

test('Golden fishing does not consume an unseen wild or event pity encounter', () => {
  let spawnCalls = 0;
  let random = 0;
  const math = Object.create(Math);
  math.random = () => random;
  const ctx = vm.createContext({
    Math: math, userId: 'trainer', rod: { name: 'Golden Rod' },
    isPokemonVariantRemoved: () => false,
    getPatreonPerks: () => ({ goldenBoost: 0 }), isPlayerBonusActive: () => false,
    FISH_EXCLUSIVE_GOLDEN_DENOMINATOR: 5000, FISH_EXCLUSIVE_GOLDENS: ['Poliwag'],
    getSpecialSpawnPokemon: (name) => ({ name }), roleChanceBoost: 0,
    getMessageChannelCatchRateBoost: () => 0, getMessageIncenseScope: (message) => message.guildId,
    message: { guildId: 'guild', channelId: 'channel' },
    rollSpawn: () => { spawnCalls += 1; return { name: 'Ordinary' }; },
  });
  const code = extract('const goldenFishingChance =', '\n    return await askForBall(');
  const fish = () => vm.runInContext(`(() => { ${code}\nreturn fishingTarget; })()`, ctx);
  assert.equal(fish().isGolden, true);
  assert.equal(spawnCalls, 0);
  random = 0.9;
  assert.equal(fish().name, 'Ordinary');
  assert.equal(spawnCalls, 1);
});

test('ordinary encounter and swap pools allow regular Explore species but protect exclusive Shinies', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE pokemon_forms (
    id INTEGER, species_id INTEGER, species_name TEXT, evolution_chain_id INTEGER, is_default INTEGER,
    rarity TEXT, is_water INTEGER, name TEXT, slug TEXT, base_hp INTEGER, base_atk INTEGER,
    base_def INTEGER, base_spd INTEGER, types TEXT, is_legendary INTEGER, is_mythical INTEGER
  )`);
  const insert = db.prepare(`INSERT INTO pokemon_forms VALUES
    (?, ?, ?, ?, 1, 'Uncommon', ?, ?, ?, 50, 50, 50, 50, ?, 0, 0)`);
  for (const [map, entries] of Object.entries(data.EXPLORE_EXCLUSIVES)) {
    entries.forEach(([id], index) => {
      const chain = id === 902 ? 999 : (map === 'grass' ? 100 : map === 'fire' ? 200 : 300) + Math.floor(index / 3);
      const name = `Pokemon ${id}`;
      insert.run(id, id, name, chain, map === 'water' ? 1 : 0, name, `pokemon-${id}`, map === 'water' ? '["water"]' : '["fire"]');
    });
  }
  const context = vm.createContext({
    db, EXPLORE_EXCLUSIVE_SHINY_IDS: data.EXPLORE_EXCLUSIVE_SHINY_IDS,
    BASE_SPAWN_RESERVED_SPECIES: ['Base exclusive'],
    EGG_ONLY_SPECIES: ['Egg exclusive'],
    PALDEA_LEGENDARY_SPECIES: ['Legendary exclusive'],
    RESEARCH_SHARD_BY_SPECIES: new Map([['research exclusive', {}]]),
    getExclusiveEvolutionSpecies, EGG_HATCH_POOLS: {}, EGG_RARE_HATCHES: [], EGG_ONLY_SHINY_SPECIES: [],
    SWAP_ONLY_SHINY_SPECIES: [], FISH_ONLY_SHINY_SPECIES: [], BOX_ONLY_SHINY_SPECIES: [],
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(),
  });
  vm.runInContext(extract('const exploreShinyIds =', '\nconst { createTopggWebhookServer'), context);
  const excluded = vm.runInContext('SPECIAL_SPAWN_RESERVED_SPECIES', context);
  const exploreShinies = vm.runInContext('EXPLORE_EXCLUSIVE_SHINY_SPECIES', context);
  for (const id of data.EXPLORE_EXCLUSIVE_SPECIES_IDS) {
    assert.ok(!excluded.includes(`Pokemon ${id}`), `regular species ${id} is not Explore-exclusive`);
    assert.equal(exploreShinies.includes(`Pokemon ${id}`), data.EXPLORE_EXCLUSIVE_SHINY_IDS.has(id));
  }
  for (const name of ['Base exclusive', 'Egg exclusive', 'Legendary exclusive', 'research exclusive']) {
    assert.ok(excluded.includes(name));
  }
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const start = dbSource.indexOf('function getRandomPokemon(');
  const end = dbSource.indexOf('\nlet raritySettingsCache', start);
  let candidates = [];
  Object.assign(context, {
    randomPokemonCache: new Map(), RANDOM_POKEMON_CACHE_MS: 5000, STARTER_SPAWN_WEIGHT: 6,
    getStarterChainIds: () => new Set(),
    getCachedPokemonForm: (id) => db.prepare('SELECT * FROM pokemon_forms WHERE id = ?').get(id),
    pickWeighted: (rows) => { candidates = Array.from(rows, (row) => row.species_id); return rows[0]; },
  });
  vm.runInContext(dbSource.slice(start, end), context);
  context.getRandomPokemon('Uncommon', false, true, true, [], excluded);
  assert.equal(candidates.length, 73);
  assert.ok(candidates.includes(1) && candidates.includes(4) && candidates.includes(7));
  assert.ok(candidates.includes(902));
  context.getRandomPokemon('Uncommon', true, true, true, [], excluded);
  assert.equal(candidates.length, 25);
  assert.ok(candidates.includes(7) && !candidates.includes(1) && candidates.includes(902));
  Object.assign(context, {
    getSwapExcludedSpecies: () => excluded,
    NON_SPAWN_SHINY_SPECIES: ['Other shiny exclusive'],
  });
  vm.runInContext(extract('function getSwapRewardExcludedSpecies(', '\nfor (const event of ALL_EVENTS)'), context);
  const regularSwap = context.getSwapRewardExcludedSpecies(false);
  const shinySwap = context.getSwapRewardExcludedSpecies(true);
  assert.ok(!regularSwap.includes('Pokemon 1'));
  assert.ok(shinySwap.includes('Pokemon 1'));
  assert.ok(!shinySwap.includes('Pokemon 2'));
  assert.ok(shinySwap.includes('Other shiny exclusive'));
  db.close();
});

test('egg reward exclusions cover every hatch pool and shiny reward without reserving unrelated regular species', () => {
  const context = vm.createContext({});
  vm.runInContext(extract('const EGG_HATCH_POOLS =', '\n// Paldea Legendaries'), context);
  const { pools, specials, regular, shiny } = vm.runInContext(
    '({ pools: EGG_HATCH_POOLS, specials: EGG_RARE_HATCHES, regular: EGG_ONLY_SPECIES, shiny: EGG_ONLY_SHINY_SPECIES })',
    context
  );
  for (const name of Object.values(pools).flat()) assert.ok(regular.includes(name), name);
  for (const entry of specials) {
    if (entry.isShiny) assert.ok(shiny.includes(entry.name), entry.name);
    else if (!entry.isGolden) assert.ok(regular.includes(entry.name), entry.name);
  }
  assert.ok(!regular.includes('Chansey'));
  assert.ok(!regular.includes('Wynaut'));
});

test('wild starter encounters retain Explore shiny exclusivity', () => {
  let speciesId = 1;
  let forcedEvent = false;
  let shinyPityAdvances = 0;
  let shinyPityResets = 0;
  const selections = [];
  const math = Object.create(Math);
  math.random = () => 0;
  const exclusiveEvolutions = getExclusiveEvolutionSpecies({ shinyIds: data.EXPLORE_EXCLUSIVE_SHINY_IDS });
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter,
    isPokemonVariantRemoved: () => false,
    consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isEventOpen: () => forcedEvent, halloweenEvent: { id: 'event' },
    eventSpawnEntries: [{ ids: [1], shiny: true, fish: true }],
    getUser: () => ({ event_ticket: forcedEvent, has_patreon: 0 }),
    getPlayerClan: () => null, getClanPerkMultipliers: () => ({ erBonus: 0 }),
    getTotalEffectiveShinyBonus: () => 0, getPatreonPerks: () => ({ eventShinyPct: 0, shinyRatePct: 0 }),
    consumeEncounterModifier: () => 'normal', getChamberSpawnSpecies: () => [],
    getRaritySettings: () => [{ name: 'Common', spawn_weight: 1, pokemon_count: 1 }],
    advanceEventSpawnPity: () => 0, resetEventSpawnPity: () => {},
    advanceEncounterPity: () => 0, resetEncounterPity: () => {},
    advanceWildShinyPity: () => { shinyPityAdvances += 1; return 2000; },
    resetWildShinyPity: () => { shinyPityResets += 1; },
    rollSpecialLegendarySpawn: () => null, getActiveHuntTarget: () => null,
    chooseEncounterRarity: () => 'Common', getEncounterRarityRate: () => 1,
    formatPercent: () => '100%', getEventPokemonKey: () => null,
    isEventShinyTarget: () => false, isEventChecklistSpawn: () => false,
    getRandomPokemon: (_rarity, water, _gmax, _mega, _forms, excluded, ids) => {
      selections.push({ water, excluded });
      const id = ids ? ids[0] : speciesId;
      const name = id === 2 ? 'Ivysaur' : `Pokemon ${id}`;
      return { id, speciesId: id, name, speciesName: name, rarity: 'Common' };
    },
    pickWeighted: (entries) => entries[0],
    SPECIAL_SPAWN_RESERVED_SPECIES: ['Other exclusive'],
    EXPLORE_EXCLUSIVE_SHINY_IDS: data.EXPLORE_EXCLUSIVE_SHINY_IDS,
    EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [], eventSpawnFormIds: [],
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(exclusiveEvolutions.shiny.map((name) => name.toLowerCase())), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
    HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    isPlayerBonusActive: () => false, getEventSpawnChance: () => 1,
    EVENT_SPAWN_PITY_MIN: 300, EVENT_SPAWN_PITY_LIMIT: 500, LEGENDARY_SPAWN_PITY_LIMIT: 167,
    LEGENDARY_BASE_CHANCE: 1 / 167, LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 125,
    FULL_ODDS_SHINY_PITY_LIMIT: 750, WILD_SHINY_PITY_MIN: 1000, WILD_SHINY_PITY_LIMIT: 2000,
    DAILY_HUNT_SPAWN_BOOST_CHANCE: 0.1,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 0.01, nonEvent: 0.001 }, patreon: { event: 0.02, nonEvent: 0.002 } },
    BASE_SHINY_RATE: 0.001, PATREON_SHINY_RATE: 0.002, CATCHBOT_SHINY_MULTIPLIER: 0.25, INCENSE_BOOST: 1.1,
    CATCHBOT_RARITY_WEIGHTS: { Common: 55 }, CATCHBOT_SHINY_DENOMINATORS: [100000],
    CATCHBOT_LEGENDARY_DENOMINATORS: [6666],
  });
  vm.runInContext(extract('function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract('function rollSpawn(', '\nconst EXPLORE_GOLDEN_CHANCE'), ctx);
  for (const [pool, id] of [['land', 1], ['water', 7]]) {
    speciesId = id;
    const result = ctx.rollSpawn(pool, 'user', pool === 'water' ? { enablesShiny: true, baseShinyRate: 0.001 } : null);
    assert.equal(result.isShiny, false);
    assert.equal(Boolean(result.isGolden), false);
    assert.equal(selections.at(-1).water, pool === 'water');
    assert.deepEqual([...selections.at(-1).excluded], ['Other exclusive']);
  }
  assert.equal(shinyPityAdvances, 0);
  assert.equal(shinyPityResets, 0);
  speciesId = 2;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, false);
  speciesId = 10;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, true);
  assert.equal(shinyPityAdvances, 0);
  assert.equal(shinyPityResets, 0);
  ctx.rollSpawn('land', 'user', null, { catchbot: true });
  assert.deepEqual([...selections.at(-1).excluded], ['Other exclusive']);
  forcedEvent = true;
  ctx.advanceEventSpawnPity = () => 300;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, true);
});

test('wild Shiny and event rolls do not use old pity counters', () => {
  let shinyCount = 0;
  let eventCount = 0;
  let eventActive = false;
  let speciesId = 2;
  let random = 0;
  const math = Object.create(Math);
  math.random = () => random;
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isPokemonVariantRemoved: () => false,
    isEventOpen: () => eventActive, halloweenEvent: { id: 'event' },
    eventSpawnEntries: [{ ids: [1], shiny: true, fish: true }],
    getUser: () => ({ event_ticket: eventActive, has_patreon: 0 }),
    getPlayerClan: () => null, getClanPerkMultipliers: () => ({ erBonus: 0 }),
    getTotalEffectiveShinyBonus: () => 0, getPatreonPerks: () => ({ eventShinyPct: 0, shinyRatePct: 0 }),
    consumeEncounterModifier: () => 'normal', getChamberSpawnSpecies: () => [],
    getRaritySettings: () => [{ name: 'Common', spawn_weight: 1, pokemon_count: 1 }],
    advanceEventSpawnPity: () => ++eventCount, resetEventSpawnPity: () => { eventCount = 0; },
    advanceEncounterPity: () => 0, resetEncounterPity: () => {},
    advanceWildShinyPity: () => ++shinyCount, resetWildShinyPity: () => { shinyCount = 0; },
    rollSpecialLegendarySpawn: () => null, getActiveHuntTarget: () => null,
    chooseEncounterRarity: () => 'Common', getEncounterRarityRate: () => 1,
    formatPercent: () => '100%', getEventPokemonKey: () => null,
    isEventShinyTarget: (p) => p.id === 1, isEventChecklistSpawn: () => false,
    getRandomPokemon: (_rarity, _water, _gmax, _mega, _forms, _excluded, ids) => {
      const id = ids ? ids[0] : speciesId;
      return { id, speciesId: id, name: `Pokemon ${id}`, speciesName: `Pokemon ${id}`, rarity: 'Common' };
    },
    pickWeighted: (entries) => entries[0],
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set([1]),
    EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [], eventSpawnFormIds: [],
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(), HARD_RARITY_USER_IDS: new Set(),
    HARD_RARITY_RATE_MULTIPLIER: 1, isPlayerBonusActive: () => false, getEventSpawnChance: () => 1 / 500,
    EVENT_SPAWN_PITY_MIN: 300, EVENT_SPAWN_PITY_LIMIT: 500,
    LEGENDARY_SPAWN_PITY_LIMIT: 167, LEGENDARY_BASE_CHANCE: 1 / 167,
    LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 125, WILD_SHINY_PITY_MIN: 1000, WILD_SHINY_PITY_LIMIT: 2000,
    DAILY_HUNT_SPAWN_BOOST_CHANCE: 0.1,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 0.01, nonEvent: 0.001 }, patreon: { event: 0.02, nonEvent: 0.002 } },
    BASE_SHINY_RATE: 0.001, PATREON_SHINY_RATE: 0.002, CATCHBOT_SHINY_MULTIPLIER: 0.25, INCENSE_BOOST: 1.1,
    CATCHBOT_RARITY_WEIGHTS: { Common: 55 }, CATCHBOT_SHINY_DENOMINATORS: [100000],
    CATCHBOT_LEGENDARY_DENOMINATORS: [6666],
  });
  vm.runInContext(extract('function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract('function rollSpawn(', '\nconst EXPLORE_GOLDEN_CHANCE'), ctx);
  const rod = { enablesLegendary: false, enablesShiny: true, baseShinyRate: 0.001 };
  shinyCount = 998;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, true);
  assert.equal(shinyCount, 998);
  assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, true);
  assert.equal(shinyCount, 998);
  for (const [id, eligible] of [[721, true], [722, false], [809, false], [810, false], [905, false], [906, false], [1025, false], [1026, true]]) {
    speciesId = id;
    assert.equal(ctx.rollSpawn('land', 'user').isShiny, eligible, `land ${id}`);
    assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, eligible, `fishing ${id}`);
  }
  speciesId = 722;
  assert.equal(ctx.rollSpawn('land', 'user', null, { catchbot: true }).isShiny, true);
  speciesId = 2;
  random = 0.9;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, false);
  assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, false);
  shinyCount = 999;
  speciesId = 1;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, false);
  assert.equal(shinyCount, 999);
  speciesId = 2;
  assert.equal(ctx.rollSpawn('water', 'user', { enablesShiny: false }).isShiny, false);
  assert.equal(shinyCount, 999);
  shinyCount = 10;
  eventActive = true;
  eventCount = 298;
  random = 0;
  ctx.eventSpawnEntries[0].ids = [722];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isEventSpawn, true);
  assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, true);
  assert.equal(eventCount, 298);
  assert.equal(shinyCount, 10);
  shinyCount = 10;
  eventCount = 499;
  random = 0.9;
  const event = ctx.rollSpawn('water', 'user', rod);
  assert.equal(event.isEventSpawn, undefined);
  assert.equal(event.isShiny, false);
  assert.equal(shinyCount, 10);
  assert.equal(eventCount, 499);
  eventActive = false;
  shinyCount = 998;
  ctx.rollSpecialLegendarySpawn = () => ({ name: 'Special', isShiny: true });
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, true);
  assert.equal(shinyCount, 998);
  shinyCount = 1999;
  ctx.rollSpecialLegendarySpawn = () => ({ name: 'Special', isShiny: false });
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, false);
  assert.equal(shinyCount, 1999);

  ctx.rollSpecialLegendarySpawn = () => null;
  for (const pool of ['land', 'water']) {
    for (const rarity of ['Legendary', 'Super Rare']) {
      for (const catchbot of [false, true]) {
        const candidates = [
          { id: 1000, speciesId: 1000, name: 'Paldea', speciesName: 'Paldea', rarity },
          { id: 2, speciesId: 2, name: 'Other', speciesName: 'Other', rarity: 'Common' },
        ];
        ctx.getRandomPokemon = () => candidates.shift();
        random = 0;
        assert.equal(ctx.rollSpawn(pool, 'user', pool === 'water' ? rod : null, { catchbot }).id, 2);
      }
    }
  }
  ctx.getRandomPokemon = () => ({
    id: 10000, speciesId: 194, slug: 'wooper-paldea', name: 'Paldean Wooper',
    speciesName: 'Wooper', rarity: 'Common',
  });
  random = 0;
  assert.equal(ctx.rollSpawn('land', 'user').isShiny, false);
  assert.equal(ctx.rollSpawn('water', 'user', rod, { catchbot: true }).isShiny, false);
  eventActive = true;
  for (const rarity of ['Legendary', 'Super Rare']) {
    for (const shiny of [false, true]) {
      ctx.eventSpawnEntries[0] = { ids: [1000], shiny, fish: true };
      ctx.getRandomPokemon = () => ({
        id: 1000, speciesId: 1000, name: 'Paldea', speciesName: 'Paldea', rarity,
      });
      for (const pool of ['land', 'water']) {
        const eventPokemon = ctx.rollSpawn(pool, 'user', pool === 'water' ? rod : null);
        assert.equal(eventPokemon.isEventSpawn, true);
        assert.equal(eventPokemon.isShiny, shiny);
      }
    }
  }
});

test('checklist displays Explore usage, reset and access status', async () => {
  const { EmbedBuilder } = require('discord.js');
  const { getDailyResetDay, getNextDailyReset } = require('../db');
  const now = Date.now();
  const user = {
    has_patreon: 1, patreon_tier: 'common', explore_steps_today: 123, last_explore_reset: now - 1000,
    last_daily: 0, last_vote_at: 0, catchbot_end: 0, hunt_target_id: 0, hunt_completed: 0,
  };
  const payloads = [];
  const context = vm.createContext({
    command: 'cl', args: [], userId: 'trainer', PREFIX: '.', Date, Math, Number, Infinity, EmbedBuilder,
    message: { author: { username: 'Trainer', displayAvatarURL: () => 'https://example.test/a.png' },
      reply: async (value) => { payloads.push(value); } },
    getUser: () => user, getPatreonPerks: () => ({ exploreSteps: 500 }), getExploreStepStatus: data.getExploreStepStatus,
    getDailyResetDay, getNextDailyReset,
    getCatchbotData: () => ({}), getUserQuests: () => [],
    getWorldBossStaffRoles: async () => ({ staff: false, freeSpawns: false }),
    getStaffWorldBossSpawnCount: () => 0, WORLD_BOSS_STAFF_FREE_SPAWNS: 2, WORLD_BOSS_EMOJI: 'boss',
    db: { prepare: () => ({ get: () => null }) },
  });
  vm.runInContext(`async function run() { ${extract("    if (command === 'checklist' || command === 'cl') {", "\n    if (command === 'trade'")} }`, context);
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /Explore steps: \*\*123\/500\*\* — resets/);
  user.last_explore_reset = now - 86400000;
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /Explore steps: \*\*0\/500\*\*/);
  user.explore_steps_today = 500;
  user.last_explore_reset = now;
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /✅ 🗺️ Explore steps: \*\*500\/500\*\*/);
  user.has_patreon = 0;
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /Explore requires an active Patreon tier/);
  context.getWorldBossStaffRoles = async () => ({ staff: true, freeSpawns: true });
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /⬜ boss Free World Boss spawns: \*\*0\/2\*\* — use `\.wb spawn`!/);
  context.getStaffWorldBossSpawnCount = () => 1;
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /⬜ boss Free World Boss spawns: \*\*1\/2\*\*/);
  context.getStaffWorldBossSpawnCount = () => 2;
  await context.run();
  assert.match(payloads.at(-1).embeds[0].data.description, /✅ boss Free World Boss spawns: \*\*2\/2\*\* — resets/);
  context.getWorldBossStaffRoles = async () => ({ staff: true, freeSpawns: false });
  await context.run();
  assert.doesNotMatch(payloads.at(-1).embeds[0].data.description, /Free World Boss spawns/);
});

testLegacyMaps('Explore zooms each standalone map and follows the trainer without cropping the map world', async () => {
  const originalFetch = global.fetch;
  const icon = createCanvas(4, 4);
  const iconCtx = icon.getContext('2d');
  iconCtx.fillStyle = '#ff00ff';
  iconCtx.fillRect(0, 0, 4, 4);
  iconCtx.clearRect(0, 0, 2, 4);
  let fetches = 0;
  const chestIcon = createCanvas(4, 4);
  chestIcon.getContext('2d').fillStyle = '#00ff00';
  chestIcon.getContext('2d').fillRect(0, 0, 4, 4);
  global.fetch = async () => {
    fetches += 1;
    const image = fetches === 1 ? icon : chestIcon;
    return { ok: true, arrayBuffer: async () => image.toBuffer('image/png') };
  };
  try {
    for (const [map, theme] of Object.entries(data.EXPLORE_MAPS)) {
      for (let variant = 0; variant < theme.images.length; variant += 1) {
        const { width, height } = renderer.getExploreMapSize(map, variant);
        const original = await loadImage(require('node:path').join(__dirname, '..', 'assets', 'explore', theme.images[variant].file));
        const zoom = map === 'water' && variant === 1 ? 1.5 : 2;
        const background = createCanvas(width, height);
        const backgroundCtx = background.getContext('2d');
        backgroundCtx.imageSmoothingEnabled = false;
        backgroundCtx.drawImage(original, 0, 0, width, height);
        for (const [x, y] of [[304, Math.floor(height / 2) - 16], [0, 0], [width - 32, height - 32]]) {
          const image = await loadImage(await renderer.renderExploreMap(map, x, y, 'https://example.test/icon.png', variant));
          assert.equal(image.width, 640);
          assert.equal(image.height, 480);
          const result = createCanvas(image.width, image.height);
          const context = result.getContext('2d');
          context.drawImage(image, 0, 0);
          const viewX = Math.max(0, Math.min(width - 640 / zoom, x + 16 - 320 / zoom));
          const viewY = Math.max(0, Math.min(height - 480 / zoom, y + 16 - 240 / zoom));
          const expected = createCanvas(640, 480);
          const expectedCtx = expected.getContext('2d');
          expectedCtx.imageSmoothingEnabled = false;
          expectedCtx.scale(zoom, zoom);
          expectedCtx.translate(-viewX, -viewY);
          expectedCtx.drawImage(background, 0, 0);
          for (const [px, py] of [[200, 80], [440, 80], [200, 400], [440, 400]]) {
            assert.deepEqual([...context.getImageData(px, py, 1, 1).data], [...expectedCtx.getImageData(px, py, 1, 1).data]);
          }
          const size = map === 'water' && variant === 1 ? 40 : 24;
          const trainerX = Math.max(0, Math.min(width - size, x + (32 - size) / 2));
          const trainerY = Math.max(0, Math.min(height - size, y + 32 - size));
          assert.deepEqual([...context.getImageData(
            Math.floor((trainerX + size * 0.75 - viewX) * zoom), Math.floor((trainerY + size / 2 - viewY) * zoom), 1, 1
          ).data], [255, 0, 255, 255]);
        }
      }
    }
    assert.equal(fetches, 1);
    const chestMap = await loadImage(await renderer.renderExploreMap('grass', 48, 64, 'https://example.test/icon.png', 0, { x: 80, y: 64 }));
    const chestCanvas = createCanvas(chestMap.width, chestMap.height);
    const chestContext = chestCanvas.getContext('2d');
    chestContext.drawImage(chestMap, 0, 0);
    assert.deepEqual([...chestContext.getImageData(200, 160, 1, 1).data], [0, 255, 0, 255]);
    const occupiedMap = await loadImage(await renderer.renderExploreMap('grass', 48, 64, 'https://example.test/icon.png', 0, { x: 48, y: 64 }));
    const occupiedCanvas = createCanvas(occupiedMap.width, occupiedMap.height);
    const occupiedContext = occupiedCanvas.getContext('2d');
    occupiedContext.drawImage(occupiedMap, 0, 0);
    assert.deepEqual([...occupiedContext.getImageData(135, 160, 1, 1).data], [255, 0, 255, 255]);
    assert.notDeepEqual([...occupiedContext.getImageData(100, 190, 1, 1).data], [0, 255, 0, 255]);
    const emptyMap = await loadImage(await renderer.renderExploreMap('grass', 48, 64, 'https://example.test/icon.png', 0));
    const emptyCanvas = createCanvas(emptyMap.width, emptyMap.height);
    const emptyContext = emptyCanvas.getContext('2d');
    emptyContext.drawImage(emptyMap, 0, 0);
    assert.notDeepEqual([...chestContext.getImageData(200, 160, 1, 1).data], [...emptyContext.getImageData(200, 160, 1, 1).data]);
    assert.notDeepEqual([...chestContext.getImageData(212, 160, 1, 1).data], [...emptyContext.getImageData(212, 160, 1, 1).data]);
    assert.deepEqual([...chestContext.getImageData(216, 160, 1, 1).data], [...emptyContext.getImageData(216, 160, 1, 1).data]);
    const rightEdge = await loadImage(await renderer.renderExploreMap('grass', 608, 64, 'https://example.test/icon.png', 0, { x: 560, y: 64 }));
    chestContext.drawImage(rightEdge, 0, 0);
    assert.deepEqual([...chestContext.getImageData(500, 160, 1, 1).data], [0, 255, 0, 255]);
    assert.deepEqual([...chestContext.getImageData(620, 160, 1, 1).data], [255, 0, 255, 255]);
    const centered = await loadImage(await renderer.renderExploreMap('grass', 304, 200, 'https://example.test/icon.png', 0));
    chestContext.drawImage(centered, 0, 0);
    assert.deepEqual([...chestContext.getImageData(330, 240, 1, 1).data], [255, 0, 255, 255]);
    assert.equal(fetches, 2);
    await assert.rejects(renderer.renderExploreMap('missing', 0, 0, 'x'), /Unknown Explore map/);
    await assert.rejects(renderer.renderExploreMap('grass', 0, 0, null), /No trainer icon/);
    global.fetch = async () => ({ ok: false, status: 404 });
    await assert.rejects(renderer.renderExploreMap('grass', 0, 0, 'https://example.test/missing.png'), /HTTP 404/);
    global.fetch = async () => ({ ok: true, arrayBuffer: async () => icon.toBuffer('image/png') });
    await renderer.renderExploreMap('grass', 0, 0, 'https://example.test/missing.png');
  } finally {
    global.fetch = originalFetch;
  }
});

test('the Explore world uses smaller trainer icons', async () => {
  const originalFetch = global.fetch;
  const icon = createCanvas(4, 4);
  icon.getContext('2d').fillStyle = '#ff00ff';
  icon.getContext('2d').fillRect(0, 0, 4, 4);
  global.fetch = async () => ({ ok: true, arrayBuffer: async () => icon.toBuffer('image/png') });
  try {
    for (const [map, variant, size] of [
      ['world', 0, 24],
    ]) {
      const { width, height } = renderer.getExploreMapSize(map, variant);
      const zoom = 1.6;
      const image = await loadImage(await renderer.renderExploreMap(
        map, 304, Math.floor(height / 2) - 16, 'https://example.test/size-icon.png', variant
      ));
      const canvas = createCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const posX = 304;
      const posY = Math.floor(height / 2) - 16;
      const viewX = Math.max(0, Math.min(width - 640 / zoom, posX + 16 - 320 / zoom));
      const viewY = Math.max(0, Math.min(height - 480 / zoom, posY + 16 - 240 / zoom));
      const left = Math.round((posX + (32 - size) / 2 - viewX) * zoom);
      const top = Math.round((posY + 32 - size - viewY) * zoom);
      const renderedSize = Math.round(size * zoom);
      for (const [x, y] of [
        [left + 2, top + 2],
        [Math.floor(left + renderedSize - 2), Math.floor(top + renderedSize - 2)],
      ]) {
        assert.deepEqual([...ctx.getImageData(x, y, 1, 1).data], [255, 0, 255, 255]);
      }
      for (const [x, y] of [[left - 1, top], [left, top - 1], [Math.ceil(left + renderedSize), top]]) {
        assert.notDeepEqual([...ctx.getImageData(x, y, 1, 1).data], [255, 0, 255, 255]);
      }
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('Explore scales trainer icons while preserving their proportions', async () => {
  const originalFetch = global.fetch;
  const icons = {
    'https://example.test/tall.png': [4, 8],
    'https://example.test/wide.png': [8, 4],
  };
  global.fetch = async (url) => {
    const [width, height] = icons[url];
    const icon = createCanvas(width, height);
    const ctx = icon.getContext('2d');
    ctx.fillStyle = '#ff00ff';
    ctx.fillRect(0, 0, width, height);
    return { ok: true, arrayBuffer: async () => icon.toBuffer('image/png') };
  };
  try {
    for (const [url, inside, outside] of [
      ['https://example.test/tall.png', [[312, 229], [327, 263]], [[309, 229], [329, 263]]],
      ['https://example.test/wide.png', [[302, 248], [336, 261]], [[299, 248], [336, 243]]],
    ]) {
      const image = await loadImage(await renderer.renderExploreMap('world', 48, 64, url));
      const canvas = createCanvas(image.width, image.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      for (const [x, y] of inside) {
        assert.deepEqual([...ctx.getImageData(x, y, 1, 1).data], [255, 0, 255, 255]);
      }
      for (const [x, y] of outside) {
        assert.notDeepEqual([...ctx.getImageData(x, y, 1, 1).data], [255, 0, 255, 255]);
      }
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('Explore keeps the trainer visible and centered at wrapped map edges', async () => {
  const originalFetch = global.fetch;
  const icon = createCanvas(4, 4);
  icon.getContext('2d').fillStyle = '#ff00ff';
  icon.getContext('2d').fillRect(0, 0, 4, 4);
  global.fetch = async () => ({ ok: true, arrayBuffer: async () => icon.toBuffer('image/png') });
  try {
    const { width, height } = renderer.getExploreMapSize('world', 0);
    assert.equal(renderer.TRAINER_WIDTH, 32);
    assert.equal(renderer.TRAINER_HEIGHT, 32);
    for (const [x, y, left, top] of [
      [0, 0, 301, 227],
      [304, 224, 301, 227],
      [width - 32, height - 32, 301, 227],
    ]) {
      const image = await loadImage(await renderer.renderExploreMap('world', x, y, 'https://example.test/square.png'));
      const canvas = createCanvas(640, 480);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      for (const [px, py] of [[left, top], [left + 37, top + 37]]) {
        assert.deepEqual([...ctx.getImageData(px, py, 1, 1).data], [255, 0, 255, 255]);
      }
      if (left > 0) assert.notDeepEqual([...ctx.getImageData(left - 1, top, 1, 1).data], [255, 0, 255, 255]);
      if (top > 0) assert.notDeepEqual([...ctx.getImageData(left, top - 1, 1, 1).data], [255, 0, 255, 255]);
    }
  } finally {
    global.fetch = originalFetch;
  }
});

testLegacyMaps('Fire Map 1 blocks lava and movement across it', () => {
  const { width, height } = renderer.getExploreMapSize('fire', 0);
  const map = data.EXPLORE_MAPS.fire.images[0];
  for (const [sourceX, sourceY] of [[320, 20], [320, 80], [320, 130], [320, 160]]) {
    const x = sourceX * width / map.width - 16;
    const y = sourceY * height / map.height - 16;
    assert.equal(renderer.isExploreMoveBlocked('fire', 0, x - 32, y, x, y), true);
    assert.equal(renderer.isExploreMoveBlocked('fire', 0, x - 80, y, x + 80, y), true);
  }
  assert.equal(renderer.isExploreMoveBlocked('fire', 0, 304, 200, 304, 200), false);
  assert.equal(renderer.isExploreMoveBlocked('fire', 0, 304, 200, 304, 140), true);
  assert.equal(renderer.isExploreMoveBlocked('fire', 0, 100, 200, 132, 200), false);
  assert.equal(renderer.isExploreMoveBlocked('grass', 0, 300, 160, 332, 192), false);
  assert.equal(renderer.isExploreMoveBlocked('water', 0, 300, 160, 332, 192), false);
});

testLegacyMaps('Fire Maps block lava while leaving their starts accessible', () => {
  const targets = [
    { lava: [[320, 20], [320, 80], [320, 130], [320, 160]] },
    { lava: [[65, 75], [177, 86], [210, 248], [145, 312], [250, 312], [200, 330]] },
  ];
  for (const [variant, target] of targets.entries()) {
    const map = data.EXPLORE_MAPS.fire.images[variant];
    const { width, height } = renderer.getExploreMapSize('fire', variant);
    for (const [reason, points] of Object.entries(target)) {
      for (const [sourceX, sourceY] of points) {
        const x = sourceX * width / map.width - 16;
        const y = sourceY * height / map.height - 16;
        assert.equal(renderer.getExploreMoveBlockReason('fire', variant, x - 80, y, x + 80, y), reason);
      }
    }
    const startX = Math.floor((width - renderer.TRAINER_WIDTH) * map.startX);
    const startY = Math.floor((height - renderer.TRAINER_HEIGHT) * map.startY);
    assert.equal(renderer.getExploreMoveBlockReason('fire', variant, startX, startY, startX, startY), null);
    assert.ok([[32, 0], [-32, 0], [0, 32], [0, -32]]
      .some(([dx, dy]) => !renderer.isExploreMoveBlocked('fire', variant, startX, startY, startX + dx, startY + dy)));
  }
  assert.equal(renderer.getExploreMoveBlockReason('grass', 0, 300, 160, 332, 192), null);
});

testLegacyMaps('Fire Map 2 stairs can be crossed in both directions', () => {
  const map = data.EXPLORE_MAPS.fire.images[1];
  const { width, height } = renderer.getExploreMapSize('fire', 1);
  for (const [sourceX, top, bottom] of [[120, 129, 159], [328, 193, 223]]) {
    const x = sourceX * width / map.width - 16;
    const y1 = top * height / map.height - 32;
    const y2 = bottom * height / map.height;
    assert.equal(renderer.getExploreMoveBlockReason('fire', 1, x, y1, x, y2), null);
    assert.equal(renderer.getExploreMoveBlockReason('fire', 1, x, y2, x, y1), null);
  }
});

testLegacyMaps('Explore chests only spawn in positions reachable around lava within four moves', () => {
  const canMove = (x, y, nextX, nextY) =>
    !renderer.isExploreMoveBlocked('fire', 0, x, y, nextX, nextY);
  const start = { x: 304, y: 230 };
  const { width, height } = renderer.getExploreMapSize('fire', 0);
  let frontier = [start];
  const reachable = new Set([`${start.x},${start.y}`]);
  for (let distance = 0; distance < 4; distance += 1) {
    const next = [];
    for (const point of frontier) {
      for (const dx of [-32, 0, 32]) {
        for (const dy of [-32, 0, 32]) {
          const x = point.x + dx;
          const y = point.y + dy;
          const key = `${x},${y}`;
          if (x < 0 || x > width - 32 || y < 0 || y > height - 32
              || reachable.has(key) || !canMove(point.x, point.y, x, y)) continue;
          reachable.add(key);
          next.push({ x, y });
        }
      }
    }
    frontier = next;
  }
  for (let i = 0; i < 100; i += 1) {
    const chest = chests.spawnExploreChest(start.x, start.y, width - 32, height - 32, 32, () => i / 100, canMove);
    assert.ok(reachable.has(`${chest.x},${chest.y}`));
    assert.equal(canMove(chest.x, chest.y, chest.x, chest.y), true);
    assert.notDeepEqual({ x: chest.x, y: chest.y }, start);
  }
});

test('Explore uses map data, configured shiny eligibility and Patreon rates', () => {
  const math = Object.create(Math);
  let rolls = [];
  math.random = () => {
    assert.ok(rolls.length, 'Unexpected random roll');
    return rolls.shift();
  };
  let perks = { shinyRatePct: 0, goldenBoost: 0 };
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, EXPLORE_EXCLUSIVES: data.EXPLORE_EXCLUSIVES, EXPLORE_GOLDENS: data.EXPLORE_GOLDENS,
    EXPLORE_TYPE_SHINIES: data.EXPLORE_TYPE_SHINIES,
    isPokemonVariantRemoved: () => false,
    getExplorePoolType: data.getExplorePoolType, getExploreCatalogEntries: () => [], getExploreLegendaryEntries: () => [],
    db: { prepare: () => ({ get: (id) => ({
      id, species_id: id, slug: `pokemon-${id}`, name: `Pokemon ${id}`, species_name: `Pokemon ${id}`,
      rarity: 'Common', types: '["normal"]', is_default: 1,
    }) }) },
    getUser: () => ({ has_patreon: 0 }), getPatreonPerks: () => perks,
    getTotalEffectiveShinyBonus: () => 0, BASE_SHINY_RATE: 0.01, PATREON_SHINY_RATE: 0.02,
    HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    advanceEncounterPity: () => 1, resetEncounterPity: () => {},
    FULL_ODDS_SHINY_PITY_LIMIT: 750,
  });
  assert.match(source, /const EXPLORE_GOLDEN_CHANCE = 1 \/ 5000;/);
  vm.runInContext(extract('function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract('const EXPLORE_GOLDEN_CHANCE', '\nfunction getEventPokemonKey('), ctx);
  for (const [map, expected] of [['grass', 1], ['fire', 4], ['water', 7]]) {
    rolls = [0.9, 0, 0.5];
    const result = ctx.rollExploreEncounter('user', map);
    assert.equal(result.speciesId, expected);
    assert.equal(result.isShiny, false);
    assert.equal(result.isExplore, true);
  }
  // The second grass entry cannot be shiny, even when the shiny roll succeeds.
  rolls = [0.9, 0.08];
  assert.equal(ctx.rollExploreEncounter('user', 'grass').isShiny, false);
  perks = { shinyRatePct: 50, goldenBoost: 0.25 };
  rolls = [0.9, 0, 0.014];
  assert.equal(ctx.rollExploreEncounter('user', 'grass').isShiny, true);
  // A Golden roll between the normal and boosted chances selects Treecko directly.
  rolls = [0.00024];
  const golden = ctx.rollExploreEncounter('user', 'grass');
  assert.equal(golden.speciesId, 252);
  assert.equal(golden.isGolden, true);
  rolls = [0.00026, 0.26, 0.9];
  assert.equal(Boolean(ctx.rollExploreEncounter('user', 'grass').isGolden), false);
  perks = { shinyRatePct: 0, goldenBoost: 0 };
  rolls = [0.0002, 0.26, 0.9];
  assert.equal(Boolean(ctx.rollExploreEncounter('user', 'grass').isGolden), false);
  perks = { shinyRatePct: 50, goldenBoost: 0.25 };
  const weights = { Uncommon: 60, Rare: 30, 'Super Rare': 10 };
  for (const [map, entries] of Object.entries(data.EXPLORE_EXCLUSIVES)) {
    const total = entries.reduce((sum, entry) => sum + weights[entry[1]], 0);
    let previous = 0;
    for (const [id, rarity, shiny] of entries) {
      const selection = (previous + weights[rarity] / 2) / total;
      previous += weights[rarity];
      rolls = [0.9, selection, ...(shiny ? [0] : [])];
      const result = ctx.rollExploreEncounter('user', map);
      assert.equal(result.speciesId, id);
      assert.equal(result.rarity, rarity);
      assert.equal(result.isShiny, shiny);
      assert.equal(rolls.length, 0);
      if (data.EXPLORE_GOLDENS[map] === id) {
        rolls = [0];
        const goldenResult = ctx.rollExploreEncounter('user', map);
        assert.equal(goldenResult.speciesId, id);
        assert.equal(goldenResult.isGolden, true);
        assert.equal(goldenResult.isShiny, false);
      }
    }
  }
  assert.throws(() => ctx.rollExploreEncounter('user', 'invalid'), /Unknown Explore map/);
  ctx.EXPLORE_EXCLUSIVES = { grass: [[1, 'Uncommon', true], [906, 'Super Rare', true]] };
  ctx.getExploreCatalogEntries = () => [
    { species_id: 906, rarity: 'Super Rare' }, { species_id: 907, rarity: 'Rare' },
  ];
  rolls = [0.9, 0.99];
  const paldea = ctx.rollExploreEncounter('user', 'grass');
  assert.equal(paldea.speciesId, 907);
  assert.equal(paldea.isShiny, false);
  assert.equal(rolls.length, 0);
});

test('Golden Poochyena is exclusive to Dark Explore and Golden Mightyena is an evolution', () => {
  assert.equal(data.EXPLORE_GOLDENS.dark, 261);
  assert.equal(data.EXPLORE_GOLDENS.grass, 252);
  assert.deepEqual(Object.values(data.EXPLORE_GOLDENS).filter((id) => id === 261), [261]);
  assert.equal(Object.values(data.EXPLORE_GOLDENS).includes(262), false);
  assert.equal(data.EXPLORE_EXCLUSIVE_SPECIES_IDS.includes(261), false);
  const { getGoldenSpriteUrl } = require('../golden-pokemon');
  const goldenDex = require('../pokemon-database/golden-dex.json');
  for (const [id, dex] of [[261, 9261], [262, 9262]]) {
    assert.equal(goldenDex.find((entry) => entry.species_id === id && entry.is_default).dex_number, dex);
    assert.equal(getGoldenSpriteUrl(id), `https://graphics.tppcrpg.net/xy/golden/${id}M.gif`);
  }
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const evolutionCtx = vm.createContext({
    db: { prepare: (sql) => ({ get: (id) => sql.includes('species_id = ?')
      ? { slug: id === 261 ? 'poochyena' : 'mightyena' } : { slug: id } }) },
  });
  vm.runInContext(dbSource.slice(dbSource.indexOf('function resolveSpeciesEvolution('),
    dbSource.indexOf('\nfunction resolveItemEvolution(')), evolutionCtx);
  assert.equal(evolutionCtx.resolveSpeciesEvolution(261, 262, {
    form_rarity: 'Golden', form_default: 1, is_golden: 1,
  }).slug, 'mightyena');
  const math = Object.create(Math);
  let rolls = [];
  math.random = () => { assert.ok(rolls.length); return rolls.shift(); };
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, EXPLORE_EXCLUSIVES: data.EXPLORE_EXCLUSIVES,
    EXPLORE_TYPE_SHINIES: data.EXPLORE_TYPE_SHINIES, EXPLORE_GOLDENS: data.EXPLORE_GOLDENS,
    isPokemonVariantRemoved: () => false, getExplorePoolType: data.getExplorePoolType,
    getExploreCatalogEntries: (map) => map === 'dark' ? [{ species_id: 261, rarity: 'Common' }]
      : [{ species_id: 262, rarity: 'Uncommon' }],
    getExploreLegendaryEntries: () => [], getPatreonPerks: () => ({ goldenBoost: 0, shinyRatePct: 0 }),
    getUser: () => ({}),
    getTotalEffectiveShinyBonus: () => 0, BASE_SHINY_RATE: 0.001,
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    db: { prepare: () => ({ get: (id) => ({
      id, species_id: id, slug: `pokemon-${id}`, name: `Pokemon ${id}`, species_name: `Pokemon ${id}`,
      rarity: id === 261 ? 'Common' : 'Uncommon', types: '["dark"]', is_default: 1,
    }) }) },
  });
  vm.runInContext(extract('function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract('const EXPLORE_GOLDEN_CHANCE', '\nfunction getEventPokemonKey('), ctx);
  rolls = [0.00019];
  assert.equal(ctx.rollExploreEncounter('user', 'dark').isGolden, true);
  rolls = [0.0002, 0, 0.9];
  assert.equal(Boolean(ctx.rollExploreEncounter('user', 'dark').isGolden), false);
  rolls = [0.9, 0, 0];
  assert.equal(Boolean(ctx.rollExploreEncounter('user', 'grass').isGolden), false);
  for (const [map, id] of Object.entries(data.EXPLORE_GOLDENS)) {
    rolls = [0.000199999];
    const golden = ctx.rollExploreEncounter('user', map);
    assert.equal(golden.speciesId, id, map);
    assert.equal(golden.rarity, 'Golden', map);
    assert.equal(golden.isShiny, false, map);
  }
  rolls = [0, 0.9];
  assert.equal(Boolean(ctx.rollExploreEncounter('user', 'electric').isGolden), false);
});

test('Explore session selects world sectors, enforces Patreon access and preserves encounter modifiers', async () => {
  const events = new EventEmitter();
  const user = { has_patreon: 1, patreon_tier: 'common', explore_steps_today: 0, last_explore_reset: Date.now(),
    grazz_buff_encounters: 5, repel_encounters: 7,
    coins: 0, shiny_charms: 5, amulet_coins: 10, explore_shiny_charm: 0, explore_amulet_coin: 0,
    pokeballs: 2, greatballs: 0, ultraballs: 0, premierballs: 0, masterballs: 0 };
  const payloads = [];
  let endPromise;
  let cancelled = false;
  let collectorOptions;
  let abilityResolutions = 0;
  const collector = {
    on(name, fn) { events.on(name, fn); return this; },
    stop(reason) {
      endPromise = events.listeners('end')[0](null, reason);
      events.removeAllListeners();
    },
  };
  const msg = {
    author: { id: 'trainer' }, guildId: 'guild', channelId: 'channel',
    reply: async (payload) => {
      payloads.push(payload);
      let attachment = { id: 'initial-map', name: 'explore.png' };
      return {
        attachments: { find: (predicate) => attachment && predicate(attachment) ? attachment : undefined },
        edit: async (p) => {
          payloads.push(p);
          if (p.files?.length) attachment = { id: `map-${payloads.length}`, name: 'explore.png' };
          else if (!p.attachments?.length) attachment = null;
        },
        createMessageComponentCollector: (options) => { collectorOptions = options; return collector; },
      };
    },
  };
  let rollAbility;
  let shinyBoost;
  let encounterSector;
  let encounterVariant = {};
  let nextRolls = [];
  let rewardChoice = 'shiny';
  let chestLifetime = 5;
  let clockOffset = 0;
  class TestDate extends Date { static now() { return Date.now() + clockOffset; } }
  const rendered = [];
  let position;
  const tierPerks = patreonPerks();
  const { getDailyResetDay, getNextDailyReset } = require('../db');
  const math = Object.create(Math);
  math.random = () => nextRolls.length ? nextRolls.shift() : 0;
  const ctx = vm.createContext({
    Math: math, Date: TestDate, console, require: () => ({
      ...renderer, renderExploreMap: async (map, x, y, icon, variant) => {
        rendered.push({ map, variant });
        position = { x, y };
        return Buffer.from('image');
      },
    }), Buffer, ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    command: 'explore', args: [], message: msg, userId: 'trainer', PREFIX: '.',
    selectExploreMap: data.selectExploreMap, getExploreStepStatus: data.getExploreStepStatus,
    getExploreSector: data.getExploreSector, getExploreSectorStart: data.getExploreSectorStart,
    getNextExploreSector: data.getNextExploreSector, getExploreSectorNeighbors: data.getExploreSectorNeighbors,
    getDailyResetDay, getNextDailyReset,
    CHEST_EMOJI: chests.CHEST_EMOJI, CHEST_SPAWN_CHANCE: 0, EXPLORE_ITEMS: chests.EXPLORE_ITEMS,
    spawnExploreChest: (x, y) => ({ x, y: y - 32, stepsRemaining: chestLifetime }),
    chooseExploreChestReward: (current, loot) => {
      if (rewardChoice === 'shiny' && !current.explore_shiny_charm) return { special: 'shiny' };
      if (rewardChoice === 'amulet' && !current.explore_amulet_coin) return { special: 'amulet' };
      if (chests.EXPLORE_ITEMS[rewardChoice] && !current[chests.EXPLORE_ITEMS[rewardChoice].field]) return { special: rewardChoice };
      return { ...loot[0], quantity: 500 };
    },
    db: { transaction: (fn) => ({ immediate: fn }) },
    EMOJIS: { pokecoin: 'coin', pokeball: 'pokeball', greatball: 'greatball', ultraball: 'ultraball', rarecandy: 'candy', repel: 'repel', shinyCharm: 'charm', amuletcoin: 'amulet' },
    getPokemonSpriteEmoji: (pokemon) => pokemon.isShiny ? ':shiny:' : pokemon.isGolden ? ':golden:' : ':pokemon:',
    activeExploreSessions: new Set(), BALL_CONFIG: Object.fromEntries(
      [['pb', 'pokeballs'], ['gb', 'greatballs'], ['ub', 'ultraballs'], ['prb', 'premierballs'], ['mb', 'masterballs']]
        .map(([key, column]) => [key, { column, buttonEmoji: '🔴' }])
    ),
    RARITY_EMOJIS: { uncommon: ':uncommon:', rare: ':rare:', shiny: ':shiny-rarity:' },
    getUser: () => user, updateUser: (_id, fields) => Object.assign(user, fields),
    getPatreonPerks: () => tierPerks.tiers[user.patreon_tier] || tierPerks.none,
    incrementUser: (_id, fields) => { for (const [key, amount] of Object.entries(fields)) user[key] += amount; },
    getTrainerIconUrl: () => 'trainer-icon', resolveLeadOverworldAbility: async () => { abilityResolutions++; return 'frisk'; },
    getExploreEncounterMultiplier: (ability) => { rollAbility = ability; return 1; },
    getMessageChannelCatchRateBoost: () => 5,
    rollExploreEncounter: (_id, map, boost) => {
      encounterSector = map;
      shinyBoost = boost;
      return { id: 1, name: 'Bulbasaur', rarity: 'Uncommon', isExplore: true, map, ...encounterVariant };
    },
    getBallDexIconsForCatch: () => ':balldex:',
    rollWildHeldItem: () => { throw new Error('Explore must not roll held items'); },
    getDisplayRarity: (rarity) => rarity,
    getRarityEmojis: () => '',
    askForBall: async (_message, _id, wild, _mode, options) => {
      assert.equal(wild.overworldAbility, 'frisk');
      assert.equal(wild.heldItem, undefined);
      assert.equal(options.counterSource, 'explore');
      options.inline.onSpawn({ title: 'Encounter details' });
      options.inline.onCancelReady(() => { cancelled = true; });
      options.onHandler(async (interaction) => {
        await interaction.deferUpdate();
        options.onHandler(null);
        options.inline.onCatch(wild, 123);
        await options.inline.onEdit('Caught Bulbasaur! :balldex:');
      });
    },
    replyToInteractionFailure: async (_interaction, text) => { throw new Error(text); },
  });
  vm.runInContext(`async function run() { ${extract("    if (command === 'explore' || command === 'exp') {", "\n    if (command === 'team') {")} }`, ctx);
  ctx.args = [];
  user.patreon_tier = null;
  await ctx.run();
  assert.match(payloads.at(-1), /requires an active Patreon tier/);
  assert.equal(ctx.activeExploreSessions.size, 0);
  ctx.command = 'exp';
  await ctx.run();
  assert.match(payloads.at(-1), /requires an active Patreon tier/);
  user.patreon_tier = 'common';
  user.has_patreon = 0;
  await ctx.run();
  assert.match(payloads.at(-1), /requires an active Patreon tier/);
  user.has_patreon = 1;
  ctx.args = ['fm', '4'];
  await ctx.run();
  assert.match(payloads.at(-1), /Usage/);
  ctx.args = [];
  payloads.length = 0;
  await ctx.run();
  assert.match(payloads[0].content, /World Map.*Grass.*0\/500/);
  assert.doesNotMatch(payloads[0].content, /seconds left|Session:/);
  assert.deepEqual(rendered.at(-1), { map: 'world', variant: 0 });
  assert.equal(ctx.activeExploreSessions.has('trainer'), true);
  assert.equal(user.last_explore_sector, 'grass');
  assert.deepEqual(Array.from(payloads.at(-1).components.slice(0, 3), (row) => Array.from(row.components.slice(0, 3),
    (button) => [button.data.emoji.name, button.data.label])).flat(), [
    ['↖️', undefined], ['⬆️', undefined], ['↗️', undefined],
    ['⬅️', undefined], ['🔍', undefined], ['➡️', undefined],
    ['↙️', undefined], ['⬇️', undefined], ['↘️', undefined],
  ]);
  ctx.command = 'explore';
  await ctx.run();
  assert.match(payloads.at(-1), /already have an active Explore session/);
  assert.equal(user.last_explore_sector, 'grass');
  const click = async (id, actor = 'trainer', deferUpdate = async () => {}) => {
    const replies = [];
    await events.listeners('collect')[0]({
      user: { id: actor }, customId: id,
      reply: async (value) => replies.push(value),
      deferUpdate,
    });

    return replies;
  };
  assert.match((await click('exp_up', 'other'))[0].content, /own adventure/);
  let acknowledge;
  const firstMove = click('exp_up', 'trainer', () => new Promise((resolve) => { acknowledge = resolve; }));
  assert.equal(abilityResolutions, 1);
  acknowledge();
  await firstMove;
  assert.equal(user.explore_steps_today, 1);
  assert.equal(user.grazz_buff_encounters, 5);
  assert.equal(user.repel_encounters, 7);
  assert.equal(rollAbility, 'frisk');
  assert.equal(shinyBoost, 5);
  assert.equal(encounterSector, 'grass');
  assert.match(payloads.at(-1).content, /❗ :uncommon: :pokemon: \*\*Bulbasaur\*\* appeared!/);
  assert.match(payloads.at(-1).content, /:balldex:/);
  assert.doesNotMatch(payloads.at(-1).content, /\*\*Uncommon\*\*/);
  assert.doesNotMatch(payloads.at(-1).content, /\([^)]*\)/);
  assert.doesNotMatch(payloads.at(-1).content, /throw a ball with the buttons on the right/i);
  assert.equal(payloads.at(-1).components[0].components[1].data.disabled, false);
  user.explore_steps_today = 500;
  assert.match((await click('exp_down'))[0].content, /all of your exploring steps for today \(500\)/);
  assert.equal(user.explore_steps_today, 500);
  assert.equal(cancelled, false);
  cancelled = false;
  user.explore_steps_today = 1;
  await click('exp_up');
  const rendersBeforeSearch = rendered.length;
  await click('exp_search');
  assert.equal(rendered.length, rendersBeforeSearch);
  assert.equal(payloads.at(-1).files.length, 0);
  assert.ok(payloads.at(-1).attachments[0].id);
  assert.match(payloads.at(-1).content, /no chest at your position/);
  assert.equal(payloads.at(-1).components[0].components[3].data.disabled, false);
  nextRolls = [0.9, 0.9];
  await click('exp_down');
  assert.equal(cancelled, true);
  assert.match(payloads.at(-1).content, /No Pokémon appeared/);
  assert.match((await click('exp_ball:pb'))[0].content, /no wild Pokémon/);
  cancelled = false;
  await click('exp_up');
  const rendersBeforeCatch = rendered.length;
  await click('exp_ball:pb');
  assert.equal(rendered.length, rendersBeforeCatch);
  assert.equal(payloads.at(-1).files.length, 0);
  assert.match(payloads.at(-1).content, /Caught Bulbasaur/);
  assert.match(payloads.at(-1).content, /:balldex:/);
  await click('exp_down');
  await click('exp_ball:pb');
  encounterVariant = { isShiny: true };
  await click('exp_up');
  await click('exp_ball:pb');
  encounterVariant = {};
  await click('exp_run');
  await endPromise;
  assert.ok(payloads.at(-1).content.includes('<:caught:1581300188536905848> Pokémon caught (3): :pokemon:² :shiny:¹'));
  assert.ok(payloads.at(-1).content.includes(`${chests.CHEST_EMOJI} Items found (0): None`));
  assert.ok(payloads.at(-1).content.includes('coin Coins earned: **369**'));
  assert.doesNotMatch(payloads.at(-1).content, /Session:.*seconds/);
  assert.equal(payloads.at(-1).components.length, 0);
  assert.equal(ctx.activeExploreSessions.has('trainer'), false);
  assert.equal(cancelled, false);

  const mockedSprite = ctx.getPokemonSpriteEmoji;
  const spriteContext = vm.createContext({});
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), spriteContext);
  ctx.getPokemonSpriteEmoji = spriteContext.getPokemonSpriteEmoji;
  user.explore_steps_today = 0;
  await ctx.run();
  await click('exp_up');
  await click('exp_ball:pb');
  await click('exp_down');
  await click('exp_ball:pb');
  encounterVariant = { name: 'Unknown Pokémon' };
  await click('exp_up');
  await click('exp_ball:pb');
  await click('exp_run');
  await endPromise;
  assert.ok(payloads.at(-1).content.includes(`Pokémon caught (3): ${spriteContext.getPokemonSpriteEmoji({ name: 'Bulbasaur' })}² Unknown Pokémon¹`));
  ctx.getPokemonSpriteEmoji = mockedSprite;
  encounterVariant = {};

  for (const variant of [{ isShiny: true }, { isGolden: true }, { rarity: 'Legendary' }, {}]) {
    encounterVariant = variant;
    user.explore_steps_today = 0;
    await ctx.run();
    await click('exp_up');
    assert.match(payloads.at(-1).content, /:(?:pokemon|shiny|golden): \*\*Bulbasaur\*\*/);
    assert.equal(payloads.at(-1).embeds.length, Object.keys(variant).length ? 1 : 0);
    await click('exp_ball:pb');
    assert.equal(payloads.at(-1).embeds.length, 0);
    await click('exp_run');
    await endPromise;
  }
  encounterVariant = {};
  user.explore_steps_today = 0;
  await ctx.run();
  await click('exp_search');
  assert.match(payloads.at(-1).content, /no chest at your position/);
  await click('exp_run');
  await endPromise;

  for (const [choice, expected] of [['shiny', 'charm'], ['amulet', 'amulet'], ['shiny', 'coin']]) {
    rewardChoice = choice;
    user.explore_steps_today = 0;
    ctx.CHEST_SPAWN_CHANCE = 0.1;
    await ctx.run();
    nextRolls = [0, 0.9];
    await click('exp_up');
    assert.doesNotMatch(payloads.at(-1).content, /chest appeared/i);
    ctx.CHEST_SPAWN_CHANCE = 0;
    nextRolls = [0.9];
    await click('exp_up');
    assert.match(payloads.at(-1).content, /Press 🔍 to open/);
    await click('exp_search');
    assert.match(payloads.at(-1).content, new RegExp(`found ${expected}`));
    assert.doesNotMatch(payloads.at(-1).content, /Press 🔍 to open/);
    await click('exp_run');
    await endPromise;
  }
  assert.equal(user.explore_shiny_charm, 1);
  assert.equal(user.explore_amulet_coin, 1);
  assert.equal(user.shiny_charms, 5);
  assert.equal(user.amulet_coins, 10);
  rewardChoice = 'basic';
  ctx.chooseExploreChestReward = (_current, loot) => ({ ...loot[1], quantity: 3 });
  user.explore_steps_today = 0;
  await ctx.run();
  for (let i = 0; i < 2; i += 1) {
    ctx.CHEST_SPAWN_CHANCE = 0.1;
    nextRolls = [0, 0.9];
    await click('exp_up');
    ctx.CHEST_SPAWN_CHANCE = 0;
    nextRolls = [0.9];
    await click('exp_up');
    await click('exp_search');
  }
  await click('exp_run');
  await endPromise;
  assert.ok(payloads.at(-1).content.includes(`${chests.CHEST_EMOJI} Items found (6): pokeball⁶`));
  chestLifetime = 2;
  ctx.CHEST_SPAWN_CHANCE = 0.1;
  user.explore_steps_today = 0;
  await ctx.run();
  nextRolls = [0, 0.9];
  await click('exp_up');
  assert.doesNotMatch(payloads.at(-1).content, /chest appeared/i);
  ctx.CHEST_SPAWN_CHANCE = 0;
  nextRolls = [0.9];
  await click('exp_right');
  assert.doesNotMatch(payloads.at(-1).content, /chest appeared/i);
  nextRolls = [0.9];
  await click('exp_right');
  assert.doesNotMatch(payloads.at(-1).content, /chest disappeared/i);
  await click('exp_run');
  await endPromise;
  chestLifetime = 5;

  for (const [key, item] of Object.entries(chests.EXPLORE_ITEMS)) {
    rewardChoice = key;
    ctx.chooseExploreChestReward = (current) => ({ special: key });
    user.explore_steps_today = 0;
    ctx.CHEST_SPAWN_CHANCE = 0.1;
    await ctx.run();
    nextRolls = [0, 0.9];
    await click('exp_up');
    ctx.CHEST_SPAWN_CHANCE = 0;
    nextRolls = [0.9];
    await click('exp_up');
    await click('exp_search');
    assert.equal(user[item.field], 1);
    assert.ok(payloads.at(-1).content.includes(`1x ${item.name}`));
    if (key === 'scanner') assert.match(payloads.at(-1).content, /90 seconds left/);
    await click('exp_run');
    await endPromise;
  }
  user.explore_steps_today = 0;
  ctx.CHEST_SPAWN_CHANCE = 0.1;
  chestLifetime = 5;
  await ctx.run();
  assert.match(payloads.at(-1).content, /90 seconds left/);
  nextRolls = [0.105, 0.9];
  await click('exp_up');
  assert.match(payloads.at(-1).content, /A chest appeared on the map/);
  ctx.CHEST_SPAWN_CHANCE = 0;
  for (let i = 0; i < 8; i += 1) {
    nextRolls = [0.9];
    await click(i % 2 === 0 ? 'exp_right' : 'exp_left');
    if (i === 7) assert.match(payloads.at(-1).content, /disappear in 2 movements/);
  }
  nextRolls = [0.9];
  await click('exp_right');
  assert.doesNotMatch(payloads.at(-1).content, /disappeared/);
  clockOffset = 76000;
  nextRolls = [0.9];
  await click('exp_left');
  assert.match(payloads.at(-1).content, /14 seconds left ❗❗/);
  assert.match(payloads.at(-1).content, /The chest disappeared/);
  await click('exp_run');
  await endPromise;
  clockOffset = 0;
  user.explore_steps_today = 0;
  ctx.CHEST_SPAWN_CHANCE = 0.1;
  await ctx.run();
  nextRolls = [0.11, 0.9];
  await click('exp_up');
  assert.doesNotMatch(payloads.at(-1).content, /A chest appeared/);
  nextRolls = [0.109999, 0.9];
  await click('exp_right');
  assert.match(payloads.at(-1).content, /A chest appeared/);
  await click('exp_run');
  await endPromise;
  for (const item of Object.values(chests.EXPLORE_ITEMS)) user[item.field] = 0;
  ctx.CHEST_SPAWN_CHANCE = 0;

  user.explore_steps_today = 500;
  await ctx.run();
  assert.equal(payloads.at(-1).components[0].components[0].data.disabled, true);
  assert.match((await click('exp_up'))[0].content, /all of your exploring steps for today \(500\)/);
  assert.equal(user.explore_steps_today, 500);
  await click('exp_run');
  await endPromise;
  user.explore_steps_today = 0;
  ctx.args = ['world', 'grass'];
  await ctx.run();
  for (let i = 0; i < 25; i++) {
    nextRolls = [0.9, 0.9];
    await click('exp_up');
  }
  assert.deepEqual(position, { x: 800, y: 0 });
  const previousEncounterSector = encounterSector;
  nextRolls = [0.9, 0.9];
  assert.deepEqual(await click('exp_up'), []);
  assert.deepEqual(position, { x: 800, y: 4768 });
  assert.match(payloads.at(-1).content, /World Map.*Normal/);
  assert.equal(encounterSector, previousEncounterSector);
  nextRolls = [0, 0];
  await click('exp_up');
  assert.equal(encounterSector, 'normal');
  nextRolls = [0.9, 0.9];
  await click('exp_down');
  assert.deepEqual(position, { x: 800, y: 4768 });
  await click('exp_down');
  assert.deepEqual(position, { x: 800, y: 0 });
  assert.match(payloads.at(-1).content, /World Map.*Grass/);
  for (let i = 0; i < 25; i++) {
    nextRolls = [0.9, 0.9];
    await click('exp_left');
  }
  assert.deepEqual(position, { x: 0, y: 0 });
  nextRolls = [0, 0];
  assert.deepEqual(await click('exp_left'), []);
  assert.deepEqual(position, { x: 9568, y: 0 });
  assert.match(payloads.at(-1).content, /World Map.*Rock/);
  assert.equal(encounterSector, 'rock');
  nextRolls = [0, 0];
  await click('exp_right');
  assert.deepEqual(position, { x: 0, y: 0 });
  assert.match(payloads.at(-1).content, /World Map.*Grass/);
  assert.equal(encounterSector, 'grass');
  await click('exp_run');
  await endPromise;
  user.explore_steps_today = 0;
  user.patreon_tier = 'golden';
  ctx.args = ['world', 'water'];
  await ctx.run();
  assert.match(payloads.at(-1).content, /World Map.*Water.*0\/6000/);
  assert.doesNotMatch(payloads.at(-1).content, /seconds left|Session:/);
  assert.deepEqual(rendered.at(-1), { map: 'world', variant: 0 });
  await click('exp_up');
  assert.equal(encounterSector, 'water');
  collector.stop('time');
  await endPromise;
  assert.equal(cancelled, true);
  assert.equal(ctx.activeExploreSessions.has('trainer'), false);
  assert.match(payloads.at(-1).content, /session has ended/);

  const findObstaclePath = (sector, reason) => {
    const { width, height } = renderer.getExploreMapSize('world', 0);
    const { x: startX, y: startY } = data.getExploreSectorStart(sector);
    const moves = [
      ['exp_up', 0, -32], ['exp_down', 0, 32], ['exp_left', -32, 0], ['exp_right', 32, 0],
      ['exp_nw', -32, -32], ['exp_ne', 32, -32], ['exp_sw', -32, 32], ['exp_se', 32, 32],
    ];
    const queue = [{ x: startX, y: startY, path: [] }];
    const visited = new Set([`${startX},${startY}`]);
    for (let i = 0; i < queue.length; i++) {
      const { x, y, path } = queue[i];
      for (const [id, dx, dy] of moves) {
        const nextX = Math.max(0, Math.min(width - renderer.TRAINER_WIDTH, x + dx));
        const nextY = Math.max(0, Math.min(height - renderer.TRAINER_HEIGHT, y + dy));
        if (nextX === x && nextY === y) continue;
        const blocked = renderer.getExploreMoveBlockReason('world', 0, x, y, nextX, nextY);
        if (blocked === reason) return [...path, id];
        const key = `${nextX},${nextY}`;
        if (!blocked && !visited.has(key)) {
          visited.add(key);
          queue.push({ x: nextX, y: nextY, path: [...path, id] });
        }
      }
    }
    throw new Error(`No reachable ${reason} in ${sector}`);
  };
  for (const [sector, reason] of [['fire', 'water'], ['grass', 'tree']]) {
      ctx.args = ['world', sector];
      user.explore_steps_today = 0;
      ctx.CHEST_SPAWN_CHANCE = 0;
      await ctx.run();
      const path = findObstaclePath(sector, reason);
      for (const move of path.slice(0, -1)) await click(move);
      cancelled = false;
      const before = user.explore_steps_today;
      assert.equal((await click(path.at(-1)))[0].content, `You can't move through that ${reason}.`);
      assert.equal(user.explore_steps_today, before);
      assert.equal(cancelled, false);
      await click('exp_search');
      assert.equal(user.explore_steps_today, before + 1);
      await click('exp_run');
      await endPromise;
  }

  ctx.args = ['world', 'water'];
  for (const [tier, [steps, seconds]] of Object.entries({
    common: [500, 90], uncommon: [2500, 100], rare: [4000, 120], superRare: [4500, 150],
    legendary: [5000, 180], shiny: [5500, 210], golden: [6000, 240],
  })) {
    user.patreon_tier = tier;
    user.explore_steps_today = steps - 1;
    await ctx.run();
    assert.ok(collectorOptions.time > seconds * 1000 - 1000 && collectorOptions.time <= seconds * 1000);
    assert.doesNotMatch(payloads.at(-1).content, /seconds left|Session:/);
    await click('exp_search');
    assert.match(payloads.at(-1).content, new RegExp(`${steps}/${steps}`));
    assert.equal(payloads.at(-1).components[1].components[1].data.disabled, true);
    assert.match((await click('exp_search'))[0].content, new RegExp(`all of your exploring steps for today \\(${steps}\\)`));
    assert.equal(user.explore_steps_today, steps);
    await click('exp_run');
    await endPromise;
  }
  user.patreon_tier = 'common';
  user.explore_steps_today = 0;
  for (const [args, sector] of [
    [[], 'grass'], [['world', 'fire'], 'fire'], [['map', 'water'], 'water'], [['all', 'fairy'], 'fairy'],
  ]) {
    ctx.args = args;
    await ctx.run();
    assert.deepEqual(rendered.at(-1), { map: 'world', variant: 0 });
    assert.ok(payloads.at(-1).content.toLowerCase().includes(sector));
    const before = user.explore_steps_today;
    await click('exp_up');
    assert.equal(user.explore_steps_today, before + 1);
    await click('exp_run');
    await endPromise;
  }
  user.explore_steps_today = 0;
  ctx.args = ['world', 'fairy'];
  await ctx.run();
  assert.equal(user.last_explore_sector, 'fairy');
  await click('exp_run');
  await endPromise;
  ctx.args = ['world'];
  await ctx.run();
  assert.match(payloads.at(-1).content, /World Map.*Grass/);
  assert.equal(user.last_explore_sector, 'grass');
  await click('exp_run');
  await endPromise;
  await ctx.run();
  assert.match(payloads.at(-1).content, /World Map.*Fire/);
  assert.equal(user.last_explore_sector, 'fire');
  assert.equal(payloads.at(-1).components[1].components[0].data.label, undefined);
  assert.equal(payloads.at(-1).components[1].components[2].data.label, undefined);
  assert.equal(payloads.at(-1).components[2].components[1].data.label, undefined);
  await click('exp_run');
  await endPromise;
  user.explore_steps_today = 0;
  await ctx.run();
  clockOffset = 90000;
  assert.match((await click('exp_search'))[0].content, /Explore session has ended/);
  assert.equal(user.explore_steps_today, 0);
  await endPromise;
  assert.equal(ctx.activeExploreSessions.has('trainer'), false);
  assert.match(payloads.at(-1).content, /session has ended/);
  clockOffset = 0;
  await ctx.run();
  user.has_patreon = 0;
  assert.match((await click('exp_search'))[0].content, /requires an active Patreon tier/);
  assert.equal(user.explore_steps_today, 0);
  await click('exp_run');
  await endPromise;
});

test('Explore exclusives command lists map-specific shiny and Golden species', async () => {
  const Database = require('better-sqlite3');
  const { EmbedBuilder } = require('discord.js');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE pokemon_forms (species_id INTEGER, name TEXT, is_default INTEGER, id INTEGER)');
  const insert = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, 1, ?)');
  for (const id of new Set([...data.EXPLORE_EXCLUSIVE_SPECIES_IDS, ...Object.values(data.EXPLORE_TYPE_SHINIES).flat(),
    ...Object.values(data.EXPLORE_LEGENDARIES).flat(), ...Object.values(data.EXPLORE_GOLDENS)])) insert.run(id, `Pokemon ${id}`, id);
  const ctx = vm.createContext({
    db, EmbedBuilder, EXPLORE_SECTORS: data.EXPLORE_SECTORS, EXPLORE_EXCLUSIVES: data.EXPLORE_EXCLUSIVES,
    EXPLORE_TYPE_SHINIES: data.EXPLORE_TYPE_SHINIES, EXPLORE_LEGENDARIES: data.EXPLORE_LEGENDARIES,
    EXPLORE_GOLDENS: data.EXPLORE_GOLDENS, command: 'excl', args: ['explore'], PREFIX: '.',
    findPokemonForms: () => [],
    getPokemonSpriteEmoji: (pokemon, channel, options) => {
      assert.equal(channel, 'channel');
      assert.equal(options.requireUsable, true);
      return pokemon.name === 'Pokemon 1' && pokemon.isShiny ? ':shiny-one:' : '';
    },
    message: { channel: 'channel', reply: async (payload) => payload },
  });
  vm.runInContext(`async function run() { ${extract("    if (command === 'excl') {", "\n    if (command === 'vote') {")} }`, ctx);
  const embed = (await ctx.run()).embeds[0].toJSON();
  assert.match(embed.description, /active Patreon tier/);
  assert.match(embed.description, /not exclusive/);
  assert.equal(embed.fields.length, 18);
  for (const [index, [map, entries]] of Object.entries(Object.entries(data.EXPLORE_EXCLUSIVES))) {
    const value = embed.fields[index].value;
    for (const [id, , shiny] of entries) {
      if (shiny) {
        if (id === 1) assert.match(value, /:shiny-one:/);
        else assert.match(value, new RegExp(`Shiny Pokemon ${id}(?: |\\n)`));
      }
    }
    assert.match(value, new RegExp(`\\*\\*Golden:\\*\\* Golden Pokemon ${data.EXPLORE_GOLDENS[map]}`));
    assert.doesNotMatch(value, /•|,/);
  }
  for (const [map, ids] of Object.entries(data.EXPLORE_TYPE_SHINIES)) {
    const sector = data.EXPLORE_SECTORS.find((entry) => entry.type === map);
    const field = embed.fields.find((entry) => entry.name === `${sector.emoji} ${sector.name}`);
    assert.match(field.value, /\*\*Featured Shiny:\*\*/);
    for (const id of ids) assert.ok(field.value.includes(`Shiny Pokemon ${id}`), `${map}: ${id}`);
    for (const id of data.EXPLORE_LEGENDARIES[map] || []) assert.ok(field.value.includes(`Pokemon ${id}`), `${map}: ${id}`);
    if (map === 'bug') assert.match(field.value, /No official Bug-type Legendary/);
    if (map === 'dark') assert.match(field.value, /\*\*Golden:\*\* Golden Pokemon 261/);
    else assert.doesNotMatch(field.value, /\*\*Golden:\*\*/);
  }
  ctx.args = ['exp'];
  assert.deepEqual((await ctx.run()).embeds[0].toJSON(), embed);
  db.close();
});

test('Premierballs catch event shinies at 100% including held items and Explore', () => {
  const ctx = vm.createContext({ getExploreCatchRate: data.getExploreCatchRate });
  vm.runInContext(extract('const HELD_ITEM_CATCH_RATES =', '\nfunction '), ctx);
  vm.runInContext(extract('const PREMIERBALL_RATES =', '\nfunction getCatchCoinReward('), ctx);
  for (const heldItem of [null, 'Nugget']) {
    for (const isExplore of [false, true]) {
      const target = { isShiny: true, isEventShiny: true, heldItem, isExplore };
      assert.equal(ctx.getBallCatchRate('prb', { bonus: 50 }, target, 'Shiny', 10, 0, 0), 100);
    }
  }
  assert.equal(ctx.getBallCatchRate('pb', { bonus: 0 },
    { isShiny: true, isEventShiny: true, heldItem: 'Nugget' }, 'Shiny', 10, 0, 0), 10);
  assert.equal(ctx.getBallCatchRate('prb', { bonus: 50 },
    { isShiny: true, heldItem: 'Nugget' }, 'Shiny', 10, 0, 0), 50);
  assert.equal(ctx.getBallCatchRate('prb', { bonus: 50 },
    { isShiny: false }, 'Rare', 10, 0, 0), 87);
});
