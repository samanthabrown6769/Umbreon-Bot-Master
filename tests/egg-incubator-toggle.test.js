const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const { parseAmount } = require('../amounts');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const { getGoldenDexNumber } = require('../pokemon-dex-numbers');

function extract(text, start, end) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return text.slice(first, last);
}

function makeContext() {
  const user = { vote_eggs: 10, held_egg_target: 0, held_egg_progress: 0,
    egg_auto_equip: 1, egg_auto_hatch: 0, egg_use_incubators: 1 };
  const items = { Incubator: 2, 'Super Incubator': 2 };
  const incubators = [];
  const events = {};
  const replies = [];
  const panel = {
    createMessageComponentCollector: () => ({ on: (name, fn) => { events[name] = fn; } }),
    edit: async () => {},
  };
  const context = vm.createContext({
    userId: 'trainer', command: 'egg', args: [], PREFIX: '.', Math, Array,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder,
    EMOJIS: { pokeEgg: '🥚', incubator: '🧪', superIncubator: '🧪', golden: ':golden:' },
    EGG_INCUBATOR_LIMITS: { incubator: 2, super_incubator: 6 }, parseAmount,
    getActiveEggHatchPromos: () => [], getGoldenDexNumber,
    getPromoEggHatchMultiplier: () => 1,
    getPokemonSpriteEmoji: () => '',
    getUser: () => user,
    getPatreonPerks: () => ({ autoEquipEggs: true }),
    updateUser: (_id, fields) => Object.assign(user, fields),
    getEggCatchTarget: () => 101,
    holdEgg: (_id, target) => {
      if (user.held_egg_target) return { error: 'egg_already_held' };
      if (!user.vote_eggs) return { error: 'no_eggs' };
      user.vote_eggs -= 1;
      user.held_egg_target = target;
      return {};
    },
    getUserEggIncubators: () => incubators,
    getUserItems: () => Object.entries(items).map(([item_name, amount]) => ({ item_name, amount })),
    startEggIncubators: (_id, type, targets) => {
      const itemName = type === 'incubator' ? 'Incubator' : 'Super Incubator';
      const started = targets.map((target) => {
        const entry = { incubator_type: type, slot: incubators.filter((item) => item.incubator_type === type).length + 1, target, progress: 0 };
        incubators.push(entry);
        return entry;
      });
      user.vote_eggs -= targets.length;
      items[itemName] -= targets.length;
      return { started };
    },
    message: { reply: async (payload) => { replies.push(payload); return panel; } },
    console,
  });
  vm.runInContext(extract(source, 'function canUseEggAutomation(', '\nasync function autoHatchReadyEggs('), context);
  vm.runInContext(`async function run() { ${extract(source, "    if (command === 'egg') {", "\n    if (command === 'help') {")} }`, context);
  const press = async (customId, id = 'trainer') => {
    const interaction = {
      customId, user: { id }, replied: false, deferred: false, updates: [], followups: [],
      reply: async (value) => { interaction.replied = true; interaction.followups.push(value); },
      update: async (value) => { interaction.replied = true; interaction.updates.push(value); },
      followUp: async (value) => { interaction.followups.push(value); },
    };
    await events.collect(interaction);
    return interaction;
  };
  return { context, user, items, incubators, replies, press };
}

test('Phione hatch chances require Manaphy ownership for regular and shiny Phione', () => {
  let ownsManaphy = false;
  let promoBonus = false;
  const context = vm.createContext({
    HARD_RARITY_USER_IDS: new Set(),
    ALL_EVENTS: require('../events').EVENTS,
    isEventOpen: (event, now) => now >= Date.parse(event.startsAt) && now < Date.parse(event.endsAt),
    isPokemonVariantRemoved: () => false,
    getPendingEggHatchOverride: () => null,
    EGG_HATCH_POOLS: { early: [], late: ['Carbink', 'Mimikyu'] },
    EGG_SHINY_DENOMINATOR_MULTIPLIER: 10,
    getActiveEggHatchPromos: () => [],
    isPlayerBonusActive: (key) => key === 'promo' && promoBonus,
    Math: { floor: Math.floor, random: () => 0.99 },
    db: {
      prepare: (query) => query.includes('FROM catches')
        ? { get: (userId) => {
          assert.match(query, /FROM catches/);
          assert.equal(userId, 'trainer');
          return ownsManaphy ? { 1: 1 } : undefined;
        } }
        : { get: (name) => ({ id: 1, species_id: 490, species_name: name }) },
    },
  });
  vm.runInContext(extract(source, 'const EGG_RARE_HATCHES =', '\n// Regular egg rewards are reserved'), context);
  vm.runInContext(extract(source, 'function getPromoEggHatchMultiplier(', '\nfunction rollEggHatch('), context);
  vm.runInContext(extract(source, 'function rollEggHatch(', '\nconst RARITY_EMOJIS'), context);
  const entries = vm.runInContext('EGG_RARE_HATCHES', context);
  const now = Date.now();
  const eligibleEntries = entries.filter((entry) =>
    (entry.minTarget === undefined || 100 >= entry.minTarget)
    && (entry.maxTarget === undefined || 100 <= entry.maxTarget)
    && (!entry.startsAt || Date.parse(entry.startsAt) <= now)
    && (!entry.endsAt || Date.parse(entry.endsAt) > now)
    && (!entry.promoHatch || context.getActiveEggHatchPromos(now).some((promo) => promo.speciesId === entry.speciesId))
    && (!entry.eventOnly || context.isEventOpen(context.ALL_EVENTS.find((event) => event.id === entry.eventOnly), now))
    && !entry.patreonOnly
  );

  for (const isShiny of [false, true]) {
    const phioneIndex = eligibleEntries.findIndex((entry) =>
      entry.name === 'Phione' && Boolean(entry.isShiny) === isShiny
    );
    assert.notEqual(phioneIndex, -1);
    let randomCall = 0;
    context.Math.random = () => (randomCall++ === phioneIndex ? 0 : 0.99);
    ownsManaphy = true;
    const hatch = context.rollEggHatch(100, false, 'trainer');
    assert.equal(hatch.pokemon.name, 'Phione');
    assert.equal(hatch.isShiny, isShiny);
  }

  ownsManaphy = false;
  context.Math.random = () => 0.99;
  const hatch = context.rollEggHatch(100, false, 'trainer');
  assert.notEqual(hatch.pokemon.name, 'Phione');

  ownsManaphy = true;
  const rollEntryAtOdds = (name, isShiny, oddsRoll) => {
    const entryIndex = eligibleEntries.findIndex((entry) =>
      entry.name === name && Boolean(entry.isShiny) === isShiny
    );
    assert.notEqual(entryIndex, -1);
    let randomCall = 0;
    context.Math.random = () => (randomCall++ === entryIndex ? oddsRoll : 0.99);
    return context.rollEggHatch(100, false, 'trainer').pokemon.name;
  };
  assert.equal(rollEntryAtOdds('Chansey', true, 0.0005), 'Chansey');
  assert.notEqual(rollEntryAtOdds('Chansey', true, 0.0015), 'Chansey');
  assert.equal(rollEntryAtOdds('Wynaut', false, 0.000999999), 'Wynaut');
  assert.notEqual(rollEntryAtOdds('Wynaut', false, 0.001), 'Wynaut');
  promoBonus = true;
  assert.notEqual(rollEntryAtOdds('Wynaut', false, 0.001), 'Wynaut');
  assert.notEqual(rollEntryAtOdds('Chansey', true, 0.0015), 'Chansey');
});

