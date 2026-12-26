const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EmbedBuilder } = require('discord.js');
const { GAME_ITEM_INFO, getGameItemInfo } = require('../item-info');
const { BOXES, findBox } = require('../boxes');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function itemContext(query, promos = []) {
  const replies = [];
  const user = { rare_candies: 7, fishing_tokens: 4, vote_coins: 9, patreon_tokens: 11,
    research_points: 3, event_ticket: 1, exp_share_owned: 1, lootboxes: 3 };
  const ctx = vm.createContext({
    query, userId: 'trainer', PREFIX: '.', EmbedBuilder, getGameItemInfo,
    getDexPromos: () => promos, getItemEmoji: () => ':item:',
    WILD_HELD_ITEM_GROUPS: [{ name: 'Charcoal', species: ['Vulpix', 'Torkoal'] }],
    getUser: () => user, getUserItems: () => [{ item_name: 'Swap Ticket', amount: 2 }, { item_name: 'Present', amount: 3 }],
    getPatreonPerks: () => ({ lootboxBoost: 0 }),
    EMOJIS: { pokecoin: 'coin', pokeball: 'ball', rarecandy: 'candy' },
    LOOTBOX_EMOJI: 'box', BOXES, findBox,
    message: { reply: async (payload) => replies.push(payload) },
  });
  return { ctx, replies };
}

test('all registered game items have local effects, usage and sources with working aliases', () => {
  for (const [name, entry] of Object.entries(GAME_ITEM_INFO)) {
    assert.ok(entry.effect, name);
    assert.ok(entry.usage, name);
    assert.ok(entry.obtain, name);
    assert.equal(getGameItemInfo(name).name, name);
    for (const alias of entry.aliases || []) assert.equal(getGameItemInfo(alias).name, name);
  }
  assert.equal(getGameItemInfo('RC').name, 'Rare Candy');
  assert.equal(getGameItemInfo('Candy').name, 'Candy');
  assert.equal(getGameItemInfo('Gingerbread Cookie').name, 'Gingerbread');
  assert.equal(getGameItemInfo('rotom pokedex').name, 'Rotom Pokédex');
  assert.equal(getGameItemInfo('unknown'), null);
});

test('item info shows game-specific effects and correct balances without an online lookup', async () => {
  const branch = extract('        const gameItem = getGameItemInfo(query);', '\n        let onlineItem;');
  for (const [query, name, count, effect] of [
    ['rc', 'Rare Candy', 7, /one level per candy/],
    ['candy', 'Candy', 0, /separate from Rare Candy/],
    ['swap ticket', 'Swap Ticket', 2, /Pays for one PokeSwap/],
    ['fishing tokens', 'Fishing Token', 4, /buy fishing supplies/],
    ['vote coin', 'Vote Coin', 9, /Vote Shop items/],
    ['patreon token', 'Patreon Token', 11, /Patreon shop/],
    ['rp', 'Research Point', 3, /tools and shards/],
    ['event ticket', 'Event Ticket', 1, /checklist progress and event encounters/],
    ['exp share', 'Exp. Share', 1, /active team/],
    ['incubator', 'Incubator', 0, /two regular incubators/],
    ['si', 'Super Incubator', 0, /halves its catch target/],
    ['dxp', 'Double XP Ticket', 0, /30 catches per ticket/],
    ['mega bracelet', 'Mega Bracelet', 0, /not consumed/],
    ['team medallion', 'Team Medallion', 0, /30-day/],
    ['crystal chunks', 'Crystal Chunk', 0, /not available yet/],
    ['aux power guard', 'Aux Powerguard', 0, /two stages/],
    ['team boost', 'Team Boost', 0, /50% from 10/],
    ['catching charm', 'Catching Charm', 0, /1% from 10/],
    ['max potion', 'Max Potion', 0, /active, conscious/],
    ['full restore', 'Full Restore', 0, /major status conditions/],
    ['max revive', 'Max Revive', 0, /full HP/],
    ['pomeg berry', 'Pomeg Berry', 0, /HP EVs by 10/],
    ['power weight', 'Power Weight', 0, /8 extra HP EVs/],
    ['rotom pokedex', 'Rotom Pokédex', 0, /No form-changing use/],
    ['leftovers', 'Leftovers', 0, /1\/16/],
    ['charcoal', 'Charcoal', 0, /Fire-type move damage by 20%/],
    ['metal coat', 'Metal Coat', 0, /Onix into Steelix/],
  ]) {
    const { ctx, replies } = itemContext(query);
    vm.runInContext(`async function run() { ${branch} }`, ctx);
    await ctx.run();
    assert.equal(replies.length, 1, query);
    const embed = replies[0].embeds[0].toJSON();
    assert.match(embed.author.name, new RegExp(name.replace(/\./g, '\\.')));
    assert.match(embed.description, /\*\*Effect\*\*/);
    assert.match(embed.description, effect);
    assert.match(embed.description, /\*\*Usage\*\*/);
    assert.match(embed.description, /\*\*Method to obtain\*\*/);
    assert.ok(embed.description.includes(`**${count}x ${name}**`), query);
    if (query === 'charcoal') assert.match(embed.description, /Held by: Vulpix, Torkoal/);
  }
});

