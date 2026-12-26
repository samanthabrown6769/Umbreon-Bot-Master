const { TYPE_BOOSTING_HELD_ITEMS } = require('./held-item-effects');

const GAME_ITEM_INFO = {
  'Rare Candy': {
    aliases: ['rc', 'rare candies'], field: 'rare_candies',
    effect: 'Raises your buddy by one level per candy, up to level 100. It is different from the collectible Candy item.',
    usage: 'Use `{prefix}use rarecandy [amount|all]` on your buddy.',
    obtain: 'Quests, Lootboxes, World Boss rewards, and the Patreon shop (1 Patreon Token each).',
  },
  'Fishing Token': {
    aliases: ['fishing tokens'], field: 'fishing_tokens',
    effect: 'A currency used to buy fishing supplies, including rods and lures.',
    usage: 'Spend them with `{prefix}shop buy <item> [amount]`.',
    obtain: 'Successful fishing catches and quests.',
  },
  'Vote Coin': {
    aliases: ['vote coins'], field: 'vote_coins',
    effect: 'A currency for Vote Shop items such as Shiny Charms, boxes, and other supplies.',
    usage: 'Spend them with `{prefix}shop buy <item> [amount]`.',
    obtain: 'Vote for the bot with `{prefix}vote`; streaks and milestones can award extra coins.',
  },
  'Patreon Token': {
    aliases: ['patreon tokens'], field: 'patreon_tokens',
    effect: 'A currency for the Patreon shop and token trades.',
    usage: 'Spend them with `{prefix}patreon shop` or use `{prefix}trade` to trade them.',
    obtain: 'Patreon daily and monthly rewards, quests, and token trades.',
  },
  'Research Point': {
    aliases: ['research points', 'rp'], field: 'research_points',
    emoji: '<:researchpoint:1562173056569446432>',
    effect: 'A currency used to buy tools and shards at the Research Lab shop.',
    usage: 'Spend them with `{prefix}shop buy <research item> [amount]`.',
    obtain: 'Exchange valuables and relics with `{prefix}research exchange`.',
  },
  'Event Ticket': {
    aliases: ['event tickets'], field: 'event_ticket',
    emoji: '<:eventticket:1558834590855077938>',
    effect: 'Enables checklist progress and event encounters while the current event is open.',
    usage: 'Buy it with `{prefix}events buy ticket`; view progress with `{prefix}e cl`.',
    obtain: 'The event shop while the event is active.',
  },
  'Exp. Share': {
    aliases: ['exp share', 'exp-share', 'exp share item'], field: 'exp_share_owned',
    effect: 'Shares catch and hatch EXP with your active team. Teammates get one-third of the base amount; a Buddy on the active team gets 133% instead.',
    usage: 'Toggle it with `{prefix}team expshare on|off` after purchasing it.',
    obtain: 'Buy it once for 2,500,000 PokéCoins with `{prefix}shop buy 9`.',
  },
  'Incubator': {
    aliases: ['i'],
    effect: 'Starts an extra Egg in a regular incubator slot. You can use up to two regular incubators at once.',
    usage: 'Use `{prefix}egg use i [amount|all]`; hatch ready Eggs with `{prefix}egg hatch-incubator i <slot|all>`.',
    obtain: 'Buy from `{prefix}shop` for 10,000 PokéCoins or 10 Vote Coins; higher Patreon tiers can receive them monthly.',
  },
  'Super Incubator': {
    aliases: ['si'],
    effect: 'Starts an extra Egg in a Super Incubator slot and halves its catch target, rounded up. You can use up to six Super Incubators at once.',
    usage: 'Use `{prefix}egg use si [amount|all]`; hatch ready Eggs with `{prefix}egg hatch-incubator si <slot|all>`.',
    obtain: 'Buy from `{prefix}shop` for 50,000 PokéCoins or 50 Patreon Tokens; higher Patreon tiers can receive them monthly.',
  },
  'Double XP Ticket': {
    aliases: ['double xp', 'double exp', 'double exp ticket', 'dxp'],
    emoji: '<:dxpticket:1581300192563437588>',
    effect: 'Doubles EXP from your next 30 catches per ticket. The global hatch promo EXP bonus takes priority and does not consume your ticket charges.',
    usage: 'Use `{prefix}doublexp [amount]` to load charges; `{prefix}doublexp` shows the remaining catches.',
    obtain: 'Buy for 3 Vote Coins with `{prefix}shop buy 25`.',
  },
  'Mega Bracelet': {
    effect: 'A permanent unlock required to Mega Evolve eligible Pokémon with their matching Mega Stone. The bracelet itself is not consumed.',
    usage: 'Use `{prefix}mega evo [shiny] <Pokémon>` after obtaining the matching Mega Stone.',
    obtain: 'Buy it once for 125 Vote Coins with `{prefix}shop buy 22`.',
  },
  'Team Medallion': {
    emoji: '<:teammedallion:1562201734435045579>',
    effect: 'Lets you change factions. It resets your faction rank and points to Recruit and 0, and starts a 30-day faction-change cooldown.',
    usage: 'Use `{prefix}faction change <faction name>`; the medallion is consumed.',
    obtain: 'Buy for 1,000 Patreon Tokens with `{prefix}shop buy 101` or from `{prefix}patreon shop`.',
    held: false,
  },
  'Swap Ticket': {
    aliases: ['swap tickets'],
    effect: 'Pays for one PokeSwap instead of spending PokéCoins.',
    usage: 'It is automatically used when you run `{prefix}swap <Pokémon>` and have a ticket.',
    obtain: 'Claim 2 daily tickets with `{prefix}swap`; quests can also award them.',
  },
  'Crystal Chunk': {
    aliases: ['crystal chunks'],
    effect: 'A collectible currency from catches. Pokémon exchanges are planned for the Crystal shop but are not available yet.',
    usage: 'Check your balance with `{prefix}balance`; the exchange shop is not implemented yet.',
    obtain: 'Successful catches have a 1/50 chance to award chunks: Common 2, Uncommon 5, Rare 8, Super Rare 10, Legendary or Shiny 25.',
  },
  'Aux Guard': {
    effect: 'In World Boss battles, sharply raises the active Pokémon’s Defense and Special Defense by two stages and protects against one critical hit, reducing that hit’s damage to 25%.',
    usage: 'Press its button in the World Boss battle; one item is consumed.',
    obtain: 'Faction shop item 52: 50,000 faction points; Recruit rank.',
    held: false,
  },
  'Aux Power': {
    effect: 'In World Boss battles, sharply raises the active Pokémon’s Attack and Special Attack by two stages.',
    usage: 'Press its button in the World Boss battle; one item is consumed.',
    obtain: 'Faction shop item 53: 50,000 faction points; Recruit rank.',
    held: false,
  },
  'Aux Powerguard': {
    aliases: ['aux power guard'],
    effect: 'In World Boss battles, sharply raises Attack, Special Attack, Defense, and Special Defense by two stages and protects against one critical hit, reducing that hit’s damage to 25%.',
    usage: 'Press its button in the World Boss battle; one item is consumed.',
    obtain: 'Faction shop item 54: 250,000 faction points; Recruit rank.',
    held: false,
  },
  'Team Boost': {
    aliases: ['team boosts'],
    effect: 'Adds 5% to faction points earned per Team Boost, up to 50% from 10 items. The effect is passive.',
    usage: 'Keep it in your inventory; it applies automatically to faction point rewards.',
    obtain: 'Faction shop item 55: 1,000,000 faction points each; Grunt rank, maximum 10.',
    held: false,
  },
  'Catching Charm': {
    aliases: ['catching charms'],
    effect: 'Adds a 0.1% chance per charm to turn a failed non-Masterball catch into a guaranteed critical catch, up to 1% from 10 charms.',
    usage: 'Keep it in your inventory; it applies automatically to eligible failed catches.',
    obtain: 'Faction shop item 56: 10,000,000 faction points each; Captain rank, maximum 10.',
    held: false,
  },
  'Max Potion': {
    aliases: ['max potions'],
    effect: 'Fully restores the HP of your active, conscious Pokémon in a World Boss battle.',
    usage: 'Press its button in the World Boss battle; it is consumed on use.',
    obtain: 'World Boss rewards.',
    held: false,
  },
  'Full Restore': {
    aliases: ['full restores'],
    effect: 'Fully restores HP and cures major status conditions and confusion on your active, conscious Pokémon in a World Boss battle.',
    usage: 'Press its button in the World Boss battle; it is consumed on use.',
    obtain: 'World Boss rewards, or faction shop item 70 for 250,000 faction points; Admin rank.',
    held: false,
  },
  'Max Revive': {
    aliases: ['max revives'],
    effect: 'Revives a fainted team Pokémon at full HP during a World Boss battle.',
    usage: 'Press its button in the World Boss battle; it is consumed on use.',
    obtain: 'World Boss rewards, or faction shop item 71 for 500,000 faction points; Commander rank.',
    held: false,
  },
  Leftovers: {
    effect: 'Restores 1/16 of its holder’s maximum HP at the end of each battle turn.',
    usage: 'Give it to a Pokémon with `{prefix}team give leftovers <slot|name>`.',
    obtain: 'Snorlax can hold it in wild encounters; Lootboxes and giveaways are also listed sources.',
    held: true,
  },
};