test('Eternal Floette hatches at 1 in 250 only while the December event is open', () => {
  const event = require('../events/december-2026');
  const definitions = vm.createContext({});
  vm.runInContext(extract(source, 'const EGG_RARE_HATCHES =', '\n// Regular egg rewards are reserved'), definitions);
  const entry = vm.runInContext("EGG_RARE_HATCHES.find((entry) => entry.name === 'Floette Eternal')", definitions);
  let now = Date.parse(event.startsAt) - 1;
  const context = vm.createContext({
    ALL_EVENTS: [event], EGG_RARE_HATCHES: [entry],
    EGG_HATCH_POOLS: { early: ['Regular'], late: ['Regular'] },
    EGG_SHINY_DENOMINATOR_MULTIPLIER: 10,
    getActiveEggHatchPromos: () => [],
    Date: { now: () => now, parse: Date.parse },
    Math: { floor: Math.floor, random: () => 0 },
    isEventOpen: (event, time) => time >= Date.parse(event.startsAt) && time < Date.parse(event.endsAt),
    isPokemonVariantRemoved: () => false,
    db: { prepare: () => ({ get: (name) => ({
      id: 1, species_name: name === 'Floette Eternal' ? 'Floette' : name,
    }) }) },
  });
  vm.runInContext(extract(source, 'function rollEggHatch(', '\nconst RARITY_EMOJIS'), context);
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  now = Date.parse(event.startsAt);
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Floette Eternal');
  context.Math.random = () => 0.003999;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Floette Eternal');
  context.Math.random = () => 0.004;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  context.Math.random = () => 0;
  now = Date.parse(event.endsAt) - 1;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Floette Eternal');
  now = Date.parse(event.endsAt);
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  context.ALL_EVENTS = [];
  assert.throws(() => context.rollEggHatch(30, false), /Unknown Egg hatch event/);
});

test('egg exclusives show variant sprites inline with names as fallback, excluding event hatches', async () => {
  const definitions = vm.createContext({});
  vm.runInContext(extract(source, 'const EGG_HATCH_POOLS =', '\n// Regular egg rewards are reserved'), definitions);
  const { pools, specials } = vm.runInContext('({ pools: EGG_HATCH_POOLS, specials: EGG_RARE_HATCHES })', definitions);
  const calls = [];
  const channel = {};
  const context = vm.createContext({
    command: 'excl', args: ['egg'], PREFIX: '.', EmbedBuilder,
    EGG_HATCH_POOLS: pools, EGG_RARE_HATCHES: specials,
    findPokemonForms: () => [],
    getPokemonSpriteEmoji: (pokemon, actualChannel, options) => {
      assert.equal(actualChannel, channel);
      assert.equal(options.requireUsable, true);
      calls.push(pokemon);
      if (pokemon.name === 'Wynaut' && pokemon.isGolden) return ':golden-wynaut:';
      if (pokemon.name === 'Happiny' && pokemon.isGolden) return ':golden-happiny:';
      if (pokemon.name === 'Chatot' && pokemon.isShiny) return ':shiny-chatot:';
      if (pokemon.name === 'Chingling') return ':chingling:';
      return '';
    },
    message: { channel, reply: async (payload) => payload },
  });
  vm.runInContext(`async function run() { ${extract(source, "    if (command === 'excl') {", "\n    if (command === 'vote') {")} }`, context);
  const embed = (await context.run()).embeds[0].toJSON();
  const fields = embed.fields;
  assert.match(embed.description, /Golden Egg hatches, including promo Goldens, are 1-in-1,000/);
  assert.match(fields[0].value, /^:chingling: Bonsly /);
  assert.match(fields[2].value, /:golden-wynaut:/);
  assert.match(fields[3].value, /:shiny-chatot: <:patreonlogo:1573357109058470039>/);
  assert.match(fields[3].value, /Shiny Chansey/);
  for (const field of fields) {
    assert.doesNotMatch(field.value, /Floette|golden-happiny|Golden Happiny|•|\n/);
  }
  assert.equal(calls.some((entry) => entry.name === 'Floette Eternal'), false);
  assert.equal(calls.some((entry) => entry.name === 'Happiny' && entry.isGolden), false);
  context.getPokemonSpriteEmoji = () => '<:12345:12345678901234567890>';
  for (const field of (await context.run()).embeds[0].toJSON().fields) {
    assert.ok(field.value.length <= 1024, `${field.name} exceeds Discord's field limit`);
  }
});

test('exclusive views show variant sprites inline, fallback names and Patreon badges', async () => {
  const channel = {};
  const calls = [];
  const logo = '<:patreonlogo:1573357109058470039>';
  const context = vm.createContext({
    command: 'excl', args: [], PREFIX: '.', EmbedBuilder,
    EGG_RARE_HATCHES: [{ name: 'Chatot', isShiny: true, patreonOnly: true }],
    SWAP_EXCLUSIVE_SHINIES: [{ name: 'Oddish' }, { name: 'Pancham', patreonOnly: true }],
    FISH_EXCLUSIVE_SHINIES: ['Feebas', 'Horsea'],
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(['feebas']),
    BOX_ONLY_SHINY_SPECIES: [{ name: 'Meowth' }, { name: 'Comfey', patreonOnly: true }],
    SWAP_GOLDEN_EXCLUSIVE: 'Goomy',
    FISH_EXCLUSIVE_GOLDENS: ['Poliwag', 'Kyogre'],
    CATCHBOT_GOLDEN_EXCLUSIVES: [{ name: 'Aron' }, { name: 'Swablu' }],
    findPokemonForms: (name) => [{ id: 123, name, species_name: name, is_default: 1 }],
    getPokemonSpriteEmoji: (pokemon, actualChannel, options) => {
      assert.equal(actualChannel, channel);
      assert.equal(options.requireUsable, true);
      assert.equal(pokemon.pokemon_id, 123);
      calls.push({ ...pokemon });
      if (['Oddish', 'Feebas', 'Chatot', 'Comfey'].includes(pokemon.name) && pokemon.isShiny) {
        return `:${pokemon.name.toLowerCase()}-shiny:`;
      }
      if (['Goomy', 'Poliwag', 'Aron'].includes(pokemon.name) && pokemon.isGolden) {
        return `:${pokemon.name.toLowerCase()}-golden:`;
      }
      return '';
    },
    message: { channel, reply: async (payload) => payload },
  });
  vm.runInContext(`async function run() { ${extract(source, "    if (command === 'excl') {", "\n    if (command === 'vote') {")} }`, context);
  const render = async (type) => {
    context.args = [type];
    return (await context.run()).embeds[0].toJSON().description;
  };
  const swap = await render('swap');
  assert.ok(swap.includes(`:oddish-shiny: Shiny Pancham ${logo}`));
  assert.ok(swap.includes('**Golden exclusive**\n:goomy-golden:'));
  const fish = await render('fish');
  assert.ok(fish.includes(`:feebas-shiny: ${logo} Shiny Horsea`));
  assert.ok(fish.includes(':poliwag-golden: Golden Kyogre'));
  const vote = await render('vote');
  assert.ok(vote.includes(`Shiny Meowth :comfey-shiny: ${logo}`));
  assert.match(vote, /only if you voted in the last 12 hours/);
  const patreon = await render('patreon');
  assert.ok(patreon.includes(`:chatot-shiny: ${logo}`));
  assert.ok(patreon.includes(`Shiny Pancham ${logo}`));
  assert.ok(patreon.includes(`:feebas-shiny: ${logo}`));
  assert.ok(patreon.includes(`:comfey-shiny: ${logo}`));
  const catchbot = await render('catchbot');
  assert.ok(catchbot.includes(':aron-golden: Golden Swablu'));
  assert.match(catchbot, /1-in-250,000/);
  for (const description of [swap, fish, vote, patreon, catchbot]) {
    assert.doesNotMatch(description, /•|\(Patreon\)/);
  }
  assert.ok(calls.some((pokemon) => pokemon.name === 'Aron' && pokemon.isGolden));
  assert.ok(calls.some((pokemon) => pokemon.name === 'Pancham' && pokemon.isShiny));
});

