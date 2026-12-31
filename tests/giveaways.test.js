const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { EVOLUTION_ITEMS, findEvolutionItem } = require('../evolution-items');
const { BOXES, VOTE_BOXES, LOOTBOX_EMOJI, findBox, findVoteBox } = require('../boxes');
const { getGameItemInfo } = require('../item-info');
const promo = require('../promo');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function setup({ admin = true, manager = true, savedChannel = null } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE active_giveaways (id INTEGER PRIMARY KEY, ended INTEGER, ends_at INTEGER, prize_data TEXT,
      winner_count INTEGER, prize_title TEXT, channel_id TEXT, message_id TEXT);
    CREATE TABLE giveaway_entries (giveaway_id INTEGER, user_id TEXT);
    CREATE TABLE mega_stones (user_id TEXT, stone_name TEXT, amount INTEGER, PRIMARY KEY (user_id, stone_name));
  `);
  const posted = [];
  const inventory = [];
  const increments = [];
  const itemNames = ['Pomeg Berry', 'Swap Ticket', 'Poké Lure', "Misty's Lure", 'Super Incubator', 'Sitrus Berry'];
  const context = vm.createContext({
    db, console, Date, Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    fs, path, __dirname: path.resolve(__dirname, '..'),
    PREFIX: '.', GIVEAWAY_MAX_MINUTES: 10080,
    EVOLUTION_ITEMS, BOXES, VOTE_BOXES, LOOTBOX_EMOJI, findEvolutionItem, findBox, findVoteBox, getGameItemInfo,
    findConfiguredPromoByItemName: promo.findConfiguredPromoByItemName,
    findPromoByItemName: promo.findPromoByItemName,
    getConfiguredPromoItemNames: promo.getConfiguredPromoItemNames,
    findUserItemName: (query) => itemNames.find((name) => name.toLowerCase().replace(/[^a-z0-9]/g, '')
      === String(query).toLowerCase().replace(/[^a-z0-9]/g, '')) || null,
    MEGA_STONE_NAMES: ['Charizardite X', 'Meteor'], CHAMBER_CONFIG: {},
    MEGA_STONE_EMOJIS: { Meteor: 'meteor' },
    EMOJIS: { pokecoin: 'coin', masterball: 'masterball', rarecandy: 'candy', pokeEgg: 'egg',
      goldenRazz: 'grazz', fishingtoken: 'fishing', votecoin: 'vote', patreonToken: 'patreon',
      questReset: 'reset', pokeLure: 'lure', mistysLure: 'misty' },
    getItemEmoji: () => '📦',
    isBotAdmin: () => admin,
    PermissionsBitField: { Flags: { ManageGuild: 'manage' } },
    getGiveawayChannel: () => savedChannel,
    setGiveawayChannel: () => {},
    setGiveawayRole: () => {},
    client: {
      channels: { fetch: async (id) => id === 'saved' ? { id, guildId: 'guild' } : null },
      users: { fetch: async (id) => ({ id, send: async () => {} }) },
    },
    ChannelType: { GuildText: 0 },
    postGiveaway: async (...args) => { posted.push(args); },
    getUser: () => {},
    incrementUser: (id, values) => { increments.push([id, values]); },
    addUserItem: (id, name, quantity) => { inventory.push([id, name, quantity]); },
    getGiveawayPokemonSprite: () => null,
    setTimeout: (callback) => { callback(); return 0; },
    EmbedBuilder: class {
      setColor() { return this; } setTitle() { return this; } setDescription() { return this; }
      setTimestamp() { return this; }
    },
  });
  vm.runInContext(extract('function formatGiveawayRewards(', 'function formatGiveawayEntrants('), context);
  vm.runInContext(extract('const GIVEAWAY_ITEM_COLUMNS =', 'const ENCOUNTER_BOOST_ROLE_ID'), context);
  vm.runInContext(extract('function rollGiveawayItems(', 'async function postGiveaway('), context);
  vm.runInContext(extract('async function concludeGiveaway(', 'async function updateGiveawayEntryDisplay('), context);
  vm.runInContext(`async function run(message, args, command = 'gstart') {
    ${extract("    if (command === 'giveaway' || command === 'gstart') {", "    if (command === 'autospawn') {")}
  }`, context);
  const channel = { id: 'current', guildId: 'guild', type: 0 };
  const replies = [];
  const message = {
    guild: { id: 'guild', roles: { cache: new Map() } }, guildId: 'guild', channel,
    member: { permissions: { has: () => manager } }, author: { id: 'admin', username: 'Admin' },
    mentions: { channels: { first: () => null }, roles: { first: () => null } },
    reply: async (value) => { replies.push(value); return value; },
  };
  return { db, context, posted, inventory, increments, message, replies };
}

test('specific item giveaways default to one item, one winner and five minutes', async () => {
  const { db, context, message, posted, replies } = setup();
  await context.run(message, ['item', 'Fire', 'Stone']);
  assert.equal(posted.length, 1);
  assert.equal(posted[0][2], `${EVOLUTION_ITEMS['Fire Stone'].emoji} 1x Fire Stone`);
  assert.equal(JSON.stringify(posted[0][3]), JSON.stringify({ items: { 'Fire Stone': 1 },
    itemEmojis: { 'Fire Stone': EVOLUTION_ITEMS['Fire Stone'].emoji } }));
  assert.equal(posted[0][4], 1);
  assert.equal(posted[0][5], 300000);
  assert.deepEqual(replies, []);
  db.close();
});

test('specific items accept multiword names, aliases and optional amount, winners and duration', async () => {
  const { db, context, message, posted } = setup({ savedChannel: { channel_id: 'saved' } });
  await context.run(message, ['item', 'Rare', 'Candy', '3', '2', '10']);
  assert.equal(posted[0][1].id, 'saved');
  assert.equal(posted[0][2], 'candy 3x Rare Candy');
  assert.equal(posted[0][3].items['Rare Candy'], 3);
  assert.equal(posted[0][4], 2);
  assert.equal(posted[0][5], 600000);
  await context.run(message, ['item', 'lB', '2']);
  assert.equal(posted[1][3].items.Lootbox, 2);
  assert.equal(posted[1][4], 1);
  assert.equal(posted[1][5], 300000);
  await context.run(message, ['item', 'srb']);
  assert.equal(posted[2][3].items['Super Rare Box'], 1);
  await context.run(message, ['item', 'voterare']);
  assert.equal(posted[3][3].items['Vote Rare Box'], 1);
  await context.run(message, ['item', 'si', '1', '3']);
  assert.equal(posted[4][3].items['Super Incubator'], 1);
  assert.equal(posted[4][4], 3);
  await context.run(message, ['item', 'Meteor']);
  assert.equal(posted[5][3].megaStones.Meteor, 1);
  assert.equal(posted[5][3].items, undefined);
  db.close();
});

test('invalid names, amounts and extra options never post a giveaway', async () => {
  const { db, context, message, posted, replies } = setup();
  for (const args of [[], ['Not an Item'], ['Fire', 'Stone', '0'], ['Fire', 'Stone', '101'],
    ['Fire', 'Stone', '-1'], ['Fire', 'Stone', '1', '2', '3', '4'], ['Fire', 'Stone', '1', '2', 'bad']]) {
    await context.run(message, ['item', ...args]);
  }
  assert.equal(posted.length, 0);
  assert.equal(replies.length, 7);
  for (const reply of replies) assert.match(reply, /gstart item <item name>.*1–100/);
  await context.run(message, ['item', 'Fire', 'Stone', '1', '101']);
  await context.run(message, ['item', 'Fire', 'Stone', '1', '1', '10081']);
  assert.equal(posted.length, 0);
  assert.match(replies.at(-1), /Winners must be 1–100/);
  db.close();
});

test('specific-item giveaways require a bot admin, while managers can still configure a role', async () => {
  const { db, context, message, posted, replies } = setup({ admin: false });
  await context.run(message, ['item', 'Masterball']);
  assert.equal(posted.length, 0);
  assert.match(replies[0], /Only bot admins/);
  await context.run(message, ['role', 'clear'], 'giveaway');
  assert.match(replies[1], /Giveaway role cleared/);
  db.close();
});

test('payout grants column items, inventory items and Mega Stones once to each winner', async () => {
  const { db, context, inventory, increments } = setup();
  db.exec(`
    INSERT INTO active_giveaways VALUES (1, 0, 0, '{"items":{"Rare Candy":3,"Repel":2,"Fire Stone":2,"Pomeg Berry":4},
      "megaStones":{"Meteor":2}}', 2, 'Items', 'channel', 'message');
    INSERT INTO giveaway_entries VALUES (1, 'one'), (1, 'two');
  `);
  await context.concludeGiveaway(1);
  await context.concludeGiveaway(1);
  assert.equal(db.prepare('SELECT ended FROM active_giveaways').get().ended, 1);
  assert.equal(increments.length, 2);
  assert.deepEqual(increments.map(([id, values]) => [id, values.rare_candies, values.repels]),
    [['one', 3, 2], ['two', 3, 2]]);
  assert.deepEqual(inventory, [['one', 'Fire Stone', 2], ['one', 'Pomeg Berry', 4],
    ['two', 'Fire Stone', 2], ['two', 'Pomeg Berry', 4]]);
  assert.deepEqual(db.prepare('SELECT * FROM mega_stones ORDER BY user_id').all(),
    [{ user_id: 'one', stone_name: 'Meteor', amount: 2 }, { user_id: 'two', stone_name: 'Meteor', amount: 2 }]);
  db.close();
});

test('configured and historical promo items remain known for payout but are not selectable while inactive', () => {
  const { context, db } = setup();
  assert.ok(promo.getConfiguredPromoItemNames().includes('Present'));
  assert.equal(context.isGiveawayItemName('Present'), true);
  assert.equal(context.resolveGiveawayItem('Golden Leaf'), null);
  assert.equal(context.isGiveawayItemName('Golden Leaf'), true);
  assert.equal(context.getGiveawayItemEmoji('Golden Leaf'), '<:goldenleaf:1559958369387815003>');
  context.findPromoByItemName = (query) => query === 'Present' ? { itemName: 'Present' } : null;
  assert.equal(context.resolveGiveawayItem('Present').name, 'Present');
  assert.equal(context.resolveGiveawayItem('Golden Leaf'), null);
  db.close();
});

test('an already advertised historical promo item is still paid out', async () => {
  const { db, context, inventory } = setup();
  db.exec(`
    INSERT INTO active_giveaways VALUES (1, 0, 0, '{"items":{"Golden Leaf":2}}', 1, 'Items', 'channel', 'message');
    INSERT INTO giveaway_entries VALUES (1, 'winner');
  `);
  await context.concludeGiveaway(1);
  assert.deepEqual(inventory, [['winner', 'Golden Leaf', 2]]);
  db.close();
});

test('item bundles normalize aliases and skip inactive promo items without treating them as invalid', () => {
  const { db, context } = setup();
  const errors = [];
  context.console = { error: (message) => errors.push(message) };
  context.fs = { readFileSync: () => JSON.stringify({
    picks: 2, pool: [
      { item: 'Linking Cord', min: 1, max: 1, weight: 1 },
      { item: 'Golden Leaf', min: 2, max: 2, weight: 1 },
      { item: 'Present', min: 2, max: 2, weight: 1 },
      { item: 'Rare Candy', min: 3, max: 3, weight: 1 },
    ],
  }) };
  context.findPromoByItemName = () => null;
  const rewards = context.rollGiveawayItems();
  assert.equal(rewards.items['Link Cable'], 1);
  assert.equal(rewards.items['Rare Candy'], 3);
  assert.equal(rewards.items['Golden Leaf'], undefined);
  assert.equal(rewards.items.Present, undefined);
  assert.equal(rewards.items['Linking Cord'], undefined);
  assert.deepEqual(errors, []);
  context.findPromoByItemName = (query) => query === 'Present' ? { itemName: 'Present' } : null;
  context.fs = { readFileSync: () => JSON.stringify({
    picks: 1, pool: [{ item: 'Present', min: 2, max: 2, weight: 1 }],
  }) };
  assert.equal(context.rollGiveawayItems().items.Present, 2);
  db.close();
});

test('specific giveaways reject expired and future promo items but accept active ones', async () => {
  const { db, context, message, posted, replies } = setup();
  context.findPromoByItemName = (query) => query === 'Present' ? { itemName: 'Present' } : null;
  await context.run(message, ['item', 'Golden', 'Leaf', '2', '3']);
  await context.run(message, ['item', 'Golden', 'Magma', 'Core']);
  assert.equal(posted.length, 0);
  assert.match(replies[0], /not currently active/);
  assert.match(replies[1], /not currently active/);
  await context.run(message, ['item', 'Present', '2', '3']);
  assert.equal(posted.length, 1);
  assert.equal(posted[0][3].items.Present, 2);
  assert.equal(posted[0][4], 3);
  db.close();
});

test('default item bundle has no historical promo items', () => {
  const config = require('../giveaway-items.json');
  assert.ok(!config.pool.some((entry) => promo.findConfiguredPromoByItemName(entry.item)
    && !promo.findPromoByItemName(entry.item)));
  assert.ok(!config.pool.some((entry) => entry.item === 'Golden Leaf'));
});