test('item info includes configured promo items, claim cost and drop rates', async () => {
  const { ctx, replies } = itemContext('present', [{
    name: 'Golden Delibird', itemName: 'Present', itemEmoji: 'present', costItems: 3, costCoins: 1000000,
    drops: { catch: { oneIn: 1500 }, fish: { oneIn: 1000 }, battle: { oneIn: 500 }, egg: { oneIn: 250 } },
  }]);
  const branch = extract('        const gameItem = getGameItemInfo(query);', '\n        let onlineItem;');
  ctx.normalizedResearchQuery = 'present';
  vm.runInContext(`async function run() { ${branch} }`, ctx);
  await ctx.run();
  const embed = replies[0].embeds[0].toJSON();
  assert.match(embed.description, /3 Present and 1,000,000 PokéCoins/);
  assert.match(embed.description, /3x Present/);
  assert.match(embed.description, /promo claim Golden Delibird/);
  assert.match(embed.description, /Pokémon catches: 1\/1,500; Fishing: 1\/1,000; Battles: 1\/500; Egg hatches: 1\/250/);
});

test('Lootbox and Shiny Box item info do not require an online lookup or a nonexistent box variable', async () => {
  const { ctx, replies } = itemContext('lootbox');
  const loot = extract("      if (query.includes('lootbox')", "\n      if (query.includes('repel'))");
  vm.runInContext(`async function run() { ${loot} }`, ctx);
  await ctx.run();
  const lootEmbed = replies[0].embeds[0].toJSON();
  assert.match(lootEmbed.description, /3x Lootbox/);
  assert.match(lootEmbed.description, /team give lootbox/);
  assert.match(lootEmbed.description, /Exp\. Candy XS: 10%/);
  const box = extract('      const infoBox = findBox(query);', "\n      if (query.includes('lootbox')");
  ctx.query = 'shiny box';
  vm.runInContext(`async function boxInfo() { ${box} }`, ctx);
  await ctx.boxInfo();
  const boxEmbed = replies.at(-1).embeds[0].toJSON();
  assert.match(boxEmbed.description, /10% chance to drop an eligible Shiny Pokémon/);
  assert.match(boxEmbed.description, /30% chance \(3–9 Eggs\)/);
  assert.match(boxEmbed.description, /team give shinybox/);
});

test('Razor Fang info includes both evolution and its held battle effect', async () => {
  const { ctx, replies } = itemContext('razor fang');
  const fallback = extract("        const normalizedQuery = query.replace(/[^a-z0-9]/g, '');", '\n        return message.reply(');
  Object.assign(ctx, {
    findUserItemName: () => 'Razor Fang', getMegaStones: () => [], MEGA_STONE_NAMES: [],
    EVOLUTION_ITEMS: { 'Razor Fang': { kind: 'held', evolutions: [[207, 472]] } },
    ROTOM_ITEMS: [], FUN_ITEM_NAMES: [], TYPE_BOOSTING_HELD_ITEMS: {}, BOXES, VOTE_BOXES: {},
    FUN_ITEM_EMOJIS: {}, MEGA_STONE_EMOJIS: {},
    db: { prepare: () => ({ all: () => [{ species_name: 'Gligar' }, { species_name: 'Gliscor' }] }) },
  });
  vm.runInContext(`async function run() { ${fallback} }`, ctx);
  await ctx.run();
  const embed = replies[0].embeds[0].toJSON();
  assert.match(embed.description, /Gligar → Gliscor/);
  assert.match(embed.description, /10% chance to make the target flinch/);
});