test('exclusive views use usable uploaded variant sprites and fall back when unavailable', async () => {
  const { Collection, PermissionsBitField } = require('discord.js');
  const cache = new Collection([['123', {
    name: '1001', guildId: 'home', available: true, toString: () => '<:1001:123>',
  }]]);
  const channel = { guildId: 'home' };
  const context = vm.createContext({
    command: 'excl', args: ['fish'], PREFIX: '.', EmbedBuilder, PermissionsBitField,
    client: { emojis: { cache } },
    FISH_EXCLUSIVE_SHINIES: ['Unmapped'], FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
    FISH_EXCLUSIVE_GOLDENS: [],
    findPokemonForms: () => [{ id: 1, name: 'Unmapped', species_name: 'Unmapped', is_default: 1 }],
    getPokemonSpriteDexNumber: (_pokemon, shiny) => shiny ? 1001 : 1,
    message: { channel, reply: async (payload) => payload },
  });
  vm.runInContext(extract(source, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), context);
  vm.runInContext(`async function run() { ${extract(source, "    if (command === 'excl') {", "\n    if (command === 'vote') {")} }`, context);
  assert.match((await context.run()).embeds[0].toJSON().description, /\*\*Shiny Pokémon\*\*\n<:1001:123>/);
  cache.get('123').available = false;
  assert.match((await context.run()).embeds[0].toJSON().description, /\*\*Shiny Pokémon\*\*\nShiny Unmapped/);
});

test('Golden Happiny is only eligible during its scheduled promo dates', () => {
  let now = Date.parse('2026-12-24T05:00:00.000Z');
  const promo = require('../promo');
  const definitions = vm.createContext({});
  vm.runInContext(extract(source, 'const EGG_RARE_HATCHES =', '\n// Regular egg rewards are reserved'), definitions);
  let promoBonus = false;
  const context = vm.createContext({
    HARD_RARITY_USER_IDS: new Set(),
    EGG_RARE_HATCHES: [vm.runInContext("EGG_RARE_HATCHES.find((entry) => entry.name === 'Happiny')", definitions)],
    EGG_HATCH_POOLS: { early: ['Regular'], late: ['Regular'] },
    EGG_SHINY_DENOMINATOR_MULTIPLIER: 10,
    getActiveEggHatchPromos: promo.getActiveEggHatchPromos,
    isPlayerBonusActive: (key) => key === 'promo' && promoBonus,
    Date: { now: () => now, parse: Date.parse },
    Math: { floor: Math.floor, random: () => 0 },
    isPokemonVariantRemoved: () => false,
    db: {
      prepare: (query) => query.includes('FROM catches')
        ? { get: () => undefined }
        : { get: (name) => ({ id: name === 'Happiny' ? 440 : 1, species_name: name }) },
    },
  });
  vm.runInContext(extract(source, 'function getPromoEggHatchMultiplier(', '\nfunction rollEggHatch('), context);
  vm.runInContext(extract(source, 'function rollEggHatch(', '\nconst RARITY_EMOJIS'), context);

  now = Date.parse('2026-12-24T04:59:59.999Z');
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  now = Date.parse('2026-12-24T05:00:00.000Z');
  const hatch = context.rollEggHatch(30, false);
  assert.equal(hatch.pokemon.name, 'Happiny');
  assert.equal(hatch.isGolden, true);
  context.Math.random = () => 0.000999999;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Happiny');
  context.Math.random = () => 0.001;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  promoBonus = true;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Happiny');
  context.Math.random = () => 0.001249999;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Happiny');
  context.Math.random = () => 0.00125;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  promoBonus = false;
  context.Math.random = () => 0;
  now = Date.parse('2026-12-28T05:00:00.000Z');
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Happiny');
  now = Date.parse('2026-12-29T04:59:59.999Z');
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Happiny');
  now = Date.parse('2026-12-29T05:00:00.000Z');
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
  promoBonus = true;
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Regular');
});

test('Egg Centre shows the current Golden and promo hatch, sprites, and scheduled bonuses', async () => {
  const promo = require('../promo');
  let now = Date.parse('2026-12-24T05:00:00.000Z');
  const { context, replies } = makeContext();
  context.getActiveEggHatchPromos = () => promo.getActiveEggHatchPromos(now);
  context.getPokemonSpriteEmoji = (pokemon, channel, options) => {
    assert.equal(channel, context.message.channel);
    assert.equal(options.requireUsable, true);
    assert.equal(pokemon.isGolden, true);
    if (pokemon.name === 'Happiny') {
      assert.equal(pokemon.dex_number, getGoldenDexNumber(440));
      return ':golden-happiny:';
    }
    return '';
  };
  await context.run();
  let description = replies.at(-1).embeds[0].toJSON().description;
  assert.match(description, /Current Egg Golden:\*\* :golden: Golden Wynaut/);
  assert.match(description, /Golden Egg hatches, including promo Goldens, are \*\*1-in-1,000\*\*/);
  assert.match(description, /🎄 \*\*Christmas 2026 Promo!\*\*/);
  assert.match(description, /Hatch Golden: :golden: :golden-happiny: Golden Happiny/);
  assert.match(description, /2x Egg Hatch rate & 2x EXP bonus active until <t:1798520400:f>/);
  now = Date.parse('2026-12-28T05:00:00.000Z');
  await context.run();
  description = replies.at(-1).embeds[0].toJSON().description;
  assert.match(description, /Golden Happiny/);
  assert.equal(promo.getActivePromos(now).length, 0);
  now = Date.parse('2026-12-29T05:00:00.000Z');
  await context.run();
  description = replies.at(-1).embeds[0].toJSON().description;
  assert.match(description, /Golden Wynaut/);
  assert.doesNotMatch(description, /Golden Happiny|Christmas|2x EXP/);
  context.getPromoEggHatchMultiplier = () => 1.25;
  now = Date.parse('2026-12-24T05:00:00.000Z');
  await context.run();
  description = replies.at(-1).embeds[0].toJSON().description;
  assert.match(description, /Golden Egg hatches are \*\*1-in-1,000\*\*; promo Goldens are \*\*1-in-800\*\* \(Promo bonus \+25%\)/);
});