for (const [name, type] of Object.entries(TYPE_BOOSTING_HELD_ITEMS)) {
  if (name.endsWith(' Plate')) continue;
  GAME_ITEM_INFO[name] = {
    effect: `Boosts the holder’s ${type[0].toUpperCase() + type.slice(1)}-type move damage by 20%.`
      + (name === 'Metal Coat' ? ' It can also evolve Onix into Steelix and Scyther into Scizor.' : ''),
    usage: `Give it to a Pokémon with \`{prefix}team give ${name.toLowerCase().replace(/[^a-z0-9]/g, '')} <slot|name>\`.`,
    obtain: 'Certain wild Pokémon can hold it; Lootboxes and giveaways are also listed sources.',
    held: true,
    wild: true,
  };
}

const berryStats = {
  'Pomeg Berry': ['HP', 57],
  'Kelpsy Berry': ['Attack', 58],
  'Qualot Berry': ['Defense', 59],
  'Hondew Berry': ['Special Attack', 60],
  'Grepa Berry': ['Special Defense', 61],
  'Tamato Berry': ['Speed', 62],
};
for (const [name, [stat, shopId]] of Object.entries(berryStats)) {
  GAME_ITEM_INFO[name] = {
    effect: `Lowers your buddy’s ${stat} EVs by 10. If that stat is above 100 EVs, it is first set to 100.`,
    usage: `Use \`{prefix}use ${name.toLowerCase()} [amount|all]\` on your buddy.`,
    obtain: `Faction shop item ${shopId}: 500,000 faction points each; Admin rank. Giveaways can also award EV berries.`,
    held: false,
  };
}