test('promo hatch bonuses are active for the hatch schedule and extend player vouchers without consuming them', () => {
  const promo = require('../promo');
  const stored = new Map();
  let now = Date.parse('2026-12-24T04:59:59.999Z');
  let vouchers = 5;
  const context = vm.createContext({
    db: {
      exec: () => {},
      prepare: (sql) => ({
        get: (key) => stored.has(key) ? { expires_at: stored.get(key) } : undefined,
        run: (key, value) => {
          if (sql.includes('INSERT INTO player_bonuses')) stored.set(key, value);
        },
      }),
      transaction: (fn) => ({ immediate: fn }),
    },
    Date: { now: () => now, parse: Date.parse },
    getActiveEggHatchPromos: promo.getActiveEggHatchPromos,
    assertUserId: () => {},
    takeUserItem: () => { vouchers -= 5; return true; },
  });
  vm.runInContext(extract(dbSource, 'const PLAYER_BONUSES =', '\nfunction changePokemonAbility('), context);
  assert.equal(context.isPlayerBonusActive('dxp', now), false);
  assert.equal(context.isPlayerBonusActive('hatch', now), false);
  assert.equal(vm.runInContext('PLAYER_BONUSES.dxp.emoji', context), '<:dxpticket:1581300192563437588>');
  now = Date.parse('2026-12-24T05:00:00.000Z');
  assert.equal(context.isPlayerBonusActive('dxp', now), true);
  assert.equal(context.isPlayerBonusActive('hatch', now), true);
  assert.equal(context.isPlayerBonusActive('fish', now), false);
  assert.equal(vouchers, 5);
  const end = Date.parse('2026-12-29T05:00:00.000Z');
  for (const key of ['dxp', 'hatch']) {
    assert.equal(context.getPlayerBonusStatuses(now).find((entry) => entry.key === key).expiresAt, end);
  }
  now = Date.parse('2026-12-28T05:00:00.000Z');
  assert.equal(context.isPlayerBonusActive('hatch', now), true);
  assert.equal(context.isPlayerBonusActive('dxp', now), true);
  const activation = context.activateEventVoucherBonus('trainer', 'Trainer', 'dxp');
  assert.equal(activation.extended, true);
  assert.equal(activation.expiresAt, end + 2 * 60 * 60 * 1000);
  assert.equal(vouchers, 0);
  now = end;
  assert.equal(context.isPlayerBonusActive('hatch', now), false);
  assert.equal(context.isPlayerBonusActive('dxp', now), true);
  now = activation.expiresAt;
  assert.equal(context.isPlayerBonusActive('dxp', now), false);
});

test('bonus overview shows the DXP ticket and scheduled active bonuses', async () => {
  const context = vm.createContext({
    command: 'bo', args: [], userId: 'trainer', PREFIX: '.', EmbedBuilder,
    EMOJIS: { eventvoucher: ':voucher:' },
    getPlayerBonusStatuses: () => [
      { key: 'dxp', emoji: '<:dxpticket:1581300192563437588>', label: 'Double EXP Bonus', expiresAt: 1798520400000 },
      { key: 'hatch', emoji: ':egg:', label: '2x Egg Hatch rate', expiresAt: 1798520400000 },
      { key: 'fish', emoji: ':fish:', label: 'Fishing', expiresAt: null },
    ],
    getRecentBonusActivations: () => [], getEventVouchersUsed: () => 0,
    message: { reply: async (payload) => payload },
  });
  vm.runInContext(`async function run() { ${extract(source, "    if (command === 'bonus' ||", "\n    if (command === 'counters'")} }`, context);
  const description = (await context.run()).embeds[0].toJSON().description;
  assert.match(description, /<:dxpticket:1581300192563437588> Double EXP Bonus: ✅ Active — ends <t:1798520400:R>/);
  assert.match(description, /:egg: 2x Egg Hatch rate: ✅ Active/);
  assert.match(description, /:fish: Fishing: ❌ Expired/);
  assert.match(description, /bo a \{swap\/dxp\/hatch\/fish\/icon\/wb\/shiny\/promo\}/);
});

test('Promo is a voucher bonus with targeted and random activations and a 25% item drop boost', () => {
  const stored = new Map();
  const history = [];
  let now = 1000000;
  let vouchers = 6;
  const context = vm.createContext({
    db: {
      exec: () => {},
      prepare: (sql) => ({
        get: (key) => stored.has(key) ? { expires_at: stored.get(key) } : undefined,
        run: (...args) => {
          if (sql.includes('INSERT INTO player_bonuses')) stored.set(args[0], args[1]);
          if (sql.includes('INSERT INTO player_bonus_activations')) history.push(args);
        },
      }),
      transaction: (fn) => ({ immediate: fn }),
    },
    Date: { now: () => now, parse: Date.parse },
    getActiveEggHatchPromos: () => [],
    assertUserId: () => {},
    takeUserItem: (_id, _item, cost) => {
      if (vouchers < cost) return false;
      vouchers -= cost;
      return true;
    },
    getUserItemAmount: () => vouchers,
    Math: Object.assign(Object.create(Math), { random: () => 0.9999 }),
  });
  vm.runInContext(extract(dbSource, 'const PLAYER_BONUSES =', '\nfunction changePokemonAbility('), context);
  const bonus = vm.runInContext('PLAYER_BONUSES.promo', context);
  assert.equal(bonus.emoji, '<:promo:1586769662530551899>');
  assert.equal(bonus.short, 'Promo');
  assert.match(bonus.label, /25% Promo item drop & Promo Egg rates/);
  assert.equal(context.isPlayerBonusActive('promo'), false);
  assert.equal(context.activateEventVoucherBonus('trainer', 'Trainer', 'promo').expiresAt, now + 7200000);
  assert.equal(vouchers, 1);
  assert.equal(context.isPlayerBonusActive('promo'), true);
  assert.equal(context.getPlayerBonusStatuses().find((entry) => entry.key === 'promo').expiresAt, now + 7200000);
  assert.equal(context.activateEventVoucherBonus('trainer', 'Trainer', 'promo').error, 'not_enough');
  const random = context.activateEventVoucherBonus('trainer', 'Trainer');
  assert.equal(random.bonusKey, 'promo');
  assert.equal(random.powerful, false);
  assert.equal(random.extended, true);
  assert.equal(random.expiresAt, now + 8400000);
  assert.equal(vouchers, 0);
  assert.equal(history.length, 2);
  assert.equal(history[0][2], 'promo');
  assert.equal(history[1][2], 'promo');
  assert.equal(context.isPlayerBonusActive('promo', now + 8400000), false);
});

test('Promo item drops use the global 25% boost for every source and stack with existing boosts', () => {
  let globalBonus = false;
  let goldenBoost = 0;
  let clanBonus = 0;
  const context = vm.createContext({
    getUser: () => ({}), getPatreonPerks: () => ({ goldenBoost }),
    getClanPerkMultipliers: () => ({ prBonus: clanBonus }), INCENSE_BOOST: 1.1,
    isPlayerBonusActive: (key) => key === 'promo' && globalBonus,
  });
  vm.runInContext(extract(source, 'function getPromoChanceMultiplier(', '\n// Battles and egg hatches'), context);
  const { rollPromoItemDrop } = require('../promo');
  const promo = { drops: Object.fromEntries(['catch', 'fish', 'battle', 'egg'].map((source) => [source, { oneIn: 1000 }])) };
  const originalRandom = Math.random;
  try {
    for (const source of Object.keys(promo.drops)) {
      Math.random = () => 0.001;
      assert.equal(rollPromoItemDrop(promo, source, context.getPromoChanceMultiplier('trainer', false)), false);
      globalBonus = true;
      assert.equal(rollPromoItemDrop(promo, source, context.getPromoChanceMultiplier('trainer', false)), true);
      Math.random = () => 0.00125;
      assert.equal(rollPromoItemDrop(promo, source, context.getPromoChanceMultiplier('trainer', false)), false);
      globalBonus = false;
    }
    goldenBoost = 0.25;
    clanBonus = 10;
    assert.ok(Math.abs(context.getPromoChanceMultiplier('trainer', true) - 1.5125) < 1e-12);
    globalBonus = true;
    assert.ok(Math.abs(context.getPromoChanceMultiplier('trainer', true) - 1.890625) < 1e-12);
    assert.equal(rollPromoItemDrop(promo, 'disabled', context.getPromoChanceMultiplier('trainer', true)), false);
  } finally {
    Math.random = originalRandom;
  }
});

test('promo preview shows boosted item odds and identifies the global bonus', () => {
  let active = false;
  const context = vm.createContext({
    EMOJIS: { pokeball: ':ball:', fishingtoken: ':fish:', incense: ':incense:', golden: ':gold:', pokecoin: ':coin:' },
    PREFIX: '.', EmbedBuilder, userId: 'trainer',
    message: { client: { user: { displayAvatarURL: () => 'https://example.com/icon.png' } } },
    getIncenseCharges: () => 0, getMessageIncenseScope: () => 'scope',
    getPromoChanceMultiplier: () => active ? 1.25 : 1, getPatreonPerks: () => ({ goldenBoost: 0 }),
    isPlayerBonusActive: (key) => key === 'promo' && active,
    PLAYER_BONUSES: { promo: { emoji: '<:promo:1586769662530551899>' } },
    promoItemCount: () => 0, getGoldenDexNumber: (id) => id,
  });
  const loadPreview = () => vm.runInContext(`{ ${extract(source, '      const dropSourceLabels =', '\n      const sub = args[0]')}\n
    globalThis.buildPreview = buildPromoEmbed; }`, context);
  loadPreview();
  const promo = { name: 'Golden Pokémon', speciesId: 1, costCoins: 0, costItems: 3, itemName: 'Token',
    itemEmoji: ':token:', img: 'https://example.com/promo.png',
    drops: { catch: { oneIn: 1500 }, fish: { oneIn: 1000 }, battle: { oneIn: 500 }, egg: { oneIn: 250 } } };
  let description = context.buildPreview(promo).toJSON().description;
  assert.match(description, /1\/1,500/);
  assert.match(description, /1\/1,000/);
  assert.match(description, /1\/500/);
  assert.match(description, /1\/250/);
  assert.doesNotMatch(description, /Promo \+25%/);
  active = true;
  loadPreview();
  description = context.buildPreview(promo).toJSON().description;
  assert.match(description, /1\/1,200/);
  assert.match(description, /1\/800/);
  assert.match(description, /1\/400/);
  assert.match(description, /1\/200/);
  assert.match(description, /<:promo:1586769662530551899> Promo \+25%/);
  const jirachi = require('../promo').getActivePromos(Date.parse('2026-12-30T05:00:00.000Z'))[0];
  const preview = context.buildPreview(jirachi).toJSON();
  assert.equal(preview.title, '✨ New Years Promo! ✨');
  assert.match(preview.description, /<:9385:1587156042385588255> \*\*Golden Jirachi\*\*/);
  assert.match(preview.description, /<:goldenstar:1581424865620135947> Golden Star/);
  assert.match(preview.description, /January 5, 2027 at 05:00 UTC/);
  assert.equal(preview.thumbnail.url, 'https://graphics.tppcrpg.net/xy/golden/385M.gif');
});

test('held and incubator Egg hatches count as seen and owned', () => {
  const saveCalls = [];
  const db = {
    transaction: (fn) => ({ immediate: fn }),
    prepare: (sql) => ({
      get: () => sql.includes('FROM egg_incubators')
        ? { progress: 100, target: 100 }
        : sql.includes('FROM users')
          ? { held_egg_target: 100, held_egg_progress: 100 }
          : null,
      run: () => ({ changes: 1 }),
    }),
  };
  const context = vm.createContext({
    db,
    assertUserId: () => {},
    EGG_INCUBATOR_LIMITS: { incubator: 2 },
    incrementUser: () => {},
    getUser: () => ({ held_egg_target: 100, held_egg_progress: 100 }),
    getCurrentEvent: () => null,
    fulfillEggHatchOverride: () => {},
    saveCatch: (userId, pokemon, isShiny, recordSeen, isGolden) => {
      saveCalls.push({ userId, pokemon, isShiny, recordSeen, isGolden });
      return saveCalls.length;
    },
    trackClanActivity: () => {},
  });
  vm.runInContext(
    extract(dbSource, 'function hatchEggFromIncubator(', '\nfunction holdEgg(')
    + '\n' + extract(dbSource, 'function hatchEgg(', '\nfunction saveGoldenCatch('),
    context
  );

  context.hatchEggFromIncubator('trainer', 'incubator', 1, { id: 1, name: 'Shiny Hatch' }, { isShiny: true });
  context.hatchEgg('trainer', { id: 2, name: 'Golden Hatch' }, { isGolden: true });

  assert.equal(saveCalls.length, 2);
  assert.equal(saveCalls[0].recordSeen, true);
  assert.equal(saveCalls[0].isShiny, true);
  assert.equal(saveCalls[1].recordSeen, true);
  assert.equal(saveCalls[1].isGolden, true);
});