const powerStats = {
  'Power Weight': ['HP', 63],
  'Power Bracer': ['Attack', 64],
  'Power Belt': ['Defense', 65],
  'Power Lens': ['Special Attack', 66],
  'Power Band': ['Special Defense', 67],
  'Power Anklet': ['Speed', 68],
};
for (const [name, [stat, shopId]] of Object.entries(powerStats)) {
  GAME_ITEM_INFO[name] = {
    effect: `A held item that grants 8 extra ${stat} EVs whenever its holder earns EVs in training, subject to the usual caps.`,
    usage: `Give it to a Pokémon with \`{prefix}team give ${name.toLowerCase()} <slot|name>\`.`,
    obtain: `Faction shop item ${shopId}: 100,000,000 faction points; Commander rank.`,
    held: true,
  };
}

for (const name of ['Candy', 'Lollipop', 'Chocolate Bar', 'Broccoli', 'Cupcake', 'Gingerbread', 'Candy Cane']) {
  GAME_ITEM_INFO[name] = {
    ...(name === 'Gingerbread' ? { aliases: ['gingerbread cookie'] } : {}),
    effect: 'A collectible fun item used by item-collection quests. It has no battle effect.'
      + (name === 'Candy' ? ' This is separate from Rare Candy.' : ''),
    usage: `Collect it for quests or gift it with \`{prefix}give @user ${name.toLowerCase()} <amount>\`.`,
    obtain: 'Daily rewards, configured admin or event grants, and gifts from other trainers.',
  };
}

for (const name of ['Rotom Fridge', 'Rotom Oven', 'Rotom Pokédex', 'Rotom Fan', 'Rotom Lawnmower', 'Rotom Washer']) {
  GAME_ITEM_INFO[name] = {
    effect: 'A collectible Rotom appliance. No form-changing use is currently implemented for it.',
    usage: 'Keep it in your inventory; it currently has no active form-changing command.',
    obtain: 'Each appliance has a 1/50 chance per Rotom released or swapped, or 1/10 for a Shiny Rotom.',
  };
}

const normalizeItem = (name) => String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');
const gameItemByKey = new Map();
for (const [name, item] of Object.entries(GAME_ITEM_INFO)) {
  for (const alias of [name, ...(item.aliases || [])]) {
    gameItemByKey.set(normalizeItem(alias), { name, ...item });
  }
}

function getGameItemInfo(query) {
  return gameItemByKey.get(normalizeItem(query)) || null;
}

module.exports = { GAME_ITEM_INFO, getGameItemInfo };