test('held and incubated hatches record active event checklist progress atomically', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, event_ticket INTEGER, held_egg_target INTEGER,
        held_egg_progress INTEGER, eggs_hatched INTEGER DEFAULT 0);
      INSERT INTO users VALUES ('trainer', 1, 100, 100, 0);
      CREATE TABLE egg_incubators (user_id TEXT, incubator_type TEXT, slot INTEGER, progress INTEGER, target INTEGER);
      CREATE TABLE event_pokemon (event_id TEXT, pokemon_key TEXT, name TEXT, match_names TEXT, shiny INTEGER);
      INSERT INTO event_pokemon VALUES ('winter', 'floette_eternal', 'Floette Eternal', '["floetteeternal"]', 0);
      CREATE TABLE event_catches (event_id TEXT, user_id TEXT, pokemon_key TEXT, catch_count INTEGER DEFAULT 1,
        PRIMARY KEY (event_id, user_id, pokemon_key));
    `);
    let now = Date.parse('2026-12-16T05:00:00Z');
    let eventError = false;
    const ctx = vm.createContext({
      db, Date: { now: () => now, parse: Date.parse },
      getCurrentEvent: () => {
        if (eventError) throw new Error('event unavailable');
        return { id: 'winter', startsAt: '2026-12-16T05:00:00Z', endsAt: '2027-01-06T05:00:00Z' };
      },
      assertUserId: () => {}, EGG_INCUBATOR_LIMITS: { incubator: 2 },
      getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
      incrementUser: (id) => db.prepare('UPDATE users SET eggs_hatched = eggs_hatched + 1 WHERE id = ?').run(id),
      fulfillEggHatchOverride: () => {},
      saveCatch: () => 1, trackClanActivity: () => {},
    });
    vm.runInContext(
      extract(dbSource, 'function hatchEggFromIncubator(', '\nfunction holdEgg(')
      + '\n' + extract(dbSource, 'function hatchEgg(', '\nfunction saveGoldenCatch(')
      + '\n' + extract(dbSource, 'function trackEventCatch(', '\nfunction getPlayerClan('),
      ctx
    );
    const pokemon = { id: 1, name: 'Floette Eternal' };
    const first = ctx.hatchEgg('trainer', pokemon);
    assert.equal(first.eventCatch.added, true);
    assert.equal(first.eventCatch.progressCount, 1);
    assert.equal(first.eventCatch.totalCount, 1);
    assert.equal(first.eventCatch.matches[0].name, 'Floette Eternal');
    assert.equal(db.prepare('SELECT catch_count FROM event_catches').get().catch_count, 1);
    db.prepare("INSERT INTO egg_incubators VALUES ('trainer', 'incubator', 1, 100, 100)").run();
    const duplicate = ctx.hatchEggFromIncubator('trainer', 'incubator', 1, pokemon);
    assert.equal(duplicate.eventCatch.added, false);
    assert.equal(duplicate.eventCatch.progressCount, 1);
    assert.equal(db.prepare('SELECT catch_count FROM event_catches').get().catch_count, 2);

    for (const [time, ticket, variant] of [
      [Date.parse('2026-12-16T04:59:59Z'), 1, {}],
      [Date.parse('2027-01-06T05:00:00Z'), 1, {}],
      [Date.parse('2026-12-20T05:00:00Z'), 0, {}],
      [Date.parse('2026-12-20T05:00:00Z'), 1, { isShiny: true }],
      [Date.parse('2026-12-20T05:00:00Z'), 1, { isGolden: true }],
    ]) {
      now = time;
      db.prepare('UPDATE users SET event_ticket = ?, held_egg_target = 100, held_egg_progress = 100').run(ticket);
      assert.equal(ctx.hatchEgg('trainer', pokemon, variant).eventCatch, null);
    }
    assert.equal(db.prepare('SELECT catch_count FROM event_catches').get().catch_count, 2);
    db.prepare('UPDATE users SET held_egg_target = 100, held_egg_progress = 0').run();
    assert.equal(ctx.hatchEgg('trainer', pokemon).error, 'egg_not_ready');
    assert.equal(db.prepare('SELECT catch_count FROM event_catches').get().catch_count, 2);
    db.prepare('UPDATE users SET held_egg_target = 100, held_egg_progress = 100').run();
    eventError = true;
    assert.throws(() => ctx.hatchEgg('trainer', pokemon), /event unavailable/);
    assert.equal(db.prepare('SELECT held_egg_target FROM users').get().held_egg_target, 100);
  } finally {
    db.close();
  }
});

test('a queued Floette override forces only the next successful held or incubated hatch', () => {
  const userId = '492362849566457877';
  const event = require('../events/december-2026');
  for (const mode of ['held', 'incubator', 'super_incubator']) {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE user_egg_hatch_overrides (user_id TEXT PRIMARY KEY, pokemon_name TEXT NOT NULL, fulfilled_at INTEGER);
        CREATE TABLE users (id TEXT PRIMARY KEY, event_ticket INTEGER, held_egg_target INTEGER,
          held_egg_progress INTEGER, eggs_hatched INTEGER DEFAULT 0);
        CREATE TABLE egg_incubators (user_id TEXT, incubator_type TEXT, slot INTEGER, progress INTEGER, target INTEGER);
        CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, slug TEXT, species_name TEXT, name TEXT,
          is_default INTEGER, rarity TEXT, sprite TEXT, shiny_sprite TEXT, base_hp INTEGER, base_atk INTEGER,
          base_def INTEGER, base_spd INTEGER);
        INSERT INTO pokemon_forms (id, species_id, slug, species_name, name, is_default, rarity)
          VALUES (10061, 670, 'floette-eternal', 'Floette', 'Floette Eternal', 0, 'Super Rare'),
                 (1, 1, 'regular', 'Regular', 'Regular', 1, 'Common');
        CREATE TABLE event_pokemon (event_id TEXT, pokemon_key TEXT, name TEXT, match_names TEXT, shiny INTEGER);
        INSERT INTO event_pokemon VALUES ('december-2026', 'floette_eternal', 'Floette Eternal', '["floetteeternal"]', 0);
        CREATE TABLE event_catches (event_id TEXT, user_id TEXT, pokemon_key TEXT, catch_count INTEGER DEFAULT 1,
          PRIMARY KEY (event_id, user_id, pokemon_key));
        CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER);
      `);
      const saved = [];
      let eventError = false;
      const now = Date.parse('2026-12-28T12:00:00Z');
      const ctx = vm.createContext({
        db, Date: { now: () => now, parse: Date.parse }, assertUserId: () => {},
        EGG_INCUBATOR_LIMITS: { incubator: 2, super_incubator: 6 },
        EGG_HATCH_POOLS: { early: ['Regular'], late: ['Regular'] }, EGG_RARE_HATCHES: [],
        getActiveEggHatchPromos: () => [], isPokemonVariantRemoved: () => false,
        Math: { floor: Math.floor, random: () => 0.99 },
        getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
        incrementUser: (id) => db.prepare('UPDATE users SET eggs_hatched = eggs_hatched + 1 WHERE id = ?').run(id),
        saveCatch: (id, pokemon, shiny, seen, golden) => {
          if (eventError) return 1;
          saved.push({ id, name: pokemon.name, shiny, seen, golden });
          return saved.length;
        },
        trackClanActivity: () => {},
        getCurrentEvent: () => {
          if (eventError) throw new Error('event unavailable');
          return event;
        },
      });
      vm.runInContext(
        extract(dbSource, 'function queueEggHatchOverride(', '\nfunction startEggIncubators(')
        + '\n' + extract(dbSource, 'function hatchEggFromIncubator(', '\nfunction holdEgg(')
        + '\n' + extract(dbSource, 'function hatchEgg(', '\nfunction saveGoldenCatch(')
        + '\n' + extract(dbSource, 'function trackEventCatch(', '\nfunction getPlayerClan(')
        + '\n' + extract(source, 'function rollEggHatch(', '\nconst RARITY_EMOJIS'),
        ctx
      );
      const prepareEgg = (id, progress) => {
        db.prepare('INSERT OR REPLACE INTO users VALUES (?, 1, ?, ?, 0)').run(id, mode === 'held' ? 100 : 0, mode === 'held' ? progress : 0);
        if (mode !== 'held') {
          db.prepare('DELETE FROM egg_incubators WHERE user_id = ?').run(id);
          db.prepare('INSERT INTO egg_incubators VALUES (?, ?, 1, ?, 100)').run(id, mode, progress);
        }
      };
      const hatch = (id) => {
        const rolled = ctx.rollEggHatch(100, false, id);
        return mode === 'held'
          ? ctx.hatchEgg(id, rolled.pokemon, rolled)
          : ctx.hatchEggFromIncubator(id, mode, 1, rolled.pokemon, rolled);
      };
      assert.equal(ctx.queueEggHatchOverride(userId, 'Floette Eternal'), true);
      assert.equal(ctx.queueEggHatchOverride(userId, 'Floette Eternal'), false);
      assert.equal(ctx.getPendingEggHatchOverride(userId), 'Floette Eternal');
      assert.equal(ctx.getPendingEggHatchOverride('other'), null);
      assert.equal(ctx.rollEggHatch(100, false, 'other').pokemon.name, 'Regular');
      assert.equal(ctx.getPendingEggHatchOverride(userId), 'Floette Eternal');
      prepareEgg(userId, 0);
      assert.equal(hatch(userId).error, 'egg_not_ready');
      assert.equal(ctx.getPendingEggHatchOverride(userId), 'Floette Eternal');
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM event_catches').get().count, 0);
      prepareEgg(userId, 100);
      eventError = true;
      assert.throws(() => hatch(userId), /event unavailable/);
      assert.equal(ctx.getPendingEggHatchOverride(userId), 'Floette Eternal');
      assert.equal(saved.length, 0);
      eventError = false;
      const result = hatch(userId);
      assert.equal(result.pokemon.id, 10061);
      assert.equal(result.pokemon.name, 'Floette Eternal');
      assert.equal(result.isShiny, false);
      assert.equal(result.isGolden, false);
      assert.equal(result.eventCatch.added, true);
      assert.deepEqual(saved, [{ id: userId, name: 'Floette Eternal', shiny: false, seen: true, golden: false }]);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM event_catches WHERE pokemon_key = ?').get('floette_eternal').count, 1);
      assert.equal(ctx.getPendingEggHatchOverride(userId), null);
      assert.equal(ctx.queueEggHatchOverride(userId, 'Floette Eternal'), false);
      assert.equal(ctx.getPendingEggHatchOverride(userId), null);
      assert.equal(ctx.rollEggHatch(100, false, userId).pokemon.name, 'Regular');
    } finally {
      db.close();
    }
  }
});

test('all Egg hatch paths forward first checklist hatches to event and rare-spawn channels', async () => {
  for (const mode of ['held', 'incubator', 'menu-held', 'menu-incubator', 'auto-held', 'auto-incubator']) {
    const { context, user, incubators, press } = makeContext();
    const guild = { id: 'guild' };
    const author = { id: 'trainer', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
    const channel = { guild, guildId: guild.id, send: async () => {} };
    const pokemon = { id: 8191, name: 'Floette Eternal', slug: 'floette-eternal', rarity: 'Super Rare' };
    const eventCatch = { added: true, matches: [{ name: pokemon.name }], progressCount: 1, totalCount: 14 };
    const reports = [];
    user.egg_auto_equip = 0;
    user.has_patreon = 1;
    if (mode.endsWith('held')) {
      user.held_egg_target = 100;
      user.held_egg_progress = 100;
    } else {
      incubators.push({ incubator_type: 'incubator', slot: 1, target: 100, progress: 100 });
    }
    Object.assign(context.message, { guild, author, channel });
    Object.assign(context, {
      client: { users: { fetch: async () => author } },
      getEggHatchRarityEmoji: () => '',
      getEggHatchColor: () => 0,
      getCatchExperienceReward: () => 2500,
      awardCatchExperience: () => ({ awarded: false }),
      rollActivityPromoDrops: () => {},
      rollEggHatch: () => ({ pokemon }),
      getPokemonShowdownSprite: () => null,
      hatchEgg: () => {
        user.held_egg_target = 0;
        return { isShiny: false, isGolden: false, eventCatch };
      },
      hatchEggFromIncubator: () => {
        incubators.splice(0);
        return { isShiny: false, isGolden: false, eventCatch };
      },
      announceEventCatch: async (actualGuild, actualUser, actualPokemon, actualCatch, activity) => {
        assert.equal(actualGuild, guild);
        assert.equal(actualUser, author);
        assert.equal(actualPokemon.name, pokemon.name);
        assert.equal(actualPokemon.isShiny, false);
        assert.equal(actualCatch, eventCatch);
        assert.equal(activity, 'hatched');
        reports.push('event');
      },
      announceRareSpawn: async (actualGuild, actualUser, actualPokemon, source, options) => {
        assert.equal(actualGuild, guild);
        assert.equal(actualUser, author);
        assert.equal(actualPokemon.name, pokemon.name);
        assert.equal(options.activity, 'egg');
        reports.push(source);
      },
    });
    if (mode.startsWith('auto')) {
      vm.runInContext(extract(source, 'async function autoHatchReadyEggs(', '\nasync function handleEggsReady('), context);
      await context.autoHatchReadyEggs('trainer', channel);
    } else if (mode.startsWith('menu')) {
      await context.run();
      const interaction = await press('egg:hatch-all');
      assert.equal(interaction.followups.length, 1);
    } else {
      context.args = mode === 'held' ? ['hatch'] : ['hatch-incubator', 'i', '1'];
      await context.run();
    }
    const sourceName = mode.startsWith('auto') ? '.egg auto-hatch'
      : mode.startsWith('menu') ? '.egg menu hatch'
        : mode === 'held' ? '.egg hatch' : '.egg hatch-incubator';
    assert.deepEqual(reports.sort(), ['event', sourceName].sort(), mode);
    reports.length = 0;
    await context.announceEggHatch(guild, author, pokemon, sourceName, { added: false });
    await context.announceEggHatch(guild, author, pokemon, sourceName, null);
    assert.deepEqual(reports, [sourceName, sourceName], mode);
  }
});

test('event channel embeds distinguish first Egg hatches from ordinary catches', async () => {
  const messages = [];
  const context = vm.createContext({
    EmbedBuilder, EVENT_EMBED_COLOR: 1,
    halloweenEvent: { id: 'winter', emojis: { announcementCatch: '!', announcementProgress: '+' },
      announcementFooter: 'Winter' },
    getAllEventAnnouncementChannels: () => [{ channel_id: 'event' }],
    resolveAnnouncementChannels: async (rows) => rows,
    sendToChannels: async (_channels, payload) => messages.push(payload.embeds[0].toJSON()),
    getPokemonShowdownSprite: () => 'https://example.com/floette.png',
  });
  vm.runInContext(extract(source, 'async function announceEventCatch(', '\nasync function announceEventChecklistCompletion('), context);
  const guild = { id: 'guild' };
  const user = { username: 'Trainer' };
  const pokemon = { name: 'Floette Eternal', slug: 'floette-eternal' };
  const eventCatch = { added: true, matches: [{ name: pokemon.name }], progressCount: 1, totalCount: 14 };
  await context.announceEventCatch(guild, user, pokemon, eventCatch, 'hatched');
  assert.match(messages[0].title, /Floette Eternal was just hatched by Trainer/);
  assert.match(messages[0].description, /1\/14 Event Pokémon/);
  assert.equal(messages[0].thumbnail.url, 'https://example.com/floette.png');
  await context.announceEventCatch(guild, user, pokemon, eventCatch);
  assert.match(messages[1].title, /was just caught by Trainer/);
  await context.announceEventCatch(guild, user, pokemon, { ...eventCatch, added: false }, 'hatched');
  assert.equal(messages.length, 2);
});

test('Egg hatches skip removed choices without repeatedly selecting the same one', () => {
  const context = vm.createContext({
    HARD_RARITY_USER_IDS: new Set(),
    EGG_RARE_HATCHES: [],
    EGG_HATCH_POOLS: { early: ['Removed', 'Available'], late: [] },
    getActiveEggHatchPromos: () => [],
    Math: { floor: Math.floor, random: () => 0 },
    isPokemonVariantRemoved: (id) => id === 1,
    db: { prepare: () => ({ get: (name) => ({
      id: name === 'Removed' ? 1 : 2, species_name: name,
    }) }) },
  });
  vm.runInContext(extract(source, 'function rollEggHatch(', '\nconst RARITY_EMOJIS'), context);
  assert.equal(context.rollEggHatch(30, false).pokemon.name, 'Available');
  context.isPokemonVariantRemoved = () => true;
  assert.throws(() => context.rollEggHatch(30, false), /No available Pokémon variants/);
});

test('existing and new accounts default to using incubators and setting persists', () => {
  const db = new Database(':memory:');
  try {
    db.exec("CREATE TABLE users (id TEXT PRIMARY KEY); INSERT INTO users VALUES ('existing')");
    const definition = extract(dbSource, '  egg_use_incubators:', '\n').trim().match(/'([^']+)'/)[1];
    db.exec(`ALTER TABLE users ADD COLUMN egg_use_incubators ${definition}`);
    assert.equal(db.prepare('SELECT egg_use_incubators FROM users WHERE id = ?').get('existing').egg_use_incubators, 1);
    db.prepare('UPDATE users SET egg_use_incubators = 0 WHERE id = ?').run('existing');
    db.prepare('INSERT INTO users (id) VALUES (?)').run('new');
    assert.equal(db.prepare('SELECT egg_use_incubators FROM users WHERE id = ?').get('existing').egg_use_incubators, 0);
    assert.equal(db.prepare('SELECT egg_use_incubators FROM users WHERE id = ?').get('new').egg_use_incubators, 1);
  } finally {
    db.close();
  }
});

test('hold all and auto equip honor the incubator toggle while keeping the free slot', () => {
  for (const automatic of [false, true]) {
    for (const enabled of [0, 1]) {
      const { context, user, items, incubators } = makeContext();
      user.egg_use_incubators = enabled;
      const summary = automatic ? context.autoEquipEggs('trainer') : context.holdAllEggs('trainer');
      assert.equal(user.held_egg_target, 101);
      assert.equal(incubators.length, enabled ? 4 : 0);
      assert.equal(user.vote_eggs, enabled ? 5 : 9);
      assert.equal(items.Incubator, enabled ? 0 : 2);
      assert.equal(items['Super Incubator'], enabled ? 0 : 2);
      if (enabled) assert.deepEqual(incubators.map((slot) => slot.target), [101, 101, 51, 51]);
      else if (!automatic) assert.match(summary.join(' '), /Incubators skipped/);
    }
  }
});

test('Egg Centre toggle controls button and command without consuming incubators when toggled', async () => {
  const { context, user, incubators, replies, press } = makeContext();
  await context.run();
  assert.equal(replies[0].components[0].toJSON().components.length, 5);
  assert.match(replies[0].embeds[0].toJSON().description, /egg use \[i\/si\] \[amount\/all\]/);
  const denied = await press('egg:use-incubators', 'other');
  assert.match(denied.followups[0].content, /another trainer/);
  assert.equal(user.egg_use_incubators, 1);
  const switched = await press('egg:use-incubators');
  assert.equal(user.egg_use_incubators, 0);
  assert.match(switched.updates[0].components[0].toJSON().components[4].label, /OFF/);
  assert.equal(incubators.length, 0);
  const button = await press('egg:hold-all');
  assert.match(button.followups[0].content, /Incubators skipped/);
  assert.equal(user.held_egg_target, 101);
  assert.equal(incubators.length, 0);
  await press('egg:use-incubators');
  assert.equal(incubators.length, 0);
  context.args = ['hold', 'all'];
  await context.run();
  assert.match(replies.at(-1), /Started \*\*2 Incubators/);
  assert.equal(incubators.length, 4);
});

test('manual incubator use and existing incubators are unaffected by the toggle', async () => {
  const { context, user, incubators, press } = makeContext();
  await context.run();
  await press('egg:use-incubators');
  context.args = ['use', 'si', 'all'];
  await context.run();
  assert.equal(incubators.length, 2);
  assert.equal(user.vote_eggs, 8);
  const targets = incubators.map((item) => item.target);
  context.args = ['hold', 'all'];
  await context.run();
  assert.equal(user.vote_eggs, 7);
  assert.deepEqual(incubators.map((item) => item.target), targets);
});

test('egg use supports incubator shortcuts, explicit amounts and all', async () => {
  for (const [args, type, expected] of [
    [['use', 'i'], 'incubator', 1],
    [['use', 'i', '2'], 'incubator', 2],
    [['use', 'si', '2'], 'super_incubator', 2],
    [['use', 'si', 'all'], 'super_incubator', 2],
    [['use', 'si', 'ALL'], 'super_incubator', 2],
    [['use', 'i2'], 'incubator', 2],
    [['use', 'siall'], 'super_incubator', 2],
    [['use-incubator', 'i', 'all'], 'incubator', 2],
    [['useincubator', 'si', '1'], 'super_incubator', 1],
  ]) {
    const { context, user, items, incubators, replies } = makeContext();
    context.args = args;
    await context.run();
    assert.equal(incubators.length, expected, args.join(' '));
    assert.ok(incubators.every((entry) => entry.incubator_type === type), args.join(' '));
    assert.ok(incubators.every((entry) => entry.target === (type === 'incubator' ? 101 : 51)), args.join(' '));
    assert.equal(user.vote_eggs, 10 - expected);
    assert.equal(items[type === 'incubator' ? 'Incubator' : 'Super Incubator'], 2 - expected);
    assert.match(replies[0], /egg hatch-incubator/);
  }
});

test('egg use reports invalid input and limits all to slots, incubators and Eggs', async () => {
  const { context, user, items, incubators, replies } = makeContext();
  for (const args of [['use'], ['use', 'invalid'], ['use', 'i', '1', 'extra']]) {
    context.args = args;
    await context.run();
    assert.match(replies.at(-1), /egg use \[i\/si\] \[amount\/all\]/);
  }
  context.args = ['invalid'];
  await context.run();
  assert.match(replies.at(-1), /egg use \[i\/si\] \[amount\/all\]/);
  context.args = ['use', 'i', 'nope'];
  await context.run();
  assert.match(replies.at(-1), /valid amount/);
  assert.equal(incubators.length, 0);

  user.vote_eggs = 1;
  context.args = ['use', 'si', 'all'];
  await context.run();
  assert.equal(incubators.length, 1);
  assert.equal(items['Super Incubator'], 1);
  await context.run();
  assert.match(replies.at(-1), /do not have any Eggs/);

  user.vote_eggs = 10;
  items.Incubator = 0;
  context.args = ['use', 'i', 'all'];
  await context.run();
  assert.match(replies.at(-1), /do not have any Incubators/);

  items.Incubator = 2;
  context.args = ['use', 'i', 'all'];
  await context.run();
  assert.equal(incubators.filter((entry) => entry.incubator_type === 'incubator').length, 2);
  await context.run();
  assert.match(replies.at(-1), /All Incubator slots are already in use/);
});

test('auto equip still requires its setting and Patreon access', () => {
  const { context, user, incubators } = makeContext();
  user.egg_auto_equip = 0;
  assert.equal(context.autoEquipEggs('trainer').length, 0);
  user.egg_auto_equip = 1;
  context.getPatreonPerks = () => ({ autoEquipEggs: false });
  assert.equal(context.autoEquipEggs('trainer').length, 0);
  assert.equal(user.vote_eggs, 10);
  assert.equal(incubators.length, 0);
});
