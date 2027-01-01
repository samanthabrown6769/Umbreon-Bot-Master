const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const {
  ActionRowBuilder, ApplicationCommand, ApplicationCommandManager, ApplicationCommandOptionType, ApplicationCommandType, ButtonBuilder, ButtonStyle, ChannelType, Collection, ComponentType, EmbedBuilder, InteractionContextType, MessageFlags, MessageMentions, PermissionsBitField,
} = require('discord.js');
const battle = require('../battle-effects');
const { BOXES, VOTE_BOXES, LOOTBOX_EMOJI } = require('../boxes');
const { pickWeighted } = require('../spawn-weights');
const { pokemonInfoName } = require('../pokemon-names');
const { isPaldeaEventOnlyEncounter } = require('../pokemon-regions');
const battleRewards = require('../battle-rewards');

const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');
const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
const promoSource = fs.readFileSync(require.resolve('../promo.js'), 'utf8');

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function mon(name, types) {
  return { name, types, hp: 100, max_hp: 100, atk: 50, def: 50, spd: 50, level: 50 };
}

test('Full Restore cures major status and confusion even at full HP', async () => {
  const action = extract(indexSource, "      if (action === 'restore') {", "\n      if (action === 'revive') {");
  for (const [status, confusion, hp, expectedUse, hasItem = true] of [
    ['tox', 3, 100, true], [null, 2, 100, true], [null, 0, 100, false],
    [null, 0, 50, true], ['slp', 0, 0, false], ['par', 1, 50, false, false],
  ]) {
    const pokemon = { name: 'Test', max_hp: 100 };
    const battleMon = { hp, fx: { status, confuse: confusion, sleep: 2, tox: 3 } };
    let consumed = 0;
    let updated = false;
    const ctx = vm.createContext({
      action: 'restore', playerState: { pokemon, hp, battle: { mon: battleMon }, moves: [] },
      battleFx: battle, playerId: 'player', takeUserItem: () => { if (hasItem) consumed += 1; return hasItem; },
      interaction: { user: {}, channel: {}, reply: async () => {}, update: async () => { updated = true; } },
      EMOJIS: { fullrestore: 'restore' }, PREFIX: '.', currentBoss: {}, boss: { id: 1 },
      playerTeam: [], faintedTeam: new Set(), createWorldBossPanelEmbed: () => ({}),
      createWorldBossPlayerMoveRows: () => [], createWorldBossSwitchRows: () => [],
      createWorldBossForfeitRow: () => [],
    });
    vm.runInContext(`async function run() { ${action} }`, ctx);
    await ctx.run();
    assert.equal(consumed, Number(expectedUse));
    assert.equal(updated, expectedUse);
    if (expectedUse) {
      assert.equal(ctx.playerState.hp, 100);
      assert.equal(battleMon.hp, 100);
      assert.equal(battleMon.fx.status, null);
      assert.equal(battleMon.fx.confuse, 0);
      assert.equal(battleMon.fx.sleep, 0);
      assert.equal(battleMon.fx.tox, 0);
    } else if (!hasItem) {
      assert.equal(battleMon.fx.status, status);
      assert.equal(battleMon.fx.confuse, confusion);
      assert.equal(ctx.playerState.hp, hp);
    }
  }
});

test('Gigantamax HP is doubled for new and existing forms without changing other stats', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, slug TEXT, name TEXT, base_hp INTEGER);
      INSERT INTO pokemon_forms VALUES
        (1, 'charizard', 'Charizard', 78), (2, 'charizard-gmax', 'Charizard Gmax', 78),
        (3, 'eternatus-eternamax', 'Eternatus Eternamax', 255);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, pokemon_id INTEGER, level INTEGER, hp INTEGER,
        max_hp INTEGER, hp_iv INTEGER, ev_hp INTEGER, is_shiny INTEGER, is_golden INTEGER, rarity TEXT);
      CREATE TABLE market (pokemon_id INTEGER, hp INTEGER, max_hp INTEGER);
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
    `);
    const ctx = vm.createContext({ db, SHINY_STAT_MULTIPLIER: 1.05 });
    vm.runInContext(extract(dbSource, 'function calculateStat(', '\nconst DUPLICATE_CATCH_STATE_FIELDS'), ctx);
    for (const shiny of [false, true]) {
      const base = ctx.calculateStat(78, 31, 50, true, shiny, 100, false, 'Common', 1);
      assert.equal(ctx.calculateStat(78, 31, 50, true, shiny, 100, false, 'Common', 2), 2 * base);
      assert.equal(ctx.calculateStat(78, 31, 50, false, shiny, 100, false, 'Common', 2),
        ctx.calculateStat(78, 31, 50, false, shiny, 100, false, 'Common', 1));
    }
    assert.equal(ctx.calculateStat(255, 0, 50, true, false, 0, false, 'Gmax', 3),
      ctx.calculateStat(255, 0, 50, true));
    const oldMax = ctx.calculateStat(78, 20, 50, true);
    db.prepare('INSERT INTO catches VALUES (?, ?, 50, ?, ?, 20, 0, 0, 0, ?)').run(1, 2, oldMax, oldMax, 'Common');
    db.prepare('INSERT INTO catches VALUES (?, ?, 50, ?, ?, 20, 0, 0, 0, ?)').run(2, 2, 0, oldMax, 'Gmax');
    db.prepare('INSERT INTO catches VALUES (?, ?, 50, ?, ?, 20, 0, 0, 0, ?)').run(3, 1, oldMax, oldMax, 'Gmax');
    db.exec('INSERT INTO market VALUES (2, 5, 10), (1, 5, 10)');
    vm.runInContext(extract(dbSource, 'function migrateGigantamaxHp()', '\nmigrateGigantamaxHp();'), ctx);
    ctx.migrateGigantamaxHp();
    ctx.migrateGigantamaxHp();
    assert.deepEqual(db.prepare('SELECT hp, max_hp FROM catches ORDER BY id').all(), [
      { hp: oldMax * 2, max_hp: oldMax * 2 }, { hp: 0, max_hp: oldMax * 2 }, { hp: oldMax, max_hp: oldMax },
    ]);
    assert.deepEqual(db.prepare('SELECT hp, max_hp FROM market ORDER BY pokemon_id').all(),
      [{ hp: 5, max_hp: 10 }, { hp: 10, max_hp: 20 }]);
  } finally { db.close(); }
});

test('box egg rewards are tripled without changing drop chances', () => {
  for (const boxName of ['Rare Box', 'Super Rare Box', 'Legendary Box']) {
    assert.deepEqual(BOXES[boxName].eggs, [BOXES[boxName].eggs[0], 1, 3]);
  }
  assert.deepEqual(BOXES['Shiny Box'].eggs, [0.3, 3, 9]);
  for (const boxName of ['Vote Rare Box', 'Vote Super Rare Box', 'Vote Legendary Box']) {
    assert.deepEqual(VOTE_BOXES[boxName].eggs, [VOTE_BOXES[boxName].eggs[0], 1, 3]);
  }
  assert.deepEqual(VOTE_BOXES['Vote Shiny Box'].eggs, [0.3, 3, 9]);
});

test('Pokédex base stats include Golden, Silver, and Shadow bonuses', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'function getVariantAdjustedBaseStats(', '\nconst EVENT_EMBED_COLOR'),
    ctx
  );
  const pokemon = {
    rarity: 'Common',
    base_hp: 100,
    base_atk: 100,
    base_def: 100,
    base_spa: 100,
    base_spdef: 100,
    base_spd: 100,
  };
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.getVariantAdjustedBaseStats(pokemon, false, true))),
    { hp: 120, atk: 120, def: 120, spa: 120, spdef: 120, spd: 120, total: 720 }
  );
  assert.equal(ctx.getVariantAdjustedBaseStats({ ...pokemon, rarity: 'Silver' }).atk, 110);
  assert.equal(ctx.getVariantAdjustedBaseStats({ ...pokemon, rarity: 'Shadow' }).spd, 115);
});

test('Pokédex displays doubled Gigantamax base HP and the adjusted total', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'function getVariantAdjustedBaseStats(', '\nconst EVENT_EMBED_COLOR'),
    ctx
  );
  const pokemon = {
    name: 'Charizard', slug: 'charizard', rarity: 'Gmax',
    base_hp: 78, base_atk: 84, base_def: 78, base_spa: 109, base_spdef: 85, base_spd: 100,
  };
  const normal = ctx.getVariantAdjustedBaseStats(pokemon);
  const gmax = { ...pokemon, name: 'Charizard Gmax', slug: 'charizard-gmax' };
  for (const shiny of [false, true]) {
    const stats = ctx.getVariantAdjustedBaseStats(gmax, shiny);
    assert.equal(stats.hp, 156);
    assert.equal(stats.total, normal.total + 78);
    assert.equal(stats.atk, normal.atk);
    assert.equal(stats.spd, normal.spd);
  }
  assert.equal(normal.hp, 78);
  assert.equal(ctx.getVariantAdjustedBaseStats({ ...pokemon, name: 'Eternatus Eternamax', slug: 'eternatus-eternamax' }).hp, 78);
});

test('concurrent battle ability lookups share one PokéAPI request', async () => {
  let requests = 0;
  let resolveResponse;
  const response = new Promise((resolve) => { resolveResponse = resolve; });
  const ctx = vm.createContext({
    pokemonAbilitiesByFormId: new Map(),
    pokemonAbilityFetchesByFormId: new Map(),
    getPokemonAbilityFormId: require('../pokemon-ability-forms').getPokemonAbilityFormId,
    AbortSignal: { timeout: () => undefined },
    fetch: () => { requests += 1; return response; },
  });
  vm.runInContext(
    extract(indexSource, 'async function fetchPokemonAbilities(', '\nfunction getLeadOverworldAbility('),
    ctx
  );
  const first = ctx.fetchPokemonAbilities(25);
  const second = ctx.fetchPokemonAbilities(25);
  assert.equal(requests, 1);
  resolveResponse({
    ok: true,
    json: async () => ({
      abilities: [{ ability: { name: 'static' }, is_hidden: false, slot: 1 }],
    }),
  });
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.strictEqual(firstResult, secondResult);
  assert.equal(firstResult[0].name, 'Static');
  assert.equal((await ctx.fetchPokemonAbilities(25))[0].name, 'Static');
  assert.equal(requests, 1);
});

test('World Boss player team reads all registered Pokémon in one query', () => {
  let teamQueries = 0;
  let teamQueryArgs;
  const ctx = vm.createContext({
    assertUserId: () => {},
    db: {
      prepare: (sql) => sql.includes('SELECT team_pokemon_ids')
        ? { get: () => ({ team_pokemon_ids: '[11,22]' }) }
        : {
          all: (...args) => {
            teamQueries += 1;
            teamQueryArgs = args;
            return [{ id: 22, name: 'Second' }, { id: 11, name: 'First' }];
          },
        },
    },
  });
  vm.runInContext(
    extract(dbSource, 'function getWorldBossPlayerTeam(', '\nfunction isWorldBossPlayerRegistered('),
    ctx
  );
  const team = ctx.getWorldBossPlayerTeam('trainer', 7);
  assert.equal(teamQueries, 1);
  assert.deepEqual(teamQueryArgs, ['trainer', 11, 22]);
  assert.deepEqual(Array.from(team, (pokemon) => [pokemon.id, pokemon.team_slot]), [[11, 1], [22, 2]]);
});

test('World Boss team move setup uses form data loaded with the registered team', () => {
  let formQueries = 0;
  const ctx = vm.createContext({
    db: { prepare: () => { formQueries += 1; throw new Error('Form data should already be loaded.'); } },
    getEquippedBattleMoves: (_pokemon, _speciesId, _formId, filter) => {
      assert.equal(filter('Fissure'), false);
      return ['Tackle'];
    },
    getBattleTypes: (_pokemon, form) => [form.species_id],
  });
  vm.runInContext(extract(indexSource, 'const WORLD_BOSS_OHKO_MOVES =', '\nfunction getWorldBossTeamMoves('), ctx);
  vm.runInContext(
    extract(indexSource, 'function getWorldBossTeamMoves(', '\n// Re-reads the Pokémon'),
    ctx
  );
  const [member] = ctx.getWorldBossTeamMoves([{
    id: 1,
    pokemon_id: 25,
    team_slot: 1,
    form_species_id: 25,
    form_types: '["electric"]',
  }]);
  assert.equal(formQueries, 0);
  assert.deepEqual(Array.from(member.types), [25]);
  assert.deepEqual(Array.from(member.moves), ['Tackle']);
});

test('perfect IVs boost the calculated stat after variant bonuses', () => {
  const ctx = vm.createContext({ SHINY_STAT_MULTIPLIER: 1.05 });
  vm.runInContext(extract(dbSource, 'function calculateStat(', '\nconst DUPLICATE_CATCH_STATE_FIELDS'), ctx);
  for (const isHp of [false, true]) {
    for (const [shiny, golden, rarity] of [
      [false, false, 'Common'], [true, false, 'Common'], [false, true, 'Common'],
      [false, false, 'Gem'], [true, true, 'Gem'],
      [false, false, 'Silver'], [false, false, 'Shadow'],
    ]) {
      const oldStat = (iv) => {
        const points = 2 * 83 + iv + Math.floor(132 / 4);
        const base = Math.floor(points * 73 / 100) + (isHp ? 73 + 10 : 5);
        const variant = base + (golden ? 20 : 0)
          + (rarity === 'Gem' ? 5 : 0)
          + (rarity === 'Silver' ? 10 : 0)
          + (rarity === 'Shadow' ? 15 : 0);
        return shiny ? Math.floor(variant * 1.05) : variant;
      };
      assert.equal(ctx.calculateStat(83, 30, 73, isHp, shiny, 132, golden, rarity), oldStat(30));
      assert.equal(ctx.calculateStat(83, 31, 73, isHp, shiny, 132, golden, rarity),
        Math.floor(oldStat(31) * 11 / 10));
    }
  }
});

test('Crystal Chunk drops use the rarity amount or shiny amount at a 1-in-50 chance', () => {
  const ctx = vm.createContext({
    Math: Object.assign(Object.create(Math), { random: () => 0.019 }),
  });
  vm.runInContext(
    extract(indexSource, 'const CRYSTAL_CHUNK_REWARD_AMOUNTS =', '\nfunction getCatchCoinReward('),
    ctx
  );
  ctx.Math.random = () => 0.019;
  for (const [rarity, amount] of [
    ['Common', 2],
    ['Uncommon', 5],
    ['Rare', 8],
    ['Super Rare', 10],
    ['Legendary', 25],
  ]) {
    assert.equal(ctx.rollCrystalChunkReward(rarity, false), amount);
  }
  assert.equal(ctx.rollCrystalChunkReward('Common', true), 25);
  assert.equal(ctx.rollCrystalChunkReward('Gem', false), 0);

  ctx.Math.random = () => 0.02;
  assert.equal(ctx.rollCrystalChunkReward('Common', false), 0);
});

test('vote streak rewards repeat at every 10- and 25-vote milestone', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    extract(dbSource, 'function getVoteStreakRewards(', '\nfunction processTopggVote('),
    ctx
  );
  const rewardsAt = (streak) => JSON.parse(JSON.stringify(ctx.getVoteStreakRewards(streak)));

  for (const streak of [10, 20, 30]) {
    assert.deepEqual(rewardsAt(streak), {
      milestoneCoinBonus: 0,
      streakRewards: {
        rare_candies: 2,
        vote_eggs: 2,
        masterballs: 0,
        boxes: ['Legendary Box'],
      },
    });
  }
  for (const streak of [25, 75]) {
    assert.deepEqual(rewardsAt(streak), {
      milestoneCoinBonus: 2,
      streakRewards: {
        rare_candies: 0,
        vote_eggs: 0,
        masterballs: 1,
        boxes: ['Shiny Box'],
      },
    });
  }
  assert.deepEqual(rewardsAt(50), {
    milestoneCoinBonus: 2,
    streakRewards: {
      rare_candies: 2,
      vote_eggs: 2,
      masterballs: 1,
      boxes: ['Legendary Box', 'Shiny Box'],
    },
  });
});

test('vote rewards and preview include next-streak milestones and Patreon bonuses', async () => {
  const user = { vote_streak: 0, highest_vote_streak: 0, last_vote_at: 0, vote_coins: 0, votes_claimed: 0 };
  let multiplier = 1;
  const ctx = vm.createContext({
    assertUserId: () => {},
    db: {
      transaction: (fn) => ({ immediate: () => fn() }),
      prepare: () => ({ run: () => {} }),
    },
    getUser: () => user,
    incrementUser: (_id, values) => { user.vote_coins += values.vote_coins; user.votes_claimed += 1; },
    updateUser: (_id, values) => Object.assign(user, values),
    getPatreonPerks: () => ({ voteCoinMult: multiplier }),
    addUserItem: () => {},
    VOTE_DUPLICATE_WINDOW_MS: 11.5 * 60 * 60 * 1000,
    VOTE_COOLDOWN_MS: 12 * 60 * 60 * 1000,
  });
  vm.runInContext(extract(dbSource, 'function getVoteStreakRewards(', '\nfunction openVoteBox('), ctx);
  const timestamp = Date.UTC(2026, 10, 3);
  for (const [next, mult, expected] of [[9, 1, 2], [10, 2, 5], [25, 2, 9], [50, 2, 11], [75, 1, 6]]) {
    user.vote_streak = next - 1;
    multiplier = mult;
    const before = user.vote_coins;
    const result = ctx.processTopggVote('player', timestamp, { force: true });
    assert.equal(result.voteCoins, expected);
    assert.equal(user.vote_coins - before, expected);
  }
  user.vote_streak = 24;
  multiplier = 2;
  let reply;
  Object.assign(ctx, {
    command: 'vote', userId: 'player', PREFIX: '.', EmbedBuilder, BOXES, LOOTBOX_EMOJI,
    EMOJIS: { votecoin: ':coin:', shinyCharm: ':charm:', rarecandy: ':candy:', pokeEgg: ':egg:' },
    getTopggVoteUrl: () => 'https://example.test/vote',
    message: { reply: async (value) => { reply = value; } },
  });
  vm.runInContext(`async function showVote() { ${extract(indexSource, "    if (command === 'vote') {", "\n    if (command === 'egg') {")} }`, ctx);
  await ctx.showVote();
  const bonusToday = new Date().getUTCDate() <= 5;
  assert.match(reply.embeds[0].toJSON().description,
    new RegExp(`Your next vote:\\*\\* :coin: ${bonusToday ? 9 : 8} `));
});

test('egg ability progress uses the buddy or team and stacks with the global hatch bonus', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER, held_egg_progress INTEGER, held_egg_target INTEGER);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, in_team INTEGER, ability TEXT);
      CREATE TABLE egg_incubators (user_id TEXT, incubator_type TEXT, slot INTEGER, progress INTEGER, target INTEGER);
      INSERT INTO users VALUES ('player', NULL, 0, 100);
      INSERT INTO catches VALUES (1, 'player', 1, 'Flame Body'), (2, 'player', 0, 'Magma Armor'), (3, 'player', 0, 'Other');
      INSERT INTO egg_incubators VALUES ('player', 'incubator', 1, 0, 100);
    `);
    let globalBonus = false;
    const ctx = vm.createContext({ db, assertUserId: () => {}, isPlayerBonusActive: () => globalBonus });
    vm.runInContext(extract(dbSource, 'function advanceEggCatchProgress(', '\nconst EGG_INCUBATOR_LIMITS'), ctx);
    for (const [buddy, active, expected] of [[null, false, 1], [3, false, 1], [1, false, 2], [2, false, 2], [1, true, 4], [3, true, 2]]) {
      db.prepare('UPDATE users SET buddy_catch_id = ?, held_egg_progress = 0').run(buddy);
      db.exec('UPDATE egg_incubators SET progress = 0');
      globalBonus = active;
      ctx.advanceEggCatchProgress('player');
      assert.equal(db.prepare('SELECT held_egg_progress AS progress FROM users').get().progress, expected);
      assert.equal(db.prepare('SELECT progress FROM egg_incubators').get().progress, expected);
    }

    let buddy = null;
    let team = [];
    let fetched = 0;
    Object.assign(ctx, {
      getUserBuddy: () => buddy,
      getUserTeam: () => team,
      fetchPokemonAbilities: async () => { fetched += 1; return [{ name: 'Flame Body', hidden: false }]; },
      console,
    });
    vm.runInContext(extract(indexSource, 'const EGG_BOOST_ABILITIES =', '\nfunction getOverworldEncounterMultiplier('), ctx);
    assert.equal(await ctx.hasEggBoostAbility('player'), false);
    team = [{ id: 2, pokemon_id: 2, ability: 'Flame Body' }];
    assert.equal(await ctx.hasEggBoostAbility('player'), true);
    team = [];
    buddy = { id: 1, pokemon_id: 1, ability: 'Magma Armor' };
    assert.equal(await ctx.hasEggBoostAbility('player'), true);
    buddy = { id: 2, pokemon_id: 2, ability: 'Other' };
    assert.equal(await ctx.hasEggBoostAbility('player'), false);
    buddy = { id: 3, pokemon_id: 3, ability: null };
    assert.equal(await ctx.hasEggBoostAbility('player'), true);
    assert.equal(fetched, 1);
  } finally {
    db.close();
  }
});

test('overworld abilities resolve from the buddy or team', async () => {
  const ctx = vm.createContext({
    fetchPokemonAbilities: async () => [{ name: 'Swarm', hidden: false }],
  });
  let buddy = null;
  let team = [];
  Object.assign(ctx, {
    getUserBuddy: () => buddy,
    getUserTeam: () => team,
  });
  vm.runInContext(extract(indexSource, 'function getLeadOverworldAbility(', '\nconst EGG_BOOST_ABILITIES'), ctx);
  assert.equal(await ctx.resolveLeadOverworldAbility('player'), '');
  buddy = { id: 1, pokemon_id: 1, ability: 'Illuminate' };
  assert.equal(await ctx.resolveLeadOverworldAbility('player'), 'illuminate');
  buddy = null;
  team = [{ id: 2, pokemon_id: 2, ability: 'Arena Trap' }];
  assert.equal(await ctx.resolveLeadOverworldAbility('player'), 'arena-trap');
  team = [{ id: 3, pokemon_id: 3, ability: 'Suction Cups' }];
  assert.equal(await ctx.resolveLeadOverworldAbility('player'), 'suction-cups');
  vm.runInContext(extract(indexSource, 'function getFishingAbilityMultiplier(', '\n// Fills'), ctx);
  assert.equal(ctx.getFishingAbilityMultiplier('suction-cups'), 2);
  assert.equal(ctx.getFishingAbilityMultiplier('sticky-hold'), 2);
});

test('gameplay override users have a displayed and applied 100% catch rate', () => {
  const overrideIds = new Set(['1573782664773767301']);
  const ctx = vm.createContext({
    GUARANTEED_CATCH_RATE_USER_IDS: overrideIds,
    PREMIERBALL_RATES: {},
  });
  vm.runInContext(
    extract(indexSource, 'function getBallCatchRate(', '\nconst CRYSTAL_CHUNK_REWARD_AMOUNTS'),
    ctx
  );
  const ball = { catchChance: 27 };
  const target = { isShiny: false };
  for (const id of overrideIds) {
    assert.equal(ctx.getBallCatchRate('pb', ball, target, 'Common', 27, 0, 0, id), 100);
  }
  assert.equal(ctx.getBallCatchRate('pb', ball, target, 'Common', 27, 0, 0, '537500331953881088'), 27);
  assert.equal(ctx.getBallCatchRate('pb', ball, target, 'Common', 27, 0, 0, '1514082847609061541'), 27);
  assert.equal(ctx.getBallCatchRate('pb', ball, target, 'Common', 27, 0, 0, 'ordinary'), 27);
});

test('completed Ball Dex gives a 5-point catch bonus only to that species', () => {
  const ballKeys = ['pb', 'gb', 'ub', 'prb', 'mb'];
  const rows = [
    ...ballKeys.map((ball) => ({ species_id: 25, caught_ball: ball })),
    { species_id: 26, caught_ball: 'pb' },
  ];
  const ctx = vm.createContext({
    BALLDEX_BALLS: ballKeys.map((key) => ({ key, locked: '', unlocked: '' })),
    GUARANTEED_CATCH_RATE_USER_IDS: new Set(),
    PREMIERBALL_RATES: {},
    db: { prepare: () => ({ all: () => rows }) },
    getPokemonSpriteEmoji: () => '',
  });
  vm.runInContext(
    extract(indexSource, '// Shiny, golden and regular catches are merged per species.', '\nasync function handleBalldexHighscore'),
    ctx
  );
  vm.runInContext(
    extract(indexSource, 'function getBallCatchRate(', '\nconst CRYSTAL_CHUNK_REWARD_AMOUNTS'),
    ctx
  );

  const completedBonus = ctx.getBallDexCatchBonus('trainer', { speciesId: 25 });
  const incompleteBonus = ctx.getBallDexCatchBonus('trainer', { speciesId: 26 });
  const ball = { bonus: 0 };
  assert.equal(completedBonus, 5);
  assert.equal(incompleteBonus, 0);
  assert.equal(ctx.getBallCatchRate('pb', ball, { isShiny: false }, 'Common', 40, 0, 0, 'trainer', completedBonus), 45);
  assert.equal(ctx.getBallCatchRate('pb', ball, { isShiny: false }, 'Common', 40, 0, 0, 'trainer', incompleteBonus), 40);
  assert.equal(ctx.getBallCatchRate('pb', ball, { isShiny: false }, 'Common', 98, 0, 0, 'trainer', completedBonus), 100);
});

test('encounter rate text on spawn embeds rounds down fractional rates', () => {
  const ctx = vm.createContext({
    getRaritySettings: () => [
      { name: 'Common', encounter_rate: 24.9, catch_chance: 30 },
    ],
  });
  vm.runInContext(extract(indexSource, 'function getRarityInfo(', '\nconst PREMIERBALL_RATES'), ctx);
  assert.equal(ctx.getRarityInfo('Common').rateText, '24% encounter rate');
});

test('rarity encounter percentages still round down for gameplay', () => {
  const context = vm.createContext({
    getRaritySettings: () => [{ name: 'Rare', spawn_weight: 1, catch_chance: 20, encounter_rate: 29.99, pokemon_count: 1 }],
  });
  vm.runInContext(extract(indexSource, 'function getRarityInfo(', '\nconst PREMIERBALL_RATES'), context);
  assert.equal(context.getRarityInfo('Rare').rateText, '29% encounter rate');
});

test('perfect IV migration updates existing stats once and preserves fainted HP', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER,
        base_def INTEGER, base_spd INTEGER, slug TEXT, name TEXT);
      INSERT INTO pokemon_forms VALUES (1, 80, 90, 100, 110, 'test', 'Test');
      CREATE TABLE catches (id INTEGER PRIMARY KEY, pokemon_id INTEGER, level INTEGER, hp INTEGER,
        max_hp INTEGER, atk INTEGER, def INTEGER, spd INTEGER, hp_iv INTEGER, atk_iv INTEGER,
        def_iv INTEGER, spd_iv INTEGER, ev_hp INTEGER, ev_atk INTEGER, ev_def INTEGER, ev_spe INTEGER,
        is_shiny INTEGER, is_golden INTEGER, rarity TEXT);
      INSERT INTO catches VALUES
        (1, 1, 100, 100, 201, 216, 235, 255, 31, 31, 30, 30, 0, 0, 0, 0, 0, 0, 'Common'),
        (2, 1, 100, 0, 211, 226, 246, 266, 31, 31, 31, 31, 0, 0, 0, 0, 0, 1, 'Gem'),
        (3, 1, 100, 100, 201, 215, 235, 255, 30, 30, 30, 30, 0, 0, 0, 0, 0, 0, 'Common'),
        (4, 1, 100, 0, 211, 226, 246, 266, 31, 31, 31, 31, 0, 0, 0, 0, 1, 0, 'Common');
    `);
    const ctx = vm.createContext({ db, SHINY_STAT_MULTIPLIER: 1.05 });
    vm.runInContext(extract(dbSource, 'function calculateStat(', '\nconst DUPLICATE_CATCH_STATE_FIELDS'), ctx);
    vm.runInContext(extract(dbSource, 'function applyShinyStatBonus()', '\nreconcileDuplicateCatchStates();'), ctx);
    const get = (id) => db.prepare('SELECT * FROM catches WHERE id = ?').get(id);
    const first = get(1);
    assert.equal(first.max_hp, ctx.calculateStat(80, 31, 100, true));
    assert.equal(first.hp, Math.round(100 / 201 * first.max_hp));
    assert.equal(first.atk, ctx.calculateStat(90, 31, 100));
    assert.equal(first.def, 235);
    assert.equal(first.spd, 255);
    assert.equal(get(2).hp, 0);
    assert.equal(get(2).atk, ctx.calculateStat(90, 31, 100, false, false, 0, true, 'Gem'));
    assert.equal(get(4).hp, 0);
    assert.equal(get(4).atk, ctx.calculateStat(90, 31, 100, false, true));
    assert.equal(get(3).atk, 215);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM migration_flags').get().count, 1);
    db.prepare('UPDATE catches SET atk = 777 WHERE id = 1').run();
    ctx.migratePerfectIvStats();
    assert.equal(get(1).atk, 777);
  } finally { db.close(); }
});

test('perfect IV migration rolls back stat updates and its flag on failure', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE migration_flags (name TEXT PRIMARY KEY);
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER, slug TEXT, name TEXT);
      INSERT INTO pokemon_forms VALUES (1, 50, 50, 50, 50, 'test', 'Test');
      CREATE TABLE catches (id INTEGER PRIMARY KEY, pokemon_id INTEGER, level INTEGER, hp INTEGER, max_hp INTEGER,
        atk INTEGER, def INTEGER, spd INTEGER, hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spd_iv INTEGER,
        ev_hp INTEGER, ev_atk INTEGER, ev_def INTEGER, ev_spe INTEGER, is_shiny INTEGER, is_golden INTEGER, rarity TEXT);
      INSERT INTO catches VALUES (1, 1, 50, 100, 100, 100, 100, 100, 31, 31, 31, 31, 0, 0, 0, 0, 0, 0, 'Common');
      CREATE TRIGGER reject_flag BEFORE INSERT ON migration_flags BEGIN SELECT RAISE(ABORT, 'test failure'); END;
    `);
    const ctx = vm.createContext({ db, SHINY_STAT_MULTIPLIER: 1.05 });
    vm.runInContext(extract(dbSource, 'function calculateStat(', '\nconst DUPLICATE_CATCH_STATE_FIELDS'), ctx);
    vm.runInContext(extract(dbSource, 'function migratePerfectIvStats()', '\nmigratePerfectIvStats();'), ctx);
    assert.throws(() => ctx.migratePerfectIvStats(), /test failure/);
    assert.equal(db.prepare('SELECT atk FROM catches').get().atk, 100);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM migration_flags').get().count, 0);
  } finally { db.close(); }
});

test('special battle EV contributions also receive the perfect IV bonus', () => {
  const attacker = { ...mon('attacker', ['normal']), level: 100, atk: 110, ev_spa: 200, spa_iv: 31 };
  const defender = { ...mon('defender', ['normal']), level: 100, def: 110, ev_spdef: 200, spdef_iv: 31 };
  const field = battle.createField();
  let result = battle.damageStats(attacker, defender, { category: 'special' }, field);
  assert.equal(result.atk, 165);
  assert.equal(result.def, 165);
  result = battle.damageStats(attacker, defender, { category: 'physical' }, field);
  assert.equal(result.atk, 110);
  assert.equal(result.def, 110);
  attacker.spa_iv = 30;
  defender.spdef_iv = 30;
  result = battle.damageStats(attacker, defender, { category: 'special' }, field);
  assert.equal(result.atk, 160);
  assert.equal(result.def, 160);
});

test('lottery ticket purchases enforce a per-user per-draw cap atomically', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, coins INTEGER);
      CREATE TABLE lottery_state (id INTEGER PRIMARY KEY, jackpot INTEGER);
      CREATE TABLE lottery_tickets (user_id TEXT PRIMARY KEY, ticket_count INTEGER);
      CREATE TABLE lottery_user_stats (user_id TEXT PRIMARY KEY, lotteries_joined INTEGER DEFAULT 0, lifetime_tickets INTEGER DEFAULT 0);
      INSERT INTO users VALUES ('u', 200000000), ('v', 200000000);
      INSERT INTO lottery_state VALUES (1, 5000000);
    `);
    const ctx = vm.createContext({
      db, LOTTERY_TICKET_PRICE: 10000, LOTTERY_MAX_TICKETS_PER_USER: 10000,
      assertUserId: () => {},
      getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
      incrementUser: (id, updates) => db.prepare('UPDATE users SET coins = coins + ? WHERE id = ?').run(updates.coins, id),
      getLotteryState: () => db.prepare('SELECT * FROM lottery_state WHERE id = 1').get(),
      getUserLotteryStats: (id) => db.prepare('INSERT OR IGNORE INTO lottery_user_stats (user_id) VALUES (?)').run(id),
    });
    vm.runInContext(extract(dbSource, 'function buyLotteryTickets(', '\n// Picks up to 3 distinct winners'), ctx);
    assert.equal(ctx.buyLotteryTickets('u', 9999).ticketCount, 9999);
    assert.equal(ctx.getLotteryState().jackpot, 5000000 + 9999 * 10000 * 0.85);
    const before = {
      user: ctx.getUser('u'), state: ctx.getLotteryState(),
      stats: db.prepare('SELECT * FROM lottery_user_stats WHERE user_id = ?').get('u'),
    };
    const denied = ctx.buyLotteryTickets('u', 2);
    assert.equal(denied.error, 'ticket_limit');
    assert.equal(denied.remaining, 1);
    assert.deepEqual(ctx.getUser('u'), before.user);
    assert.deepEqual(ctx.getLotteryState(), before.state);
    assert.deepEqual(db.prepare('SELECT * FROM lottery_user_stats WHERE user_id = ?').get('u'), before.stats);
    assert.equal(ctx.buyLotteryTickets('u', 1).ticketCount, 10000);
    assert.equal(ctx.buyLotteryTickets('u', 1).remaining, 0);
    assert.equal(ctx.buyLotteryTickets('v', 10001).error, 'ticket_limit');
    assert.equal(ctx.buyLotteryTickets('v', 10000).ticketCount, 10000);
    db.prepare("UPDATE lottery_tickets SET ticket_count = 10001 WHERE user_id = 'u'").run();
    assert.equal(ctx.buyLotteryTickets('u', 1).remaining, 0);
    db.prepare("DELETE FROM lottery_tickets WHERE user_id = 'u'").run();
    assert.equal(ctx.buyLotteryTickets('u', 1).ticketCount, 1);
  } finally {
    db.close();
  }
});

test('lottery reports the remaining ticket allowance', async () => {
  let reply;
  const ctx = vm.createContext({
    command: 'lottery', args: ['buy', '2'], userId: 'u', PREFIX: '.',
    getLotteryState: () => ({ ends_at: Date.now() + 3600000 }),
    getUserLotteryStats: () => ({}), parseAmount: Number,
    buyLotteryTickets: () => ({ error: 'ticket_limit', maxTickets: 10000, remaining: 1 }),
    message: { reply: async (value) => { reply = value; } },
  });
  vm.runInContext(`async function run() { ${extract(indexSource,
    "    if (command === 'lottery' || command === 'lot') {", "\n    if (command === 'promo') {")} }`, ctx);
  await ctx.run();
  assert.match(reply, /10,000 tickets/);
  assert.match(reply, /buy \*\*1\*\* more/);
});

test('lottery draw selects all winners from ticket-weighted entries', () => {
  const smallTicketHolderId = '1497863323318882354';
  const adminIds = new Set(['426946381098254336', '1514082847609061541']);
  const endsAt = Date.parse('2026-11-16T01:00:00Z');
  const setup = (deadline, entries, random = 0) => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE lottery_state (id INTEGER PRIMARY KEY, jackpot INTEGER, ends_at INTEGER);
      CREATE TABLE lottery_tickets (user_id TEXT PRIMARY KEY, ticket_count INTEGER);
      CREATE TABLE lottery_golden_prize_history (species_id INTEGER PRIMARY KEY);
      CREATE TABLE lottery_user_stats (user_id TEXT PRIMARY KEY, wins_first INTEGER DEFAULT 0,
        wins_second INTEGER DEFAULT 0, wins_third INTEGER DEFAULT 0, lifetime_winnings INTEGER DEFAULT 0,
        lifetime_tickets INTEGER DEFAULT 0);
      CREATE TABLE users (id TEXT PRIMARY KEY, lotteries_won INTEGER DEFAULT 0);
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, is_default INTEGER, name TEXT,
        base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER);
      INSERT INTO pokemon_forms VALUES (133, 133, 1, 'Eevee', 1, 1, 1, 1);
    `);
    db.prepare('INSERT INTO lottery_state VALUES (1, 1000, ?)').run(deadline);
    for (const [id, count] of entries) {
      db.prepare('INSERT INTO lottery_tickets VALUES (?, ?)').run(id, count);
      db.prepare('INSERT INTO users (id) VALUES (?)').run(id);
      db.prepare('INSERT INTO lottery_user_stats (user_id, lifetime_tickets) VALUES (?, ?)').run(id, count);
    }
    const saved = [];
    const warnings = [];
    const math = Object.create(Math);
    math.random = () => random;
    const context = vm.createContext({
      db, Math: math, Date, console: { warn: (text) => warnings.push(text) },
      isPokemonVariantRemoved: () => false,
      LOTTERY_SCHEDULE: { 0: { name: 'Golden Eevee', speciesId: 133 } },
      LOTTERY_TICKET_PRICE: 10000, LOTTERY_BASE_JACKPOT: 5000000,
      getLotteryState: () => db.prepare('SELECT * FROM lottery_state').get(),
      getNextLotteryDrawTime: (now) => now + 86400000,
      getUser: () => {}, getUserLotteryStats: () => {},
      awardCoinsWithBoost: (_id, amount) => ({ finalAmount: amount }),
      saveGoldenCatch: (id) => saved.push(id),
    });
    vm.runInContext(extract(dbSource, 'function drawLottery(', '\nfunction setAutoSpawnChannel('), context);
    return { db, context, saved, warnings };
  };
  const entries = [
    [smallTicketHolderId, 1],
    ['other', 100],
    ['third', 2],
    ['426946381098254336', 200],
    ['1514082847609061541', 300],
  ];
  let state = setup(endsAt, entries);
  try {
    assert.equal(state.context.drawLottery(endsAt - 1).error, 'not_due');
    const result = state.context.drawLottery(Date.parse('2026-11-17T06:00:00Z'));
    assert.deepEqual(Array.from(result.winners, (winner) => winner.userId), [smallTicketHolderId, 'other', 'third']);
    assert.equal(result.totalTickets, 603);
    assert.equal(result.lifetimeTaxed, 603 * 10000 * 0.15);
    assert.equal(result.goldenPrize.name, 'Golden Eevee');
    assert.equal(result.scheduledAt, endsAt);
    assert.deepEqual(state.saved, [smallTicketHolderId]);
    assert.equal(state.db.prepare('SELECT species_id FROM lottery_golden_prize_history').get().species_id, 133);
    assert.equal(state.db.prepare('SELECT wins_first FROM lottery_user_stats WHERE user_id = ?').get(smallTicketHolderId).wins_first, 1);
    assert.equal(state.db.prepare('SELECT COUNT(*) AS n FROM lottery_tickets').get().n, 0);
    assert.equal(state.warnings.length, 0);
  } finally { state.db.close(); }
  state = setup(endsAt, [...adminIds].map((id) => [id, 1]));
  try {
    const result = state.context.drawLottery(endsAt);
    assert.deepEqual(Array.from(result.winners, (winner) => winner.userId), [...adminIds]);
    assert.equal(result.totalTickets, 2);
  } finally { state.db.close(); }
});

test('lottery schedule uses the requested weekly draw days and golden prizes', () => {
  const ctx = vm.createContext({ Date });
  vm.runInContext(
    `${extract(dbSource, 'const LOTTERY_SCHEDULE = {', '\nfunction getLotteryState()')}\n` +
      'globalThis.schedule = LOTTERY_SCHEDULE;\n' +
      'globalThis.nextDrawTime = getNextLotteryDrawTime;',
    ctx
  );
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.schedule)), {
    0: { name: 'Golden Gimmighoul', speciesId: 999 },
    2: { name: 'Golden Ditto', speciesId: 132 },
    4: { name: 'Golden Skitty', speciesId: 300 },
    5: null,
  });
  for (const [start, expectedDay] of [
    ['2026-12-07T02:00:00Z', 2],
    ['2026-12-09T02:00:00Z', 4],
    ['2026-12-11T02:00:00Z', 5],
    ['2026-12-12T02:00:00Z', 0],
  ]) {
    const drawTime = ctx.nextDrawTime(Date.parse(start));
    assert.equal(new Date(drawTime - 5 * 60 * 60 * 1000).getUTCDay(), expectedDay);
  }
});

test('lottery moves a persisted draw off weekdays removed from the schedule', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE lottery_state (id INTEGER PRIMARY KEY, jackpot INTEGER, ends_at INTEGER);
    INSERT INTO lottery_state VALUES (1, 5000000, ${Date.parse('2026-12-08T01:00:00Z')});
  `);
  const FixedDate = class extends Date {
    static now() { return Date.parse('2026-12-07T18:00:00Z'); }
  };
  const ctx = vm.createContext({ db, Date: FixedDate, LOTTERY_BASE_JACKPOT: 5000000 });
  try {
    vm.runInContext(
      `${extract(dbSource, 'const LOTTERY_SCHEDULE = {', '\nfunction getUserLotteryStats(')}\n` +
        'globalThis.state = getLotteryState();',
      ctx
    );
    assert.equal(ctx.state.ends_at, Date.parse('2026-12-09T01:00:00Z'));
  } finally {
    db.close();
  }
});

test('reply mentions do not become command targets unless explicitly mentioned', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract(indexSource, 'function ignoreImplicitReplyMention(', '\nconst originalResolveBody'), ctx);
  const replied = { id: '1258056251967930409' };
  const other = { id: '1258056251967930410' };
  const users = new Collection([[replied.id, replied], [other.id, other]]);
  const client = { users: { cache: users, _add: (user) => user } };
  const check = (content, mentioned, repliedUser) => {
    const message = { content, client, guild: null };
    message.mentions = new MessageMentions(message, new Collection(mentioned.map((user) => [user.id, user])),
      [], false, [], repliedUser);
    ctx.ignoreImplicitReplyMention(message);
    return [...message.mentions.users.keys()];
  };
  assert.deepEqual(check('.profile', [replied], replied), []);
  assert.deepEqual(check('.profile', [replied], null), []);
  assert.deepEqual(check(`.profile <@${other.id}>`, [replied, other], replied), [other.id]);
  assert.deepEqual(check(`.profile <@!${replied.id}>`, [replied], replied), [replied.id]);
  assert.deepEqual(check(`.profile <@${other.id}>`, [other], null), [other.id]);
});

test('admin buddy info dispatches to the requested user profile', async () => {
  const targetId = '1258056251967930409';
  const pokemon = {
    id: 12, pokemon_id: 150, species_id: 150, name: 'Mega Mewtwo Y', slug: 'mewtwo-mega-y',
    ever_buddy: 1, level: 100, experience: 75000000, types: '[]',
    atk_iv: 1, def_iv: 1, hp_iv: 1, spa_iv: 1, spdef_iv: 1, spd_iv: 1,
  };
  const replies = [];
  const lookups = [];
  const ctx = vm.createContext({
    command: 'admin', args: ['bud', 'info', targetId, 'mega-mewtwo-y'],
    userId: 'admin', buddyProfileOwnerId: 'admin', buddyProfileAdminView: false,
    isBotAdmin: () => true, PREFIX: '.', console, EmbedBuilder, ActionRowBuilder,
    ButtonBuilder, ButtonStyle, ComponentType, EMOJIS: {}, EV_STATS: [], EV_TOTAL_LIMIT: 510,
    db: { prepare: () => ({ get: (id) => id === targetId }) },
    findUserPokemonMatches: (owner, query, options) => { lookups.push([owner, query, options.everBuddy]); return [pokemon]; },
    getUserBuddy: (owner, id) => owner === targetId && id === pokemon.id ? pokemon : null,
    fetchPokemonAbilities: async () => [], experienceForNextLevel: () => 0,
    getPatreonPerks: () => ({}), getEvolutionRoute: () => [], getPokemonShowdownSprite: () => null,
    getRarityEmojis: () => '', getTypeEmoji: () => '',
    message: { author: { id: 'admin', username: 'Admin' }, mentions: { users: new Collection() },
      reply: async (payload) => {
        replies.push(payload);
        return { createMessageComponentCollector: () => ({ on: () => {} }), edit: async () => {} };
      } },
  });
  const admin = extract(indexSource, '    adminCommands: if (command', "\n    if (command === 'worldboss'");
  const buddy = extract(indexSource, "    if (command === 'buddy' || command === 'bud') {",
    "\n    if (command === 'faction'");
  vm.runInContext(`async function run() { ${admin}\n${buddy}\n}`, ctx);
  await ctx.run();
  assert.deepEqual(lookups, [[targetId, 'mega-mewtwo-y', true]]);
  assert.match(replies[0].embeds[0].toJSON().title, /1258056251967930409.*Mega Mewtwo Y/);
  assert.deepEqual(replies[0].components[0].toJSON().components.map((button) => button.custom_id),
    ['buddy-info:view-moves']);

  ctx.command = 'admin';
  ctx.args = ['buddy', 'info', `<@${targetId}>`, 'mega-mewtwo-y'];
  await ctx.run();
  assert.deepEqual(lookups.at(-1), [targetId, 'mega-mewtwo-y', true]);
  assert.equal(replies.length, 2);

  ctx.command = 'admin';
  ctx.args = ['buddy', 'info', `<@${targetId}>`, 'mega-mewtwo-y'];
  ctx.isBotAdmin = () => false;
  await ctx.run();
  assert.match(replies.at(-1), /do not have permission/);
  assert.equal(lookups.length, 2);
});

test('stats reports users without an existing profile without creating one', async () => {
  const replies = [];
  let summaryCalls = 0;
  const targetId = '123456789012345';
  const context = vm.createContext({
    PREFIX: '.',
    resolveCommandUser: async () => ({ user: { id: targetId } }),
    db: {
      prepare: (query) => {
        assert.equal(query, 'SELECT 1 FROM users WHERE id = ?');
        return { get: (id) => {
          assert.equal(id, targetId);
          return undefined;
        } };
      },
    },
    getUserStatsSummary: () => { summaryCalls++; },
  });
  const statsCommand = extract(indexSource, 'async function handleStatsCommand(', '\nclient.on(\'interactionCreate\'');
  vm.runInContext(statsCommand, context);
  const result = await context.handleStatsCommand(
    { reply: async (text) => { replies.push(text); return text; } },
    [`<@${targetId}>`]
  );
  assert.equal(result, `<@${targetId}> does not have a profile.`);
  assert.deepEqual(replies, [`<@${targetId}> does not have a profile.`]);
  assert.equal(summaryCalls, 0);
});

test('ordinary admin catches use normal rates while shared admin spawns stay guaranteed', async () => {
  const spawnOptions = [];
  const encounterOptions = [];
  const ctx = vm.createContext({
    command: 'p', args: [], userId: 'regular-admin',
    message: { author: { id: 'regular-admin', username: 'Admin' }, guildId: 'guild', channelId: 'channel',
      reply: async (text) => text },
    isBotAdmin: () => true, isConfiguredBotAdmin: () => true,
    catchCooldowns: new Set(), fishCooldowns: new Set(),
    isCooldownExemptUser: () => false, isEncounterCooldownExemptUser: () => false,
    isPokemonVariantRemoved: () => false,
    consumeCooldownMachineForEarlyUse: () => false, getCooldownReadyTimestamp: () => 'later',
    scheduleCooldownNotification: () => ({}), POKEMON_COOLDOWN_MS: 8000, PREFIX: '.',
    getUser: () => ({ grazz_buff_encounters: 0 }), getRoleEncounterBoost: async () => 0,
    getMessageChannelCatchRateBoost: () => 0, getMessageIncenseScope: (message) => message.guildId,
    rollSpawn: (_pool, _user, _rod, options) => {
      spawnOptions.push(options);
      return { name: 'Test' };
    },
    getFishingRod: () => ({ name: 'Rod', baseSpawnChance: 0, pullWaitMs: 20000 }),
    getPatreonPerks: () => ({ fishingBoost: 0, goldenBoost: 0 }),
    resolveLeadOverworldAbility: async () => null, getFishingAbilityMultiplier: () => 1,
    FISH_EXCLUSIVE_GOLDEN_DENOMINATOR: 1000, isPlayerBonusActive: () => false,
    resolvePokemonForm: () => ({ id: 1, name: 'Test', rarity: 'Common', types: '[]' }),
    WILD_HELD_ITEM_GROUPS: [{ name: 'Item', emoji: ':item:' }],
    RESEARCH_HOLDABLE_ITEM_NAMES: [], RESEARCH_ITEM_EMOJIS: {}, RESEARCH_VALUABLES: [], RESEARCH_RELICS: [],
    activeRegularEncounters: { p: new Set(), f: new Set() },
    reserveRegularEncounter: () => () => {},
    askForBall: async (_message, _userId, _target, _mode, options) => {
      encounterOptions.push(options);
      return options;
    },
  });
  vm.runInContext(extract(indexSource, 'function startPokemonCooldown(', '\nasync function fetchPokemonAbilities('), ctx);
  vm.runInContext(extract(indexSource, 'async function startRegularPokemonEncounter(', '\nasync function askForBall('), ctx);
  vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'pokemon' || command === 'p') {", "\n    if (command === 'clan') {")} }`, ctx);
  assert.notEqual((await ctx.run()).guaranteedCatch, true);
  assert.equal(encounterOptions.at(-1).timeoutMs, 7000);
  assert.equal('useSpawnPity' in spawnOptions.at(-1), false);
  ctx.command = 'fish';
  assert.notEqual((await ctx.run()).guaranteedCatch, true);
  assert.equal(encounterOptions.at(-1).timeoutMs, 10000);
  assert.equal('useSpawnPity' in spawnOptions.at(-1), false);
  assert.match(await ctx.run(), /fish again later/);
  ctx.command = 'p';
  ctx.args = ['admin', 'Test'];
  assert.match(await ctx.run(), /catch again later/);
  ctx.catchCooldowns.clear();
  const shared = await ctx.run();
  assert.equal(shared.guaranteedCatch, true);
  assert.equal(shared.allowAnyUserCatch, true);
  assert.equal(encounterOptions.at(-1).timeoutMs, 7000);
  ctx.args = ['admin', 'helditem', 'Test'];
  assert.match(await ctx.run(), /catch again later/);
  ctx.catchCooldowns.clear();
  assert.equal((await ctx.run()).guaranteedCatch, true);
  assert.equal(encounterOptions.at(-1).timeoutMs, 7000);

  const prefix = extract(indexSource, 'async function askForBall(', '\n  const overworldAbility =');
  vm.runInContext(`${prefix}\n  return guaranteedCatch;\n}`, ctx);
  assert.equal(await ctx.askForBall(null, ctx.userId, {}, 'catch'), false);
  assert.equal(await ctx.askForBall(null, ctx.userId, {}, 'catch', { guaranteedCatch: true, allowAnyUserCatch: true }), true);
});

test('one land and one fishing encounter can coexist without bypassing cooldowns', async () => {
  const replies = [];
  const endEncounters = {};
  let rollFails = false;
  const ctx = vm.createContext({
    command: 'p', args: [], userId: 'player',
    message: { author: { id: 'player', username: 'Player' }, guildId: 'guild', channelId: 'channel',
      reply: async (text) => { replies.push(text); return text; } },
    isConfiguredBotAdmin: () => false,
    catchCooldowns: new Set(), fishCooldowns: new Set(),
    isCooldownExemptUser: () => false,
    isEncounterCooldownExemptUser: () => false,
    consumeCooldownMachineForEarlyUse: () => false, getCooldownReadyTimestamp: () => 'later',
    scheduleCooldownNotification: () => ({}), POKEMON_COOLDOWN_MS: 8000, PREFIX: '.',
    getUser: () => ({ grazz_buff_encounters: 0 }), getRoleEncounterBoost: async () => {
      if (rollFails) throw new Error('spawn failed');
      return 0;
    },
    getMessageChannelCatchRateBoost: () => 0, getMessageIncenseScope: (message) => message.guildId,
    rollSpawn: () => ({ name: 'Test' }),
    getFishingRod: () => ({ name: 'Rod', cooldownMs: 20000, baseSpawnChance: 1, pullWaitMs: 20000 }),
    getPatreonPerks: () => ({ fishingBoost: 0, goldenBoost: 0 }),
    resolveLeadOverworldAbility: async () => null, getFishingAbilityMultiplier: () => 1,
    FISH_EXCLUSIVE_GOLDEN_DENOMINATOR: 1000, isPlayerBonusActive: () => false,
    askForBall: async (_message, _userId, _target, mode, options) => { endEncounters[mode] = options.onEnd; },
  });
  vm.runInContext(extract(indexSource, 'const activeRegularEncounters = {', '\nconst activeLeagueBattles'), ctx);
  vm.runInContext(extract(indexSource, 'function startPokemonCooldown(', '\nasync function fetchPokemonAbilities('), ctx);
  vm.runInContext(extract(indexSource, 'async function startRegularPokemonEncounter(', '\nasync function askForBall('), ctx);
  vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'pokemon' || command === 'p') {", "\n    if (command === 'clan') {")} }`, ctx);
  await ctx.run();
  ctx.command = 'fish';
  await ctx.run();
  assert.equal(ctx.fishCooldowns.has(ctx.userId), true);
  assert.equal(typeof endEncounters.catch, 'function');
  assert.equal(typeof endEncounters.fish, 'function');
  await ctx.run();
  assert.match(replies.at(-1), /Finish your current fishing encounter/);
  ctx.command = 'p';
  await ctx.run();
  assert.match(replies.at(-1), /Finish your current Pokémon encounter/);
  endEncounters.catch();
  endEncounters.catch();
  ctx.command = 'fish';
  await ctx.run();
  assert.match(replies.at(-1), /Finish your current fishing encounter/);
  endEncounters.fish();
  ctx.command = 'p';
  await ctx.run();
  assert.match(replies.at(-1), /catch again later/);
  ctx.catchCooldowns.clear();
  rollFails = true;
  await assert.rejects(ctx.run(), /spawn failed/);
  ctx.catchCooldowns.clear();
  rollFails = false;
  await ctx.run();
  endEncounters.catch();
  ctx.command = 'fish';
  await ctx.run();
  assert.match(replies.at(-1), /fish again later/);
  ctx.catchCooldowns.clear();
  ctx.fishCooldowns.clear();
  const exemptIds = new Set(['1573782664773767301']);
  ctx.isEncounterCooldownExemptUser = (id) => exemptIds.has(id);
  for (const id of exemptIds) {
    ctx.userId = id;
    ctx.message.author.id = id;
    await ctx.run();
    assert.equal(ctx.catchCooldowns.has(id), false);
    endEncounters.catch();
    ctx.command = 'fish';
    await ctx.run();
    assert.equal(ctx.fishCooldowns.has(id), false);
    endEncounters.fish();
    ctx.command = 'p';
  }
  const cooldownReenabledId = '537500331953881088';
  ctx.userId = cooldownReenabledId;
  ctx.message.author.id = cooldownReenabledId;
  await ctx.run();
  assert.equal(ctx.catchCooldowns.has(cooldownReenabledId), true);
  endEncounters.catch();
  ctx.command = 'fish';
  await ctx.run();
  assert.equal(ctx.fishCooldowns.has(cooldownReenabledId), true);
  endEncounters.fish();
  ctx.catchCooldowns.clear();
  ctx.fishCooldowns.clear();
  ctx.command = 'fish';
  ctx.fishCooldowns.clear();
  ctx.isConfiguredBotAdmin = () => false;
  ctx.getFishingRod = () => ({ name: 'Rod', cooldownMs: 20000, baseSpawnChance: 0, pullWaitMs: 20000 });
  await ctx.run();
  assert.match(replies.at(-1), /nothing bit/);
  ctx.command = 'p';
  await ctx.run();
  assert.doesNotMatch(replies.at(-1), /Finish your current/);
});

test('slash encounters use the shared locks, cooldowns and interaction response', async () => {
  const encounters = [];
  const sent = [];
  const ctx = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, patreonTierSyncedAt: new Map(),
    getPatreonTier: async () => {}, setTimeout: () => undefined, maybeSendChallengerInvite: () => {},
    isCommandThrottled: () => false,
    catchCooldowns: new Set(), fishCooldowns: new Set(),
    isEncounterCooldownExemptUser: () => false, isConfiguredBotAdmin: () => false,
    consumeCooldownMachineForEarlyUse: () => false, getCooldownReadyTimestamp: () => 'later',
    scheduleCooldownNotification: () => ({}), POKEMON_COOLDOWN_MS: 8000,
    getUser: () => ({ grazz_buff_encounters: 0 }), getRoleEncounterBoost: async () => 0,
    getMessageChannelCatchRateBoost: () => 0, getMessageIncenseScope: (message) => message.guildId,
    rollSpawn: (pool) => ({ name: pool }),
    getFishingRod: () => ({ name: 'Rod', cooldownMs: 20000, baseSpawnChance: 1 }),
    getPatreonPerks: () => ({ fishingBoost: 0, goldenBoost: 0 }),
    resolveLeadOverworldAbility: async () => null, getFishingAbilityMultiplier: () => 1,
    FISH_EXCLUSIVE_GOLDEN_DENOMINATOR: 1000, isPlayerBonusActive: () => false,
    MessageFlags, console,
    askForBall: async (message, userId, target, mode, options) => {
      encounters.push({ message, userId, target, mode, options });
      return options.sendSpawn({ content: target.name });
    },
  });
  vm.runInContext(extract(indexSource, 'const activeRegularEncounters = {', '\nconst activeLeagueBattles'), ctx);
  vm.runInContext(extract(indexSource, 'function startPokemonCooldown(', '\nasync function fetchPokemonAbilities('), ctx);
  vm.runInContext(extract(indexSource, 'async function startRegularPokemonEncounter(', '\nasync function askForBall('), ctx);
  vm.runInContext(extract(indexSource, 'async function handleSlashEncounter(', '\nasync function handleInteractionCreate('), ctx);
  const channel = { send: () => {}, createMessageCollector: () => {} };
  const makeInteraction = (commandName) => ({
    commandName, user: { id: 'player', username: 'Player' }, channel,
    guildId: 'guild', channelId: 'channel',
    deferReply: async () => { sent.push(`defer ${commandName}`); },
    editReply: async (payload) => { sent.push(payload); return payload; },
  });
  await ctx.handleSlashEncounter(makeInteraction('pokemon'));
  await ctx.handleSlashEncounter(makeInteraction('fish'));
  assert.deepEqual(sent.slice(0, 4), ['defer pokemon', { content: 'land' }, 'defer fish', { content: 'water' }]);
  assert.equal(encounters[0].mode, 'catch');
  assert.equal(encounters[1].mode, 'fish');
  assert.equal(encounters[0].options.editSpawn, encounters[0].options.sendSpawn);
  assert.equal(encounters[1].options.editSpawn, encounters[1].options.sendSpawn);
  await ctx.handleSlashEncounter(makeInteraction('pokemon'));
  assert.match(sent.at(-1), /Finish your current Pokémon encounter/);
  encounters[0].options.onEnd();
  await ctx.handleSlashEncounter(makeInteraction('pokemon'));
  assert.match(sent.at(-1), /catch again later/);
  assert.equal(ctx.fishCooldowns.has('player'), true);
  ctx.isCommandThrottled = () => true;
  const throttled = makeInteraction('fish');
  throttled.reply = async (payload) => sent.push(payload);
  await ctx.handleSlashEncounter(throttled);
  assert.match(sent.at(-1).content, /Please wait/);
  assert.equal(sent.at(-1).flags, MessageFlags.Ephemeral);
  ctx.isCommandThrottled = () => false;
  ctx.getPatreonTier = async () => { throw new Error('sync failed'); };
  ctx.console = { error: () => {} };
  encounters[1].options.onEnd();
  ctx.fishCooldowns.clear();
  await ctx.handleSlashEncounter(makeInteraction('fish'));
  assert.deepEqual(sent.at(-1), { content: 'water' });
});

test('slash registration adds the selected commands without replacing other commands', async () => {
  const commands = [];
  const removed = [];
  const ids = new Map();
  const ctx = vm.createContext({ console, ApplicationCommand, ApplicationCommandOptionType, ApplicationCommandType, InteractionContextType, slashEncounterCommandIds: ids });
  vm.runInContext(extract(indexSource, 'const ADDITIONAL_SLASH_COMMANDS =', '\nasync function handleSlashCommand('), ctx);
  vm.runInContext(extract(indexSource, 'function normalizeSlashCommandOptions(', "\nclient.once('clientReady'"), ctx);
  await ctx.registerEncounterSlashCommands({
    commands: {
      create: async (command) => { commands.push(command); return { id: `${command.name}-id` }; },
      fetch: async () => new Map([
        ['p', { id: 'old-p', name: 'p', type: ApplicationCommandType.ChatInput }],
        ['f', { id: 'old-f', name: 'f', type: ApplicationCommandType.ChatInput }],
        ['admin', { id: 'old-admin', name: 'admin', type: ApplicationCommandType.ChatInput }],
        ['admingive', { id: 'old-admingive', name: 'admingive', type: ApplicationCommandType.ChatInput }],
        ['adminboss', { id: 'old-adminboss', name: 'adminboss', type: ApplicationCommandType.ChatInput }],
        ['owner', { id: 'old-owner', name: 'owner', type: ApplicationCommandType.ChatInput }],
        ['other', { id: 'other', name: 'other', type: ApplicationCommandType.ChatInput }],
        ['user-command', { id: 'user-command', name: 'p', type: ApplicationCommandType.User }],
        ['admin-user-command', { id: 'admin-user-command', name: 'admin', type: ApplicationCommandType.User }],
      ]),
      delete: async (id) => removed.push(id),
    },
  });
  assert.deepEqual(commands.map((command) => command.name), [
    'pokemon', 'fish', 'balance', 'bag', 'daily', 'profile', 'stats',
    'dex', 'pc', 'team', 'shop', 'battle', 'quest', 'explore',
    'buddy', 'moves', 'ability', 'evolve', 'mega', 'release', 'gym', 'league',
    'elitefour', 'champion', 'worldboss', 'megachamber', 'trade', 'market',
    'auction', 'gift', 'give', 'swap', 'clan', 'faction', 'leaderboard',
    'collection', 'vote', 'monthly', 'hunt', 'egg', 'boxes', 'open', 'use',
    'help', 'checklist', 'cooldown', 'toggle', 'events', 'research', 'catchbot',
    'balldex', 'excl', 'item', 'perks', 'unlock', 'time', 'dailycatchers',
    'counters', 'streak', 'bonus', 'challenges', 'hold', 'unhold', 'evoitems',
    'charges', 'lootbox', 'incense', 'pokeradar', 'doublexp', 'repel', 'honey',
    'grazz', 'promo', 'lottery', 'token', 'autospawn', 'rarespawn', 'giveaway',
    'pokedex', 'superrepel', 'maxrepel', 'patreon', 'channel',
  ]);
  assert.ok(commands.length <= 100);
  assert.equal(commands[0].options[0].type, ApplicationCommandOptionType.String);
  assert.equal(commands[1].options[0].type, ApplicationCommandOptionType.String);
  for (const command of commands.slice(2)) {
    assert.equal(command.options[0].name, 'arguments');
    assert.equal(command.options[0].type, ApplicationCommandOptionType.String);
  }
  assert.equal(commands.find((command) => command.name === 'battle').options[1].type, ApplicationCommandOptionType.User);
  for (const name of ['trade', 'gift', 'give', 'clan', 'collection', 'balldex', 'perks', 'pokedex', 'leaderboard']) {
    assert.equal(commands.find((command) => command.name === name).options[1].type, ApplicationCommandOptionType.User);
  }
  for (const name of ['lottery', 'autospawn', 'rarespawn', 'giveaway']) {
    assert.equal(commands.find((command) => command.name === name).options[1].type, ApplicationCommandOptionType.Channel);
  }
  assert.equal(commands.find((command) => command.name === 'giveaway').options[2].type, ApplicationCommandOptionType.Role);
  assert.equal(commands.find((command) => command.name === 'shop').options.length, 1);
  for (const command of commands) {
    const data = ApplicationCommandManager.transformCommand(command);
    assert.equal(data.default_member_permissions, undefined);
    assert.equal(data.contexts, undefined);
  }
  assert.deepEqual(removed, ['old-p', 'old-f', 'old-admin', 'old-admingive', 'old-adminboss', 'old-owner']);
  assert.equal(ids.get('pokemon'), 'pokemon-id');
  assert.equal(ids.get('fish'), 'fish-id');
});

test('failed slash registration keeps the corresponding old command', async () => {
  const removed = [];
  const errors = [];
  const ctx = vm.createContext({
    ApplicationCommand, ApplicationCommandOptionType, ApplicationCommandType, InteractionContextType, slashEncounterCommandIds: new Map(),
    console: { log: () => {}, error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'const ADDITIONAL_SLASH_COMMANDS =', '\nasync function handleSlashCommand('), ctx);
  vm.runInContext(extract(indexSource, 'function normalizeSlashCommandOptions(', "\nclient.once('clientReady'"), ctx);
  await ctx.registerEncounterSlashCommands({
    commands: {
      create: async (command) => {
        if (command.name === 'pokemon') throw new Error('registration failed');
        return { id: 'fish-id' };
      },
      fetch: async () => new Map([
        ['p', { id: 'old-p', name: 'p', type: ApplicationCommandType.ChatInput }],
        ['f', { id: 'old-f', name: 'f', type: ApplicationCommandType.ChatInput }],
        ['admin', { id: 'old-admin', name: 'admin', type: ApplicationCommandType.ChatInput }],
      ]),
      delete: async (id) => removed.push(id),
    },
  });
  assert.deepEqual(removed, ['old-f', 'old-admin']);
  assert.match(errors[0][0], /Failed to register \/pokemon/);
});

test('slash registration only fetches once and writes new or changed commands', async () => {
  const calls = [];
  const existing = new Map();
  const ids = new Map();
  const errors = [];
  const ctx = vm.createContext({
    ApplicationCommand, ApplicationCommandOptionType, ApplicationCommandType, InteractionContextType,
    slashEncounterCommandIds: ids, console: { log: () => {}, error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'const ADDITIONAL_SLASH_COMMANDS =', '\nasync function handleSlashCommand('), ctx);
  vm.runInContext(extract(indexSource, 'function normalizeSlashCommandOptions(', "\nclient.once('clientReady'"), ctx);
  const store = (command, id = command.name) => {
    const saved = { ...command, id, type: ApplicationCommandType.ChatInput };
    if (command.defaultMemberPermissions !== undefined) saved.defaultMemberPermissions = command.defaultMemberPermissions;
    if (!command.contexts) saved.contexts = [InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel];
    existing.set(id, saved);
    return saved;
  };
  const commands = {
    fetch: async () => { calls.push('fetch'); return existing; },
    create: async (command) => { calls.push(`create:${command.name}`); return store(command); },
    edit: async (id, command) => { calls.push(`edit:${id}`); return store(command, id); },
    delete: async (id) => { calls.push(`delete:${id}`); existing.delete(id); },
  };
  await ctx.registerEncounterSlashCommands({ commands });
  const initialCreates = calls.filter((call) => call.startsWith('create:')).length;
  assert.ok(initialCreates > 50);
  assert.equal(calls[0], 'fetch');
  assert.equal(calls.filter((call) => call === 'fetch').length, 1);
  assert.equal(ids.get('pokemon'), 'pokemon');
  assert.equal(ids.get('fish'), 'fish');
  calls.length = 0;
  existing.get('pokemon').options[0].autocomplete = false;
  await ctx.registerEncounterSlashCommands({ commands });
  assert.deepEqual(calls, ['fetch']);

  existing.get('pokemon').description = 'outdated';
  existing.get('fish').options[0].description = 'outdated';
  existing.get('balance').defaultMemberPermissions = '0';
  existing.get('balance').contexts = [InteractionContextType.Guild];
  existing.set('old-p', { id: 'old-p', name: 'p', type: ApplicationCommandType.ChatInput });
  existing.set('old-admin', { id: 'old-admin', name: 'admin', type: ApplicationCommandType.ChatInput });
  existing.set('other', { id: 'other', name: 'other', type: ApplicationCommandType.ChatInput });
  await ctx.registerEncounterSlashCommands({ commands });
  assert.deepEqual(calls, ['fetch', 'fetch', 'edit:pokemon', 'edit:fish', 'edit:balance', 'delete:old-p', 'delete:old-admin']);
  assert.equal(existing.has('old-admin'), false);
  assert.equal(existing.get('balance').defaultMemberPermissions, null);
  assert.deepEqual(Array.from(existing.get('balance').contexts), [
    InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel,
  ]);
  assert.equal(existing.has('other'), true);
  assert.deepEqual(errors, []);
  calls.length = 0;
  commands.fetch = async () => { throw new Error('Discord unavailable'); };
  await ctx.registerEncounterSlashCommands({ commands });
  assert.deepEqual(calls, []);
  assert.match(errors[0][0], /skipping registration/);
});

test('retired admin slash deletion failures are logged and retried without affecting other commands', async () => {
  const calls = [];
  const errors = [];
  const existing = new Map([
    ['admin', { id: 'admin', name: 'admin', type: ApplicationCommandType.ChatInput }],
    ['owner', { id: 'owner', name: 'owner', type: ApplicationCommandType.ChatInput }],
  ]);
  const ctx = vm.createContext({
    ApplicationCommand, ApplicationCommandOptionType, ApplicationCommandType, InteractionContextType,
    slashEncounterCommandIds: new Map(), console: { log: () => {}, error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'const ADDITIONAL_SLASH_COMMANDS =', '\nasync function handleSlashCommand('), ctx);
  vm.runInContext(extract(indexSource, 'function normalizeSlashCommandOptions(', "\nclient.once('clientReady'"), ctx);
  const commands = {
    fetch: async () => existing,
    create: async (command) => ({ id: command.name }),
    delete: async (id) => {
      calls.push(id);
      if (id === 'admin' && calls.length === 1) throw new Error('Discord unavailable');
      existing.delete(id);
    },
  };
  await ctx.registerEncounterSlashCommands({ commands });
  assert.deepEqual(calls, ['admin', 'owner']);
  assert.match(errors[0][0], /Failed to remove global \/admin/);
  assert.equal(existing.has('owner'), false);
  await ctx.registerEncounterSlashCommands({ commands });
  assert.deepEqual(calls, ['admin', 'owner', 'admin']);
  assert.equal(existing.has('admin'), false);
});

test('slash dispatch only handles supported commands and respects bans', async () => {
  const calls = [];
  let listener;
  const ctx = vm.createContext({
    client: { on: (_event, handler) => { listener = handler; } },
    discordRestMonitor: { interaction: () => {}, buttonThrottled: () => {} },
    isUserBanned: (id) => id === 'banned',
    isUserTemporarilyBanned: () => false,
    handleSlashEncounter: async (interaction) => calls.push(`encounter:${interaction.commandName}`),
    handleSlashCommand: async (interaction) => calls.push(`command:${interaction.commandName}`),
    MessageFlags, console,
  });
  vm.runInContext(extract(indexSource, 'const ADDITIONAL_SLASH_COMMANDS =', '\nasync function handleSlashCommand('), ctx);
  const dispatch = extract(indexSource, 'async function handleInteractionCreate(interaction)', '\n  if (!interaction.isButton())');
  vm.runInContext(`${dispatch}\n}`, ctx);
  vm.runInContext(extract(indexSource, "client.on('interactionCreate'", '\nasync function handleSlashEncounter('), ctx);
  const makeInteraction = (commandName, id) => ({
    commandName, user: { id }, isChatInputCommand: () => true, isButton: () => false,
    isRepliable: () => true, reply: async (payload) => calls.push(payload),
  });
  listener(makeInteraction('pokemon', 'player'));
  listener(makeInteraction('fish', 'player'));
  listener(makeInteraction('quest', 'player'));
  const fishShop = makeInteraction('fish', 'player');
  fishShop.options = { getString: () => 'shop' };
  listener(fishShop);
  const pokemonAdmin = makeInteraction('pokemon', 'player');
  pokemonAdmin.options = { getString: () => 'admin pikachu' };
  listener(pokemonAdmin);
  listener(makeInteraction('other', 'player'));
  listener(makeInteraction('pokemon', 'banned'));
  for (const name of ['admin', 'admingive', 'adminboss', 'owner']) listener(makeInteraction(name, 'player'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.slice(0, 5), [
    'encounter:pokemon', 'encounter:fish', 'command:quest', 'command:fish', 'command:pokemon',
  ]);
  assert.match(calls[5].content, /banned/);
  assert.equal(calls[5].flags, MessageFlags.Ephemeral);
  assert.deepEqual(calls.slice(6), ['command:admin', 'command:admingive', 'command:adminboss', 'command:owner']);
  assert.equal(calls.length, 10);
});

test('slash commands reuse prefix routing, arguments, bans, throttling and interactive messages', async () => {
  const errors = [];
  const events = {};
  const updated = [];
  const trainer = { id: '123456789012345678', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const target = { id: '234567890123456789', username: 'Target', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const sentMessage = {
    createMessageComponentCollector: () => ({ on: (event, handler) => { events[event] = handler; } }),
    edit: async (payload) => updated.push(payload),
  };
  let locked = false;
  const ctx = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, EMOJIS: {}, RARITY_EMOJIS: {}, Collection, MessageFlags, EmbedBuilder,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    client: { users: { fetch: async (id) => {
      if (id !== target.id) throw new Error('unknown user');
      return target;
    }, cache: new Map() } },
    isUserBanned: (id) => id === '345678901234567890',
    isUserTemporarilyBanned: () => false,
    isCommandThrottled: () => false,
    patreonTierSyncedAt: new Map([[trainer.id, Date.now()]]),
    getUser: () => ({ pc_locked: locked }),
    updateUser: (_id, changes) => { locked = Boolean(changes.pc_locked); },
    getLeagueProgress: () => ({ cleared_challenges: 0 }),
    NPC_CAMPAIGN: Array.from({ length: 16 }, (_, index) => ({ name: `Trainer ${index + 1}` })),
    NPC_SPECIAL_BATTLES: [],
    getNpcIconEmojiOrBlank: () => '',
    setTimeout: () => {},
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'function ignoreImplicitReplyMention(', '\nconst originalResolveBody'), ctx);
  vm.runInContext(extract(indexSource, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  vm.runInContext(extract(indexSource, 'async function handleMessageCreate(message)', "\nclient.on('messageCreate'"), ctx);
  vm.runInContext(extract(indexSource, 'function createSlashResponse(', '\nasync function handleInteractionCreate('), ctx);
  const makeInteraction = (commandName, argumentsText = null, selectedUser = null) => {
    const responses = [];
    return {
      commandName, user: trainer, channel: { send: async () => {} }, guild: null,
      channelId: 'channel', guildId: null, createdTimestamp: Date.now(),
      options: { getString: () => argumentsText, getUser: () => selectedUser },
      deferReply: async () => responses.push('deferred'),
      editReply: async (payload) => { responses.push(payload); return sentMessage; },
      followUp: async (payload) => { responses.push(payload); return sentMessage; },
      responses,
    };
  };

  const lock = makeInteraction('pc', 'lock on');
  await ctx.handleSlashCommand(lock);
  assert.equal(locked, true);
  assert.match(lock.responses[1], /PC is locked/);

  const quest = makeInteraction('quest', 'rr invalid');
  ctx.getUserQuestSlots = () => 3;
  await ctx.handleSlashCommand(quest);
  assert.match(quest.responses[1], /Usage/);

  const shop = makeInteraction('shop', 'buy');
  await ctx.handleSlashCommand(shop);
  assert.match(shop.responses[1], /shop buy/);

  const egg = makeInteraction('egg', 'use invalid');
  await ctx.handleSlashCommand(egg);
  assert.match(egg.responses[1], /egg use \[i\/si\] \[amount\/all\]/);

  ctx.findBox = () => null;
  ctx.findVoteBox = () => null;
  ctx.getUserEggIncubators = () => [];
  ctx.getUserItems = () => [];
  ctx.EGG_INCUBATOR_LIMITS = { incubator: 5 };
  ctx.getUser = () => ({ vote_eggs: 1 });
  const use = makeInteraction('use', 'incubator');
  await ctx.handleSlashCommand(use);
  assert.match(use.responses[1], /0.*Incubator/);
  ctx.getCatchbotData = () => ({});
  const catchbot = makeInteraction('catchbot', 'upgrade invalid');
  await ctx.handleSlashCommand(catchbot);
  assert.match(catchbot.responses[1], /cb upgrade/);
  const activations = [];
  ctx.parseEncounterModifierAmount = (_command, amount) => Number(amount);
  ctx.activateEncounterModifier = (...args) => { activations.push(args); return { encounters: 60 }; };
  const repel = makeInteraction('repel', '2');
  await ctx.handleSlashCommand(repel);
  assert.match(repel.responses[1], /2x Repel.*60 encounters/);
  assert.deepEqual(activations[0], [trainer.id, 'repel', 2]);

  let statsTarget;
  ctx.handleStatsCommand = async (message, args) => {
    statsTarget = { user: message.mentions.users.first(), args: Array.from(args) };
    return message.reply('stats');
  };
  const stats = makeInteraction('stats', null, target);
  await ctx.handleSlashCommand(stats);
  assert.equal(errors.length, 0, errors.map((entry) => entry.map((value) => value.stack || value).join(' ')).join('\n'));
  assert.equal(statsTarget.user, target);
  assert.deepEqual(statsTarget.args, [`<@${target.id}>`]);
  assert.equal(stats.responses[1], 'stats');

  const mentionedStats = makeInteraction('stats', `<@${target.id}>`);
  await ctx.handleSlashCommand(mentionedStats);
  assert.equal(statsTarget.user, target);
  assert.deepEqual(statsTarget.args, [`<@${target.id}>`]);

  const list = makeInteraction('battle', 'npc list');
  await ctx.handleSlashCommand(list);
  assert.equal(list.responses[0], 'deferred');
  assert.equal(list.responses[1].components.length, 1);
  assert.equal(typeof events.collect, 'function');
  const buttonUpdates = [];
  await events.collect({
    user: trainer, customId: 'npc_next',
    update: async (payload) => buttonUpdates.push(payload),
  });
  assert.match(buttonUpdates[0].embeds[0].data.footer.text, /Page 2 \/ 2/);
  await events.end();
  assert.equal(updated[0].components.length, 0);

  const dexTargets = [];
  ctx.getPokedexRegion = () => null;
  ctx.getPokemonDexNumbers = () => new Map();
  ctx.db = { prepare: () => ({ all: (...args) => { if (args.length) dexTargets.push(args[0]); return []; } }) };
  const dex = makeInteraction('dex', null, target);
  await ctx.handleSlashCommand(dex);
  assert.match(dex.responses[1].embeds[0].data.author.name, /Target's Pokédex/);
  assert.ok(dexTargets.length > 0 && dexTargets.every((id) => id === target.id));
  const pokedex = makeInteraction('pokedex', null, target);
  await ctx.handleSlashCommand(pokedex);
  assert.match(pokedex.responses[1].embeds[0].data.author.name, /Target's Pokédex/);

  ctx.getUnlockedBattleIcons = () => [1, 2];
  ctx.getBattleIconRank = () => 3;
  const icons = makeInteraction('leaderboard', 'icon', target);
  await ctx.handleSlashCommand(icons);
  assert.match(icons.responses[1].embeds[0].data.description, /2.*battle icons/);
  assert.match(icons.responses[1].embeds[0].data.description, new RegExp(target.id));

  const fishShop = makeInteraction('fish', 'shop');
  await ctx.handleSlashCommand(fishShop);
  assert.match(fishShop.responses[1], /Usage: `\.fish`/);

  ctx.isBotAdmin = () => false;
  ctx.WORLD_BOSS_SPAWN_ALLOWED_USER_IDS = new Set();
  for (const command of ['admin', 'admingive', 'adminboss']) {
    const denied = makeInteraction(command, 'help');
    await ctx.handleSlashCommand(denied);
    assert.match(denied.responses[1], /admin|permission/i);
  }
  const deniedSpawn = makeInteraction('pokemon', 'admin Pikachu');
  deniedSpawn.channel.createMessageCollector = () => {};
  await ctx.handleSlashCommand(deniedSpawn);
  assert.match(deniedSpawn.responses[1], /admin/);
  ctx.isBotAdmin = () => true;
  ctx.resolvePokemonForm = () => ({
    id: 25, name: 'Pikachu', slug: 'pikachu', rarity: 'Common',
    base_hp: 1, base_atk: 1, base_def: 1, base_spd: 1, types: '[]',
  });
  ctx.startPokemonCooldown = () => ({});
  ctx.askForBall = async (_message, _userId, pokemon, _mode, options) => {
    assert.equal(pokemon.name, 'Pikachu');
    await options.sendSpawn({ content: 'spawn' });
    await options.editSpawn({ content: 'finished' });
  };
  const adminSpawn = makeInteraction('pokemon', 'admin Pikachu');
  adminSpawn.channel.createMessageCollector = () => {};
  await ctx.handleSlashCommand(adminSpawn);
  assert.equal(adminSpawn.responses[1].content, 'spawn');
  assert.equal(adminSpawn.responses[2].content, 'finished');

  let routed;
  ctx.handleTrade = async (message, _userId, args) => {
    routed = { target: message.mentions.users.first(), args: Array.from(args) };
    return message.reply('trade');
  };
  ctx.handleGift = async (message, _userId, args) => {
    routed = { target: message.mentions.users.first(), args: Array.from(args) };
    return message.reply('gift');
  };
  const trade = makeInteraction('trade', 'Pikachu Bulbasaur', target);
  await ctx.handleSlashCommand(trade);
  assert.equal(routed.target, target);
  assert.deepEqual(routed.args, [`<@${target.id}>`, 'Pikachu', 'Bulbasaur']);
  const gift = makeInteraction('gift', 'Pikachu x 2', target);
  await ctx.handleSlashCommand(gift);
  assert.deepEqual(routed.args, [`<@${target.id}>`, 'Pikachu', 'x', '2']);
  const claim = makeInteraction('gift', 'claim', target);
  await ctx.handleSlashCommand(claim);
  assert.deepEqual(routed.args, ['claim', `<@${target.id}>`]);
  const conflict = makeInteraction('gift', '<@456789012345678901> Pikachu', target);
  await ctx.handleSlashCommand(conflict);
  assert.match(conflict.responses[1], /only one target/);

  const transfers = [];
  ctx.getTransferEligibilityError = () => null;
  ctx.parseAmount = Number;
  ctx.getUser = () => ({ coins: 1000 });
  ctx.incrementUser = (id, changes) => transfers.push({ id, changes });
  ctx.db.transaction = (operation) => ({ immediate: operation });
  const give = makeInteraction('give', 'coins 50', target);
  await ctx.handleSlashCommand(give);
  assert.match(give.responses[1].content, /50 PokéCoins/);
  assert.deepEqual(transfers.map(({ id, changes }) => [id, changes.coins]), [
    [trainer.id, -50], [target.id, 50],
  ]);

  const banned = makeInteraction('stats', null, { id: '345678901234567890', username: 'Banned' });
  await ctx.handleSlashCommand(banned);
  assert.match(banned.responses[1], /permanently banned/);
  ctx.isCommandThrottled = () => true;
  const throttled = makeInteraction('bag');
  await ctx.handleSlashCommand(throttled);
  assert.match(throttled.responses[1], /Please wait/);
  assert.equal(errors.length, 0);
});

test('slash server commands resolve channel and role targets and retain permission checks', async () => {
  const trainer = { id: '123456789012345678', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const channel = {
    id: '234567890123456789', guildId: 'guild', type: ChannelType.GuildText,
    send: async () => {}, permissionsFor: () => ({ has: () => true }),
  };
  const role = { id: '345678901234567890' };
  const guild = {
    id: 'guild',
    channels: { fetch: async (id) => id === channel.id ? channel : null },
    roles: { fetch: async (id) => id === role.id ? role : null, cache: new Collection() },
    members: { me: {} },
  };
  const changes = [];
  const errors = [];
  let botAdmin = false;
  const ctx = vm.createContext({
    PREFIX: '.', BOT_LOG_CHANNEL_ID: null, EMOJIS: {}, Collection, MessageFlags, EmbedBuilder,
    PermissionsBitField, ChannelType,
    client: { users: { cache: new Map() }, user: { displayAvatarURL: () => 'https://example.com/avatar.png' } },
    isUserBanned: () => false, isUserTemporarilyBanned: () => false,
    isCommandThrottled: () => false, isBotAdmin: () => botAdmin,
    patreonTierSyncedAt: new Map([[trainer.id, Date.now()]]),
    setAutoSpawnChannel: (...args) => changes.push(['autospawn', ...args]),
    setGiveawayChannel: (...args) => changes.push(['giveaway', ...args]),
    setGiveawayRole: (...args) => changes.push(['role', ...args]),
    setLotteryChannel: (...args) => changes.push(['lottery', ...args]),
    setRareSpawnAnnouncementChannel: (...args) => changes.push(['rarespawn', ...args]),
    autospawnStates: new Map(),
    getLotteryState: () => ({ ends_at: Date.now() + 7200000, jackpot: 0 }),
    getUserLotteryStats: () => ({
      wins_first: 0, wins_second: 0, wins_third: 0, lotteries_joined: 0,
      lifetime_tickets: 0, lifetime_winnings: 0,
    }),
    LOTTERY_MAX_TICKETS_PER_USER: 100, LOTTERY_SCHEDULE: {},
    db: { prepare: () => ({ all: () => [] }) },
    getGiveawayChannel: () => null,
    rollGiveawayItems: () => ({}), GIVEAWAY_MAX_MINUTES: 60,
    postGiveaway: async (...args) => changes.push(['post', ...args]),
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'function ignoreImplicitReplyMention(', '\nconst originalResolveBody'), ctx);
  vm.runInContext(extract(indexSource, 'async function getBannedCommandTargetName(', '\nfunction shouldLogAdminCommand('), ctx);
  vm.runInContext(extract(indexSource, 'async function handleMessageCreate(message)', "\nclient.on('messageCreate'"), ctx);
  vm.runInContext(extract(indexSource, 'function createSlashResponse(', '\nasync function handleInteractionCreate('), ctx);
  const makeInteraction = (commandName, argumentsText, options = {}) => {
    const responses = [];
    return {
      commandName, user: trainer, channel, channelId: channel.id, guild, guildId: guild.id,
      memberPermissions: options.permissions || new PermissionsBitField(),
      options: {
        getString: () => argumentsText, getUser: () => null,
        getChannel: () => options.channel || null, getRole: () => options.role || null,
      },
      deferReply: async () => responses.push('deferred'),
      editReply: async (payload) => { responses.push(payload); return {}; },
      followUp: async (payload) => { responses.push(payload); return {}; },
      responses,
    };
  };
  const manager = new PermissionsBitField([
    PermissionsBitField.Flags.ManageGuild, PermissionsBitField.Flags.ManageChannels,
  ]);
  const denied = makeInteraction('giveaway', 'set', { channel });
  await ctx.handleSlashCommand(denied);
  assert.match(denied.responses[1], /Only server managers/);
  assert.equal(changes.length, 0);

  const configured = makeInteraction('giveaway', 'set', { channel, permissions: manager });
  await ctx.handleSlashCommand(configured);
  assert.match(configured.responses[1], /Giveaway channel set/);
  assert.deepEqual(changes[0], ['giveaway', guild.id, channel.id]);
  const configuredRole = makeInteraction('giveaway', 'role set', { role, permissions: manager });
  await ctx.handleSlashCommand(configuredRole);
  assert.deepEqual(changes[1], ['role', guild.id, role.id]);

  const lotteryDenied = makeInteraction('lottery', 'channel', { channel });
  await ctx.handleSlashCommand(lotteryDenied);
  assert.match(lotteryDenied.responses[1], /Manage Channels/);
  const lottery = makeInteraction('lottery', 'channel', { channel, permissions: manager });
  await ctx.handleSlashCommand(lottery);
  assert.deepEqual(changes[2], ['lottery', guild.id, channel.id]);
  const lotteryView = makeInteraction('lottery', '');
  await ctx.handleSlashCommand(lotteryView);
  assert.equal(lotteryView.responses[1].embeds[0].data.author.name, 'PokéLottery — Win the Jackpot!');

  const autospawn = makeInteraction('autospawn', `set <#${channel.id}>`);
  await ctx.handleSlashCommand(autospawn);
  assert.deepEqual(changes[3], ['autospawn', guild.id, channel.id]);
  const rare = makeInteraction('rarespawn', 'set', { channel });
  await ctx.handleSlashCommand(rare);
  assert.deepEqual(changes[4], ['rarespawn', guild.id, channel.id]);
  botAdmin = true;
  const start = makeInteraction('giveaway', 'items 1 5');
  await ctx.handleSlashCommand(start);
  assert.match(start.responses[1], /Giveaway started/);
  assert.equal(changes[5][0], 'post');
  assert.equal(errors.length, 0, errors.map((entry) => entry.map((value) => value.stack || value).join(' ')).join('\n'));

  const conflicting = makeInteraction('autospawn', 'set <#456789012345678901>', { channel });
  await ctx.handleSlashCommand(conflicting);
  assert.match(conflicting.responses[1], /only one channel or role/);
  const missing = makeInteraction('giveaway', 'role set <@&456789012345678901>', { permissions: manager });
  await ctx.handleSlashCommand(missing);
  assert.match(missing.responses[1], /could not be completed/);
  assert.equal(errors.length, 1);
  assert.equal(changes.length, 6);
});

test('slash commands acknowledge failures and preserve multiple replies', async () => {
  const replies = [];
  const errors = [];
  const ctx = vm.createContext({
    PREFIX: '.', Collection, MessageFlags,
    client: { users: { fetch: async () => { throw new Error('fetch failed'); } } },
    isUserBanned: () => false,
    console: { error: (...args) => errors.push(args) },
    handleMessageCreate: async (message) => {
      await message.reply('first');
      await message.reply('second');
    },
  });
  vm.runInContext(extract(indexSource, 'function createSlashResponse(', '\nasync function handleInteractionCreate('), ctx);
  const interaction = {
    commandName: 'team', user: { id: 'player' }, channel: { send: () => {} },
    options: { getString: () => null, getUser: () => null },
    deferReply: async () => replies.push('deferred'),
    editReply: async (payload) => replies.push(['edit', payload]),
    followUp: async (payload) => replies.push(['followUp', payload]),
  };
  await ctx.handleSlashCommand(interaction);
  assert.deepEqual(replies, ['deferred', ['edit', 'first'], ['followUp', 'second']]);
  replies.length = 0;
  interaction.options.getString = () => '<@123456789012345678>';
  await ctx.handleSlashCommand(interaction);
  assert.match(replies[1][1], /could not be completed/);
  assert.equal(errors.length, 1);
  replies.length = 0;
  interaction.options.getString = () => null;
  ctx.handleMessageCreate = async () => {};
  await ctx.handleSlashCommand(interaction);
  assert.match(replies[1][1], /did not produce a response/);
});

test('slash trades acknowledge each kind of trade prompt while prefix trades still use the channel', async () => {
  const replies = [];
  const channelSends = [];
  let collectorEvents = {};
  const sentMessage = {
    createMessageComponentCollector: () => ({ on: (event, handler) => { collectorEvents[event] = handler; } }),
    awaitMessageComponent: async () => { const error = new Error('expired'); error.code = 'InteractionCollectorError'; throw error; },
    edit: async () => {},
  };
  const target = { id: 'target', username: 'Target', bot: false };
  const ctx = vm.createContext({
    PREFIX: '.', ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EMOJIS: {},
    activeTradeLocks: new Set(),
    parseTradeMonInput: (arg) => arg,
    findTradeCatch: (_id, name) => ({ name }),
    findUserPokemonMatches: (_id, name) => [{ name }],
    getTransferEligibilityError: () => null,
    makeEmbed: (title, description) => ({ title, description }),
    console,
  });
  vm.runInContext(extract(indexSource, 'function sendTradePrompt(', '\nconst MULTI_TRADE_MAX_SPECIES'), ctx);
  vm.runInContext(extract(indexSource, 'async function handleMultiTrade(', '\nfunction getGiftTarget('), ctx);
  vm.runInContext(extract(indexSource, 'async function handleTrade(', '\nasync function handleEventCommand('), ctx);
  const message = {
    isSlashCommand: true, author: { id: 'player', username: 'Player' },
    mentions: { users: new Collection([[target.id, target]]) },
    reply: async (payload) => { replies.push(payload); return sentMessage; },
    channel: {
      send: async (payload) => { channelSends.push(payload); return sentMessage; },
      awaitMessages: async () => { const error = new Error('expired'); error.code = 'time'; throw error; },
    },
  };
  await ctx.handleTrade(message, 'player', ['<@target>', 'Pikachu', 'Bulbasaur']);
  assert.match(replies[0].embeds[0].title, /Trade Offer/);
  assert.equal(channelSends.length, 0);
  collectorEvents.end();
  assert.equal(ctx.activeTradeLocks.size, 0);

  replies.length = 0;
  await ctx.handleTrade(message, 'player', ['<@target>', '-m']);
  assert.match(replies[0].embeds[0].title, /Multi-Trade/);
  assert.equal(ctx.activeTradeLocks.size, 0);

  replies.length = 0;
  await ctx.handleTrade(message, 'player', ['<@target>', 'Pikachu']);
  assert.match(replies[0].embeds[0].title, /Trade Request/);
  assert.match(channelSends[0], /Trade expired/);

  channelSends.length = 0;
  message.isSlashCommand = false;
  collectorEvents = {};
  await ctx.handleTrade(message, 'player', ['<@target>', 'Pikachu', 'Bulbasaur']);
  assert.match(channelSends[0].embeds[0].title, /Trade Offer/);
  collectorEvents.end();

  message.isSlashCommand = true;
  message.reply = async () => { throw new Error('send failed'); };
  await assert.rejects(ctx.handleTrade(message, 'player', ['<@target>', 'Pikachu', 'Bulbasaur']), /send failed/);
  assert.equal(ctx.activeTradeLocks.size, 0);
});

test('Diveball text alias resolves to the fishing-only ball and supports retrying empty balls', async () => {
  const ctx = vm.createContext({ BALL_CONFIG: { pb: {}, dv: { fishingOnly: true } } });
  vm.runInContext(extract(indexSource, 'function getTextBallKey(', '\nconst BALLDEX_BALLS'), ctx);
  assert.equal(ctx.getTextBallKey(' DB '), 'dv');
  assert.equal(ctx.getTextBallKey('dv'), 'dv');
  const filter = extract(indexSource, '      filter: (response) => (allowAnyUserCatch || response.author.id === userId)', '\n      time: timeoutMs,');
  ctx.userId = 'player';
  ctx.allowAnyUserCatch = false;
  ctx.isFishing = true;
  vm.runInContext(`function makeFilter() { return { ${filter} }; }`, ctx);
  const response = { author: { id: 'player' }, content: 'db' };
  assert.equal(ctx.makeFilter().filter(response), true);
  ctx.isFishing = false;
  assert.equal(ctx.makeFilter().filter(response), false);
  assert.doesNotMatch(extract(indexSource, '    : message.channel.createMessageCollector({', '\n  if (inline?.onCancelReady)'), /max:/);
});

test('one typed ball message cannot resolve two simultaneous encounters', async () => {
  const claimedCatchMessages = new WeakSet();
  const handlers = [];
  const catches = [];
  let finishFirst;
  for (const mode of ['p', 'f']) {
    const ctx = vm.createContext({
      claimedCatchMessages,
      textCollector: { on: (_event, handler) => handlers.push(handler) },
      getTextBallKey: (text) => text,
      handleCatch: async () => {
        catches.push(mode);
        if (mode === 'p') await new Promise((resolve) => { finishFirst = resolve; });
      },
      onEnd: () => {},
      console,
    });
    vm.runInContext('let actionTaken = false; let encounterClosed = false;', ctx);
    vm.runInContext(extract(indexSource, "  textCollector.on('collect'", "\n  buttonCollector.on('end'"), ctx);
  }
  const message = { content: 'pb', author: { id: 'player' } };
  const pending = handlers[0](message);
  await handlers[1](message);
  assert.deepEqual(catches, ['p']);
  await handlers[1]({ content: 'pb', author: { id: 'player' } });
  assert.deepEqual(catches, ['p', 'f']);
  finishFirst();
  await pending;
});

test('encounter lock releases on resolution or expiry, not when an empty ball is selected', async () => {
  const handlers = {};
  const actions = [];
  let releaseCount = 0;
  let resolveCatch;
  const ctx = vm.createContext({
    activeCatchEncounters: new Map(), spawnMessage: { id: 'spawn', edit: async () => {} },
    editSpawn: null,
    claimedCatchMessages: new WeakSet(),
    BALL_CONFIG: { dv: { fishingOnly: true } }, isFishing: true, allowAnyUserCatch: false, userId: 'player',
    onHandler: null, target: { name: 'Test' }, console,
    buttonCollector: { on: (event, fn) => { handlers[`button-${event}`] = fn; }, stop: () => {} },
    textCollector: { on: (event, fn) => { handlers[`text-${event}`] = fn; }, stop: () => {} },
    onEnd: () => { releaseCount++; },
    getTextBallKey: (text) => text.toLowerCase() === 'db' ? 'dv' : text.toLowerCase(),
    message: { channel: { send: async () => {} } },
    handleCatch: async (ball) => {
      actions.push(ball);
      if (actions.length === 1) {
        vm.runInContext('actionTaken = false', ctx);
      } else {
        await new Promise((resolve) => { resolveCatch = resolve; });
      }
    },
  });
  vm.runInContext('let actionTaken = false; let encounterClosed = false;', ctx);
  vm.runInContext(extract(indexSource, "  textCollector.on('collect'", '\n}\n\nconst TYPE_EFFECTIVENESS'), ctx);
  await handlers['text-collect']({ content: 'db', author: { id: 'player' } });
  assert.deepEqual(actions, ['dv']);
  assert.equal(releaseCount, 0);
  const pending = handlers['text-collect']({ content: 'db', author: { id: 'player' } });
  await handlers['button-end']([], 'time');
  assert.equal(releaseCount, 0);
  resolveCatch();
  await pending;
  assert.equal(releaseCount, 1);
  vm.runInContext('actionTaken = false; encounterClosed = false;', ctx);
  await handlers['button-end']([], 'time');
  assert.equal(releaseCount, 2);
});

test('button catches release the encounter lock after processing, but allow retrying empty balls', async () => {
  const encounters = new Map();
  let releaseCount = 0;
  let finishCatch;
  let hasBall = false;
  const ctx = vm.createContext({
    activeCatchEncounters: encounters,
    spawnMessage: { id: 'spawn', edit: async () => {} },
    BALL_CONFIG: { pb: {} }, isFishing: false, allowAnyUserCatch: false, userId: 'player',
    onEnd: () => { releaseCount++; },
    handleCatch: async () => {
      if (!hasBall) {
        vm.runInContext('actionTaken = false', ctx);
        return;
      }
      await new Promise((resolve) => { finishCatch = resolve; });
    },
    console,
  });
  vm.runInContext('let actionTaken = false; let encounterClosed = false;', ctx);
  vm.runInContext(extract(indexSource, '  activeCatchEncounters.set(spawnMessage.id,', '\n  if (onHandler)'), ctx);
  const interaction = { customId: 'catch:pb', user: { id: 'player' }, deferred: true };
  await encounters.get('spawn')(interaction);
  assert.equal(releaseCount, 0);
  hasBall = true;
  const pending = encounters.get('spawn')(interaction);
  assert.equal(releaseCount, 0);
  finishCatch();
  await pending;
  assert.equal(releaseCount, 1);
});

test('failed catches show the Pokémon image at the bottom of one encounter embed', async () => {
  const edits = [];
  const ctx = vm.createContext({
    isSuccess: false,
    userId: 'trainer',
    target: { id: 1, name: 'Combee', rarity: 'Uncommon', isShiny: false, isGolden: false },
    catcher: { username: 'Trainer' },
    ball: { name: 'Pokeball', image: 'pokeball.png', emoji: '🔴' },
    catchDisplayRarity: 'Uncommon',
    rarityData: { rateText: '30% encounter rate' },
    tracksRarityStreak: true,
    currentStreak: 9,
    playerRoll: 77,
    targetRate: 70,
    channelBoostText: '',
    image: 'https://example.test/combee.png',
    EmbedBuilder,
    halloweenEvent: {},
    EVENT_EMBED_COLOR: 0xabcdef,
    isEventOpen: () => false,
    isEventChecklistSpawn: () => false,
    getRarityColor: () => 0x123456,
    getRarityEmojis: () => '',
    factionLogoPrefix: () => '',
    heldItemEncounterHint: () => '',
    recordPokemonSeen: () => {},
    resetRarityStreaks: () => {},
    getRemainingBalls: () => 'Pokeballs: 79 • Greatballs: 106',
    spawnBallDexIcons: '',
    spawnMessageContent: '',
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
    editEncounter: async (payload) => edits.push(payload),
  });
  vm.runInContext(extract(indexSource, 'function buildCatchOutcomeComponents(', '\nasync function askForBall('), ctx);
  const failedCatch = extract(indexSource, '    if (!isSuccess) {', '\n    const { finalAmount: coinsEarned }');
  vm.runInContext(`async function run() { ${failedCatch} }`, ctx);

  await ctx.run();

  assert.equal(edits.length, 1);
  assert.equal(edits[0].content, '');
  assert.equal(edits[0].embeds.length, 1);
  const failedButton = edits[0].components[0].toJSON().components[0];
  assert.equal(failedButton.disabled, true);
  assert.equal(failedButton.style, ButtonStyle.Secondary);
  assert.equal(failedButton.emoji.name, '❌');
  const embed = edits[0].embeds[0].toJSON();
  assert.equal(embed.author.name, '❌ Trainer used a Pokeball!');
  assert.equal(embed.author.icon_url, undefined);
  assert.match(embed.description, /^\s*\*\*Combee\*\* broke out of the/);
  assert.match(embed.description, /Rarity: Uncommon \(30% encounter rate\)\nYour Uncommon streak of 9 has been reset!\n\nPokémon roll: 77\nYour catch rate: 70%/);
  assert.equal(embed.image.url, 'https://example.test/combee.png');
  assert.equal(embed.thumbnail, undefined);
  assert.doesNotMatch(embed.description, /Patreon catch rate/);
  ctx.channelBoostText = ' (+5% channel boost)';
  await ctx.run();
  assert.match(edits[1].embeds[0].toJSON().description, /Your catch rate: 70% \(\+5% channel boost\)/);
});

test('failed catch processing reuses the encounter rarity-streak state', async () => {
  const edits = [];
  const challengerTimers = [];
  const context = vm.createContext({
    activeCatchEncounters: new Map(),
    actionTaken: false,
    allowAnyUserCatch: false,
    buttonCollector: { stop: () => {} },
    textCollector: { stop: () => {} },
    BALL_CONFIG: { pb: { column: 'pokeballs', name: 'Pokéball', image: 'pokeball.png', emoji: '🔴' } },
    db: { transaction: (callback) => ({ immediate: callback }) },
    getUser: () => ({ pokeballs: 5, greatballs: 0, ultraballs: 0, masterballs: 0, premierballs: 0 }),
    incrementUser: () => {},
    getPatreonPerks: () => ({ catchBoost: 0 }),
    isPokemonVariantRemoved: () => false,
    getBallCatchRate: () => 0,
    getCatchingCharmCritChance: () => 0,
    getCatchCoinReward: () => 1,
    recordPokemonSeen: () => {},
    resetRarityStreaks: () => {},
    EmbedBuilder,
    isEventOpen: () => false,
    halloweenEvent: {},
    isEventChecklistSpawn: () => false,
    getRarityColor: () => 0x123456,
    getRarityEmojis: () => '',
    factionLogoPrefix: () => '',
    heldItemEncounterHint: () => '',
    spawnMessage: { id: 'spawn', edit: async (payload) => edits.push(payload) },
    editSpawn: null,
    spawnBallDexIcons: '',
    spawnMessageContent: '',
    inline: null,
    interaction: null,
    message: { author: { username: 'Trainer' } },
    target: { id: 1, name: 'Combee', rarity: 'Uncommon', isShiny: false, isGolden: false },
    catchDisplayRarity: 'Uncommon',
    rarityData: { rateText: '30% encounter rate' },
    channelBoostText: '',
    ballDexCatchBonus: 0,
    guaranteedCatch: false,
    encounterCatchBonus: 0,
    channelCatchRateBoost: 0,
    isFishing: false,
    image: null,
    NON_STREAK_RARITIES: new Set(),
    Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    getRemainingBalls: () => 'Pokéballs: 5',
    maybeSendChallengerInvite: () => {},
    setTimeout: (callback, delay) => { challengerTimers.push({ callback, delay }); },
    userId: 'trainer',
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
  });
  vm.runInContext(extract(indexSource, 'function buildCatchOutcomeComponents(', '\nasync function askForBall('), context);
  vm.runInContext(
    'const tracksRarityStreak = true; const currentStreak = 9;',
    context
  );
  vm.runInContext(extract(indexSource, '  async function handleCatch(', '\n  textCollector.on('), context);

  const result = await context.handleCatch('pb', null, true, { id: 'trainer', username: 'Trainer' });

  assert.equal(result, false);
  assert.equal(challengerTimers.length, 0);
  assert.match(edits[0].embeds[0].toJSON().description, /Your Uncommon streak of 9 has been reset!/);
  const interactionEdits = [];
  context.editSpawn = async (payload) => interactionEdits.push(payload);
  await context.handleCatch('pb', null, true, { id: 'trainer', username: 'Trainer' });
  assert.equal(interactionEdits.length, 1);
  assert.equal(edits.length, 1);
});

test('catch EXP and level-up messages use nicknames without affecting sprite lookup', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER);
    CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT,
      is_shiny INTEGER, is_golden INTEGER, held_item TEXT, experience INTEGER, level INTEGER,
      hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spd_iv INTEGER,
      ev_hp INTEGER, ev_atk INTEGER, ev_def INTEGER, ev_spe INTEGER,
      hp INTEGER, max_hp INTEGER, atk INTEGER, def INTEGER, spd INTEGER
    );
    INSERT INTO pokemon_forms VALUES (1, 50, 50, 50, 50), (2, 50, 50, 50, 50);
    INSERT INTO catches VALUES
      (1, 'trainer', 1, 'Espeon', 'Golden', 0, 1, NULL, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 10, 10, 10, 10, 10),
      (2, 'trainer', 2, 'Treecko', 'Golden', 0, 1, NULL, 250, 1, 0, 0, 0, 0, 0, 0, 0, 0, 10, 10, 10, 10, 10);
    INSERT INTO bot_settings VALUES ('buddy_nickname:trainer:1', 'Sunshine');
  `);
  const ctx = vm.createContext({
    db,
    assertUserId: () => {},
    getUser: () => ({ buddy_catch_id: 1, team_exp_share: 1, double_xp_charges: 0 }),
    getUserTeam: () => [{ id: 2, pokemon_id: 2, is_shiny: 0, is_golden: 1 }],
    isPlayerBonusActive: () => false,
    calculateStat: () => 10,
    incrementUser: () => {},
    syncDuplicateCatchState: () => {},
    getTrainerIconEmoji: () => 'trainer-icon',
    getBallDexProgressDisplay: () => '',
    userId: 'trainer',
    catcher: { username: 'Trainer' },
    target: {},
    EMOJIS: { expshare: 'exp-share' },
    inline: null,
    coinsEarned: 0,
  });
  vm.runInContext(extract(dbSource, 'function experienceForNextLevel(', '\n// Rare Candies'), ctx);
  vm.runInContext(extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  ctx.experienceResult = ctx.awardCatchExperience('trainer', 300);
  const experienceCode = extract(indexSource, '    const experienceLines = [];', '\n    if (inline?.onCatch)');
  vm.runInContext(`function buildExperienceMessage() { ${experienceCode} return [experienceMessage, levelUpMessage]; }`, ctx);
  const [message, levelUps] = ctx.buildExperienceMessage();
  assert.match(message, /trainer-icon <:9196:1562183880696529027> \*\*Sunshine\*\* gained \*\*300 EXP!\*\*/);
  assert.match(message, /exp-share • Your <:.*:1569731127269392447> gained \*\*100\*\* EXP!/);
  assert.match(levelUps, /Your \*\*Sunshine\*\* is now level \*\*2\*\*/);
  assert.match(levelUps, /Your \*\*Treecko\*\* is now level \*\*2\*\*/);
  db.prepare('DELETE FROM bot_settings WHERE key = ?').run('buddy_nickname:trainer:1');
  db.prepare('INSERT INTO bot_settings VALUES (?, ?)').run('buddy_nickname:trainer:2', 'Leaf');
  db.prepare('UPDATE catches SET experience = 650 WHERE id = 2').run();
  ctx.experienceResult = ctx.awardCatchExperience('trainer', 300);
  const [resetMessage, teamLevelUps] = ctx.buildExperienceMessage();
  assert.match(resetMessage, /<:9196:1562183880696529027> \*\*Espeon\*\* gained/);
  assert.match(teamLevelUps, /Your \*\*Leaf\*\* is now level \*\*3\*\*/);
  db.close();
});

test('successful catches and spawn encounters show the Pokémon image in one embed', () => {
  const successContext = vm.createContext({
    EmbedBuilder,
    isEventOpen: () => false,
    halloweenEvent: {},
    isEventChecklistSpawn: () => false,
    getRarityColor: () => 0x123456,
    userId: 'trainer',
    catcher: { username: 'Trainer' },
    ball: { name: 'Pokeball', image: 'pokeball.png', emoji: '🔴' },
    target: { name: 'Combee', rarity: 'Uncommon', isShiny: false, isGolden: false },
    factionLogoPrefix: () => '',
    catcherTrainerIcon: '<:trainer:123>',
    ballDexIcons: '**Ball Dex:** ball icons `[2/5]`',
    getPokemonSpriteEmoji: () => '',
    criticalCatch: false,
    ballSaved: false,
    catchDisplayRarity: 'Uncommon',
    rarityData: { rateText: '30% encounter rate' },
    tracksRarityStreak: true,
    nextStreak: 2,
    streakRewardText: '',
    isNewDexEntry: false,
    huntRewardText: '',
    ancientFossilDropText: '',
    crystalChunkDropText: '',
    arceusPlateDropText: '',
    targetRate: 70,
    channelBoostText: '',
    playerRoll: 77,
    remainingBalls: 'Pokeballs: 79',
    isFishing: false,
    EMOJIS: { pokecoin: '💰' },
    coinsEarned: 5,
    image: 'https://example.test/combee.png',
  });
  const successEmbedCode = extract(
    indexSource,
    '    const successEmbed = new EmbedBuilder()',
    '\n    const experienceLines = []'
  );
  vm.runInContext(`function buildSuccessEmbed() { ${successEmbedCode} return successEmbed.toJSON(); }`, successContext);
  const successEmbed = successContext.buildSuccessEmbed();
  assert.equal(successEmbed.author.name, 'Well done, Trainer!');
  assert.equal(successEmbed.author.icon_url, 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/items/pokeball.png');
  assert.match(successEmbed.description, /^<:checkedbox:1577246500390567996> <:trainer:123> You caught a \*\*Combee\*\*/);
  assert.match(successEmbed.description, /Rarity: Uncommon \(30% encounter rate\)\nUncommon streak: 2/);
  assert.match(successEmbed.description, /\[2\/5\]/);
  assert.equal(successEmbed.image.url, 'https://example.test/combee.png');
  assert.equal(successEmbed.thumbnail, undefined);
  assert.doesNotMatch(successEmbed.description, /Patreon catch rate/);
  successContext.catcherTrainerIcon = '';
  assert.match(successContext.buildSuccessEmbed().description, /^<:checkedbox:1577246500390567996> You caught/);
  successContext.channelBoostText = ' (+5% channel boost)';
  assert.match(successContext.buildSuccessEmbed().description, /Your catch rate: 70% \(\+5% channel boost\)/);
  successContext.isFishing = true;
  successContext.EMOJIS.fishingtoken = '🎣';
  successContext.fishingTokensEarned = 1;
  assert.equal(successContext.buildSuccessEmbed().image.url, 'https://example.test/combee.png');

  const spawnContext = vm.createContext({
    EmbedBuilder,
    userId: 'trainer',
    message: { author: { username: 'Trainer' } },
    ICONS: { grass: '🌿' },
    user: { pokeballs: 5, greatballs: 4, ultraballs: 3, masterballs: 1, premierballs: 2 },
    isFishing: false,
    guaranteedCatch: false,
    encounterCatchBonus: 0,
    channelCatchRateBoost: 0,
    allowAnyUserCatch: false,
    HELD_ITEM_EMOJI: '🧰',
    factionLogoPrefix: () => '',
    getPokemonSpriteEmoji: (pokemon) => !pokemon
      ? ''
      : pokemon.name === 'Espeon'
        ? '<:9196:1562183880696529027>'
        : '<:Combee:123>',
    getUserBuddy: () => null,
    getTrainerIconEmoji: () => 'trainer-icon',
    getBallDexProgressDisplay: () => 'Ball Dex display',
    isEventOpen: () => false,
    halloweenEvent: {},
    isEventChecklistSpawn: () => false,
    getRarityColor: () => 0x123456,
    EVENT_EMBED_COLOR: 0xabcdef,
    getTrainerIconUrl: () => 'https://example.test/trainer.png',
    catchDisplayRarity: 'Uncommon',
    rarityData: { rateText: '30% encounter rate' },
    catchRateText: 'Ball catch rates',
    ballDexCatchBonus: 0,
    target: { id: 1, name: 'Combee', rarity: 'Uncommon', isShiny: false, isGolden: false, types: ['bug'] },
    tracksRarityStreak: true,
    currentStreak: 3,
    formatTypes: () => 'Bug',
    buildRareEncounterAlert: () => null,
    buildHeldItemEncounterAlert: () => null,
    buildFactionEncounterAlert: () => null,
    getPokemonShowdownSprite: () => 'https://example.test/combee.png',
    getGoldenSpriteUrl: () => 'https://example.test/golden-combee.png',
    FISHING_COOLDOWN_MS: 1,
    EMOJIS: { oldrod: 'old', goodRod: 'good', superRod: 'super', goldenRod: 'golden' },
    inline: null,
  });
  vm.runInContext(extract(indexSource, 'const ROD_CONFIGS =', '\nconst EMOJIS ='), spawnContext);
  const spawnEmbedCode = extract(
    indexSource,
    '  const spawnFoundText =',
    '\n  const ballOrder = getBallButtonOrder(userId);'
  );
  const encounterCode = extract(indexSource, 'async function askForBall(', '\nasync function ');
  vm.runInContext(`function buildSpawnEmbed() { ${spawnEmbedCode} globalThis.spawnBallDexDisplay = spawnBallDexIcons; globalThis.spawnMessageContent = spawnMessageContent; return embed.toJSON(); }`, spawnContext);
  const spawnEmbed = spawnContext.buildSpawnEmbed();
  assert.equal(spawnEmbed.author.name, '🌿 Trainer found a wild Pokémon!');
  assert.match(spawnEmbed.description, /<:Combee:123> \*\*Combee\*\* appeared!/);
  assert.equal(spawnContext.spawnBallDexDisplay, 'Ball Dex display');
  assert.equal(spawnContext.spawnMessageContent, 'trainer-icon **Trainer** found a wild <:Combee:123> **Combee**!');
  assert.match(spawnEmbed.description, /Ball Dex display/);
  spawnContext.getUserBuddy = () => ({ name: 'Espeon', is_golden: 1 });
  spawnContext.buildSpawnEmbed();
  assert.match(spawnContext.spawnMessageContent, /<:9196:1562183880696529027> trainer-icon \*\*Trainer\*\*/);
  assert.doesNotMatch(spawnContext.spawnMessageContent, /vote/i);
  assert.doesNotMatch(spawnEmbed.description, /🎟️/);
  assert.equal(spawnEmbed.image.url, 'https://example.test/combee.png');
  assert.equal(spawnEmbed.thumbnail, undefined);
  spawnContext.target.isShiny = true;
  spawnContext.target.isEventShiny = true;
  assert.match(spawnContext.buildSpawnEmbed().description, /\*\*Event Shiny /);
  spawnContext.target.isEventShiny = false;
  assert.match(spawnContext.buildSpawnEmbed().description, /\*\*Full Odds Shiny /);
  spawnContext.target.isShiny = false;
  spawnContext.isFishing = true;
  for (const [rod, emoji] of [['Old Rod', 'old'], ['Good Rod', 'good'], ['Super Rod', 'super'], ['Golden Rod', 'golden']]) {
    spawnContext.user.fish_rods = rod;
    const fishingSpawnEmbed = spawnContext.buildSpawnEmbed();
    assert.equal(fishingSpawnEmbed.author.name, '🎣 Trainer found a wild Pokémon!');
    assert.ok(fishingSpawnEmbed.description.includes(`${emoji} Rod used: **${rod}**`));
    assert.equal(fishingSpawnEmbed.image.url, 'https://example.test/combee.png');
    assert.match(spawnContext.spawnMessageContent, /<:9196:1562183880696529027> trainer-icon \*\*Trainer\*\*/);
  }
  spawnContext.target.isGolden = true;
  assert.equal(spawnContext.buildSpawnEmbed().image.url, 'https://example.test/golden-combee.png');

  const spawnSend = extract(indexSource, 'const spawnMessage = inline', '\n  if (cooldownState');
  assert.match(spawnSend, /content: spawnMessageContent/);
  assert.match(spawnSend, /embeds: \[embed\]/);
  assert.match(encounterCode, /spawnBallDexIcons = getBallDexProgressDisplay\(userId, target\)/);
  assert.match(encounterCode, /content: spawnMessageContent, embeds: \[fledEmbed\]/);
  const successCatchSource = indexSource.slice(indexSource.indexOf('const levelUpMessage ='));
  const catchEdit = extract(successCatchSource, 'await editEncounter({', '\n    });');
  const successEmbedSource = extract(indexSource, '    const successEmbed = new EmbedBuilder()', '\n    const experienceLines = []');
  assert.match(encounterCode, /const ballDexIcons = inline \? '' : getBallDexProgressDisplay/);
  assert.match(catchEdit, /content: \[experienceMessage, levelUpMessage\]/);
  assert.match(successEmbedSource, /ballDexIcons/);
  assert.match(catchEdit, /embeds: \[successEmbed\]/);
});

test('successful catch edits show a disabled check-mark button', async () => {
  const edits = [];
  const ctx = vm.createContext({
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
    ballDexIcons: '', experienceMessage: '', levelUpMessage: '',
    successEmbed: new EmbedBuilder().setDescription('Caught!'),
    editEncounter: async (payload) => edits.push(payload),
  });
  vm.runInContext(extract(indexSource, 'function buildCatchOutcomeComponents(', '\nasync function askForBall('), ctx);
  const successCatchSource = indexSource.slice(indexSource.indexOf('const levelUpMessage ='));
  const catchEdit = extract(successCatchSource, 'await editEncounter({', '\n    });');
  await vm.runInContext(`(async () => { ${catchEdit}\n    }); })()`, ctx);
  const button = edits[0].components[0].toJSON().components[0];
  assert.equal(button.disabled, true);
  assert.equal(button.style, ButtonStyle.Secondary);
  assert.equal(button.emoji.name, '✅');
});

test('encounter text shows the channel and Ball Dex boosts only when active', () => {
  const ctx = vm.createContext({
    mode: 'catch', isFishing: false, channelBoostText: '', ballDexCatchBonus: 0,
  });
  vm.runInContext(extract(indexSource, 'function formatChannelCatchBoost(', '\nfunction getBallCatchRate('), ctx);
  const catchRateText = extract(indexSource, '  const ballDexBoostText =', '\n  const tracksRarityStreak');
  vm.runInContext(`function renderCatchRateText() { ${catchRateText} return catchRateText; }`, ctx);
  for (const [boost, expected] of [[0, ''], [5, '**Catch rate boost:** (+5% channel boost)\n'],
    [10, '**Catch rate boost:** (+10% channel boost)\n']]) {
    ctx.channelBoostText = ctx.formatChannelCatchBoost(boost);
    assert.equal(ctx.renderCatchRateText(), expected);
  }
  ctx.channelBoostText = '';
  ctx.ballDexCatchBonus = 5;
  assert.equal(ctx.renderCatchRateText(), '**Ball Dex boost:** +5% for this Pokémon\n');
});

test('clan leave requires confirmation and notifies its leader', async () => {
  const edits = [];
  const dms = [];
  const errors = [];
  const events = {};
  const leaveCalls = [];
  const clan = { id: 1, name: 'Team', leader_id: 'owner' };
  let result = { clan };
  let fail = false;
  const confirmation = {
    createMessageComponentCollector: () => ({
      on: (event, handler) => { events[event] = handler; },
      stop: () => {},
    }),
    edit: async (payload) => edits.push(payload),
  };
  const ctx = vm.createContext({
    subcommand: 'leave', userId: 'member', playerClan: clan, PREFIX: '.',
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    leaveClan: (...args) => { leaveCalls.push(args); return result; },
    message: { author: { username: 'Trainer' }, reply: async () => confirmation },
    client: { users: { fetch: async (id) => ({ send: async (text) => {
      if (fail) throw new Error('DM closed');
      dms.push([id, text]);
    } }) } },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(`async function run() { ${extract(indexSource, "      if (subcommand === 'leave') {", "\n      if (subcommand === 'kick') {")} }`, ctx);
  const interaction = (id, customId) => ({
    user: { id }, customId,
    deferUpdate: async () => {},
    reply: async (payload) => payload,
  });

  await ctx.run();
  assert.equal(leaveCalls.length, 0);
  const denied = await events.collect(interaction('other', 'clan-leave:confirm'));
  assert.equal(denied.ephemeral, true);
  assert.equal(leaveCalls.length, 0);
  await events.collect(interaction('member', 'clan-leave:cancel'));
  assert.equal(leaveCalls.length, 0);
  assert.match(edits.at(-1).content, /cancelled/);

  await ctx.run();
  await events.end([], 'time');
  await events.collect(interaction('member', 'clan-leave:confirm'));
  assert.equal(leaveCalls.length, 0);
  assert.match(edits.at(-1).content, /expired/);

  await ctx.run();
  await events.collect(interaction('member', 'clan-leave:confirm'));
  assert.deepEqual(leaveCalls[0], ['member', 1]);
  assert.equal(dms[0][0], 'owner');
  assert.match(dms[0][1], /Trainer.*member.*Team/);
  assert.match(edits.at(-1).content, /You left/);
  await events.collect(interaction('member', 'clan-leave:confirm'));
  assert.equal(leaveCalls.length, 1);

  result = { error: 'clan_changed' };
  await ctx.run();
  await events.collect(interaction('member', 'clan-leave:confirm'));
  assert.match(edits.at(-1).content, /membership changed/);
  assert.equal(dms.length, 1);
  result = { error: 'leader' };
  await ctx.run();
  await events.collect(interaction('member', 'clan-leave:confirm'));
  assert.match(edits.at(-1).content, /leaders cannot leave/);
  assert.equal(dms.length, 1);
  result = { clan };
  fail = true;
  await ctx.run();
  await events.collect(interaction('member', 'clan-leave:confirm'));
  assert.equal(errors.length, 1);
  assert.match(edits.at(-1).content, /could not DM/);
});

test('clan leave rejects a confirmation for a previous clan', () => {
  const db = new Database(':memory:');
  try {
    let clan = { id: 2, leader_id: 'owner' };
    const ctx = vm.createContext({ db, getPlayerClan: () => clan });
    vm.runInContext(extract(dbSource, 'function leaveClan(', '\nfunction kickClanMember('), ctx);
    assert.equal(ctx.leaveClan('member', 1).error, 'clan_changed');
    clan = { id: 1, leader_id: 'member' };
    assert.equal(ctx.leaveClan('member', 1).error, 'leader');
  } finally {
    db.close();
  }
});

test('Balldex resolves form names and regular, shiny and Golden Dex numbers to shared species progress', async () => {
  const { getPokemonDexNumbers, getGoldenDexNumber } = require('../pokemon-dex-numbers');
  const forms = require('../data/pokemon-catalog.json');
  const replies = [];
  const user = { id: 'user', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const ctx = vm.createContext({
    command: 'bd', args: [], PREFIX: '.', EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    db: { prepare: (sql) => ({ all: () => sql.includes('is_default = 1') ? forms.filter((form) => form.is_default) : forms }) },
    getPokemonDexNumbers, getGoldenDexNumber,
    findPokemonForms: (query) => forms.filter((form) => form.name.toLowerCase().includes(query.toLowerCase())),
    BALLDEX_BALLS: [
      { key: 'pb', locked: 'locked', unlocked: 'unlocked' },
      { key: 'gb', locked: 'locked', unlocked: 'unlocked' },
    ],
    getBallDexCaughtMap: () => new Map([[658, new Set(['pb'])], [37, new Set(['gb'])]]),
    getPokemonSpriteEmoji: () => '',
    message: { author: user, mentions: { users: { first: () => null } },
      reply: async (payload) => {
        replies.push(payload);
        return { createMessageComponentCollector: () => ({ on: () => {} }) };
      } },
  });
  vm.runInContext(
    extract(indexSource, 'function resolvePokemonForm(', '\nfunction getHuntTargetSprite(')
      + '\n' + extract(indexSource, 'function getPokemonFormDexNumber(', '\nfunction findBossCoinTemplate(')
      + '\n' + extract(indexSource, 'function formatBallDexRow(', '\nfunction getBallDexIconsForCatch('),
    ctx
  );
  vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'balldex' ||", "\n    if (command === '")} }`, ctx);
  const run = async (...args) => { ctx.args = args; await ctx.run(); return replies.at(-1); };
  for (const query of [['7540'], ['7541'], ['Greninja', 'Ash']]) {
    const response = await run(...query);
    assert.equal(response.embeds.length, 1);
    assert.match(response.embeds[0].toJSON().description, /\*\*Greninja Ash #7540\*\* unlockedlocked `\[1\/2\]`/);
    assert.match(response.embeds[0].toJSON().description, /All forms and variants share species progress/);
  }
  const base = await run('658');
  assert.match(base.embeds[0].toJSON().description, /\*\*Greninja #658\*\* unlockedlocked `\[1\/2\]`/);
  const regional = await run('7719');
  assert.match(regional.embeds[0].toJSON().description, /\*\*Alolan Vulpix #/);
  assert.match(regional.embeds[0].toJSON().description, /lockedunlocked `\[1\/2\]`/);
  assert.match(await run('999999999'), /No Pokémon found/);
  assert.match((await run('status')).embeds[0].toJSON().description, /Completed balldexes/);
  const allPokemon = await run();
  assert.equal(allPokemon.embeds.length, 1);
  assert.equal((allPokemon.embeds[0].toJSON().description.match(/\*\*[^*]+ #\d+\*\*/g) || []).length, 6);
});

test('spawn Balldex progress includes the Pokémon sprite and caught ball count', () => {
  const ctx = vm.createContext({
    BALLDEX_BALLS: [
      { key: 'pb', locked: 'pb-locked', unlocked: 'pb-unlocked' },
      { key: 'gb', locked: 'gb-locked', unlocked: 'gb-unlocked' },
    ],
    db: { prepare: () => ({ all: () => [{ species_id: 12, caught_ball: 'pb' }] }) },
    getPokemonSpriteEmoji: () => '<:7973:1568037632376569968>',
  });
  vm.runInContext(
    extract(indexSource, 'function getBallDexCaughtMap(', '\nfunction getBallDexIconsForCatch(')
      + '\n' + extract(indexSource, 'function getBallDexProgressDisplay(', '\nconst HELD_ITEM_EMOJI'),
    ctx
  );
  assert.equal(
    ctx.getBallDexProgressDisplay('trainer', { speciesId: 12, name: 'Walking Wake' }),
    '**Ball Dex:** <:7973:1568037632376569968> pb-unlockedgb-locked `[1/2]`'
  );
});

test('collection commands resolve normal, shiny and Golden Dex numbers to the correct variants', async () => {
  const { getPokemonDexNumbers, getGoldenDexNumber } = require('../pokemon-dex-numbers');
  const { parseAmount } = require('../amounts');
  const forms = require('../data/pokemon-catalog.json')
    .filter((pokemon) => ['bulbasaur', 'vulpix-alola'].includes(pokemon.slug));
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT,
      is_default INTEGER, rarity TEXT
    );
    CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER);
    CREATE TABLE global_collections (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER,
      pokemon_name TEXT, buy_price INTEGER, owned_count INTEGER, is_private INTEGER, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, pokemon_id, is_shiny, is_golden)
    );
  `);
  const insertForm = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const form of forms) {
    insertForm.run(form.id, form.species_id, form.species_name, form.name, form.slug, form.is_default, form.rarity);
  }
  db.prepare('INSERT INTO catches VALUES (?, ?, ?, ?, ?)').run('user', 1, 'Bulbasaur', 0, 1);
  const replies = [];
  const spriteRequests = [];
  const ctx = vm.createContext({
    db, command: 'coll', args: [], userId: 'user', PREFIX: '.', EmbedBuilder, parseAmount,
    EMOJIS: { pokecoin: 'coin' }, getPokemonDexNumbers, getGoldenDexNumber,
    getPokemonSpriteEmoji: (pokemon, channel) => {
      spriteRequests.push({ pokemon, channel });
      if (pokemon.slug === 'vulpix-alola' && pokemon.isGolden) return '';
      return `:${pokemon.slug}:${pokemon.isGolden ? 'golden' : pokemon.isShiny ? 'shiny' : 'normal'}:`;
    },
    marketDexNumbersByFormId: null, assertUserId: () => {},
    findPokemonForms: (query) => forms.filter((form) => form.name.toLowerCase().includes(query.toLowerCase())),
    getRarityEmojis: () => '',
    message: { channel: { id: 'channel' }, author: { id: 'user', username: 'Trainer' }, mentions: { users: { first: () => null } },
      reply: async (payload) => { replies.push(payload); return payload; } },
  });
  vm.runInContext(extract(indexSource, 'function resolvePokemonForm(', '\nfunction getHuntTargetSprite(')
    + '\n' + extract(indexSource, 'function getDexQueryMarketVariant(', '\nfunction getPokemonFormDexNumber(')
    + '\n' + extract(indexSource, 'function getDexNumbersByFormId(', '\nfunction getPokemonSpriteDexNumber(')
    + '\n' + extract(indexSource, 'function getCollectionDexNumber(', '\nfunction '), ctx);
  vm.runInContext(extract(dbSource, 'function getUserRegisteredCollections(', '\nfunction setGiveawayChannel('), ctx);
  vm.runInContext(`async function collection() { ${extract(indexSource, "    if (command === 'collection' ||", "\n    if (command === 'token'")} }`, ctx);
  const run = async (...args) => { ctx.args = args; await ctx.collection(); return replies.at(-1); };
  assert.match(await run('update', 'all'), /no collections registered/);
  await run('register', '9001');
  assert.match(replies.at(-1), /Golden Bulbasaur/);
  await run('register', 'golden', 'bulbasaur');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM global_collections').get().n, 1);
  await run('register', '001');
  await run('register', '1001');
  await run('register', '7719');
  const rows = db.prepare('SELECT pokemon_id, is_shiny, is_golden FROM global_collections ORDER BY id').all();
  assert.deepEqual(rows, [
    { pokemon_id: 1, is_shiny: 0, is_golden: 1 },
    { pokemon_id: 1, is_shiny: 0, is_golden: 0 },
    { pokemon_id: 1, is_shiny: 1, is_golden: 0 },
    { pokemon_id: 10103, is_shiny: 0, is_golden: 1 },
  ]);
  await run('register', 'golden', '9001');
  await run('register', 'golden', '9001', '20k');
  assert.equal(db.prepare('SELECT buy_price FROM global_collections WHERE pokemon_id = 1 AND is_golden = 1').get().buy_price, 20000);
  await run('register', 'shiny', '1001');
  assert.match(replies.at(-1), /Shiny Bulbasaur/);
  await run('update', '9001', '25k');
  assert.equal(db.prepare('SELECT buy_price FROM global_collections WHERE pokemon_id = 1 AND is_golden = 1').get().buy_price, 25000);
  const viewed = await run('view', '9001');
  const description = viewed.embeds[0].toJSON().description;
  assert.match(description, /#9001 Golden Bulbasaur/);
  assert.match(description, /Count: `1`/);
  const insertCatch = db.prepare('INSERT INTO catches VALUES (?, ?, ?, ?, ?)');
  insertCatch.run('user', 1, 'Bulbasaur', 0, 0);
  insertCatch.run('user', 1, 'Bulbasaur', 0, 0);
  insertCatch.run('user', 1, 'Shiny Bulbasaur', 1, 0);
  insertCatch.run('other', 1, 'Bulbasaur', 0, 0);
  db.prepare("DELETE FROM catches WHERE user_id = 'user' AND pokemon_id = 1 AND is_golden = 1").run();
  db.prepare("UPDATE global_collections SET updated_at = '2000-01-01 00:00:00' WHERE user_id = 'user'").run();
  const updated = await run('update', 'all');
  assert.equal(updated.embeds.length, 1);
  const updateEmbed = updated.embeds[0].toJSON();
  assert.equal(updateEmbed.title, '🔄 Global Collection Updated');
  assert.equal(updateEmbed.footer.text, '4 collections updated');
  assert.equal(updateEmbed.thumbnail, undefined);
  assert.deepEqual(updateEmbed.description.split('\n'), [
    ':bulbasaur:golden: **#9001 Golden Bulbasaur** — **1** → **0**',
    ':bulbasaur:normal: **#1 Bulbasaur** — **0** → **2**',
    ':bulbasaur:shiny: **#1001 Shiny Bulbasaur** — **0** → **1**',
    ':vulpix-alola:normal: **#7719 Golden Alolan Vulpix** — **0** → **0**',
  ]);
  assert.deepEqual(spriteRequests.map(({ pokemon }) => [pokemon.pokemon_id, pokemon.slug, pokemon.dex_number, pokemon.isShiny, pokemon.isGolden]), [
    [1, 'bulbasaur', 9001, false, true], [1, 'bulbasaur', 1, false, false],
    [1, 'bulbasaur', 1001, true, false], [10103, 'vulpix-alola', 7719, false, true],
    [10103, 'vulpix-alola', undefined, false, false],
  ]);
  assert.ok(spriteRequests.every(({ channel }) => channel.id === 'channel'));
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM global_collections WHERE updated_at <> '2000-01-01 00:00:00'").get().n === 4);
  const unchanged = await run('update', 'all');
  assert.equal(unchanged.embeds.length, 1);
  assert.deepEqual(unchanged.embeds[0].toJSON().description.split('\n').map((line) => line.split(' — ')[1]),
    ['**0** → **0**', '**2** → **2**', '**1** → **1**', '**0** → **0**']);
  await run('private', '9001');
  assert.equal(db.prepare('SELECT is_private FROM global_collections WHERE pokemon_id = 1 AND is_golden = 1').get().is_private, 1);
  await run('delete', '9001');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM global_collections WHERE pokemon_id = 1').get().n, 2);
  for (let id = 2; id <= 13; id += 1) {
    insertForm.run(id, id, `Batch${id}`, `Batch${id}`, `batch-${id}`, 1, 'Common');
    assert.equal(ctx.registerCollection('user', id, `Batch${id}`, null), true);
  }
  const beforeBatch = replies.length;
  await run('update', 'all');
  const batches = replies.slice(beforeBatch);
  assert.deepEqual(batches.map((batch) => batch.embeds.length), [1]);
  assert.equal(batches[0].embeds[0].toJSON().description.split('\n').length, 15);
  assert.equal(batches[0].embeds[0].toJSON().footer.text, '15 collections updated');
  db.close();
});

test('collection count migration snapshots existing registrations without overwriting later counts', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE global_collections (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
      CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
      INSERT INTO global_collections VALUES ('user', 1, 0, 0), ('user', 1, 1, 0), ('other', 1, 0, 0);
      INSERT INTO catches VALUES ('user', 1, 0, 0), ('user', 1, 0, 0), ('user', 1, 1, 0), ('other', 1, 0, 0);
    `);
    const ctx = vm.createContext({ db });
    vm.runInContext(extract(dbSource, 'function ensureColumns(', '\ndb.exec('), ctx);
    const migrate = extract(dbSource, "ensureColumns('global_collections'", '\ndb.prepare(`\n  INSERT INTO pokemon_user_seen_counts');
    vm.runInContext(migrate, ctx);
    assert.deepEqual(db.prepare('SELECT user_id, is_shiny, owned_count FROM global_collections ORDER BY rowid').all(), [
      { user_id: 'user', is_shiny: 0, owned_count: 2 },
      { user_id: 'user', is_shiny: 1, owned_count: 1 },
      { user_id: 'other', is_shiny: 0, owned_count: 1 },
    ]);
    db.prepare("INSERT INTO catches VALUES ('user', 1, 0, 0)").run();
    vm.runInContext(migrate, ctx);
    assert.equal(db.prepare("SELECT owned_count FROM global_collections WHERE user_id = 'user' AND is_shiny = 0").get().owned_count, 2);
  } finally {
    db.close();
  }
});

test('swap names and variant dex numbers select the same owned variant', () => {
  const { getPokemonDexNumbers, getGoldenDexNumber, isGoldenDexNumber, isGoldenFormSupported } = require('../pokemon-dex-numbers');
  const forms = require('../data/pokemon-catalog.json').filter((pokemon) => pokemon.slug === 'umbreon');
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('user', NULL);
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT, is_default INTEGER, rarity TEXT);
      CREATE TABLE catches (id INTEGER, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER, in_team INTEGER);
      INSERT INTO catches VALUES (1, 'user', 197, 'Umbreon', 0, 0, 0),
        (2, 'user', 197, 'Umbreon', 1, 0, 0), (3, 'user', 197, 'Umbreon', 0, 1, 0);
    `);
    const form = forms[0];
    db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(form.id, form.species_id, form.species_name, form.name, form.slug, form.is_default, form.rarity);
    const ctx = vm.createContext({
      db, assertUserId: () => {}, getGoldenDexNumber, isGoldenDexNumber, isGoldenFormSupported,
      getPokemonDexNumbersForForms: () => getPokemonDexNumbers(forms),
      sortedNameWords: (name) => name.toLowerCase().split(/\s+/).sort().join(' '),
    });
    vm.runInContext(extract(dbSource, 'function findOwnedPokemonRows(', '\nfunction findUserPokemonMatches('), ctx);
    for (const [query, id] of [['umbreon', 1], ['197', 1], ['shiny umbreon', 2],
      ['1197', 2], ['golden umbreon', 3], ['9197', 3]]) {
      assert.equal(ctx.findOwnedPokemonRows('user', query)[0]?.id, id, query);
    }
    assert.equal(ctx.findOwnedPokemonRows('user', 'golden 197').length, 0);
    db.exec(`INSERT INTO catches VALUES
      (4, 'user', 197, 'Umbreon', 0, 0, 0),
      (5, 'user', 197, 'Umbreon', 0, 0, 1),
      (6, 'user', 197, 'Umbreon', 1, 0, 0),
      (7, 'user', 197, 'Umbreon', 0, 1, 0)`);
    for (const [query, id] of [['umbreon', 4], ['197', 4], ['shiny umbreon', 6],
      ['1197', 6], ['golden umbreon', 7], ['9197', 7]]) {
      assert.equal(ctx.findOwnedPokemonRows('user', query, { newestNonTeam: true })[0]?.id, id, query);
    }
    db.exec('UPDATE catches SET in_team = 1');
    assert.equal(ctx.findOwnedPokemonRows('user', 'umbreon', { newestNonTeam: true }).length, 0);
    assert.equal(ctx.findOwnedPokemonRows('user', 'umbreon').length, 3);
  } finally { db.close(); }
});

test('release selects only the requested form and variant', async () => {
  const { getPokemonDexNumbers, getGoldenDexNumber, isGoldenDexNumber, isGoldenFormSupported } = require('../pokemon-dex-numbers');
  const forms = require('../data/pokemon-catalog.json')
    .filter((pokemon) => pokemon.slug === 'umbreon' || ['deoxys-normal', 'deoxys-attack'].includes(pokemon.slug));
  const numbers = getPokemonDexNumbers(forms);
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('user', 1);
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT, is_default INTEGER, rarity TEXT);
      CREATE TABLE catches (id INTEGER, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT,
        is_shiny INTEGER, is_golden INTEGER, in_team INTEGER, is_locked INTEGER);
      INSERT INTO catches VALUES
        (1, 'user', 197, 'Umbreon', 'Common', 0, 0, 0, 0),
        (2, 'user', 197, 'Umbreon', 'Common', 0, 0, 0, 0),
        (3, 'user', 197, 'Umbreon', 'Common', 1, 0, 0, 0),
        (4, 'user', 197, 'Umbreon', 'Common', 0, 1, 0, 0),
        (5, 'user', 197, 'Umbreon', 'Common', 0, 0, 1, 0),
        (6, 'user', 197, 'Umbreon', 'Common', 0, 0, 0, 1),
        (7, 'user', 386, 'Deoxys', 'Common', 0, 0, 0, 0),
        (8, 'user', 10001, 'Deoxys Attack', 'Common', 0, 0, 0, 0);
    `);
    const insertForm = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const form of forms) {
      insertForm.run(form.id, form.species_id, form.species_name, form.name, form.slug, form.is_default, form.rarity);
    }
    let released = [];
    const ctx = vm.createContext({
      db, userId: 'user', PREFIX: '.', message: { author: { username: 'user' }, reply: (value) => value },
      getGoldenDexNumber, isGoldenDexNumber, isGoldenFormSupported,
      getPokemonDexNumbersForForms: () => numbers,
      sortedNameWords: (name) => name.toLowerCase().split(/\s+/).sort().join(' '),
      getDisplayRarity: (rarity, name, shiny) => shiny ? 'Shiny' : rarity,
      releaseCatchIds: (_userId, ids) => {
        released = Array.from(ids);
        return { released: ids, skipped: {}, rotomDrops: [] };
      },
      createReleaseAnnouncement: () => 'released',
    });
    vm.runInContext(extract(dbSource, 'function findOwnedPokemonRows(', '\nfunction findUserPokemonMatches('), ctx);
    vm.runInContext(extract(indexSource, 'function getReleaseProtectionReason(', '\nfunction getReleaseLockCatches('), ctx);
    const source = indexSource.replace(/\r\n/g, '\n');
    const numberAndAmount = extract(source, "      if (subcommand === 'number') {", "\n      if (!args.length) {");
    const single = extract(source, "      const query = args.join(' ').trim();\n      const matching = findOwnedPokemonRows", "\n    }\n\n    if (command === 'incense'");
    vm.runInContext(`async function run(args) { const subcommand = args[0]?.toLowerCase(); ${numberAndAmount} ${single} }`, ctx);
    const check = async (args, expected) => {
      released = [];
      await ctx.run(args);
      assert.deepEqual(released, expected, args.join(' '));
    };
    await check(['umbreon'], [2]);
    await check(['umbreon', '3'], [2, 1]);
    await check(['197'], [2]);
    await check(['1197'], [3]);
    await check(['shiny', 'umbreon'], [3]);
    await check(['golden', 'umbreon'], []);
    await check(['9197'], []);
    await check(['number', '197', '3'], [1, 2]);
    await check(['number', '1197'], []);
    await check(['number', '386', '2'], [7]);
    await check(['number', String(numbers.get(10001).dexNumber)], [8]);
  } finally { db.close(); }
});

test('swap only looks up rare reward forms after successful rolls', () => {
  const swapBranch = extract(indexSource, "    if (command === 'swap' || command === 'sw'", "\n    if (command === 'collection'");
  const rolls = extract(swapBranch, '          const exclusiveShinyHits', '\n          const receivedRegularShiny');
  const lookups = [];
  const ctx = vm.createContext({
    SWAP_EXCLUSIVE_SHINIES: [{ name: 'Available' }, { name: 'Patreon', patreonOnly: true },
      { name: 'Removed' }, { name: 'Missing' }],
    SWAP_GOLDEN_EXCLUSIVE: 'Goomy',
    user: { has_patreon: false },
    Math: Object.assign(Object.create(Math), { random: () => 0.1 }),
    findPokemonForms: (name) => {
      lookups.push(name);
      return name === 'Missing' ? [] : [{ id: name, species_name: name, is_default: 1 }];
    },
    isPokemonVariantRemoved: (id) => id === 'Removed' || id === 'Goomy',
  });
  vm.runInContext(`function run(shinyChance, goldenChance) {
    ${rolls}
    return { exclusiveShinyHits, exclusiveShiny, receivedGolden };
  }`, ctx);
  let result = ctx.run(0, 0);
  assert.equal(lookups.length, 0);
  assert.equal(result.exclusiveShiny, null);
  assert.equal(result.receivedGolden, false);
  result = ctx.run(1, 1);
  assert.deepEqual(lookups, ['Available', 'Removed', 'Missing', 'Goomy']);
  assert.equal(result.exclusiveShinyHits.length, 1);
  assert.equal(result.exclusiveShiny.name, 'Available');
  assert.equal(result.receivedGolden, false);
  ctx.isPokemonVariantRemoved = () => false;
  assert.equal(ctx.run(1, 1).receivedGolden, true);
});

test('swap rejects a variant prefix with any numeric dex input', async () => {
  const swapBranch = extract(indexSource, "    if (command === 'swap' || command === 'sw'", "\n    if (command === 'collection'");
  const guard = extract(swapBranch, '        const pokemonName = args.join', '\n        if (!pokemonName');
  const ctx = vm.createContext({ args: [], PREFIX: '.', message: { reply: async (text) => text } });
  vm.runInContext(`async function checkSwapInput() { ${guard}\n return 'accepted'; }`, ctx);
  for (const input of ['golden 197', 'golden 9197', 'shiny 1197']) {
    ctx.args = input.split(' ');
    assert.match(await ctx.checkSwapInput(), /variant Pokédex number/);
  }
  for (const input of ['golden umbreon', '9197', '197']) {
    ctx.args = input.split(' ');
    assert.equal(await ctx.checkSwapInput(), 'accepted');
  }
});

test('released and swapped Pokémon credit each open chamber atomically', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('user', NULL);
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_id INTEGER);
      INSERT INTO pokemon_forms VALUES (1, 150), (2, 42);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT,
        rarity TEXT, is_shiny INTEGER, is_golden INTEGER, in_team INTEGER, is_locked INTEGER, is_fav INTEGER);
      INSERT INTO catches VALUES (1, 'user', 1, 'Mewtwo', 'Common', 0, 0, 0, 0, 0),
        (2, 'user', 1, 'Mewtwo', 'Common', 0, 0, 0, 0, 0),
        (3, 'user', 1, 'Mewtwo', 'Common', 1, 0, 0, 0, 0),
        (4, 'user', 1, 'Mewtwo', 'Common', 0, 1, 0, 0, 0),
        (5, 'user', 1, 'Mewtwo', 'Common', 0, 0, 0, 1, 0),
        (6, 'user', 2, 'Other', 'Common', 0, 0, 0, 0, 0);
      CREATE TABLE mega_chambers (user_id TEXT, chamber_key TEXT, sacrifices INTEGER, clears INTEGER,
        PRIMARY KEY (user_id, chamber_key));
      INSERT INTO mega_chambers VALUES ('user', 'x', 7, 2);
    `);
    let paymentWorks = true;
    const ctx = vm.createContext({
      db, userId: 'user', now: 1,
      CHAMBER_CONFIG: { x: { key: 'x', pokemonId: 150 }, y: { key: 'y', pokemonId: 150 }, closed: { key: 'closed', pokemonId: 150 } },
      isChamberOpen: (chamber) => chamber.key !== 'closed',
      getReleaseProtectionReason: (pokemon) => pokemon.is_golden ? 'protected' : null,
      getDisplayRarity: () => 'Common', RELEASE_PAYOUTS: { common: 10 },
      grantRotomItemDrops: () => [], getAmuletCoinBoost: () => ({ multiplier: 1 }),
      findOwnedPokemonRows: (_userId, query) => db.prepare('SELECT * FROM catches WHERE id = ?').all(Number(query)),
      getUser: () => ({ coins: 0, swaps_today: 0, last_swap_reset: 0 }),
      getDailyResetDay: () => 0, getUserItems: () => [{ item_name: 'Swap Ticket', amount: 1 }],
      getPatreonPerks: () => ({ swapDiscount: 0, goldenBoost: 0 }),
      getSwapMultiplier: () => 1, isPlayerBonusActive: () => false,
      SWAP_EXCLUSIVE_SHINIES: [], takeUserItem: () => paymentWorks,
      incrementUser: () => {}, trackClanActivity: () => {}, rollSwapRarity: () => 'Common',
      getSwapRewardExcludedSpecies: () => [], getRandomPokemon: () => ({ id: 2 }),
      saveCatch: () => {}, recordPokemonSeen: () => {},
      Math: Object.assign(Object.create(Math), { random: () => 0.9 }),
    });
    vm.runInContext(extract(indexSource, 'function releaseCatchIds(', '\nfunction createReleaseAnnouncement('), ctx);
    const swapBranch = extract(indexSource, "    if (command === 'swap' || command === 'sw'", "\n    if (command === 'collection'");
    vm.runInContext(`function swapForTest(pokemonName) {
      ${extract(swapBranch, '        const result = db.transaction(() => {', '\n        if (result.error === \'pokemon_not_found\')')}
      return result;
    }`, ctx);
    assert.equal(ctx.releaseCatchIds('user', [1, 2, 5, 6]).released.length, 3);
    assert.deepEqual(db.prepare('SELECT chamber_key, sacrifices, clears FROM mega_chambers ORDER BY chamber_key').all(),
      [{ chamber_key: 'x', sacrifices: 9, clears: 2 }, { chamber_key: 'y', sacrifices: 2, clears: 0 }]);
    ctx.swapForTest('3');
    assert.equal(db.prepare("SELECT sacrifices FROM mega_chambers WHERE chamber_key = 'x'").get().sacrifices, 10);
    paymentWorks = false;
    assert.throws(() => ctx.swapForTest('4'), /inventory changed/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catches WHERE id = 4').get().n, 1);
    assert.equal(db.prepare("SELECT sacrifices FROM mega_chambers WHERE chamber_key = 'x'").get().sacrifices, 10);
    paymentWorks = true;
    ctx.swapForTest('4');
    assert.equal(db.prepare("SELECT sacrifices FROM mega_chambers WHERE chamber_key = 'x'").get().sacrifices, 11);
  } finally { db.close(); }
});

test('bulk release batches rewards while preserving per-catch rounding and protections', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER, coins INTEGER, pkc_earned INTEGER);
      INSERT INTO users VALUES ('u', 1, 0, 0);
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER);
      INSERT INTO pokemon_forms VALUES (1, 1);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT,
        rarity TEXT, is_shiny INTEGER, is_golden INTEGER, in_team INTEGER, is_locked INTEGER, is_fav INTEGER);
      CREATE TABLE mega_chambers (user_id TEXT, chamber_key TEXT, sacrifices INTEGER, clears INTEGER, PRIMARY KEY (user_id, chamber_key));
    `);
    const insert = db.prepare("INSERT INTO catches VALUES (?, 'u', 1, 'Bulbasaur', 'Common', 0, 0, 0, 0, 0)");
    db.transaction(() => { for (let id = 1; id <= 2003; id++) insert.run(id); })();
    db.exec('UPDATE catches SET is_locked = 1 WHERE id = 2001; UPDATE catches SET in_team = 1 WHERE id = 2002; UPDATE catches SET is_fav = 1 WHERE id = 2003');
    let boostCalls = 0;
    let paymentCalls = 0;
    let failPayment = true;
    const ctx = vm.createContext({
      db, RELEASE_PAYOUTS: { common: 150 }, getDisplayRarity: () => 'Common',
      getReleaseProtectionReason: () => null, grantRotomItemDrops: () => [],
      getAmuletCoinBoost: () => { boostCalls++; return { multiplier: 1.05 }; },
      CHAMBER_CONFIG: { x: { key: 'x', pokemonId: 1 } }, isChamberOpen: () => true,
      incrementUser: (id, values) => {
        paymentCalls++;
        if (failPayment) throw new Error('payment failed');
        db.prepare('UPDATE users SET coins = coins + ?, pkc_earned = pkc_earned + ? WHERE id = ?')
          .run(values.coins, values.pkc_earned, id);
      },
    });
    vm.runInContext(extract(indexSource, 'function releaseCatchIds(', '\nfunction createReleaseAnnouncement('), ctx);
    const ids = Array.from({ length: 2003 }, (_, index) => index + 1);
    assert.throws(() => ctx.releaseCatchIds('u', ids, { protectFavorites: true }), /payment failed/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catches').get().n, 2003);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mega_chambers').get().n, 0);
    failPayment = false;
    boostCalls = 0;
    paymentCalls = 0;
    const result = ctx.releaseCatchIds('u', ids, { protectFavorites: true });
    assert.equal(result.released.length, 2000);
    assert.equal(result.totalPayout, 2000 * 157);
    assert.deepEqual(db.prepare('SELECT coins, pkc_earned, buddy_catch_id FROM users WHERE id = ?').get('u'),
      { coins: 2000 * 157, pkc_earned: 2000 * 157, buddy_catch_id: null });
    assert.equal(db.prepare('SELECT sacrifices FROM mega_chambers').get().sacrifices, 2000);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catches').get().n, 3);
    assert.equal(boostCalls, 1);
    assert.equal(paymentCalls, 1);
  } finally { db.close(); }
});

test('duplicate release acknowledges confirmation before rechecking eligibility', async () => {
  const rows = [1, 2, 3].map((id) => ({
    id, pokemon_id: 1, name: 'Bulbasaur', rarity: 'Common',
    is_shiny: 0, is_golden: 0, in_team: 0, is_locked: 0, is_favorite: 0,
  }));
  const events = {};
  const order = [];
  let edited;
  const collector = { on: (name, fn) => { events[name] = fn; }, stop: () => {} };
  const ctx = vm.createContext({
    subcommand: 'duplicates', args: ['duplicates'], userId: 'u', PREFIX: '.',
    message: { author: { username: 'Trainer' }, reply: async () => ({ createMessageComponentCollector: () => collector }) },
    db: { prepare: () => ({ all: () => rows.map((row) => ({ ...row })) }) },
    getReleaseProtectionReason: () => null, getDisplayRarity: () => 'Common',
    getAmuletCoinBoost: () => ({ multiplier: 1 }), RELEASE_PAYOUTS: { common: 150 },
    getRarityEmojis: () => '', getTrainerIconEmoji: () => '', EMOJIS: { pokecoin: 'coin' },
    releaseCatchIds: (_userId, ids) => {
      order.push('release');
      assert.deepEqual(Array.from(ids), [2]);
      return { released: [rows[1]], totalPayout: 150, rotomDrops: [] };
    },
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, console,
  });
  vm.runInContext(`async function run() { ${extract(indexSource, "        if (subcommand === 'duplicates') {", '\n        const rarityArg =')} }`, ctx);
  await ctx.run();
  rows[2].is_favorite = 1;
  await events.collect({
    user: { id: 'u' }, customId: 'release-duplicates-confirm',
    deferUpdate: async () => { order.push('deferred'); },
    editReply: async (payload) => { edited = payload; },
  });
  assert.deepEqual(order, ['deferred', 'release']);
  assert.match(edited.content, /1 duplicate Pokémon/);
});

test('daily swap tickets are announced at the start of the swap response', async () => {
  const replies = [];
  const ctx = vm.createContext({
    claimDailySwapTickets: () => 2,
    getUser: () => ({ last_swap_reset: 0, swaps_today: 0 }),
    getDailyResetDay: () => 0,
    getSwapMultiplier: () => 1,
    getNextDailyReset: () => 0,
    getUserItems: () => [],
    getPatreonPerks: () => ({ swapDiscount: 0 }),
    SWAP_GOLDEN_EXCLUSIVE: 'Goomy',
    PREFIX: '.',
    EMOJIS: { golden: '✨', pokecoin: '🪙' },
    EmbedBuilder,
  });
  const swapBranch = extract(indexSource, "    if (command === 'swap' || command === 'sw'", "\n    if (command === 'collection'");
  vm.runInContext(`async function run(message) {
    const command = 'swap'; const args = []; const userId = 'trainer'; ${swapBranch}
  }`, ctx);
  const message = {
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };

  await ctx.run(message);

  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /^You received your daily \[🎟️\]\(https:\/\/discord\.com\/assets\/dde8a9804160342c\.svg\) \*\*2x\*\* swap tokens!/);
  assert.equal(replies[0].embeds.length, 1);
});

test('CatchBot claims award catches without advancing quests for legacy or current runs', async () => {
  const cbBranch = extract(indexSource, "    if (command === 'cb' || command === 'catchbot') {",
    "\n    if (command === '");
  const claimBranch = extract(cbBranch, "      if (subcommand === 'claim') {",
    "\n      if (subcommand && subcommand !== 'status')");
  for (const legacy of [true, false]) {
    let saved = 0;
    let summary;
    const user = { catchbot_end: legacy ? 1 : 0 };
    const ctx = vm.createContext({
      subcommand: 'claim', cb: { running_until: legacy ? 0 : 1, luck_lvl: 0 },
      user, userId: 'user', now: 1000, message: { author: {}, reply: async () => {} }, PREFIX: '.',
      db: { transaction: (fn) => ({ immediate: fn }) },
      getUser: () => user, updateUser: (_id, fields) => Object.assign(user, fields),
      getRoleEncounterBoost: async () => 0, CB_CONFIG: { luck: { getStat: () => 0 } },
      rollCatchbotGoldenExclusive: () => null,
      rollCatchbotSpawn: () => ({ id: 1, name: 'Test', rarity: 'Common', isShiny: false }),
      saveCatch: () => { saved++; }, trackClanActivity: () => {}, incrementUser: () => {},
      isEventOpen: () => false, halloweenEvent: {}, awardCoinsWithBoost: () => ({ finalAmount: 300 }),
      claimCatchbotRun: () => ({ pokemonPerHour: 2, hours: 1, luckLevel: 0 }),
      recordCatchbotResults: () => {},
      sendCatchbotClaimPages: async (_message, _title, _pokemon, text) => { summary = text; },
      announceRareSpawn: async () => {}, announceEventCatch: async () => {},
      advanceQuestProgress: () => { throw new Error('CatchBot must not advance quests'); },
      EMOJIS: { pokecoin: 'coin' }, console,
    });
    vm.runInContext(`async function claim() { ${claimBranch} }`, ctx);
    await ctx.claim();
    assert.equal(saved, legacy ? 4 : 2);
    assert.match(summary, legacy ? /300 PokéCoins/ : /2 Pokémon/);
  }
});

test('Bisharp evolves into Kingambit at level 50', () => {
  const rules = require('../data/pokemon-evolution-rules.json').filter((rule) => rule.fromSpeciesId === 625);
  const row = { form_species: 625, name: 'Bisharp', level: 49, is_shiny: 1 };
  const ctx = vm.createContext({
    db: { transaction: (fn) => ({ immediate: fn }) }, assertUserId: () => {},
    findOwnedPokemonRows: () => [row], friendshipEvolutionRules: new Map(),
    levelEvolutionRules: new Map([[625, rules]]), TIME_LEVEL_EVOLUTIONS: {},
    resolveSpeciesEvolution: (_from, to) => to === 983 ? { name: 'Kingambit' } : null,
    applyPokemonEvolution: (_userId, pokemon, target) => ({ to: target.name, isShiny: Boolean(pokemon.is_shiny) }),
  });
  vm.runInContext(extract(dbSource, 'function evolvePokemonByLevel(', '\nconst moveInfoData'), ctx);
  assert.equal(ctx.evolvePokemonByLevel('user', 'bisharp').requiredLevel, 50);
  row.level = 50;
  assert.equal(ctx.evolvePokemonByLevel('user', 'bisharp').to, 'Kingambit');
  assert.equal(ctx.evolvePokemonByLevel('user', 'bisharp').isShiny, true);
});

test('Pokédex card displays the selected variant Dex number', () => {
  const dexCard = extract(indexSource, 'const dexCard = (pokemon) => {', '\n      const formRows =');
  assert.match(dexCard, /const dexNumber = goldenEntry[\s\S]*?shinyEntry \? shinyDexNumber : regularDexNumber;/);
  assert.match(dexCard, /\{ name: 'Dex Number', value: `#\$\{dexNumber\}`/);
});

test('Pokédex card lays out variant-adjusted base stats in three columns', () => {
  const pokemon = {
    id: 1, species_id: 1, name: 'Bulbasaur', slug: 'bulbasaur', is_default: 1,
    rarity: 'Common', types: '["grass"]', evolution_stage: 0,
    base_atk: 75, base_def: 130, base_hp: 75,
    base_spa: 75, base_spdef: 130, base_spd: 95,
  };
  const ctx = vm.createContext({
    EmbedBuilder, pokemon, goldenEntry: false, shinyEntry: false, userId: 'user',
    message: { channel: {} }, isDexFormReleased: () => true,
    relatedForms: [pokemon],
    dexNumbersByFormId: new Map([[1, { dexNumber: 1, shinyDexNumber: 1001 }]]),
    dexIndexOffset: 1000,
    dexReleases: { goldenFormIds: new Set(), goldenSpeciesIds: new Set([1]) },
    db: { prepare: () => ({ get: () => ({ count: 0 }) }) },
    getGoldenDexNumber: () => 9001,
    getGoldenSpriteUrl: () => 'https://example.com/golden.png',
    getPokemonShowdownSprite: () => 'https://example.com/sprite.png',
    isPokemonVariantRemoved: () => false,
    getRarityColor: () => 0x123456,
    getPokedexEntryEmojis: () => '',
    getDisplayRarity: (rarity) => rarity,
    formatTypes: () => 'Grass',
    EMOJIS: { shiny: 'shiny', golden: 'golden' },
    RARITY_COLORS: { golden: 0xffd700 }, PREFIX: '.',
  });
  vm.runInContext(extract(indexSource, 'function getVariantAdjustedBaseStats(', '\nconst EVENT_EMBED_COLOR'), ctx);
  vm.runInContext(`${extract(indexSource, 'const dexCard = (pokemon) => {', '\n      const formRows =')}
    globalThis.renderDexCard = dexCard;`, ctx);
  for (const [golden, first, second, total] of [
    [false, '⚔️ 75 🛡️ 130 💖 75', '💥 75 🔰 130 ⚡ 95', '580'],
    [true, '⚔️ 95 🛡️ 150 💖 95', '💥 95 🔰 150 ⚡ 115', '700'],
  ]) {
    ctx.goldenEntry = golden;
    const fields = JSON.parse(JSON.stringify(ctx.renderDexCard(pokemon).toJSON().fields));
    assert.deepEqual(fields.slice(-4), [
      { name: '\u200b', value: '\u200b', inline: true },
      { name: 'Atk Def HP', value: first, inline: true },
      { name: 'SpA SpD SPE', value: second, inline: true },
      { name: 'Base Stat Total', value: total, inline: true },
    ]);
  }
  ctx.goldenEntry = false;
  assert.match(ctx.renderDexCard(pokemon).toJSON().description, /shiny variant/);
  ctx.isDexFormReleased = () => false;
  assert.doesNotMatch(ctx.renderDexCard(pokemon).toJSON().description, /shiny variant/);
});

test('sent and claimed gifts display each Pokémon rarity and variant emblem', async () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
    INSERT INTO users VALUES ('sender', NULL);
    CREATE TABLE saved_teams (user_id TEXT, pokemon_ids TEXT, is_defending INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT,
      rarity TEXT, is_shiny INTEGER, is_golden INTEGER, caught_ball TEXT, in_team INTEGER);
    CREATE TABLE pokemon_gifts (sender_id TEXT, sender_catch_id INTEGER);
    INSERT INTO catches VALUES
      (1, 'sender', 1, 'Bulbasaur', 'Common', 0, 0, 'pb', 0),
      (2, 'sender', 2, 'Mewtwo', 'Legendary', 0, 0, 'pb', 0),
      (3, 'sender', 1, 'Bulbasaur', 'Common', 1, 0, 'pb', 0),
      (4, 'sender', 1, 'Bulbasaur', 'Common', 0, 1, 'pb', 0);
  `);
  const gifts = [
    { id: 1, name: 'Bulbasaur', rarity: 'Common', is_shiny: 0, is_golden: 0 },
    { id: 2, name: 'Mewtwo', rarity: 'Legendary', is_shiny: 0, is_golden: 0 },
    { id: 3, name: 'Bulbasaur', rarity: 'Common', is_shiny: 1, is_golden: 0 },
    { id: 4, name: 'Bulbasaur', rarity: 'Common', is_shiny: 0, is_golden: 1 },
  ];
  const replies = [];
  const adminAlerts = [];
  const dms = [];
  const recipient = { id: 'recipient', username: 'Recipient', bot: false };
  recipient.send = async (content) => dms.push(content);
  const ctx = vm.createContext({
    db, PREFIX: '.', console, parseAmount: Number,
    client: { users: { fetch: async () => recipient } },
    getTransferEligibilityError: () => null,
    parseTradeMonInput: (query) => ({ index: Number(query) - 1 }),
    resolveTradeSpec: (spec) => {
      const gift = gifts[spec.index];
      return { form: { id: gift.id === 2 ? 2 : 1, name: gift.name },
        isShiny: Boolean(gift.is_shiny), isGolden: Boolean(gift.is_golden) };
    },
    sendPokemonGift: () => ({}), notifyAdminIfRareGrant: async (...args) => adminAlerts.push(args),
    getRarityEmojis: (rarity, _name, shiny, golden) => golden ? '[golden]' : shiny ? '[shiny]' : `[${rarity}]`,
    claimPokemonGifts: () => gifts.map((gift) => ({ ...gift, sender_id: 'sender' })),
    makeEmbed: (title, description) => ({ title, description }),
    message: { author: { username: 'Sender' }, guild: {},
      mentions: { users: { first: () => recipient } }, reply: async (value) => { replies.push(value); return value; } },
  });
  vm.runInContext(extract(indexSource, 'function getTradeableCatchRows(', '\n// Splits')
    + '\n' + extract(indexSource, 'function getGiftTarget(', '\nasync function handleTrade('), ctx);
  await ctx.handleGift(ctx.message, 'sender',
    ['recipient', '1', 'x', '1', '2', 'x', '1', '3', 'x', '1', '4', 'x', '1']);
  assert.match(replies.at(-1).content, /\[Common\] Bulbasaur/);
  assert.match(replies.at(-1).content, /\[Legendary\] Mewtwo/);
  assert.match(replies.at(-1).content, /\[shiny\] Bulbasaur/);
  assert.match(replies.at(-1).content, /\[golden\] Bulbasaur/);
  assert.equal(dms.length, 1);
  assert.match(dms[0], /received Pokémon gifts from Sender/);
  assert.match(dms[0], /\.gift claim/);
  await ctx.handleGift(ctx.message, 'recipient', ['claim']);
  const claimed = replies.at(-1).embeds[0].description;
  assert.match(claimed, /\[Common\] Bulbasaur/);
  assert.match(claimed, /\[Legendary\] Mewtwo/);
  assert.match(claimed, /\[shiny\] Bulbasaur/);
  assert.match(claimed, /\[golden\] Bulbasaur/);
  assert.equal(adminAlerts.length, 0);
  db.close();
});

test('gift selection protects active-team and buddy Pokémon but allows favorite and saved-team members', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('sender', 4);
      CREATE TABLE saved_teams (user_id TEXT, pokemon_ids TEXT, is_defending INTEGER);
      INSERT INTO saved_teams VALUES
        ('sender', '[1]', 2), ('sender', '[2]', 0), ('sender', '[3]', 1);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT,
        rarity TEXT, is_shiny INTEGER, is_golden INTEGER, caught_ball TEXT, in_team INTEGER, is_fav INTEGER);
      CREATE TABLE pokemon_gifts (sender_id TEXT, sender_catch_id INTEGER);
      INSERT INTO catches VALUES
        (1, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 0),
        (2, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 0),
        (3, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 1),
        (4, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 0),
        (5, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 1, 0);
    `);
    const sent = [];
    const replies = [];
    const recipient = { id: 'recipient', username: 'Recipient', bot: false };
    recipient.send = async () => {};
    const ctx = vm.createContext({
      db, PREFIX: '.', console, parseAmount: Number,
      client: { users: { fetch: async () => recipient } },
      getTransferEligibilityError: () => null,
      parseTradeMonInput: () => ({}),
      resolveTradeSpec: () => ({ form: { id: 20015, name: 'Arceus Ghost' }, isShiny: false, isGolden: false }),
      sendPokemonGift: (_sender, _recipient, id) => { sent.push(id); return {}; },
      notifyAdminIfRareGrant: async () => {}, getRarityEmojis: () => '',
      message: { author: { username: 'Sender' }, guild: {},
        mentions: { users: { first: () => recipient } }, reply: async (value) => replies.push(value) },
    });
    vm.runInContext(extract(indexSource, 'function getTradeableCatchRows(', '\n// Splits')
      + '\n' + extract(indexSource, 'function getGiftTarget(', '\nasync function handleTrade('), ctx);
    await ctx.handleGift(ctx.message, 'sender', ['recipient', 'Arceus', 'Ghost', 'x', '4']);
    assert.match(replies.at(-1), /only have \*\*3\*\* giftable.*active team or set as your buddy/);
    assert.deepEqual(sent, []);
    await ctx.handleGift(ctx.message, 'sender', ['recipient', 'Arceus', 'Ghost', 'x', 'all']);
    assert.deepEqual(sent, [1, 2, 3]);
  } finally { db.close(); }
});

test('gift transfer protects active-team and buddy Pokémon but allows favorites and saved-team members', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('sender', 4);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT,
        rarity TEXT, is_shiny INTEGER, is_golden INTEGER, caught_ball TEXT, in_team INTEGER, is_fav INTEGER,
        hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER);
      INSERT INTO catches VALUES
        (1, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 0, 1, 1, 1, 1, 1, 1),
        (2, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 1, 1, 1, 1, 1, 1, 1),
        (3, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 1, 0, 1, 1, 1, 1, 1, 1),
        (4, 'sender', 20015, 'Arceus Ghost', 'Legendary', 0, 0, 'pb', 0, 0, 1, 1, 1, 1, 1, 1);
      CREATE TABLE saved_teams (user_id TEXT, pokemon_ids TEXT, is_defending INTEGER);
      INSERT INTO saved_teams VALUES ('sender', '[1]', 2), ('sender', '[2]', 0);
      CREATE TABLE pokemon_gifts (id INTEGER PRIMARY KEY, sender_id TEXT, recipient_id TEXT, sender_catch_id INTEGER, pokemon_id INTEGER,
        name TEXT, rarity TEXT, is_shiny INTEGER, is_golden INTEGER, caught_ball TEXT,
        hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER);
      CREATE TABLE pokemon_gift_history (gift_id INTEGER, sender_id TEXT, recipient_id TEXT, name TEXT,
        is_shiny INTEGER, is_golden INTEGER);
    `);
    const ctx = vm.createContext({ db, assertUserId: () => {}, saveCatchStateSnapshot: () => {} });
    vm.runInContext(extract(dbSource, 'function sendPokemonGift(', '\n// kind:'), ctx);
    assert.equal(ctx.sendPokemonGift('sender', 'recipient', 1).giftId, 1);
    assert.equal(ctx.sendPokemonGift('sender', 'recipient', 2).giftId, 2);
    assert.equal(ctx.sendPokemonGift('sender', 'recipient', 3).error, 'in_team');
    assert.equal(ctx.sendPokemonGift('sender', 'recipient', 4).error, 'is_buddy');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pokemon_gifts').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catches WHERE id = 1').get().n, 1);
    assert.equal(db.prepare('SELECT buddy_catch_id FROM users WHERE id = ?').get('sender').buddy_catch_id, 4);
    assert.equal(ctx.sendPokemonGift('sender', 'another-recipient', 1).error, 'already_gifted');
  } finally { db.close(); }
});

function challengerContext(extra = {}) {
  const ctx = vm.createContext({
    NPC_CAMPAIGN: Array.from({ length: 120 }, (_, index) => ({ name: `Campaign ${index + 1}` })),
    NPC_SPECIAL_BATTLES: Array.from({ length: 100 }, (_, index) => ({ name: `Special ${index + 1}` })),
    CHAMBER_ICON_ENTRIES: [], CHAMBER_NPC_ID_START: 600,
    resolvePokemonForm: () => ({ id: 1 }), ...extra,
  });
  vm.runInContext(extract(indexSource, 'const CHALLENGER_STAT_MULTIPLIERS', '\nconst GOLDEN_TIMBURR_EMOJI'), ctx);
  vm.runInContext(extract(indexSource, 'function getNpcChallenge(', '\nfunction formatBattleStatsDate('), ctx);
  return ctx;
}

test('chamber icons have stable 600+ NPC numbers for battle stats', () => {
  const chamber = { name: 'Chamber Master Test', chamberIcon: true, iconEmoji: '<:chamber:1>' };
  const ctx = challengerContext({
    NPC_SPECIAL_BATTLES: [chamber],
    CHAMBER_ICON_ENTRIES: [chamber],
  });
  vm.runInContext('function getChamberNpcId(challenge) { return challenge.chamberIcon ? 600 : null; }', ctx);
  const match = ctx.getBattleStatsChallenge('600');
  assert.ok(match);
  assert.equal(match.challenge, chamber);
  assert.equal(ctx.getNpcNumber(match.index), 600);
});

test('NPC list preserves faction numbers and sorts regional NPCs into slots 171-173', () => {
  const factions = Array.from({ length: 50 }, (_, index) => ({
    factionKey: `faction-${index}`,
    trainer: `Faction Trainer ${index + 1}`,
    role: 'Grunt',
    pokemon: ['Pikachu'],
    strengthMultiplier: 2,
  }));
  const context = vm.createContext({
    NPC_CAMPAIGN: Array.from({ length: 119 }, (_, index) => ({ name: `Campaign ${index + 1}` })),
    NPC_SPECIAL_BATTLES: [
      { name: 'Volo' },
      { name: 'Corbeau', npcId: 171 },
      { name: 'Serena', npcId: 173 },
      { name: 'Lillie', npcId: 172 },
    ],
    FACTION_NPC_BATTLE_DEFINITIONS: factions,
    FACTION_TEAMS: Object.fromEntries(factions.map(({ factionKey }, index) => [
      factionKey, { name: `Faction ${index + 1}` },
    ])),
    NPC_TRAINER_ICON_EMOJIS: {},
    FACTION_NPC_ROLE_EMOJIS: { Grunt: '' },
    resolvePokemonForm: () => ({ id: 1 }),
    CHALLENGER_DEFINITION_LIST: [],
    CHAMBER_ICON_ENTRIES: [],
    CHAMBER_NPC_ID_START: 600,
  });
  vm.runInContext(
    extract(indexSource, 'const FACTION_NPC_BATTLES =', '\nconst CHALLENGER_STAT_MULTIPLIERS'),
    context
  );
  vm.runInContext(
    extract(indexSource, 'function getNpcChallenge(', '\nfunction formatBattleStatsDate('),
    context
  );

  const numbers = context.getBattleNpcListEntries().map(({ index }) => context.getNpcNumber(index));
  assert.deepEqual(
    JSON.parse(JSON.stringify(numbers.slice(116))),
    Array.from({ length: 57 }, (_, index) => index + 117)
  );
  assert.equal(context.getBattleStatsChallenge('121').challenge, context.NPC_SPECIAL_BATTLES[4]);
  assert.equal(context.getBattleStatsChallenge('170').challenge, context.NPC_SPECIAL_BATTLES[53]);
  assert.equal(context.getBattleStatsChallenge('171').challenge.name, 'Corbeau');
  assert.equal(context.getBattleStatsChallenge('172').challenge.name, 'Lillie');
  assert.equal(context.getBattleStatsChallenge('173').challenge.name, 'Serena');
});

test('faction headquarters and previews render each faction NPC with its current tier and trainer emoji', () => {
  const factionKeys = ['rocket', 'magma', 'aqua', 'galactic', 'plasma', 'flare', 'skull', 'yell', 'star'];
  const context = vm.createContext({
    FACTION_TEAMS: Object.fromEntries(factionKeys.map((key) => [key, { name: `Team ${key}` }])),
    NPC_CAMPAIGN: [],
    NPC_SPECIAL_BATTLES: [],
    resolvePokemonForm: () => ({ id: 1 }),
    getFactionRankIcon: (rank) => `<:faction${rank.toLowerCase()}:1>`,
    resolveFactionServerEmoji: (emoji) => emoji.replace(/:\d+>$/, ':999>'),
  });
  vm.runInContext(
    extract(indexSource, 'const NPC_TRAINER_ICON_EMOJIS =', '\nconst REGIONAL_NPC_TRAINER_ICON_EMOJIS'),
    context
  );
  vm.runInContext(
    extract(indexSource, 'const FACTION_NPC_ROLE_EMOJIS =', '\nconst CHALLENGER_STAT_MULTIPLIERS'),
    context
  );
  vm.runInContext(extract(indexSource, 'function formatFactionNpcs(', 'function getTrainerIconLabel('), context);

  for (const key of factionKeys) {
    const challenges = context.NPC_SPECIAL_BATTLES.filter((entry) => entry.factionKey === key);
    const output = context.formatFactionNpcs(key);
    assert.equal(output.split('\n').length, 3, key);
    for (const role of ['Grunt', 'Admin', 'Leader']) {
      assert.match(output, new RegExp(`<:faction${role.toLowerCase()}:1> ${role}:`), key);
    }
    for (const challenge of challenges) {
      const trainer = challenge.name.split('—').pop().trim();
      assert.ok(output.includes(`${challenge.iconEmoji.replace(/:\d+>$/, ':999>')} ${trainer}`), trainer);
    }
  }
  assert.match(indexSource, /`\$\{formatFactionNpcs\(team\.id\)\}\\n\\n`/);
  assert.match(indexSource, /\$\{formatFactionNpcs\(team\.id\)\}\\n\\n` \+/);
});

test('battle NPC list omits region labels', async () => {
  const replies = [];
  const factionNpc = {
    name: 'Rocket — Rocket Grunt Male',
    region: 'Factions',
    battleNumber: 121,
  };
  const regionalNpc = {
    name: 'Kanto Gym — Brock',
    region: 'Kanto',
  };
  const context = vm.createContext({
    PREFIX: '.',
    userId: 'user',
    NPC_CAMPAIGN: [],
    NPC_SPECIAL_BATTLES: [factionNpc],
    getLeagueProgress: () => ({ cleared_challenges: 0 }),
    getBattleNpcListEntries: () => [
      { challenge: factionNpc, index: 0, special: true },
      { challenge: regionalNpc, index: 1, special: false },
    ],
    getNpcNumber: () => 121,
    getNpcIconEmojiOrBlank: () => '',
    EmbedBuilder,
    message: { reply: async (payload) => replies.push(payload) },
  });
  const branch = extract(
    indexSource,
    "        if (!requested || firstArg === 'list') {",
    '\n        let npcIndex;'
  );
  vm.runInContext(
    `async function show() {
      const requested = 'list';
      const firstArg = 'list';
      const restArgs = [];
      const progress = getLeagueProgress(userId);
      ${branch}
    }`,
    context
  );
  await context.show();
  const description = replies[0].embeds[0].toJSON().description;
  assert.match(description, /Rocket — Rocket Grunt Male/);
  assert.match(description, /Kanto Gym — Brock/);
  assert.doesNotMatch(description, /— Factions|— Kanto/);
});

test('admin grants and trainers equip challenger icons by displayed NPC number', async () => {
  const unlocked = new Set();
  const replies = [];
  let selected = null;
  const user = { id: 'target' };
  const ctx = challengerContext({
    command: 'admin', subtype: 'icon', action: '', args: [], userId: 'target', battleSub: 'set-icon', PREFIX: '.',
    message: { mentions: { users: { first: () => user } }, reply: async (payload) => replies.push(payload) },
    client: { users: { fetch: async () => user } }, EmbedBuilder, DEFAULT_TRAINER_ICONS: {},
    unlockBattleIcon: (_id, index) => { const added = !unlocked.has(index); unlocked.add(index); return added; },
    removeBattleIcon: (_id, index) => unlocked.delete(index),
    getUnlockedBattleIcons: () => [...unlocked],
    setSelectedBattleIcon: (_id, index) => { selected = index; },
    getNpcIconUrl: () => 'https://example.com/icon.png',
  });
  vm.runInContext(`async function grant() { ${extract(indexSource, "      if (command === 'admin' && (subtype === 'icon'", "\n      if (command === 'admin' && subtype === 'giveaway'")} }`, ctx);
  vm.runInContext(`async function equip() { ${extract(indexSource, "      if (battleSub === 'set-icon'", "\n      if (battleSub === 'exp'")} }`, ctx);
  const definitions = vm.runInContext('CHALLENGER_DEFINITION_LIST', ctx);
  for (const challenge of definitions) {
    ctx.args = ['icon', 'target', String(challenge.challengerId)];
    await ctx.grant();
    const expected = ctx.getBattleStatsChallenge(String(challenge.challengerId)).index;
    assert.ok(unlocked.has(expected), `grant ${challenge.challengerId}`);
    assert.match(replies.at(-1).embeds[0].toJSON().description, new RegExp(challenge.name));
    ctx.args = ['set-icon', String(challenge.challengerId)];
    await ctx.equip();
    assert.equal(selected, expected, `equip ${challenge.challengerId}`);
  }
  const challenger = definitions.find((entry) => entry.challengerId === 200);
  ctx.args = ['icon', 'target', challenger.name];
  await ctx.grant();
  assert.match(replies.at(-1).embeds[0].toJSON().description, /already has/);
  ctx.args = ['icon', 'target', '9999'];
  await ctx.grant();
  assert.match(replies.at(-1), /No battle icon matches/);
  ctx.args = ['icon', 'remove', 'target', String(challenger.challengerId)];
  ctx.action = 'remove';
  await ctx.grant();
  const challengerIndex = ctx.getBattleStatsChallenge(String(challenger.challengerId)).index;
  assert.equal(unlocked.has(challengerIndex), false);
  assert.ok(replies.at(-1).embeds[0].toJSON().description.includes(
    `Removed the **${challenger.name}** battle icon`
  ));
  await ctx.grant();
  assert.ok(replies.at(-1).embeds[0].toJSON().description.includes(
    `does not have the **${challenger.name}** battle icon`
  ));
});

test('admin icon removal resolves chamber icons by NPC id and name', async () => {
  const chamber = { name: 'Chamber Master Harmon', chamberIcon: true };
  const chamberEntries = Array.from({ length: 18 }, (_, index) => ({
    name: `Chamber Trainer ${index + 1}`,
    chamberIcon: true,
  }));
  const scientist = { name: 'Scientist Nick', chamberIcon: true };
  chamberEntries[15] = scientist;
  chamberEntries[17] = chamber;
  const user = { id: 'target' };
  const unlocked = new Set();
  const resolvedIndices = [];
  const replies = [];
  const ctx = challengerContext({
    command: 'admin',
    subtype: 'icon',
    action: 'remove',
    args: [],
    userId: 'admin',
    PREFIX: '.',
    NPC_SPECIAL_BATTLES: [
      ...Array.from({ length: 100 }, (_, index) => ({ name: `Special ${index + 1}` })),
      ...chamberEntries,
    ],
    CHAMBER_ICON_ENTRIES: chamberEntries,
    CHAMBER_NPC_ID_START: 600,
    getChamberNpcId: (entry) => 600 + chamberEntries.indexOf(entry),
    message: { mentions: { users: { first: () => user } }, reply: async (payload) => replies.push(payload) },
    client: { users: { fetch: async () => user } },
    EmbedBuilder,
    removeBattleIcon: (_id, index) => {
      resolvedIndices.push(index);
      return unlocked.delete(index);
    },
    getNpcIconUrl: () => 'https://example.com/icon.png',
  });
  vm.runInContext(`async function remove() { ${extract(indexSource, "      if (command === 'admin' && (subtype === 'icon'", "\n      if (command === 'admin' && subtype === 'giveaway'")} }`, ctx);

  const chamberIndex = ctx.getBattleStatsChallenge('617').index;
  unlocked.add(chamberIndex);
  ctx.args = ['icon', 'remove', 'target', '617'];
  await ctx.remove();
  assert.equal(resolvedIndices.at(-1), chamberIndex);
  assert.ok(replies.at(-1).embeds[0].toJSON().description.includes('Chamber Master Harmon'));

  unlocked.add(chamberIndex);
  ctx.args = ['icon', 'remove', 'target', 'Chamber Master Harmon'];
  await ctx.remove();
  assert.equal(resolvedIndices.at(-1), chamberIndex);
  assert.ok(replies.at(-1).embeds[0].toJSON().description.includes('Chamber Master Harmon'));

  const scientistIndex = ctx.getBattleStatsChallenge('Chamber Scientist Nick').index;
  assert.equal(ctx.getNpcNumber(scientistIndex), 615);
  unlocked.add(scientistIndex);
  ctx.args = ['icon', 'remove', 'target', 'Chamber Scientist Nick'];
  await ctx.remove();
  assert.equal(resolvedIndices.at(-1), scientistIndex);
  assert.ok(replies.at(-1).embeds[0].toJSON().description.includes('Scientist Nick'));
});

test('battle icon list shows only unlocked trainer icons', async () => {
  const replies = [];
  const ctx = vm.createContext({
    args: ['icons'],
    battleSub: 'icons',
    userId: '123',
    PREFIX: '.',
    EmbedBuilder,
    DEFAULT_TRAINER_ICONS: {
      brendan: { emoji: '<:brendan:1>' },
      may: { emoji: '<:may:2>' },
    },
    message: {
      author: { username: 'Trainer' },
      mentions: { users: { first: () => null } },
      reply: async (payload) => replies.push(payload),
    },
    getUnlockedBattleIcons: () => [0, 1],
    getSelectedBattleIcon: () => null,
    getNpcIconEmojiOrBlank: (index) => index === 0 ? '<:corbeau:3>' : '<:falkner:4>',
    getNpcTrainerName: (index) => index === 0 ? 'Corbeau' : 'Falkner',
    getNpcNumber: (index) => index === 0 ? 171 : 14,
    getBattleIconRank: () => 2,
    getNpcIconUrl: () => 'https://example.com/icon.png',
  });
  const branch = extract(
    indexSource,
    "      if (battleSub === 'icons' || battleSub === 'icon') {",
    "\n      if (battleSub === 'set-icon'"
  );
  vm.runInContext(`async function showIcons() { ${branch} }`, ctx);
  await ctx.showIcons();
  const embed = replies[0].embeds[0].toJSON();
  assert.match(embed.description, /<:corbeau:3> <:falkner:4>/);
  assert.doesNotMatch(embed.description, /171|Corbeau|14|Falkner/);
  assert.equal(embed.footer.text, 'Icons are shown by trainer icon.');
});

test('lb icon reports a mentioned user\'s icon count and global rank', async () => {
  const replies = [];
  const target = { id: '12345678901234567' };
  const ctx = vm.createContext({
    command: 'lb',
    args: ['icon', `<@${target.id}>`],
    userId: 'self',
    PREFIX: '.',
    EmbedBuilder,
    message: {
      mentions: { users: { first: () => target } },
      reply: async (payload) => replies.push(payload),
    },
    getUnlockedBattleIcons: (userId) => userId === target.id ? [0, 3, 5] : [],
    getBattleIconRank: (userId) => userId === target.id ? 8 : 1,
  });
  const branch = extract(
    indexSource,
    "    if (command === 'lb' && args[0]?.toLowerCase() === 'icon') {",
    "\n    if (command === 'leaderboard' ||"
  );
  vm.runInContext(`async function checkIcon() { ${branch} }`, ctx);
  await ctx.checkIcon();
  const description = replies[0].embeds[0].toJSON().description;
  assert.match(description, new RegExp(`<@${target.id}> has \\*\\*3\\*\\* battle icons`));
  assert.match(description, /Global rank: \*\*#8\*\*/);
});

test('battle-exclusive Goldens are limited to .ch challenger NPCs', () => {
  const challenger = { invited: true };
  const ctx = vm.createContext({ CHALLENGER_DEFINITION_LIST: [challenger] });
  vm.runInContext(
    extract(indexSource, 'function canDropBattleGolden(', '\nfor (const challenge of [...NPC_CAMPAIGN'),
    ctx
  );
  assert.equal(ctx.canDropBattleGolden(challenger), true);
  assert.equal(ctx.canDropBattleGolden({ invited: true }), false);
  assert.equal(ctx.canDropBattleGolden({ invited: true, evStat: 'atk' }), false);
  assert.equal(ctx.canDropBattleGolden({ invited: true, expBattle: true }), false);
  assert.equal(ctx.canDropBattleGolden({ invited: false }), false);
});

test('challenger invitation odds use the boosted 1-in-100 rate', async () => {
  const rolls = [0.0099, 0.01];
  const math = Object.create(Math);
  math.random = () => rolls.shift();
  const sent = [];
  const challenger = {
    challengerKey: 'basic-trainer',
    challengerTier: 'basic',
    challengerId: 300,
    iconEmoji: ':trainer:',
    name: 'Trainer',
  };
  const ctx = vm.createContext({
    Math: math,
    CHALLENGER_TIERS: { basic: { label: 'Basic' } },
    pickChallengerInvite: () => challenger,
    addChallengerInvite: () => true,
    EmbedBuilder,
    PREFIX: '.',
    console,
  });
  vm.runInContext(
    extract(indexSource, 'const CHALLENGER_INVITE_CHANCE =', '\nconst CHALLENGER_TIERS')
      + extract(indexSource, 'async function maybeSendChallengerInvite(', '\nfunction buildChallengerListEmbed('),
    ctx
  );
  const message = { channel: { send: async (payload) => sent.push(payload) } };
  await ctx.maybeSendChallengerInvite(message, 'user');
  await ctx.maybeSendChallengerInvite(message, 'user');
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].toJSON().title, /Trainer wants to battle/);
});

test('successful Explore catches do not schedule challenger invitations', async () => {
  for (const [counterSource, isExplore, isFishing, expected] of [
    ['explore', true, false, false],
    ['explore', false, false, false],
    [null, true, false, false],
    ['pokemon', false, false, true],
    ['fishing', false, true, true],
    [null, false, false, true],
  ]) {
    const timers = [];
    const invitations = [];
    const message = { channel: {} };
    const catcher = { id: 'trainer' };
    const ctx = vm.createContext({
      counterSource, target: { isExplore }, isFishing, message, catcher, inline: null,
      experienceMessage: '', levelUpMessage: '', successEmbed: {}, buildCatchOutcomeComponents: () => [],
      editEncounter: async () => {}, getActivePromos: () => [],
      setTimeout: (callback, delay) => timers.push({ callback, delay }),
      maybeSendChallengerInvite: (actualMessage, userId) => invitations.push([actualMessage, userId]),
    });
    vm.runInContext(`async function run() { ${extract(indexSource,
      '    if (inline?.onCatch) inline.onCatch(', '\n    return true;')} return true; }`, ctx);
    assert.equal(await ctx.run(), true);
    assert.equal(timers.length, expected ? 1 : 0, `${counterSource}: ${isExplore}`);
    if (expected) {
      assert.equal(timers[0].delay, 3000);
      timers[0].callback();
      assert.deepEqual(invitations, [[message, catcher.id]]);
    } else {
      assert.equal(invitations.length, 0);
    }
  }
});

test('challenger list explains that Explore catches do not trigger invitations', () => {
  const ctx = vm.createContext({
    getChallengerInvites: () => [], CHALLENGER_DEFINITION_LIST: [], CHALLENGER_TIERS: {},
    ...battleRewards, EMOJIS: { golden: 'golden', pokecoin: 'coin' },
    GOLDEN_TIMBURR_EMOJI: 'timburr', PREFIX: '.', EmbedBuilder,
  });
  vm.runInContext(extract(indexSource, 'function buildChallengerListEmbed(', '\nasync function sendLeagueHub('), ctx);
  const embed = ctx.buildChallengerListEmbed({ username: 'Trainer' }, 'trainer').toJSON();
  assert.match(embed.description, /Pokémon or fishing catch has a 1-in-100 chance/);
  assert.match(embed.description, /Explore catches do not/);
  assert.match(embed.description, /7,000–10,000 PokéCoins/);
});

test('challenger quest wins count only their specified invited NPC tiers', () => {
  const recorded = [];
  const ctx = challengerContext({
    challenge: null, userId: 'user', message: { channel: {} },
    advanceQuestProgress: (_id, event) => { recorded.push(event); return []; },
    announceQuestCompletions: () => {},
  });
  vm.runInContext(`function recordVictory() { ${extract(indexSource, '          const normalizedChallengeName =', '\n          log.push(challenge.expBattle')} }`, ctx);
  const definitions = vm.runInContext('CHALLENGER_DEFINITION_LIST', ctx);
  const groups = {
    basic_challenger: [208, 207, 206, 210, 209],
    boss_challenger: [202, 203, 204, 205, 200, 201],
    master_challenger: [211, 212, 213],
  };
  for (const [category, ids] of Object.entries(groups)) {
    for (const id of ids) {
      ctx.challenge = definitions.find((entry) => entry.challengerId === id);
      assert.ok(ctx.challenge, `missing challenger ${id}`);
      ctx.recordVictory();
      assert.deepEqual(Array.from(recorded.at(-1).battleCategories), [category], `challenger ${id}`);
    }
  }
  for (const [name, category] of [['Gym Leader Brock', 'gym_leader'], ['Elite Four Lorelei', 'elite_four'], ['Champion Lance', 'champion']]) {
    ctx.challenge = { name };
    ctx.recordVictory();
    assert.deepEqual(Array.from(recorded.at(-1).battleCategories), [category]);
  }
});

test('cooldown notification modes persist and react to the encounter instead of sending a message', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const timers = [];
  const reactions = [];
  const sent = [];
  const ctx = vm.createContext({
    db, assertUserId: () => {}, console, PREFIX: '.', EMOJIS: { cooldownMachine: 'machine', pokeball: 'ball' },
    slashEncounterCommandIds: new Map([['pokemon', '123456789012345678'], ['fish', '987654321098765432']]),
    cooldownEndsAt: { p: new Map(), f: new Map(), battle: new Map() },
    pokemonCooldownStates: { p: new Map(), f: new Map() },
    getUser: () => ({ cooldown_machine_catch_charges: 0 }),
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: () => {},
  });
  vm.runInContext(extract(dbSource, 'function getCooldownNotificationMode(', '\nfunction getRareSpawnNameHidden('), ctx);
  vm.runInContext(extract(indexSource, 'function scheduleCooldownNotification(', '\nfunction getCooldownReadyTimestamp('), ctx);
  assert.equal(ctx.getCooldownNotificationMode('u'), 'ping');
  ctx.setCooldownNotificationMode('u', 'react');
  assert.equal(ctx.getCooldownNotificationMode('u'), 'react');
  assert.throws(() => ctx.setCooldownNotificationMode('u', 'invalid'), /notification mode/);
  const cooldowns = new Set(['u']);
  const source = { react: async () => reactions.push('command') };
  const spawn = { react: async (emoji) => reactions.push(emoji) };
  const state = ctx.scheduleCooldownNotification(cooldowns, 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'p', source);
  const encounter = vm.createContext({
    cooldownState: state, inline: null, message: { channel: { send: async () => spawn } },
    sendSpawn: null, spawnMessageContent: 'spawn', embed: {}, ballRows: [],
  });
  vm.runInContext(`async function postSpawn() { ${extract(indexSource, '  const spawnMessage = inline', '\n  const buttonCollector = inline')} }`, encounter);
  await encounter.postSpawn();
  assert.equal(timers[0].delay, 1000);
  timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reactions, ['✅']);
  assert.equal(cooldowns.has('u'), false);
  assert.equal(sent.length, 0);
  ctx.getUser = () => ({ cooldown_machine_catch_charges: 1 });
  const machine = ctx.scheduleCooldownNotification(new Set(['u']), 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'p', source);
  machine.notificationMessage = spawn;
  assert.equal(timers.at(-1).delay, 500);
  timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reactions, ['✅', '✅']);
  assert.equal(timers.at(-1).delay, 500);
  ctx.setCooldownNotificationMode('u', 'username');
  ctx.scheduleCooldownNotification(new Set(['u']), 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'battle', source);
  timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(sent[0].content, /\*\*Trainer\*\*/);
  assert.deepEqual(Array.from(sent[0].allowedMentions.parse), []);
  ctx.getUser = () => ({ cooldown_machine_catch_charges: 0, cooldown_machine_fish_charges: 0 });
  ctx.scheduleCooldownNotification(new Set(['u']), 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'p', source);
  timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.at(-1).content, 'ball **Trainer**, your </pokemon:123456789012345678> command is ready!');
  ctx.setCooldownNotificationMode('u', 'ping');
  ctx.scheduleCooldownNotification(new Set(['u']), 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'f', source);
  timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.at(-1).content, '🎣 <@u>, your </fish:987654321098765432> command is ready!');
  assert.deepEqual(Array.from(sent.at(-1).allowedMentions.users), ['u']);
  ctx.getUser = () => ({ cooldown_machine_catch_charges: 1 });
  ctx.scheduleCooldownNotification(new Set(['u']), 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'p', source);
  timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(sent.at(-1).content, /Cooldown Machine is ready.*<\/pokemon:123456789012345678>.*uses 1 charge/);
  ctx.slashEncounterCommandIds.delete('pokemon');
  ctx.getUser = () => ({ cooldown_machine_catch_charges: 0 });
  ctx.scheduleCooldownNotification(new Set(['u']), 'u', 'Trainer',
    { send: async (payload) => sent.push(payload) }, 1000, 'p', source);
  timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(sent.at(-1).content, /`\.p` command is ready/);
  db.close();
});

test('cooldown exemptions skip encounter timers while other users can use Cooldown Machines', () => {
  let now = 10000;
  const user = { cooldown_machine_catch_charges: 1, cooldown_machine_fish_charges: 1 };
  const exemptIds = new Set(['1514082847609061541', '1573782664773767301']);
  const encounterExemptIds = new Set(['1573782664773767301']);
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    COOLDOWN_EXEMPT_USER_IDS: exemptIds,
    ENCOUNTER_COOLDOWN_EXEMPT_USER_IDS: encounterExemptIds,
    catchCooldowns: new Set(), fishCooldowns: new Set(),
    cooldownEndsAt: { p: new Map(), f: new Map(), battle: new Map() },
    pokemonCooldownStates: { p: new Map(), f: new Map() },
    POKEMON_COOLDOWN_MS: 8000, getUser: () => user,
    incrementUser: (_id, changes) => {
      for (const [field, amount] of Object.entries(changes)) user[field] += amount;
    },
    setTimeout: () => ({}), clearTimeout: () => {}, getCooldownNotificationMode: () => 'ping',
    console, PREFIX: '.', EMOJIS: { cooldownMachine: 'machine' },
  });
  vm.runInContext(extract(indexSource, 'function isCooldownExemptUser(', '\nconst catchCooldowns'), ctx);
  vm.runInContext(extract(indexSource, 'function scheduleCooldownNotification(', '\nasync function fetchPokemonAbilities('), ctx);
  const message = { author: { username: 'Admin' }, channel: {} };
  for (const id of encounterExemptIds) {
    assert.equal(ctx.startPokemonCooldown(message, id).exempt, true);
    assert.equal(ctx.catchCooldowns.has(id), false);
  }
  const restoredId = '1514082847609061541';
  assert.equal(ctx.isCooldownExemptUser(restoredId), true);
  assert.equal(ctx.isEncounterCooldownExemptUser(restoredId), false);
  assert.ok(ctx.startPokemonCooldown(message, restoredId));
  assert.equal(ctx.catchCooldowns.has(restoredId), true);
  const removedId = '537500331953881088';
  assert.equal(ctx.isCooldownExemptUser(removedId), false);
  assert.equal(ctx.isEncounterCooldownExemptUser(removedId), false);
  assert.ok(ctx.startPokemonCooldown(message, removedId));
  assert.equal(ctx.catchCooldowns.has(removedId), true);

  const id = 'ordinary';
  assert.ok(ctx.startPokemonCooldown(message, id));
  now += 3999;
  assert.equal(ctx.startPokemonCooldown(message, id), null);
  assert.equal(user.cooldown_machine_catch_charges, 1);
  now += 1;
  assert.ok(ctx.startPokemonCooldown(message, id));
  assert.equal(user.cooldown_machine_catch_charges, 0);
  assert.equal(ctx.startPokemonCooldown(message, id), null);
  now += 8000;
  assert.ok(ctx.startPokemonCooldown(message, id));

  ctx.fishCooldowns.add(id);
  ctx.scheduleCooldownNotification(ctx.fishCooldowns, id, 'Admin', {}, 20000, 'f', message);
  now += 9999;
  assert.equal(ctx.consumeCooldownMachineForEarlyUse(id, 'f', ctx.fishCooldowns), false);
  now += 1;
  assert.equal(ctx.consumeCooldownMachineForEarlyUse(id, 'f', ctx.fishCooldowns), true);
  assert.equal(user.cooldown_machine_fish_charges, 0);
});

test('cooldown toggle offers all three modes and only its owner can change them', async () => {
  let mode = 'ping';
  const events = {};
  const replies = [];
  const ctx = vm.createContext({
    command: 'toggle', args: ['cooldown'], userId: 'u', PREFIX: '.',
    getCooldownNotificationMode: () => mode,
    setCooldownNotificationMode: (_id, selected) => { mode = selected; },
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, console,
    message: { reply: async (payload) => {
      replies.push(payload);
      return { createMessageComponentCollector: () => ({ on: (name, fn) => { events[name] = fn; } }),
        edit: async () => {} };
    } },
  });
  vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'toggle') {", "\n    if (command === 'perks'")} }`, ctx);
  await ctx.run();
  assert.deepEqual(replies[0].components[0].toJSON().components.map((button) => button.label), ['Ping', 'Username', 'React']);
  const denied = [];
  await events.collect({ user: { id: 'other' }, customId: 'toggle_cooldown_mode:react',
    reply: async (payload) => denied.push(payload) });
  assert.equal(mode, 'ping');
  assert.match(denied[0].content, /Only the user/);
  let updated;
  await events.collect({ user: { id: 'u' }, customId: 'toggle_cooldown_mode:react',
    update: async (payload) => { updated = payload; } });
  assert.equal(mode, 'react');
  assert.match(updated.embeds[0].toJSON().description, /\*\*react\*\*/);
});

test('World Boss reminder is scheduled 20 seconds before battle and is sent only once per server', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const timers = [];
  const sent = [];
  const boss = { id: 7, name: 'Eternamax Eternatus', registration_ends_at: Date.now() + 120000 };
  let activeBoss = boss;
  const ctx = vm.createContext({
    db, console, Date, WORLD_BOSS_GUILD_ID: 'guild', WORLD_BOSS_PING_ROLE_ID: 'boss-role',
    ETERNAMAX_PING_ROLE_ID: 'eternamax-role',
    client: { channels: { fetch: async () => ({ guildId: 'guild', isTextBased: () => true,
      send: async (payload) => sent.push(payload) }) } },
    getActiveWorldBoss: () => activeBoss,
    getWorldBossAnnouncementPosts: () => [{ guild_id: 'guild', channel_id: 'channel' }],
    setTimeout: (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; },
    clearTimeout: () => {}, updateWorldBossAnnouncement: async () => {}, createWorldBossEmbed: () => ({}),
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossPingRoles(', '\nasync function postWorldBossAnnouncementToChannel('), ctx);
  vm.runInContext(extract(indexSource, 'const WORLD_BOSS_PROGRESS_INTERVAL_MS', '\n// Coalesces public boss HP refreshes'), ctx);
  ctx.scheduleWorldBossRegistrationClose(boss);
  assert.ok(timers[0].delay <= 100000 && timers[0].delay > 99000);
  timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  await ctx.remindWorldBossRegistrationClosing(boss);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /<@&boss-role> <@&eternamax-role>/);
  assert.ok(sent[0].content.includes(`The battle against **${boss.name}** begins <t:${Math.floor(boss.registration_ends_at / 1000)}:R>!`));
  assert.doesNotMatch(sent[0].content, /registration closes/i);
  assert.deepEqual(Array.from(sent[0].allowedMentions.roles), ['boss-role', 'eternamax-role']);
  activeBoss = null;
  await ctx.remindWorldBossRegistrationClosing({ ...boss, id: 8 });
  assert.equal(sent.length, 1);
  db.close();
});

test('World Boss spawn announcement pings the configured roles', async () => {
  const sent = [];
  const savedPosts = [];
  const channel = {
    id: 'channel',
    guildId: 'guild',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      sent.push(payload);
      return { id: 'post' };
    },
  };
  const ctx = vm.createContext({
    client: { user: {} },
    PermissionsBitField,
    WORLD_BOSS_GUILD_ID: 'guild',
    WORLD_BOSS_PING_ROLE_ID: 'boss-role',
    ETERNAMAX_PING_ROLE_ID: 'eternamax-role',
    createWorldBossEmbed: () => ({}),
    setWorldBossAnnouncementPost: (...args) => savedPosts.push(args),
  });
  vm.runInContext(
    extract(indexSource, 'function getWorldBossPingRoles(', '\nasync function postWorldBossAnnouncementToChannel('),
    ctx
  );
  const channelPost = extract(
    indexSource,
    'async function postWorldBossAnnouncementToChannel(',
    '\nasync function announceWorldBossEverywhere('
  );
  vm.runInContext(channelPost, ctx);

  await ctx.postWorldBossAnnouncementToChannel(
    { id: 'guild', members: { me: {} } },
    channel,
    { id: 7, name: 'Eternamax Eternatus' }
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0].content, '<@&boss-role> <@&eternamax-role>');
  assert.deepEqual(Array.from(sent[0].allowedMentions.roles), ['boss-role', 'eternamax-role']);
  assert.deepEqual(savedPosts, [[7, 'guild', 'channel', 'post']]);
});

test('World Boss announcement edits reuse cached channels and messages', async () => {
  const edited = [];
  let messageFetches = 0;
  const post = { edit: async (payload) => edited.push(payload) };
  const messageCache = new Map();
  const channel = {
    guildId: 'guild',
    isTextBased: () => true,
    messages: {
      cache: messageCache,
      fetch: async (messageId) => {
        messageFetches += 1;
        messageCache.set(messageId, post);
        return post;
      },
    },
  };
  const ctx = vm.createContext({
    client: {
      channels: {
        cache: new Map([['channel', channel]]),
        fetch: async () => { throw new Error('Cached channel should be reused.'); },
      },
    },
    console,
    getWorldBossAnnouncementPosts: () => [
      { guild_id: 'guild', channel_id: 'channel', message_id: 'announcement' },
    ],
  });
  vm.runInContext(
    extract(indexSource, 'async function updateWorldBossAnnouncement(', '\n// Posts the result'),
    ctx
  );
  await ctx.updateWorldBossAnnouncement({ id: 1 }, {});
  await ctx.updateWorldBossAnnouncement({ id: 1 }, {});
  assert.equal(messageFetches, 1);
  assert.equal(edited.length, 2);
});

test('PC dex sort orders displayed numbers across favorites and variants and works with rarity buttons', async () => {
  const entries = [
    { id: 3, pokemon_id: 25, name: 'Pikachu', rarity: 'Common', dex_number: 25, is_favorite: 1, is_shiny: 0, is_golden: 0 },
    { id: 2, pokemon_id: 1, name: 'Bulbasaur', rarity: 'Common', dex_number: 1, is_favorite: 0, is_shiny: 0, is_golden: 0 },
    { id: 1, pokemon_id: 1, name: 'Bulbasaur', rarity: 'Shiny', dex_number: 1001, is_favorite: 0, is_shiny: 1, is_golden: 0 },
  ];
  const events = {};
  const replies = [];
  const edits = [];
  const user = { id: 'u', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
  const panel = { createMessageComponentCollector: () => ({ on: (name, fn) => { events[name] = fn; } }),
    edit: async (payload) => edits.push(payload) };
  const ctx = vm.createContext({
    command: 'pc', args: ['dex'], userId: 'u', adminPcLookup: false, PREFIX: '.',
    message: { author: user, mentions: { users: { first: () => null } },
      reply: async (payload) => { replies.push(payload); return panel; } },
    db: { prepare: (sql) => ({ all: () => sql.includes('FROM catches c') ? entries.map((entry) => ({ ...entry })) : [] }) },
    getDexIndexOffset: () => 1000, getPokemonDexNumbers: () => new Map(),
    getRaritySettings: () => [{ name: 'Common' }, { name: 'Shiny' }],
    getDisplayRarity: (rarity) => rarity, getPokemonSpriteEmoji: () => '',
    RARITY_EMOJIS: {}, MEGA_SPECIES_EMOJIS: {}, EMOJIS: {},
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder, console,
  });
  vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'box' || command === 'pc') {", "\n    if ((command === 'item'")} }`, ctx);
  await ctx.run();
  const initial = replies[0].embeds[0].toJSON();
  assert.match(initial.footer.text, /Sorted by: Dex/);
  assert.ok(initial.fields[0].value.indexOf('0001') < initial.fields[0].value.indexOf('0025'));
  assert.ok(initial.fields[0].value.indexOf('0025') < initial.fields[0].value.indexOf('1001'));
  await events.collect({ user, customId: 'box:rarity:shiny', deferUpdate: async () => {} });
  assert.match(edits[0].embeds[0].toJSON().fields[0].value, /1001/);
  assert.doesNotMatch(edits[0].embeds[0].toJSON().fields[0].value, /0025/);
  await events.collect({ user, customId: 'box:sort', deferUpdate: async () => {} });
  assert.match(edits[1].embeds[0].toJSON().footer.text, /Sorted by: Rarity/);
});

test('PC favorites require ownership of the requested variant', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, name TEXT, slug TEXT, is_default INTEGER);
      INSERT INTO pokemon_forms VALUES (1, 1, 'Bulbasaur', 'bulbasaur', 1);
      CREATE TABLE catches (id INTEGER, user_id TEXT, pokemon_id INTEGER, name TEXT, is_fav INTEGER, is_golden INTEGER, is_shiny INTEGER);
      INSERT INTO catches VALUES (1, 'u', 1, 'Bulbasaur', 0, 1, 0);
    `);
    const user = { id: 'u', username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' };
    const replies = [];
    const ctx = vm.createContext({
      command: 'pc', args: [], userId: 'u', adminPcLookup: false, PREFIX: '.', db, EmbedBuilder,
      message: { author: user, mentions: { users: { first: () => null } }, reply: async (value) => replies.push(value) },
      getUser: () => ({ has_patreon: false }),
      getPokemonDexNumbers: () => new Map([[1, { dexNumber: 1, shinyDexNumber: 1001 }]]),
      isGoldenDexNumber: (number) => number === 9001,
      isGoldenFormSupported: () => true, getGoldenDexNumber: () => 9001,
      resolvePokemonForm: () => db.prepare('SELECT * FROM pokemon_forms').get(),
    });
    vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'box' || command === 'pc') {", "\n    if ((command === 'item'")} }`, ctx);
    for (const input of ['Bulbasaur', 'shiny Bulbasaur', '1', '1001']) {
      ctx.args = ['fav', input];
      await ctx.run();
      assert.equal(db.prepare('SELECT is_fav FROM catches WHERE id = 1').get().is_fav, 0);
      assert.match(replies.at(-1).embeds[0].toJSON().fields[0].name, /Not changed/);
    }
    ctx.args = ['fav', '9001'];
    await ctx.run();
    assert.equal(db.prepare('SELECT is_fav FROM catches WHERE id = 1').get().is_fav, 1);
    db.prepare("INSERT INTO catches VALUES (2, 'u', 1, 'Bulbasaur', 0, 0, 0)").run();
    ctx.args = ['fav', 'Bulbasaur'];
    await ctx.run();
    assert.equal(db.prepare('SELECT is_fav FROM catches WHERE id = 2').get().is_fav, 1);
  } finally { db.close(); }
});

test('release locks can be added and removed before owning a form or variant', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT, is_default INTEGER, evolution_chain_id INTEGER, evolution_stage INTEGER);
      INSERT INTO pokemon_forms VALUES (1, 1, 'Bulbasaur', 'Bulbasaur', 'bulbasaur', 1, 1, 1);
      CREATE TABLE catches (id INTEGER, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT, is_shiny INTEGER, is_golden INTEGER, is_locked INTEGER);
      CREATE TABLE release_category_locks (user_id TEXT, category TEXT, PRIMARY KEY (user_id, category));
    `);
    const form = db.prepare('SELECT * FROM pokemon_forms').get();
    const replies = [];
    const ctx = vm.createContext({
      db, userId: 'u', command: 'release', args: [], PREFIX: '.', message: { reply: async (text) => replies.push(text) },
      getPatreonPerks: () => ({ releaseLocks: 0 }), findOwnedPokemonRows: () => [],
      resolvePokemonForm: (value) => ['bulbasaur', '1', '1001', '9001'].includes(value.toLowerCase()) ? form : null,
      getPokemonDexNumbers: () => new Map([[1, { dexNumber: 1, shinyDexNumber: 1001 }]]),
      isGoldenFormSupported: () => true, getGoldenDexNumber: () => 9001,
      EMOJIS: {}, getDisplayRarity: (rarity) => rarity,
    });
    vm.runInContext(extract(indexSource, 'const BASE_RELEASE_LOCK_LIMIT', '\nfunction releaseCatchIds('), ctx);
    vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'release') {", "\n      if (subcommand === 'values') {")} } }`, ctx);
    for (const [input, category] of [['Bulbasaur', 'exact:1:base'], ['1001', 'exact:1:shiny'], ['golden Bulbasaur', 'exact:1:golden']]) {
      ctx.args = ['lock', ...input.split(' ')];
      await ctx.run();
      assert.ok(db.prepare('SELECT 1 FROM release_category_locks WHERE category = ?').get(category));
    }
    ctx.args = ['lock', 'unknown'];
    await ctx.run();
    assert.match(replies.at(-1), /No Pokémon matching/);
    db.exec("INSERT INTO catches VALUES (1, 'u', 1, 'Bulbasaur', 'Common', 1, 0, 0)");
    const insert = db.prepare("INSERT INTO catches VALUES (?, 'u', 1, 'Bulbasaur', 'Common', 1, 0, 0)");
    db.transaction(() => { for (let id = 2; id <= 1001; id++) insert.run(id); })();
    ctx.syncReleaseCategoryLocks('u');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catches WHERE is_locked = 1').get().n, 1001);
    ctx.args = ['lock', 'common'];
    await ctx.run();
    ctx.args = ['unlock', 'common'];
    await ctx.run();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catches WHERE is_locked = 1').get().n, 1001);
    ctx.args = ['unlock', '9001'];
    await ctx.run();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM release_category_locks WHERE category = 'exact:1:golden'").get().n, 0);
  } finally { db.close(); }
});

test('box coin rewards retain boosts without increasing earned stats', () => {
  const increments = [];
  const ctx = vm.createContext({
    assertUserId: () => {}, getAmuletCoinBoost: () => ({ multiplier: 1.5, percentBoost: 50 }),
    incrementUser: (_id, values) => increments.push({ ...values }),
    VOTE_BOXES: { Rare: { coins: [100, 100], rareCandies: [0, 0, 0], eggs: [0, 0, 0], masterballs: [0] } },
    getUserItems: () => [{ item_name: 'Rare', amount: 1 }], takeUserItem: () => true,
    db: { transaction: (fn) => ({ immediate: fn }) },
  });
  vm.runInContext(extract(dbSource, 'function awardCoinsWithBoost(', '\nconst VOTE_COOLDOWN_MS'), ctx);
  vm.runInContext(extract(dbSource, 'function openVoteBox(', '\nfunction getCatchbotData('), ctx);
  assert.equal(ctx.openVoteBox('u', 'Rare').awardedPokecoins, 150);
  assert.deepEqual(increments.at(-1), { coins: 150 });
  ctx.awardCoinsWithBoost('u', 100);
  assert.deepEqual(increments.at(-1), { coins: 150, pkc_earned: 150 });
  assert.match(indexSource, /awardCoinsWithBoost\(userId, coins, \{ countInStats: false \}\)/);
  assert.match(indexSource, /awardCoinsWithBoost\(userId, rewards\.coins, \{ countInStats: false \}\)/);
  const giveaway = extract(indexSource, 'async function concludeGiveaway(', '\nasync function updateGiveawayEntryDisplay(');
  assert.match(giveaway, /incrementUser\(winnerId, \{ coins: prizeData\.coins \}\)/);
});

test('battle payouts bypass Amulet Coins while ordinary and catch payouts keep the boost', () => {
  const increments = [];
  let boostCalls = 0;
  const ctx = vm.createContext({
    assertUserId: () => {},
    getAmuletCoinBoost: () => { boostCalls += 1; return { multiplier: 1.7, percentBoost: 70 }; },
    incrementUser: (_id, values) => increments.push({ ...values }),
  });
  vm.runInContext(extract(dbSource, 'function awardCoinsWithBoost(', '\nconst VOTE_COOLDOWN_MS'), ctx);
  assert.equal(ctx.awardCoinsWithBoost('u', 10000).finalAmount, 17000);
  assert.equal(ctx.awardCoinsWithBoost('u', 10000, { applyAmuletBoost: false }).finalAmount, 10000);
  assert.equal(ctx.awardCoinsWithBoost('u', 10000, { applyAmuletBoost: false }).boostPercent, 0);
  assert.equal(boostCalls, 1);
  assert.deepEqual(increments, [
    { coins: 17000, pkc_earned: 17000 },
    { coins: 10000, pkc_earned: 10000 },
    { coins: 10000, pkc_earned: 10000 },
  ]);
  assert.match(extract(dbSource, 'function clearLeagueChallenge(', '\nfunction getChallengerInvites('),
    /awardCoinsWithBoost\(userId, reward, \{ applyAmuletBoost: false \}\)/);
  assert.match(extract(dbSource, 'function completeMegaChamber(', '\nfunction megaEvolvePokemon('),
    /rollBattleCoins\(BATTLE_COIN_RANGES\.megaChamber, 1, Math\.random\), \{ applyAmuletBoost: false \}/);
});

test('clan stats shortcuts select the same periods as their full names', async () => {
  const seen = [];
  const ctx = vm.createContext({
    args: [], userId: 'user', PREFIX: '.', playerClan: { id: 1, name: 'Clan' },
    adminLookup: false,
    client: { emojis: { cache: { find: () => null } } },
    EMOJIS: { oldrod: ':rod:', pokeEgg: ':egg:' }, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
    getClanActivityStats: (_clan, period, category) => {
      seen.push([period, category]);
      return { rows: [], totals: { catches: 0, fishes: 0, hatches: 0, swaps: 0, catchbot: 0, battles: 0 }, end: Date.now(), memberCount: 0 };
    },
    message: { reply: async () => ({ createMessageComponentCollector: () => ({ on: () => {} }) }) },
  });
  vm.runInContext(extract(indexSource, 'function getClanMemberCatchDisplay(', '\nfunction applyGuaranteedPveBattleWin') +
    `\nasync function statsCommand() {
    const subcommand = 'stats';
    ${extract(indexSource, "      if (subcommand === 'stats') {", "\n      if (subcommand === 'members') {")}
  }`, ctx);
  for (const [short, full] of [['d', 'daily'], ['w', 'weekly'], ['m', 'monthly'], ['y', 'yearly']]) {
    ctx.args = ['stats', short, 'fishes'];
    await ctx.statsCommand();
    ctx.args = ['stats', full, 'fishes'];
    await ctx.statsCommand();
    assert.deepEqual(seen.slice(-2), [[full, 'fishes'], [full, 'fishes']]);
  }
});

test('clan joining by name is disabled in favor of invitations', async () => {
  let lookups = 0;
  let joins = 0;
  const ctx = vm.createContext({
    args: ['join', 'Some Clan'],
    userId: 'user',
    subcommand: 'join',
    playerClan: null,
    getClanByName: () => { lookups += 1; return { id: 1 }; },
    joinClan: () => { joins += 1; return {}; },
  });
  vm.runInContext(`async function joinCommand(message) {
    ${extract(indexSource, "      if (subcommand === 'join') {", "\n      if (subcommand === 'leave') {")}
  }`, ctx);

  const reply = await ctx.joinCommand({ reply: async (content) => content });
  assert.match(reply, /Joining by clan name is disabled/);
  assert.equal(lookups, 0);
  assert.equal(joins, 0);
});

test('bare clan-name lookup is restricted to bot admins', () => {
  const requestedNames = [];
  const clan = { id: 2, name: 'Mewtwos Multiverse' };
  const ctx = vm.createContext({
    args: ['Mewtwos', 'Multiverse'],
    subcommand: 'mewtwos',
    playerClan: null,
    message: { reply: (content) => content },
    adminLookup: false,
    getClanByName: (name) => {
      requestedNames.push(name);
      return clan;
    },
  });
  vm.runInContext(`function bareClanLookup() {
    ${extract(indexSource, "      const clanQuery = subcommand === 'info'", "\n      const members = getClanMembers(clan.id);")}
    return clan;
  }`, ctx);

  assert.equal(ctx.bareClanLookup(), 'Only bot admins can view another clan by name.');
  assert.deepEqual(requestedNames, []);

  ctx.adminLookup = true;
  assert.equal(ctx.bareClanLookup(), clan);
  assert.deepEqual(requestedNames, ['Mewtwos Multiverse']);
});

test('admin clan member lookups show the same catches as ordinary viewers without changing stored activity', async () => {
  const targetId = '426946381098254336';
  const members = [
    { user_id: targetId, catches: 100, fishes: 50, joined_at: '2026-01-01' },
    { user_id: 'other', catches: 10, fishes: 3, joined_at: '2026-01-02' },
    { user_id: 'zero', catches: 0, fishes: 0, joined_at: '2026-01-03' },
  ];
  const replies = [];
  const ctx = vm.createContext({
    args: ['members', 'Test', 'Clan'], subcommand: 'members', playerClan: null,
    adminLookup: false,
    getClanByName: () => ({ id: 1, name: 'Test Clan', leader_id: 'other' }),
    getClanMembers: () => members, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
    message: { reply: async (payload) => { replies.push(payload); } },
  });
  vm.runInContext(
    extract(indexSource, 'function getClanMemberCatchDisplay(', '\nfunction applyGuaranteedPveBattleWin') +
    `\nasync function run() { ${extract(indexSource, "      if (subcommand === 'members') {", "\n      if (subcommand === 'hs') {")} }`,
    ctx
  );
  for (const [admin, catches] of [[false, 150], [true, 150]]) {
    ctx.adminLookup = admin;
    await ctx.run();
    const description = replies.at(-1).embeds[0].toJSON().description;
    assert.match(description, new RegExp(`<@${targetId}> — <:caught:\\d+> \\*\\*${catches}\\*\\*`));
    assert.match(description, /<@other> 👑 — <:caught:\d+> \*\*13\*\*/);
    assert.match(description, /<@zero> — <:caught:\d+> \*\*0\*\*/);
    assert.equal(description.indexOf(`<@${targetId}>`) < description.indexOf('<@other>'), true);
  }
  assert.deepEqual([members[0].catches, members[0].fishes], [100, 50]);
});

test('admin clan stats preserve catch counts, rank, separate fish and clan totals', async () => {
  const targetId = '426946381098254336';
  const rows = [
    { user_id: targetId, rank: 1, period_catches: 150, period_fishes: 50, categoryCount: 150 },
    { user_id: 'other', rank: 2, period_catches: 13, period_fishes: 3, categoryCount: 13 },
    { user_id: 'zero', rank: 3, period_catches: 0, period_fishes: 0, categoryCount: 0 },
  ].map((row) => ({ ...row, period_hatches: 0, period_swaps: 0, period_catchbot: 0, period_battles: 0 }));
  const replies = [];
  const ctx = vm.createContext({
    args: ['stats', 'daily'], userId: targetId, PREFIX: '.', playerClan: { id: 1, name: 'Clan' },
    adminLookup: false,
    client: { emojis: { cache: { find: () => null } } },
    EMOJIS: { oldrod: ':rod:', pokeEgg: ':egg:' },
    DEFAULT_TRAINER_ICONS: { brendan: { emoji: 'B', value: 'brendan' } },
    getSelectedBattleIcon: () => null, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
    getClanActivityStats: () => ({
      rows, totals: { catches: 163, fishes: 53, hatches: 0, swaps: 0, catchbot: 0, battles: 0 },
      end: Date.now(), memberCount: 3,
    }),
    message: { reply: async (payload) => {
      replies.push(payload);
      return { createMessageComponentCollector: () => ({ on: () => {} }) };
    } },
  });
  vm.runInContext(
    extract(indexSource, 'function getClanMemberCatchDisplay(', '\nfunction applyGuaranteedPveBattleWin') +
    `\nasync function run() { const subcommand = 'stats'; ${extract(indexSource, "      if (subcommand === 'stats') {", "\n      if (subcommand === 'members') {")} }`,
    ctx
  );
  await ctx.run();
  assert.match(replies.at(-1).embeds[0].toJSON().description, /You're Rank \*\*1\*\*.*\*\*Catches — 150\*\*/);
  ctx.adminLookup = true;
  await ctx.run();
  const description = replies.at(-1).embeds[0].toJSON().description;
  assert.match(description, /Totals: <:caught:\d+>  163 · :rod:  53/);
  assert.match(description, /You're Rank \*\*1\*\*.*\*\*Catches — 150\*\*/);
  assert.match(description, /<@other>\*\*\n<:caught:\d+>  13 · :rod:  3/);
  assert.match(description, new RegExp(`<@${targetId}>\\*\\*\\n<:caught:\\d+>  150 · :rod:  50`));
  assert.ok(description.indexOf(`<@${targetId}>`) < description.indexOf('<@zero>'));
  assert.equal(rows[0].period_catches, 150);
});

test('counters advance and reset only after a successful catch', async () => {
  const calls = [];
  const ctx = vm.createContext({
    isSuccess: false, userId: 'user', catcher: { username: 'Trainer' }, guaranteedCatch: false,
    target: { id: 1, name: 'Test', rarity: 'Common', isShiny: false },
    counterSource: 'pokemon', catchDisplayRarity: 'Common', selectedBall: 'pb',
    ball: { name: 'Pokéball', emoji: ':ball:', column: 'pokeballs', image: 'poke.png' },
    rarityData: { rateText: 'rate' }, playerRoll: 99, targetRate: 1, baseCoinsEarned: 1, image: null, allowAnyUserCatch: false,
    EmbedBuilder, EMOJIS: {}, HELD_ITEM_EMOJI: ':held:', halloweenEvent: {}, EVENT_EMBED_COLOR: 1,
    isEventOpen: () => false, isEventChecklistSpawn: () => false, getRarityColor: () => 1,
    getRarityEmojis: () => '', factionLogoPrefix: () => '', heldItemEncounterHint: () => '',
    getRemainingBalls: () => '', editEncounter: async () => {},
    recordPokemonSeen: () => {}, resetRarityStreaks: () => {}, getCatchCoinReward: () => 1,
    awardCoinsWithBoost: () => ({ finalAmount: 1 }), getPatreonPerks: () => ({ quickHands: 0 }),
    db: { prepare: () => ({ get: () => null }) }, saveCatch: () => {},
    recordDailyCatch: () => {}, addUserItem: () => {},
    recordWildEncounterCounter: (_id, source) => calls.push(`catch:${source}`),
    recordHeldItemEncounterCounter: () => calls.push('item:advance'),
    resetHeldItemEncounterCounter: () => calls.push('item:reset'),
    resetEncounterCounters: (_id, source, categories) => { calls.push(`reset:${source}:${categories.join(',')}`); return []; },
    recordEventSpawnCatch: (_id, _name, isEvent) => calls.push(`event:${isEvent}`),
  });
  vm.runInContext(`async function catchOutcome() {
    ${extract(indexSource, '    if (!isSuccess) {', '\n    const eggAbilityBoost =')}
  }`, ctx);
  await ctx.catchOutcome();
  assert.deepEqual(calls, []);
  ctx.isSuccess = true;
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:pokemon', 'item:advance', 'reset:pokemon:', 'event:false']);
  calls.length = 0;
  ctx.target.spawnPity = { source: 'pokemon', outcomes: [{ category: 'shiny', spawned: true }] };
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:pokemon', 'item:advance', 'reset:pokemon:', 'event:false']);
  calls.length = 0;
  ctx.counterSource = 'explore';
  ctx.target = { id: 1, name: 'Test', rarity: 'Legendary', isShiny: true, isGolden: true };
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:explore', 'reset:explore:legendary,shiny,golden']);
  calls.length = 0;
  ctx.counterSource = 'fishing';
  ctx.target = { id: 1, name: 'Test', rarity: 'Common', heldItem: 'Item', isEventSpawn: true };
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:fishing', 'item:advance', 'item:reset']);
  calls.length = 0;
  ctx.target = { id: 1, name: 'Event Legend', rarity: 'Legendary', isShiny: true, isEventSpawn: true };
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:fishing', 'item:advance']);
  calls.length = 0;
  ctx.target = { id: 1, name: 'Golden Magikarp', rarity: 'Golden', isGolden: true };
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:fishing', 'item:advance', 'reset:fishing:golden']);
  calls.length = 0;
  ctx.target.isEventSpawn = true;
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:fishing', 'item:advance', 'reset:fishing:golden']);
  calls.length = 0;
  ctx.target = { id: 1, name: 'Event Legend', rarity: 'Legendary', isShiny: true, isEventSpawn: true };
  ctx.counterSource = 'pokemon';
  await ctx.catchOutcome();
  assert.deepEqual(calls, ['catch:pokemon', 'item:advance', 'event:true']);
});

test('.co shows battle icon progress and the most recently unlocked icon', async () => {
  const responses = [];
  const counters = ['pokemon:legendary', 'pokemon:shiny', 'fishing:legendary', 'fishing:shiny',
    'fishing:golden', 'explore:golden', 'explore:shiny', 'explore:legendary']
    .map((key) => {
      const [source, category] = key.split(':');
      return { source, category, encounters_since: 0, last_pokemon: null, last_caught_at: null };
    });
  const ctx = vm.createContext({
    command: 'co',
    userId: 'player',
    message: {
      author: { username: 'Trainer' },
      reply: async (payload) => responses.push(payload),
    },
    getEncounterCounters: () => counters,
    getHeldItemEncounterCounter: () => ({
      encounters_since: 0, last_pokemon: null, last_rarity: null, last_item: null, last_found_at: null,
    }),
    getEventSpawnCatch: () => ({ encounters_since: 0, last_pokemon: null, last_caught_at: null }),
    getBattleIconDropCounter: () => ({
      battles_since: 12, last_icon_index: 3, last_icon_at: 1700000000000,
    }),
    getNpcIconEmojiOrBlank: () => '🪨',
    getNpcTrainerName: () => 'Brock',
    getRarityEmojis: () => '⭐',
    EmbedBuilder,
    EMOJIS: { eventticket: '🎟️' },
    HELD_ITEM_EMOJI: '🎒',
  });
  vm.runInContext(
    `async function renderCounters() {
      ${extract(indexSource, "    if (command === 'counters' || command === 'co') {", "\n    if (command === 'streak'")}
    }`,
    ctx
  );
  await ctx.renderCounters();
  const fields = responses[0].embeds[0].data.fields;
  assert.match(fields[0].value, /🏅 Battle icon/);
  assert.match(fields[1].value.split('\n').at(-1), /12 - 🪨 Brock/);
  assert.equal(fields[2].value.split('\n').at(-1), '<t:1700000000:d>');
});

test('.streak shows one Legendary and omits Silver and Shadow from wild catch streaks', async () => {
  const replies = [];
  const ctx = vm.createContext({
    command: 'streak', userId: 'trainer', EMOJIS: { votecoin: 'vote' },
    message: {
      author: { username: 'Trainer', displayAvatarURL: () => 'https://example.com/avatar.png' },
      reply: async (payload) => replies.push(payload),
    },
    getUser: () => ({ daily_streak: 1, highest_daily_streak: 2, vote_streak: 3, highest_vote_streak: 4 }),
    db: { prepare: () => ({ all: () => [
      { rarity: 'General', streak_count: 7, highest_streak: 8 },
      { rarity: 'Legendary', streak_count: 9, highest_streak: 10 },
      { rarity: 'Silver', streak_count: 11, highest_streak: 12 },
      { rarity: 'Shadow', streak_count: 13, highest_streak: 14 },
    ] }) },
    getRaritySettings: () => [
      'Common', 'Uncommon', 'Rare', 'Super Rare', 'Legendary', 'legendary', ' Legendary ',
      'Silver', 'Shadow', 'Shiny', 'Gem', 'Gmax', 'Event Shiny',
    ].map((name) => ({ name })),
    getRarityEmojis: (rarity) => `[${rarity}]`,
    getUserRarityStreak: () => 7,
    EmbedBuilder,
  });
  vm.runInContext(extract(indexSource, 'const NON_STREAK_RARITIES =', '\nconst GUARANTEED_PVE_BATTLE_WIN_USER_IDS'), ctx);
  vm.runInContext(`async function renderStreaks() {
    ${extract(indexSource, "    if (command === 'streak' || command === 'streaks') {", "\n    if (command === 'daily')")}
  }`, ctx);
  await ctx.renderStreaks();
  const description = replies[0].embeds[0].data.description;
  assert.equal(description.split('[Legendary]').length - 1, 1);
  assert.match(description, /\[Legendary\] 9 in a row  `\[Highest: 10\]`/);
  assert.match(description, /\[Shiny\] 0 in a row  `\[Highest: 0\]`/);
  assert.match(description, /Catch streak: 7  `\[Highest: 8\]`/);
  assert.doesNotMatch(description, /\[Silver\]|\[Shadow\]|\[Gem\]|\[Gmax\]|\[Event Shiny\]/);

  const dbCtx = vm.createContext({
    assertUserId: () => {},
    db: { transaction: () => assert.fail('Reward-only rarities must not update streaks') },
  });
  vm.runInContext(extract(dbSource, 'function recordRarityCatch(', '\nconst WORLD_BOSS_OVERRIDES'), dbCtx);
  for (const rarity of ['Silver', 'shadow', ' SHADOW ']) {
    assert.equal(dbCtx.recordRarityCatch('trainer', rarity), 0);
  }
});

test('transferred form stats do not inherit another form of the same species', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER,
      is_shiny INTEGER DEFAULT 0, is_golden INTEGER DEFAULT 0,
      level INTEGER DEFAULT 1, experience INTEGER DEFAULT 0,
      hp_iv INTEGER DEFAULT 0, atk_iv INTEGER DEFAULT 0, def_iv INTEGER DEFAULT 0,
      spa_iv INTEGER DEFAULT 0, spdef_iv INTEGER DEFAULT 0, spd_iv INTEGER DEFAULT 0,
      friendship INTEGER DEFAULT 0, ev_hp INTEGER DEFAULT 0, ev_atk INTEGER DEFAULT 0,
      ev_def INTEGER DEFAULT 0, ev_spa INTEGER DEFAULT 0, ev_spdef INTEGER DEFAULT 0, ev_spe INTEGER DEFAULT 0,
      rarity TEXT, hp INTEGER, max_hp INTEGER, atk INTEGER, def INTEGER, spd INTEGER,
      moves TEXT DEFAULT '[]', sketched_moves TEXT DEFAULT '[]'
    );
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, base_hp INTEGER, base_atk INTEGER,
      base_def INTEGER, base_spd INTEGER
    );
    INSERT INTO pokemon_forms VALUES (150, 150, 106, 110, 90, 130), (10201, 150, 106, 190, 100, 130);
    INSERT INTO catches (id, user_id, pokemon_id, level, experience, rarity)
    VALUES (1, 'recipient', 150, 100, 5000000, 'Legendary'),
      (2, 'recipient', 10201, 1, 0, 'Mega');
  `);
  const ctx = vm.createContext({
    db,
    assertUserId: (userId) => assert.equal(userId, 'recipient'),
    getCatchStateSnapshot: () => null,
    calculateStat: (base, iv, level, isHp, isShiny, ev, isGolden, rarity) => base + iv + level + ev,
    EV_STATS: ['hp', 'atk', 'def', 'spa', 'spdef', 'spe'],
    Math: { floor: Math.floor, random: () => 0 },
  });
  vm.runInContext(extract(dbSource, 'function rebaseTransferredPokemon(', '\n// Brings every group'), ctx);

  assert.equal(ctx.rebaseTransferredPokemon('recipient', 2), true);
  const transferred = db.prepare('SELECT level, atk, hp_iv FROM catches WHERE id = 2').get();
  assert.equal(transferred.level, 1);
  assert.equal(transferred.hp_iv, 0);
  assert.equal(transferred.atk, 191);
  db.close();
});

test('Role Play is available to Bulbapedia level, egg and tutor learners, including form overrides', () => {
  const pokemonMovesData = require('../data/pokemon-moves.json');
  const pokemonCatalog = require('../data/pokemon-catalog.json');
  const moveInfoData = require('../data/move-info.json');
  const specialMoveLearners = Object.fromEntries(Object.entries(require('../data/special-move-learners.json'))
    .map(([move, ids]) => [move, new Set(ids)]));
  const ctx = vm.createContext({
    pokemonMovesData, pokemonCatalog, moveInfoData, specialMoveLearners,
    expandedPokemonMoves: require('../data/expanded-pokemon-moves.json'),
  });
  vm.runInContext(extract(dbSource, 'const FORM_EXTRA_MOVES =', '\nfunction setBuddyMoves('), ctx);
  vm.runInContext(extract(dbSource, 'function findMoveInfo(', '\n// Admin tool:'), ctx);
  for (const [species, form] of [[64, 64], [96, 96], [35, 35], [37, 10103], [386, 10001], [899, 899]]) {
    assert.ok(ctx.getSpeciesLearnset(species, form).includes('role-play'));
  }
  assert.ok(!ctx.getSpeciesLearnset(133, 133).includes('role-play'));
  assert.ok(ctx.findMoveInfo('role play').learners.includes('Clefairy'));
  assert.ok(ctx.findMoveInfo('roleplay').learners.includes('Wyrdeer'));
  assert.ok(pokemonMovesData.moves['role-play']);
  assert.ok(ctx.getSpeciesLearnset(25, 25).includes('pay-day'));
  assert.ok(ctx.getSpeciesLearnset(6, 10196).includes('power-up-punch'));
  assert.ok(!ctx.getSpeciesLearnset(1, 1).includes('pay-day'));
  assert.ok(ctx.findMoveInfo('payday').learners.includes('Pikachu'));
  assert.ok(ctx.findMoveInfo('power-up-punch').learners.includes('Charizard'));
});

test('Vaporeon can learn supported TM, HM, tutor and inherited moves from past generations', () => {
  const ctx = vm.createContext({
    pokemonMovesData: require('../data/pokemon-moves.json'),
    pokemonCatalog: require('../data/pokemon-catalog.json'),
    moveInfoData: require('../data/move-info.json'),
    expandedPokemonMoves: require('../data/expanded-pokemon-moves.json'),
    specialMoveLearners: Object.fromEntries(
      Object.entries(require('../data/special-move-learners.json'))
        .map(([move, ids]) => [move, new Set(ids)])
    ),
  });
  vm.runInContext(extract(dbSource, 'const FORM_EXTRA_MOVES =', '\nfunction setBuddyMoves('), ctx);
  vm.runInContext(extract(dbSource, 'function findMoveInfo(', '\n// Admin tool:'), ctx);

  const learnset = ctx.getSpeciesLearnset(134, 134);
  for (const move of [
    'focus-energy', 'captivate', 'toxic', 'bubble-beam', 'strength', 'dive',
    'heal-bell', 'signal-beam', 'refresh', 'synchronoise', 'pay-day',
  ]) {
    assert.ok(learnset.includes(move), move);
    assert.ok(ctx.pokemonMovesData.moves[move], `${move} has battle data`);
    assert.ok(ctx.findMoveInfo(move).learners.includes('Vaporeon'), `${move} learner list`);
  }
  assert.ok(!ctx.getSpeciesLearnset(1, 1).includes('signal-beam'));
});

test('expanded move learnsets support player battles, pre-evolutions and regional forms', () => {
  const pokemonMovesData = require('../data/pokemon-moves.json');
  const expandedPokemonMoves = require('../data/expanded-pokemon-moves.json');
  const specialMoveLearners = Object.fromEntries(
    Object.entries(require('../data/special-move-learners.json'))
      .map(([move, ids]) => [move, new Set(ids)])
  );
  let pokemon = { pokemon_id: 1, species_id: 1, moves: '["cut","tackle"]', sketched_moves: '[]' };
  const evolutionWrites = [];
  const moveWrites = [];
  const ctx = vm.createContext({
    pokemonMovesData, expandedPokemonMoves, specialMoveLearners,
    pokemonCatalog: require('../data/pokemon-catalog.json'),
    moveInfoData: require('../data/move-info.json'),
    assertUserId: () => {},
    db: {
      prepare: (sql) => ({
        get: () => pokemon,
        run: (...args) => (sql.includes('sketched_moves') ? evolutionWrites : moveWrites).push(args),
      }),
      transaction: (fn) => ({ immediate: fn }),
    },
    getUser: () => ({ buddy_catch_id: 1, coins: 100000 }),
    getBuddyMoveChangeCost: () => 50000,
    incrementUser: () => {},
    syncDuplicateCatchState: () => {},
    getGigantamaxMoves: () => [],
    restrictStyleExclusiveMoves: (moves) => moves,
    getPokemonMove: (name) => pokemonMovesData.moves[name],
    console,
  });
  vm.runInContext(extract(dbSource, 'const FORM_EXTRA_MOVES =', '\nfunction setBuddyMoves('), ctx);
  vm.runInContext(extract(dbSource, 'function parseSketchedMoves(', '\n// Smeargle'), ctx);
  vm.runInContext(extract(indexSource, 'function getEquippedBattleMovesBase(', '\nconst GAUNTLET_POKEMON_IDS'), ctx);
  vm.runInContext(extract(dbSource, 'function carryOverEvolutionMoves(', '\nfunction prepareEvolutionHeldItems('), ctx);
  vm.runInContext(extract(dbSource, 'function findMoveInfo(', '\n// Admin tool:'), ctx);
  vm.runInContext(extract(dbSource, 'function setBuddyMoveSlot(', '\nfunction deleteBuddyMoveSlot('), ctx);

  const bulbasaur = ctx.getPokemonLearnset(1, 'user').moves;
  assert.ok(bulbasaur.includes('cut'));
  assert.ok(bulbasaur.includes('toxic'));
  assert.ok(!bulbasaur.includes('flamethrower'));
  assert.ok(!bulbasaur.includes('bide'));
  assert.deepEqual(Array.from(ctx.getEquippedBattleMovesBase(pokemon, 1, 1), (move) => move.name),
    ['Cut', 'Tackle', 'Double-Edge', 'Power Whip']);
  const result = ctx.setBuddyMoveSlot('user', 1, 'toxic');
  assert.equal(result.moves[0], 'toxic');
  assert.equal(JSON.parse(moveWrites[0][0])[0], 'toxic');
  assert.ok(ctx.findMoveInfo('cut').learners.includes('Bulbasaur'));
  ctx.carryOverEvolutionMoves('user', { id: 1 }, { id: 2, species_id: 2 });
  assert.equal(evolutionWrites.length, 0);
  pokemon.moves = '["psychic-terrain"]';
  ctx.carryOverEvolutionMoves('user', { id: 1 }, { id: 2, species_id: 2 });
  assert.deepEqual(JSON.parse(evolutionWrites[0][0]), ['psychic-terrain']);
  pokemon = { pokemon_id: 134, species_id: 134, moves: '[]', sketched_moves: '[]' };
  assert.ok(ctx.getPokemonLearnset(1, 'user').moves.includes('refresh'));
  pokemon = { pokemon_id: 10100, species_id: 26, moves: '[]', sketched_moves: '[]' };
  assert.ok(ctx.getPokemonLearnset(1, 'user').moves.includes('psychic-terrain'));
  assert.ok(!ctx.getPokemonLearnset(1, 'user').moves.some((move) => move.startsWith('g-max-')));
  pokemon = { pokemon_id: 10104, species_id: 38, moves: '[]', sketched_moves: '[]' };
  assert.ok(ctx.getPokemonLearnset(1, 'user').moves.includes('freeze-dry'));
  assert.ok(!ctx.getPokemonLearnset(1, 'user').moves.includes('psychic-terrain'));
  pokemon = { pokemon_id: 38, species_id: 38, moves: '[]', sketched_moves: '[]' };
  assert.ok(!ctx.getPokemonLearnset(1, 'user').moves.includes('freeze-dry'));
});

test('Eevee evolves with every specified stone from inventory or while held', async () => {
  const { EVOLUTION_ITEMS, findEvolutionItem } = require('../evolution-items');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
    INSERT INTO users VALUES ('user',1);
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT,
      rarity TEXT, is_default INTEGER, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER
    );
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER,
      rarity TEXT, held_item TEXT, friendship INTEGER, level INTEGER, experience INTEGER, hp_iv INTEGER, atk_iv INTEGER,
      def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER, ev_hp INTEGER, ev_atk INTEGER,
      ev_def INTEGER, ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER, hp INTEGER, max_hp INTEGER,
      atk INTEGER, def INTEGER, spd INTEGER, moves TEXT, sketched_moves TEXT, in_team INTEGER DEFAULT 0, team_slot INTEGER
    );
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER, PRIMARY KEY (user_id, item_name));
    CREATE TABLE user_pokemon_state_snapshots (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
  `);
  const targets = [
    ['Water Stone', 134, 'Vaporeon'], ['Thunder Stone', 135, 'Jolteon'],
    ['Fire Stone', 136, 'Flareon'], ['Grass Stone', 470, 'Leafeon'],
    ['Ice Stone', 471, 'Glaceon'], ['Dusk Stone', 197, 'Umbreon'],
    ['Dawn Stone', 196, 'Espeon'], ['Shiny Stone', 700, 'Sylveon'],
  ];
  const insertForm = db.prepare('INSERT INTO pokemon_forms VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  for (const [id, name] of [[133, 'Eevee'], ...targets.map(([, id, name]) => [id, name])]) {
    insertForm.run(id, id, name, name, name.toLowerCase(), 'Common', 1, 50, 50, 50, 50);
  }
  const ctx = vm.createContext({
    db, EVOLUTION_ITEMS, findEvolutionItem, BATTLE_HELD_ITEM_NAMES: new Set(),
    findBattleHeldItem: () => null, assertUserId: () => {}, calculateStat: () => 10,
    isPokemonVariantRemoved: () => false,
    syncEvolvedCatchState: () => false, syncDuplicateCatchState: () => {},
    carryOverEvolutionMoves: () => {}, recordPokemonSeen: () => {},
    addUserItem: (id, name) => db.prepare(`
      INSERT INTO user_items VALUES (?,?,1)
      ON CONFLICT(user_id,item_name) DO UPDATE SET amount=amount+1
    `).run(id, name),
    sortedNameWords: (name) => String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' '),
    friendshipEvolutionRules: new Map(require('../data/pokemon-friendship-evolutions.json')
      .filter((rule) => rule.fromSpeciesId === 133).map((rule) => [133, [rule]])),
    levelEvolutionRules: new Map([[133, require('../data/pokemon-evolution-rules.json')
      .filter((rule) => rule.fromSpeciesId === 133)]]), TIME_LEVEL_EVOLUTIONS: {},
  });
  vm.runInContext(extract(dbSource, 'function takeUserItem(', '\nconst PLAYER_BONUSES'), ctx);
  vm.runInContext(extract(dbSource, 'function resolveSpeciesEvolution(', '\n// Equipped moves'), ctx);
  vm.runInContext(extract(dbSource, 'function prepareEvolutionHeldItems(', '\nfunction findUserPokemonMatches('), ctx);
  vm.runInContext(extract(dbSource, 'function holdEvolutionItem(', '\n// Compact next-step evolution options'), ctx);
  vm.runInContext(extract(dbSource, 'function evolvePokemonByLevel(', '\nconst moveInfoData'), ctx);
  const reset = () => {
    db.exec(`DELETE FROM catches; DELETE FROM user_items;
      INSERT INTO catches (id,user_id,pokemon_id,name,is_shiny,is_golden,rarity,friendship,level,experience,
        hp_iv,atk_iv,def_iv,spa_iv,spdef_iv,spd_iv,ev_hp,ev_atk,ev_def,ev_spa,ev_spdef,ev_spe,
        hp,max_hp,atk,def,spd,moves,sketched_moves,in_team,team_slot)
      VALUES (1,'user',133,'Eevee',0,0,'Common',255,30,0,0,0,0,0,0,0,0,0,0,0,0,0,10,10,10,10,10,'[]','[]',1,1);`);
  };
  for (const [query, , name] of targets) {
    const item = findEvolutionItem(query);
    reset();
    assert.equal(ctx.evolvePokemonByLevel('user', 'eevee').error, 'cannot_evolve_by_level');
    assert.equal(ctx.evolvePokemonWithItem('user', 'eevee', query).error, 'no_item');
    db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', item);
    assert.equal(ctx.evolvePokemonWithItem('user', 'eevee', query).to, name);
    assert.equal(db.prepare('SELECT amount FROM user_items WHERE item_name=?').get(item).amount, 0);

    reset();
    db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', item);
    assert.equal(ctx.holdEvolutionItem('user', query, 'eevee').itemName, item);
    assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=1').get().held_item, item);
    assert.equal(ctx.unholdEvolutionItem('user', 'eevee', query).itemName, item);
    assert.equal(db.prepare('SELECT amount FROM user_items WHERE item_name=?').get(item).amount, 1);
    ctx.holdEvolutionItem('user', query, 'eevee');
    assert.equal(ctx.evolvePokemonWithItem('user', 'eevee').to, name);
    const evolved = db.prepare('SELECT held_item, level, in_team, team_slot FROM catches WHERE id=1').get();
    assert.deepEqual(evolved, { held_item: null, level: 30, in_team: 1, team_slot: 1 });
    assert.equal(db.prepare('SELECT amount FROM user_items WHERE item_name=?').get(item).amount, 0);
  }

  reset();
  db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', 'Leaf Stone');
  Object.assign(ctx, {
    userId: 'user', PREFIX: '.', action: 'give', args: ['give', 'grass', 'stone', '1'],
    findUserItemName: findEvolutionItem, findBox: () => null,
    TEAM_MEDALLION_ITEM: 'Team Medallion', FACTION_NON_HOLDABLE_ITEMS: new Set(), VITAMIN_ITEMS: {},
    getUserTeam: () => db.prepare('SELECT * FROM catches WHERE user_id=? AND in_team=1').all('user'),
    findUserPokemonMatches: () => [],
    teamPokemonLabel: (pokemon) => pokemon.name, message: { reply: (content) => content },
  });
  vm.runInContext(`async function teamItemCommand() {
    ${extract(indexSource, "      if (action === 'take') {", "\n      if (action === 'add' || action === 'remove') {")}
  }`, ctx);
  assert.match(await ctx.teamItemCommand(), /Gave \*\*1x Leaf Stone\*\*/);
  ctx.action = 'take';
  ctx.args = ['take', 'grass', 'stone', 'eevee'];
  assert.match(await ctx.teamItemCommand(), /Took \*\*Leaf Stone\*\*/);
  assert.equal(db.prepare('SELECT amount FROM user_items').get().amount, 1);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=1').get().held_item, null);

  ctx.action = 'give';
  ctx.args = ['give', 'grass', 'stone', '1'];
  await ctx.teamItemCommand();
  Object.assign(ctx, {
    command: 'evolve', args: [], getUserBuddy: () => db.prepare('SELECT * FROM catches WHERE id=1').get(),
    getRarityEmojis: () => '', getRarityColor: () => 0, getGoldenSpriteUrl: () => null,
    getPokemonShowdownSprite: () => null, EmbedBuilder,
  });
  vm.runInContext(extract(indexSource, '    const parseEvolutionArguments =', '\n    const parseMegaStoneArguments'), ctx);
  vm.runInContext(`async function evolutionCommand() {
    ${extract(indexSource, "    if (command === 'evolve' ||", "\n    if (command === 'hold') {")}
  }`, ctx);
  await ctx.evolutionCommand();
  assert.equal(db.prepare('SELECT name, held_item FROM catches WHERE id=1').get().name, 'Leafeon');
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=1').get().held_item, null);

  reset();
  db.prepare('INSERT INTO user_items VALUES (?,?,1)').run('user', 'Dusk Stone');
  ctx.command = 'use';
  ctx.args = ['dusk', 'stone', 'eevee'];
  await ctx.evolutionCommand();
  assert.equal(db.prepare('SELECT name FROM catches WHERE id=1').get().name, 'Umbreon');
  assert.equal(db.prepare('SELECT amount FROM user_items').get().amount, 0);
  db.close();
});

test('vitamins raise the correct buddy EV, refresh stats and sync copies without power-item bonuses', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER, slug TEXT, name TEXT);
    INSERT INTO pokemon_forms VALUES (1, 50, 50, 50, 50, 'buddy', 'Buddy');
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT, is_shiny INTEGER,
      is_golden INTEGER, level INTEGER, experience INTEGER, hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER,
      spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER, ev_hp INTEGER, ev_atk INTEGER, ev_def INTEGER,
      ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER, hp INTEGER, max_hp INTEGER, atk INTEGER, def INTEGER,
      spd INTEGER, moves TEXT, sketched_moves TEXT, friendship INTEGER, held_item TEXT, ability TEXT
    );
    INSERT INTO catches VALUES
      (1,'user',1,'Buddy','Common',0,0,100,0,0,0,0,0,0,0,0,0,0,0,0,0,210,210,105,105,105,'[]','[]',0,'Power Bracer',NULL),
      (2,'user',1,'Buddy','Common',0,0,100,0,0,0,0,0,0,0,0,0,0,0,0,0,210,210,105,105,105,'[]','[]',0,'Power Bracer',NULL);
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
  `);
  const ctx = vm.createContext({
    db, assertUserId: () => {}, getUser: () => ({ buddy_catch_id: 1 }),
    POWER_ITEM_EVS: { 'Power Bracer': 'atk' }, SHINY_STAT_MULTIPLIER: 1.1,
    parseSketchedMoves: (value) => JSON.parse(value || '[]'),
    getUserItemAmount: (id, name) => db.prepare('SELECT amount FROM user_items WHERE user_id=? AND item_name=?').get(id, name)?.amount || 0,
  });
  vm.runInContext(extract(dbSource, 'const EV_STATS =', '\n// Startup self-heal:'), ctx);
  vm.runInContext(extract(dbSource, 'function takeUserItem(', '\nconst PLAYER_BONUSES'), ctx);
  vm.runInContext(extract(dbSource, 'function awardPokemonEvs(', '\nfunction setCatchTeamStatus('), ctx);
  for (const [name, stat] of [
    ['Zinc', 'spdef'], ['Protein', 'atk'], ['Iron', 'def'],
    ['HP Up', 'hp'], ['Carbos', 'spe'], ['Calcium', 'spa'],
  ]) {
    db.prepare('INSERT INTO user_items VALUES (?,?,?)').run('user', name, 1);
    const result = ctx.useBuddyVitamin('user', name);
    assert.equal(result.gained, 10);
    assert.equal(result.stat, stat);
    const rows = db.prepare(`SELECT ev_${stat} AS ev FROM catches ORDER BY id`).all();
    assert.deepEqual(rows.map((row) => row.ev), [10, 10]);
    assert.equal(db.prepare('SELECT amount FROM user_items WHERE item_name=?').get(name).amount, 0);
    if (name === 'Zinc') assert.equal(db.prepare('SELECT ev_atk FROM catches WHERE id=1').get().ev_atk, 0);
  }
  const buddy = db.prepare('SELECT * FROM catches WHERE id=1').get();
  assert.equal(buddy.max_hp, 212);
  assert.equal(buddy.atk, 107);
  assert.equal(buddy.def, 107);
  assert.equal(buddy.spd, 107);
  const field = battle.createField();
  const specialMove = { category: 'special' };
  const untrained = { ...buddy, ev_spa: 0, ev_spdef: 0 };
  const trainedStats = battle.damageStats(buddy, buddy, specialMove, field);
  const untrainedStats = battle.damageStats(untrained, untrained, specialMove, field);
  assert.ok(trainedStats.atk > untrainedStats.atk);
  assert.ok(trainedStats.def > untrainedStats.def);
  const [training] = ctx.awardPokemonEvs('user', [1], 'spe', 9);
  assert.equal(training.bonus.gained, 8);
  assert.equal(db.prepare('SELECT ev_atk FROM catches WHERE id=1').get().ev_atk, 18);
  db.exec("UPDATE pokemon_forms SET slug = 'buddy-gmax', name = 'Buddy Gmax' WHERE id = 1");
  const gmaxHp = ctx.calculateStat(50, 0, 100, true, false, 10, false, 'Common', 1);
  db.prepare('UPDATE catches SET hp = ?, max_hp = ?').run(gmaxHp, gmaxHp);
  db.prepare('UPDATE user_items SET amount = 1 WHERE item_name = ?').run('HP Up');
  ctx.useBuddyVitamin('user', 'HP Up');
  assert.equal(db.prepare('SELECT max_hp FROM catches WHERE id = 1').get().max_hp,
    2 * ctx.calculateStat(50, 0, 100, true, false, 20, false, 'Common'));
  db.close();
});

test('vitamins consume only useful quantities, respect EV caps and reject missing inventory', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER, slug TEXT, name TEXT);
    INSERT INTO pokemon_forms VALUES (1,50,50,50,50,'buddy','Buddy');
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT, is_shiny INTEGER,
      is_golden INTEGER, level INTEGER, hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spd_iv INTEGER,
      ev_hp INTEGER, ev_atk INTEGER, ev_def INTEGER, ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER,
      hp INTEGER, max_hp INTEGER, atk INTEGER, def INTEGER, spd INTEGER, held_item TEXT
    );
    INSERT INTO catches VALUES (1,'user',1,'Buddy','Common',0,0,100,0,0,0,0,0,250,0,0,0,0,200,210,105,105,105,NULL);
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
    INSERT INTO user_items VALUES ('user','Protein',3), ('user','Iron',2);
  `);
  const ctx = vm.createContext({
    db, assertUserId: () => {}, getUser: () => ({ buddy_catch_id: 1 }),
    POWER_ITEM_EVS: {}, SHINY_STAT_MULTIPLIER: 1.1, syncDuplicateCatchState: () => {},
    getUserItemAmount: (id, name) => db.prepare('SELECT amount FROM user_items WHERE user_id=? AND item_name=?').get(id, name)?.amount || 0,
  });
  vm.runInContext(extract(dbSource, 'const EV_STATS =', '\nconst DUPLICATE_CATCH_STATE_FIELDS'), ctx);
  vm.runInContext(extract(dbSource, 'function takeUserItem(', '\nconst PLAYER_BONUSES'), ctx);
  vm.runInContext(extract(dbSource, 'function awardPokemonEvs(', '\nfunction setCatchTeamStatus('), ctx);
  const result = ctx.useBuddyVitamin('user', 'Protein', 'all');
  assert.equal(result.gained, 2);
  assert.equal(result.used, 1);
  assert.equal(db.prepare("SELECT amount FROM user_items WHERE item_name='Protein'").get().amount, 2);
  assert.equal(ctx.useBuddyVitamin('user', 'Protein').error, 'ev_limit');
  assert.equal(ctx.useBuddyVitamin('user', 'Iron', 3).error, 'not_enough_items');
  assert.equal(db.prepare("SELECT amount FROM user_items WHERE item_name='Iron'").get().amount, 2);
  db.prepare('UPDATE catches SET ev_hp=248 WHERE id=1').run();
  const capped = ctx.useBuddyVitamin('user', 'Iron', 'all');
  assert.equal(capped.gained, 10);
  assert.equal(capped.used, 1);
  assert.equal(ctx.useBuddyVitamin('user', 'Iron').error, 'ev_limit');
  db.close();
});

test('Patreon shop buys vitamins by ID or name and charges 20 tokens each', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, patreon_tokens INTEGER);
    INSERT INTO users VALUES ('user', 100);
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
  `);
  const ctx = vm.createContext({
    db, userId: 'user', PREFIX: '.', EMOJIS: { patreonToken: ':token:' },
    getUser: (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id),
    incrementUser: (id, fields) => db.prepare('UPDATE users SET patreon_tokens=patreon_tokens+? WHERE id=?').run(fields.patreon_tokens, id),
    addUserItem: (id, name, amount) => db.prepare('INSERT INTO user_items VALUES (?,?,?)').run(id, name, amount),
    parseAmount: Number, getItemEmoji: () => ':vitamin:',
    message: { reply: (content) => content },
  });
  vm.runInContext(extract(dbSource, 'const VITAMIN_ITEMS =', '\nfunction calculateStat('), ctx);
  vm.runInContext(extract(indexSource, 'function findVitamin(', '\nconst ARCEUS_PLATES'), ctx);
  vm.runInContext(
    `function purchase(purchaseArgs) { ${extract(indexSource, '      const vitaminById =', '\n      const threeWordItem =')} }`,
    ctx
  );
  assert.match(ctx.purchase(['105', '2']), /2x :vitamin: Zinc/);
  assert.match(ctx.purchase(['hp', 'up', '3']), /3x :vitamin: HP Up/);
  assert.equal(db.prepare("SELECT patreon_tokens FROM users WHERE id='user'").get().patreon_tokens, 0);
  assert.equal(db.prepare("SELECT amount FROM user_items WHERE item_name='HP Up'").get().amount, 3);
  assert.match(ctx.purchase(['zinc']), /costs/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM user_items').get().count, 2);
  db.close();
});

test('vitamin use accepts multiword names and all, and the token market displays its emoji', async () => {
  const used = [];
  const ctx = vm.createContext({
    command: 'use', args: ['hp', 'up', 'all'], userId: 'user', PREFIX: '.',
    parseAmount: Number, getItemEmoji: () => ':hpup:', EV_STAT_LABELS: { hp: 'HP' },
    useBuddyVitamin: (...args) => { used.push(args); return { used: 2, pokemon: 'Buddy', stat: 'hp', before: 0, after: 20, gained: 20 }; },
    message: { reply: (content) => content },
  });
  vm.runInContext(extract(dbSource, 'const VITAMIN_ITEMS =', '\nfunction calculateStat('), ctx);
  vm.runInContext(extract(indexSource, 'function findVitamin(', '\nconst ARCEUS_PLATES'), ctx);
  vm.runInContext(
    `function run() { ${extract(indexSource, "    if (command === 'use') {\n      const twoWordVitamin", "\n    if (command === 'use' && /^exp")} }`,
    ctx
  );
  assert.match(ctx.run(), /HP EVs \*\*0\*\* → \*\*20\*\*/);
  assert.deepEqual(used[0], ['user', 'HP Up', 'all']);
  const tokenCtx = vm.createContext({
    EmbedBuilder, EMOJIS: { patreonToken: '<:patreontoken:1560376902374522980>', pokecoin: ':coin:' },
    stats: { volume: 0, average_price: 0 }, monthName: 'November', view: 'sell', PREFIX: '.', userId: 'user',
    getPatreonTokenOrderBook: () => [], describeOrders: () => 'No orders',
    getUser: () => ({ coins: 0, patreon_tokens: 0 }),
  });
  vm.runInContext(
    `${extract(indexSource, '      const buildTokenEmbed =', '\n      const buildTokenButtons =')}\nglobalThis.embed = buildTokenEmbed();`,
    tokenCtx
  );
  const embed = tokenCtx.embed.toJSON();
  assert.match(embed.thumbnail.url, /1560376902374522980\.png/);
  assert.match(embed.fields.at(-1).value, /<:patreontoken:1560376902374522980>/);
});

test('built-in and configured admins retain access including the restored user', () => {
  const context = vm.createContext({
    process: { env: { ADMIN_IDS: 'extra-admin' } },
    getBotAdminPermission: () => null,
  });
  vm.runInContext(extract(indexSource, 'function isConfiguredBotAdminId(', '\nasync function sendPagedEmbeds('), context);
  vm.runInContext('globalThis.worldBossSpawnAllowed = WORLD_BOSS_SPAWN_ALLOWED_USER_IDS;', context);
  for (const id of ['183625933041827840', '1352997432929288194', '378623134816927745', 'other']) {
    assert.equal(context.isConfiguredBotAdmin({ author: { id } }), false);
    assert.equal(context.worldBossSpawnAllowed.has(id), false);
  }
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '426946381098254336' } }), true);
  assert.equal(context.worldBossSpawnAllowed.has('426946381098254336'), false);
  assert.equal(context.isConfiguredBotAdmin({ author: { id: 'extra-admin' } }), true);
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '537500331953881088' } }), true);
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '1514082847609061541' } }), false);
  context.process.env = {};
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '1514082847609061541' } }), true);
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '426946381098254336' } }), true);
  context.process.env = { ADMIN_ID: 'legacy-admin' };
  assert.equal(context.isConfiguredBotAdmin({ author: { id: 'legacy-admin' } }), true);
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '426946381098254336' } }), true);
  context.process.env = { ADMIN_IDS: 'extra-admin, 426946381098254336' };
  assert.equal(context.isConfiguredBotAdmin({ author: { id: '426946381098254336' } }), true);
  assert.equal(context.isConfiguredBotAdmin({ author: { id: 'extra-admin' } }), true);
  context.process.env = { ADMIN_ID: '426946381098254336' };
  assert.equal(context.isConfiguredBotAdminId('426946381098254336'), true);
  assert.equal(context.isConfiguredBotAdminId('537500331953881088'), true);
});

test('removed admins cannot use admin commands while the restored user can use them', async () => {
  const context = vm.createContext({
    process: { env: {} }, PREFIX: '.', args: [], userId: '',
    message: { author: { id: '' }, reply: (text) => text },
    WORLD_BOSS_POOL: [],
    getBotAdminPermission: () => null,
  });
  vm.runInContext(extract(indexSource, 'function isConfiguredBotAdminId(', '\nasync function sendPagedEmbeds('), context);
  vm.runInContext(extract(indexSource, 'function isBotAdmin(', '\nfunction getClanMemberCatchDisplay('), context);
  vm.runInContext(
    `async function run() { if ( ${extract(indexSource, "command === 'adminboss'", '\n    adminCommands:')} }`,
    context,
  );
  vm.runInContext(
    `async function runAdmin() { ${extract(indexSource, '    adminCommands: if (command', '\n      if (args[0]')} } }`,
    context,
  );
  for (const id of ['183625933041827840', '1352997432929288194']) {
    context.userId = id;
    context.message.author.id = id;
    for (const command of ['admin', 'admingive']) {
      context.command = command;
      context.args = [];
      assert.match(await context.runAdmin(), /You do not have permission to use admin commands/);
    }
    for (const [command, args] of [['adminboss', []], ['admin', ['boss']], ['admingive', ['boss']]]) {
      context.command = command;
      context.args = args;
      assert.match(await context.run(), /Only a configured bot admin/);
    }
  }
  vm.runInContext(
    `async function runAdminPc() { ${extract(indexSource, "  let adminPcLookup = false;", "\n  if (command === 'use' && args.length)")} }`,
    context,
  );
  vm.runInContext(
    `async function runAdminPokemon() { ${extract(indexSource, "    if (command === 'pokemon' || command === 'p') {", "\n          if (['mega', 'shiny mega', 'gmax', 'shiny gmax']")} } } } }`,
    context,
  );
  context.command = 'admin';
  context.args = ['pc', 'other'];
  assert.match(await context.runAdminPc(), /You do not have permission to use admin commands/);
  for (const command of ['p', 'pokemon']) {
    context.command = command;
    context.args = ['admin', 'Pikachu'];
    assert.match(await context.runAdminPokemon(), /Only a configured bot admin/);
  }

  context.userId = '426946381098254336';
  context.message.author.id = context.userId;
  for (const command of ['admin', 'admingive']) {
    context.command = command;
    context.args = [];
    assert.equal(await context.runAdmin(), undefined);
  }
  for (const [command, args] of [['adminboss', []], ['admin', ['boss']], ['admingive', ['boss']]]) {
    context.command = command;
    context.args = args;
    assert.match(await context.run(), /World Boss not found/);
  }
  context.command = 'admin';
  context.args = ['pc', 'other'];
  assert.equal(await context.runAdminPc(), undefined);
  assert.equal(context.command, 'pc');
  assert.deepEqual(Array.from(context.args), ['other']);
  for (const command of ['p', 'pokemon']) {
    context.command = command;
    context.args = ['admin', 'helditem', 'missing'];
    context.resolvePokemonForm = () => null;
    assert.match(await context.runAdminPokemon(), /No exact Pokémon or form named/);
  }
});

test('requested user cooldown exemption does not grant guaranteed catch rates', () => {
  const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');
  const start = dbSource.indexOf('const GUARANTEED_CATCH_RATE_USER_IDS = new Set(');
  const end = dbSource.indexOf('\nconst TEAM_MEDALLION_ITEM', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({});
  vm.runInContext(
    `${dbSource.slice(start, end)}\nglobalThis.cooldownExemptions = {
      cooldown: COOLDOWN_EXEMPT_USER_IDS,
      encounter: ENCOUNTER_COOLDOWN_EXEMPT_USER_IDS,
      catchRate: GUARANTEED_CATCH_RATE_USER_IDS,
    };`,
    context
  );
  assert.equal(context.cooldownExemptions.cooldown.has('378623134816927745'), true);
  assert.equal(context.cooldownExemptions.encounter.has('378623134816927745'), true);
  assert.equal(context.cooldownExemptions.catchRate.has('378623134816927745'), false);
});

test('admin command attempts DM the designated user even when channel logging is disabled', async () => {
  const sent = [];
  const context = vm.createContext({
    client: {
      channels: { fetch: async (id) => ({
        isTextBased: () => true,
        send: async (payload) => sent.push({ id, payload }),
      }) },
      users: { fetch: async (id) => ({
        send: async (payload) => sent.push({ id, payload }),
      }) },
    },
    console,
  });
  vm.runInContext(
    extract(indexSource, 'const BOT_LOG_CHANNEL_ID', '\nasync function notifyAdminOfRareSpawn('),
    context
  );
  for (const [command, args] of [
    ['admin', ['pc']], ['admingive', ['boss']], ['adminboss', []],
    ['p', ['ADMIN']], ['pokemon', ['admin']],
    ['gstart', ['pokemon']], ['giveaway', ['set']], ['lot', ['channel']],
  ]) {
    assert.equal(context.isAdminCommand(command, args), true);
  }
  assert.equal(context.isAdminCommand('p', []), false);
  assert.equal(context.isAdminCommand('autospawn', ['set']), false);
  assert.equal(context.isAdminCommand('lottery', ['buy']), false);
  assert.equal(context.shouldLogAdminCommand({ author: { id: '1514082847609061541' } }, 'admin', ['pc']), true);
  assert.equal(context.shouldLogAdminCommand({ author: { id: 'other' } }, 'admin', ['pc']), true);
  assert.equal(context.shouldLogAdminCommand({ author: { id: 'other' } }, 'p', []), false);
  await context.sendAdminCommandLog({
    content: '.admin pokemon <@123> shiny Mew',
    author: { id: '123', username: 'Trainer' },
    guild: { id: '456', name: 'Server' },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, '1514082847609061541');
  assert.equal(sent[0].payload.embeds[0].title, 'Admin command attempted');
  assert.equal(sent[0].payload.embeds[0].description, '.admin pokemon <@123> shiny Mew');
  assert.deepEqual(Array.from(sent[0].payload.allowedMentions.parse), []);
  await context.sendAdminCommandLog({
    content: '.admin pc',
    author: { id: '1514082847609061541', username: 'Owner' },
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].id, '1514082847609061541');
  assert.equal(sent[1].payload.embeds[0].fields[1].value, 'Direct message');
});

test('admin DM failures do not prevent optional channel logging', async () => {
  const sent = [];
  const errors = [];
  const ctx = vm.createContext({
    BOT_LOG_CHANNEL_ID: 'channel', ADMIN_COMMAND_DM_USER_ID: '1514082847609061541',
    client: {
      users: { fetch: async () => { throw new Error('DM unavailable'); } },
      channels: { fetch: async (id) => ({
        isTextBased: () => true, send: async (payload) => sent.push({ id, payload }),
      }) },
    },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract(indexSource, 'async function sendAdminCommandLog(', '\nasync function notifyAdminOfRareSpawn('), ctx);
  await ctx.sendAdminCommandLog({ content: '.admin pc', author: { id: 'trainer', username: 'Trainer' } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'channel');
  assert.match(errors[0][0], /Failed to DM admin command.*1514082847609061541/);
});

test('retired admin slash attempts are logged and rejected without prefix routing', async () => {
  const logged = [];
  const routed = [];
  const replies = [];
  const user = { id: 'trainer', username: 'Trainer' };
  const ctx = vm.createContext({
    PREFIX: '.', MessageFlags, Collection,
    isUserBanned: () => false,
    shouldLogAdminCommand: (_message, command) => command === 'admin',
    sendAdminCommandLog: async (message) => logged.push(message),
    handleMessageCreate: async (message) => routed.push(message),
    client: { users: { fetch: async () => ({ id: 'other' }) } },
    console,
  });
  vm.runInContext(extract(indexSource, 'function createSlashResponse(', '\nasync function handleInteractionCreate('), ctx);
  const interaction = (commandName, args = '', channel = { send: async () => {} }) => ({
    commandName, user, channel, guild: { id: 'guild', name: 'Server' },
    options: { getString: () => args, getUser: () => null },
    deferReply: async () => {}, editReply: async () => ({}), followUp: async () => ({}),
    reply: async (payload) => replies.push(payload),
  });
  await ctx.handleSlashCommand(interaction('admin', 'pc'));
  assert.equal(logged.length, 1);
  assert.equal(logged[0].content, '/admin pc');
  assert.equal(routed.length, 0);
  assert.match(replies[0].content, /Use `\.admin` instead/);
  assert.equal(replies[0].flags, MessageFlags.Ephemeral);
  await ctx.handleSlashCommand(interaction('admin', 'pc', null));
  assert.equal(logged.length, 2);
  assert.equal(routed.length, 0);
  assert.equal(replies.length, 2);
  for (const command of ['admingive', 'adminboss', 'owner']) {
    await ctx.handleSlashCommand(interaction(command, 'pc'));
    assert.match(replies.at(-1).content, new RegExp(`Use \`\\.${command}\` instead`));
    assert.equal(replies.at(-1).flags, MessageFlags.Ephemeral);
  }
  await ctx.handleSlashCommand(interaction('quest', 'status'));
  assert.equal(logged.length, 2);
  assert.equal(routed.length, 1);
  assert.equal(routed[0].adminCommandLogged, false);
});

test('prefix admin attempts are logged independently of channel logging and slash deduplication', () => {
  const logged = [];
  const ctx = vm.createContext({
    shouldLogAdminCommand: (_message, command) => ['admin', 'admingive', 'adminboss'].includes(command),
    sendAdminCommandLog: (message) => logged.push(message),
  });
  const branch = extract(indexSource, '  if (!message.adminCommandLogged', '\n  if (isUserBanned');
  vm.runInContext(`function log(message, command, args) { ${branch} }`, ctx);
  const attempt = { content: '.admin pc' };
  ctx.log(attempt, 'admin', ['pc']);
  ctx.log({ content: '/admin pc', adminCommandLogged: true }, 'admin', ['pc']);
  ctx.log({ content: '.quest' }, 'quest', []);
  assert.deepEqual(logged, [attempt]);
});

test('automated command pattern logging does not send messages to a Discord channel', async () => {
  const sent = [];
  const context = vm.createContext({
    process: { env: {} }, PREFIX: '.',
    client: { channels: { fetch: async (id) => ({
      isTextBased: () => true,
      send: async (payload) => sent.push({ id, payload }),
    }) } },
  });
  vm.runInContext(
    extract(indexSource, 'const BOT_LOG_CHANNEL_ID', '\nconst AUCTION_ANNOUNCEMENT_CHANNEL_ID') +
      extract(indexSource, 'const USER_COMMAND_GAP_MS', '\nfunction isCommandThrottled('),
    context,
  );
  let activity;
  for (let i = 0; i < 6; i++) {
    activity = context.recordCommandCadence({
      author: { id: '123', username: 'Trainer' }, content: '.catch',
      guild: { id: '456', name: 'Server' }, createdTimestamp: 10000 + i * 1000,
    });
  }
  await context.logCommandCadence('123', activity);
  assert.deepEqual(sent, []);
  context.client.channels.fetch = async () => null;
  await context.logCommandCadence('123', activity);
  assert.deepEqual(sent, []);
});

test('guild joins leave blocked servers without fetching inviters or sending DMs', async () => {
  const handlers = {};
  const left = [];
  const context = vm.createContext({
    client: {
      on: (name, handler) => { handlers[name] = handler; },
      users: { fetch: () => assert.fail('Guild joins must not DM users') },
    },
    leaveIfBlockedGuild: async (guild) => left.push(guild.id),
  });
  vm.runInContext(
    extract(indexSource, "client.on('guildCreate'", "\nclient.on('guildDelete'"),
    context,
  );
  const guild = {
    id: '456', name: 'Server', memberCount: 42,
    fetchAuditLogs: () => assert.fail('Guild joins must not fetch audit logs'),
  };
  await handlers.guildCreate(guild);
  assert.deepEqual(left, ['456']);
});

test('ordinary Legendary rolls do not penalize a particular user', () => {
  const math = Object.create(Math);
  math.random = () => 0.002;
  const ctx = vm.createContext({
    Math: math,
    LEGENDARY_BASE_CHANCE: 1 / 333,
    LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 250,
    getChanceFromFlooredOdds: (chance) => chance,
    ENCOUNTER_RARITY_WEIGHTS: { normal: { Common: 1 } },
  });
  vm.runInContext(extract(indexSource, 'function chooseEncounterRarity(', '\nfunction getRandomLegendaryFromGenerations('), ctx);
  assert.equal(ctx.chooseEncounterRarity('normal', false, 0, 0, '426946381098254336'), 'Legendary');
  assert.equal(ctx.chooseEncounterRarity('normal', false, 0, 0, 'another-user'), 'Legendary');
});

test('legacy server blocks are cleared once without clearing new bans', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO bot_settings VALUES ('blocked_guild:123', 'true'), ('blockedXguild:456', 'keep');`);
    const migration = extract(dbSource, 'const clearLegacyBlockedGuilds =', '\nconst removedPokemonVariantQuery');
    vm.runInNewContext(migration, { db });
    assert.equal(db.prepare("SELECT value FROM bot_settings WHERE key = 'blocked_guild:123'").get(), undefined);
    assert.equal(db.prepare("SELECT value FROM bot_settings WHERE key = 'blockedXguild:456'").get().value, 'keep');
    db.prepare("INSERT INTO bot_settings VALUES ('blocked_guild:789', 'true')").run();
    vm.runInNewContext(migration, { db });
    assert.equal(db.prepare("SELECT value FROM bot_settings WHERE key = 'blocked_guild:789'").get().value, 'true');
  } finally { db.close(); }
});

test('only newly blocked guilds are left', async () => {
  const context = vm.createContext({
    console: { log: () => {}, error: (...args) => { throw new Error(args.join(' ')); } },
  });
  vm.runInContext(
    `const storedBlockedGuildIds = [];\n${extract(indexSource, 'const BLOCKED_GUILD_IDS', "\nclient.on('guildCreate'")}\nglobalThis.testBlockedIds = BLOCKED_GUILD_IDS;`,
    context,
  );
  assert.equal(context.testBlockedIds.size, 0);
  context.testBlockedIds.add('newly-blocked');
  let blockedLeft = false;
  await context.leaveIfBlockedGuild({ id: 'newly-blocked', leave: async () => { blockedLeft = true; } });
  assert.equal(blockedLeft, true);
  let left = false;
  await context.leaveIfBlockedGuild({ id: 'unlisted', leave: async () => { left = true; } });
  assert.equal(left, false);
});

test('guilds are not blocked based on who invited the bot', async () => {
  const context = vm.createContext({
    BLOCKED_GUILD_IDS: new Set(),
    console: { log: () => {}, warn: (...args) => { throw new Error(args.join(' ')); }, error: (...args) => { throw new Error(args.join(' ')); } },
  });
  vm.runInContext(
    extract(indexSource, 'async function leaveIfBlockedGuild(', "\nclient.on('guildCreate'"),
    context,
  );
  const adder = { id: '183625933041827840', username: 'Inviter' };
  const guild = {
    id: 'guild',
    fetchAuditLogs: () => assert.fail('Guild joins must not fetch audit logs'),
    leave: async () => { guild.left = true; },
  };
  await context.leaveIfBlockedGuild(guild, adder.id);
  assert.equal(guild.left, undefined);

  let unblockedGuildLeft = false;
  await context.leaveIfBlockedGuild(
    { id: 'other', leave: async () => { unblockedGuildLeft = true; } },
    'unblocked-user',
  );
  assert.equal(unblockedGuildLeft, false);
});

test('CatchBot Pokémon, cost, and duration upgrade prices double at every level', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    `${extract(dbSource, 'const catchbotUpgradeCost =', '\nconst userDefinitions =')}\nglobalThis.testCB_CONFIG = CB_CONFIG;`,
    ctx,
  );
  assert.equal(ctx.testCB_CONFIG.pokemon.costForLvl(0), 5000);
  assert.equal(ctx.testCB_CONFIG.pokemon.costForLvl(9), 2560000);
  assert.equal(ctx.testCB_CONFIG.cost.costForLvl(0), 1000);
  assert.equal(ctx.testCB_CONFIG.cost.costForLvl(9), 512000);
  assert.equal(ctx.testCB_CONFIG.duration.costForLvl(0), 1500);
  assert.equal(ctx.testCB_CONFIG.duration.costForLvl(10), 1536000);
  assert.equal(ctx.testCB_CONFIG.luck.getStat(1), 1);
  assert.equal(ctx.testCB_CONFIG.luck.getStat(10), 10);
  assert.equal(ctx.testCB_CONFIG.luck.costForLvl(1), 2500000);
});

test('Explore, held-item and event catch counters advance and reset independently', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE user_encounter_counters (
        user_id TEXT NOT NULL, source TEXT NOT NULL, category TEXT NOT NULL,
        encounters_since INTEGER NOT NULL DEFAULT 0, last_caught_at INTEGER,
        last_pokemon TEXT, last_catcher_id TEXT,
        PRIMARY KEY (user_id, source, category)
      );
      CREATE TABLE user_event_spawn_counters (
        user_id TEXT PRIMARY KEY, encounters_since INTEGER NOT NULL DEFAULT 0,
        last_caught_at INTEGER, last_pokemon TEXT
      );
      CREATE TABLE user_explore_encounter_counters (
        user_id TEXT NOT NULL, category TEXT NOT NULL, encounters_since INTEGER NOT NULL DEFAULT 0,
        last_caught_at INTEGER, last_pokemon TEXT, PRIMARY KEY (user_id, category)
      );
      CREATE TABLE user_held_item_counters (
        user_id TEXT PRIMARY KEY, encounters_since INTEGER NOT NULL DEFAULT 0,
        last_found_at INTEGER, last_pokemon TEXT, last_rarity TEXT, last_item TEXT
      );
    `);
    const ctx = vm.createContext({
      db,
      assertUserId: (userId) => assert.equal(typeof userId, 'string'),
      initializeEncounterCounter: db.prepare(`
        INSERT OR IGNORE INTO user_encounter_counters (user_id, source, category) VALUES (?, ?, ?)
      `),
      initializeExploreEncounterCounter: db.prepare(`
        INSERT OR IGNORE INTO user_explore_encounter_counters (user_id, category) VALUES (?, ?)
      `),
    });
    vm.runInContext(
      `${extract(dbSource, 'function recordWildEncounterCounter(', '\nfunction getNextDailyReset(')}
       globalThis.testCounters = {
         recordWildEncounterCounter, resetEncounterCounters, getEncounterCounters,
         recordHeldItemEncounterCounter, resetHeldItemEncounterCounter, getHeldItemEncounterCounter,
         recordEventSpawnCatch, getEventSpawnCatch,
       };`,
      ctx,
    );

    ctx.testCounters.recordWildEncounterCounter('trainer', 'explore');
    ctx.testCounters.recordWildEncounterCounter('trainer', 'explore');
    ctx.testCounters.recordWildEncounterCounter('trainer', 'pokemon');
    ctx.testCounters.recordWildEncounterCounter('trainer', 'fishing');
    ctx.testCounters.resetEncounterCounters('trainer', 'explore', ['golden'], 'Treecko', 123);
    const explore = ctx.testCounters.getEncounterCounters('trainer');
    assert.equal(explore.find((counter) => counter.source === 'explore' && counter.category === 'golden').encounters_since, 0);
    assert.equal(explore.find((counter) => counter.source === 'explore' && counter.category === 'golden').last_pokemon, 'Treecko');
    assert.equal(explore.find((counter) => counter.source === 'explore' && counter.category === 'shiny').encounters_since, 2);
    assert.equal(explore.find((counter) => counter.source === 'pokemon' && counter.category === 'shiny').encounters_since, 1);
    assert.equal(explore.find((counter) => counter.source === 'fishing' && counter.category === 'shiny').encounters_since, 1);
    assert.equal(explore.find((counter) => counter.source === 'fishing' && counter.category === 'golden').encounters_since, 1);
    ctx.testCounters.resetEncounterCounters('trainer', 'fishing', ['golden'], 'Magikarp', 234);
    ctx.testCounters.recordWildEncounterCounter('trainer', 'pokemon');
    let fishingGolden = ctx.testCounters.getEncounterCounters('trainer')
      .find((counter) => counter.source === 'fishing' && counter.category === 'golden');
    assert.equal(fishingGolden.encounters_since, 0);
    assert.equal(fishingGolden.last_pokemon, 'Magikarp');
    assert.equal(fishingGolden.last_caught_at, 234);
    ctx.testCounters.recordWildEncounterCounter('trainer', 'fishing');
    fishingGolden = ctx.testCounters.getEncounterCounters('trainer')
      .find((counter) => counter.source === 'fishing' && counter.category === 'golden');
    assert.equal(fishingGolden.encounters_since, 1);
    assert.equal(ctx.testCounters.getEncounterCounters('trainer')
      .find((counter) => counter.source === 'fishing' && counter.category === 'shiny').encounters_since, 2);

    ctx.testCounters.recordHeldItemEncounterCounter('trainer');
    ctx.testCounters.recordHeldItemEncounterCounter('trainer');
    ctx.testCounters.resetHeldItemEncounterCounter('trainer', 'Spearow', 'Rare', 'Nugget', 456);
    let heldItem = ctx.testCounters.getHeldItemEncounterCounter('trainer');
    assert.equal(heldItem.encounters_since, 0);
    assert.equal(heldItem.last_found_at, 456);
    assert.equal(heldItem.last_pokemon, 'Spearow');
    assert.equal(heldItem.last_item, 'Nugget');
    ctx.testCounters.recordHeldItemEncounterCounter('trainer');
    heldItem = ctx.testCounters.getHeldItemEncounterCounter('trainer');
    assert.equal(heldItem.encounters_since, 1);

    db.prepare('INSERT INTO user_event_spawn_counters (user_id, encounters_since) VALUES (?, ?)').run('trainer', 552);
    ctx.testCounters.recordWildEncounterCounter('trainer', 'pokemon');
    ctx.testCounters.recordWildEncounterCounter('trainer', 'fishing');
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 552);
    const recordCatch = extract(indexSource,
      "    if (counterSource === 'pokemon') {\n      recordEventSpawnCatch",
      '\n    const eggAbilityBoost');
    ctx.userId = 'trainer';
    ctx.isEventOpen = () => true;
    ctx.halloweenEvent = {};
    ctx.isEventChecklistSpawn = (pokemon) => pokemon.name === 'Checklist Pokémon';
    ctx.target = { name: 'Pikachu', isEventSpawn: false };
    ctx.counterSource = 'pokemon';
    vm.runInContext(recordCatch, ctx);
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 553);
    for (const source of ['fishing', 'explore', null]) {
      ctx.counterSource = source;
      vm.runInContext(recordCatch, ctx);
      assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 553);
    }
    ctx.target = { name: 'Event Pokémon', isEventSpawn: true };
    ctx.counterSource = 'pokemon';
    vm.runInContext(recordCatch, ctx);
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 0);
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').last_pokemon, 'Event Pokémon');
    ctx.target = { name: 'Pikachu', isEventSpawn: false };
    vm.runInContext(recordCatch, ctx);
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 1);
    ctx.target = { name: 'Checklist Pokémon', isEventSpawn: false };
    vm.runInContext(recordCatch, ctx);
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 0);
    ctx.isEventOpen = () => false;
    vm.runInContext(recordCatch, ctx);
    assert.equal(ctx.testCounters.getEventSpawnCatch('trainer').encounters_since, 1);
  } finally {
    db.close();
  }
});

test('.co renders aligned Pokémon, Fishing, Explore, and held-item columns', async () => {
  const encounterCounters = [
    { source: 'pokemon', category: 'legendary', encounters_since: 10, last_caught_at: 100, last_pokemon: 'Mewtwo' },
    { source: 'pokemon', category: 'shiny', encounters_since: 20, last_caught_at: 200, last_pokemon: 'Pikachu' },
    { source: 'fishing', category: 'legendary', encounters_since: 30, last_caught_at: 300, last_pokemon: 'Kyogre' },
    { source: 'fishing', category: 'shiny', encounters_since: 40, last_caught_at: 400, last_pokemon: 'Magikarp' },
    { source: 'fishing', category: 'golden', encounters_since: 45, last_caught_at: 450, last_pokemon: 'Clamperl' },
    { source: 'explore', category: 'golden', encounters_since: 50, last_caught_at: 500, last_pokemon: 'Treecko' },
    { source: 'explore', category: 'shiny', encounters_since: 60, last_caught_at: 600, last_pokemon: 'Bulbasaur' },
    { source: 'explore', category: 'legendary', encounters_since: 70, last_caught_at: 700, last_pokemon: 'Mew' },
  ];
  const ctx = vm.createContext({
    command: 'co',
    userId: 'trainer',
    EmbedBuilder,
    HELD_ITEM_EMOJI: '🎒',
    EMOJIS: { eventticket: '🎟️' },
    getEncounterCounters: () => encounterCounters,
    getHeldItemEncounterCounter: () => ({
      encounters_since: 8, last_found_at: 800, last_pokemon: 'Smeargle', last_rarity: 'Rare', last_item: 'Nugget',
    }),
    getEventSpawnCatch: () => ({ encounters_since: 9, last_caught_at: 900, last_pokemon: 'Eevee' }),
    getRarityEmojis: () => '⭐',
    message: { author: { username: 'Trainer' }, reply: async (payload) => payload },
  });
  vm.runInContext(
    `async function run() {
      ${extract(indexSource, "    if (command === 'counters' || command === 'co') {", "\n    if (command === 'streak' || command === 'streaks') {")}
    }`,
    ctx,
  );
  const response = await ctx.run();
  const embed = response.embeds[0].toJSON();
  assert.equal(embed.fields.length, 3);
  assert.match(embed.description, /<:magnifyingglass:1569838771791466546> - Explore Counters/);
  assert.match(embed.description, /Event tracks Pokémon catches since the last event catch/);
  assert.match(embed.fields[0].value, /Item found/);
  assert.match(embed.fields[1].value, /8 - ⭐ Smeargle \(Nugget\)/);
  assert.match(embed.fields[0].value, /Golden spawn/);
  assert.match(embed.fields[0].value, /<:oldrod:1560319797265301534> ⭐ Golden spawn/);
  assert.match(embed.fields[1].value, /45 - ⭐ Clamperl/);
  assert.equal(embed.fields[0].value.split('\n').length, embed.fields[1].value.split('\n').length);
  assert.equal(embed.fields[1].value.split('\n').length, embed.fields[2].value.split('\n').length);
});

test('encounter counter migration preserves existing data and permits Golden fishing counters', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE user_encounter_counters (
        user_id TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('pokemon', 'fishing')),
        category TEXT NOT NULL CHECK (category IN ('legendary', 'shiny')),
        encounters_since INTEGER NOT NULL DEFAULT 0, last_caught_at INTEGER,
        last_pokemon TEXT, last_catcher_id TEXT, PRIMARY KEY (user_id, source, category)
      );
      INSERT INTO user_encounter_counters VALUES ('trainer', 'fishing', 'shiny', 23, 123, 'Magikarp', 'trainer');
    `);
    const migration = extract(dbSource, 'const encounterCounterSql =', "\ndb.exec('DROP TABLE IF EXISTS user_event_spawn_catches')");
    vm.runInNewContext(migration, { db });
    vm.runInNewContext(migration, { db });
    assert.deepEqual(db.prepare('SELECT * FROM user_encounter_counters').get(), {
      user_id: 'trainer', source: 'fishing', category: 'shiny', encounters_since: 23,
      last_caught_at: 123, last_pokemon: 'Magikarp', last_catcher_id: 'trainer',
    });
    db.prepare("INSERT INTO user_encounter_counters (user_id, source, category) VALUES (?, 'fishing', 'golden')")
      .run('trainer');
  } finally { db.close(); }
});

test('buddy history defaults to descending EXP', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE catches (
        user_id TEXT, id INTEGER, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER,
        hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER,
        level INTEGER, experience INTEGER, ever_buddy INTEGER
      );
      INSERT INTO catches VALUES
        ('trainer', 1, 1, 0, 0, 10, 10, 10, 10, 10, 10, 100, 10, 1),
        ('trainer', 2, 2, 0, 0, 10, 10, 10, 10, 10, 10, 10, 100, 1),
        ('trainer', 3, 3, 0, 0, 10, 10, 10, 10, 10, 10, 50, 50, 1);
    `);
    const ctx = vm.createContext({
      db,
      assertUserId: (userId) => assert.equal(typeof userId, 'string'),
      getUser: () => ({ buddy_catch_id: null }),
    });
    vm.runInContext(
      `${extract(dbSource, 'function getUserBuddyHistory(', '\nfunction getUserTeam(')}
       globalThis.testBuddyHistory = getUserBuddyHistory;`,
      ctx,
    );
    assert.deepEqual([...ctx.testBuddyHistory('trainer').map((pokemon) => pokemon.experience)], [100, 50, 10]);
  } finally {
    db.close();
  }
});

test('buddy info move details are view-only while the active buddy move page keeps its commands', () => {
  const source = extract(indexSource, 'function createBuddyMovesEmbed(', '\nconst activeTradeLocks');
  const ctx = vm.createContext({
    EmbedBuilder,
    MOVES_PER_PAGE: 10,
    PREFIX: '.',
    EMOJIS: { pokecoin: '🪙' },
    getPokemonMove: (name) => ({ name, type: 'normal', power: 40, accuracy: 100 }),
    getTypeEmoji: (type) => type,
    isMaxMove: () => false,
  });
  vm.runInContext(source, ctx);
  const pokemon = { name: 'Testmon' };
  const learnset = { moves: ['tackle'], pokemon: {} };
  const viewOnly = ctx.createBuddyMovesEmbed(pokemon, learnset, [], 0, 0, true).toJSON();
  assert.match(viewOnly.description, /tackle/);
  assert.match(viewOnly.description, /View-only/);
  assert.doesNotMatch(viewOnly.description, /move replace/);

  const editable = ctx.createBuddyMovesEmbed(pokemon, learnset, [], 0, 50000).toJSON();
  assert.match(editable.description, /move replace/);
});

test('market sale history returns only the latest sale', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE market_sales (
        id INTEGER PRIMARY KEY, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER,
        sale_price INTEGER, quantity INTEGER, sold_at TEXT
      );
      INSERT INTO market_sales VALUES
        (1, 25, 0, 0, 100, 1, '2026-11-08'),
        (2, 25, 0, 0, 200, 2, '2026-11-09'),
        (3, 25, 0, 0, 450, 3, '2026-11-10');
    `);
      const ctx = vm.createContext({ db });
    vm.runInContext(
      `${extract(dbSource, 'function getMarketSaleHistory(', '\nfunction getUserMarketSaleSummary(')}
       globalThis.testMarketHistory = getMarketSaleHistory;`,
      ctx,
    );
    const history = ctx.testMarketHistory(25);
    assert.equal(history.sale_count, 3);
    assert.deepEqual([...history.recent], [{ sale_price: 450, quantity: 3, sold_at: '2026-11-10' }]);
  } finally {
    db.close();
  }
});

test('CatchBot reset clears only CatchBot fields for an existing user', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, catchbot_runs INTEGER, catchbot_end INTEGER,
        coins INTEGER, total_catches INTEGER
      );
      CREATE TABLE catchbot_data (
        user_id TEXT PRIMARY KEY, spent_upgrades INTEGER, pokemon_lvl INTEGER, cost_lvl INTEGER,
        duration_lvl INTEGER, luck_lvl INTEGER, c_caught INTEGER, u_caught INTEGER,
        r_caught INTEGER, sr_caught INTEGER, l_caught INTEGER, s_caught INTEGER,
        g_caught INTEGER, golden_caught INTEGER, running_until INTEGER, hours_running INTEGER,
        completion_notified_until INTEGER
      );
      CREATE TABLE clan_members (user_id TEXT PRIMARY KEY, catches INTEGER, catchbot INTEGER);
      CREATE TABLE clan_activity_periods (user_id TEXT, catches INTEGER, catchbot INTEGER);
      INSERT INTO users VALUES ('target', 19, 123, 5000, 40), ('other', 7, 456, 9000, 80);
      INSERT INTO catchbot_data VALUES ('target', 10, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 123, 2, 123);
      INSERT INTO catchbot_data VALUES ('other', 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 456, 1, 456);
      INSERT INTO clan_members VALUES ('target', 31, 2), ('other', 41, 3);
      INSERT INTO clan_activity_periods VALUES ('target', 15, 5), ('other', 16, 6);
    `);
    const ctx = vm.createContext({ db, assertUserId: (id) => assert.equal(typeof id, 'string') });
    vm.runInContext(
      extract(dbSource, 'function resetCatchbotData(', '\nconst questTemplatesPath ='),
      ctx,
    );

    assert.equal(ctx.resetCatchbotData('target'), true);
    assert.deepEqual(db.prepare('SELECT * FROM users WHERE id = ?').get('target'), {
      id: 'target', catchbot_runs: 0, catchbot_end: 0, coins: 5000, total_catches: 40,
    });
    assert.deepEqual(db.prepare('SELECT * FROM catchbot_data WHERE user_id = ?').get('target'), {
      user_id: 'target', spent_upgrades: 0, pokemon_lvl: 0, cost_lvl: 0, duration_lvl: 0,
      luck_lvl: 0, c_caught: 0, u_caught: 0, r_caught: 0, sr_caught: 0, l_caught: 0,
      s_caught: 0, g_caught: 0, golden_caught: 0, running_until: 0, hours_running: 0,
      completion_notified_until: 0,
    });
    assert.deepEqual(db.prepare('SELECT * FROM clan_members WHERE user_id = ?').get('target'), {
      user_id: 'target', catches: 31, catchbot: 0,
    });
    assert.deepEqual(db.prepare('SELECT * FROM clan_activity_periods WHERE user_id = ?').get('target'), {
      user_id: 'target', catches: 15, catchbot: 0,
    });
    assert.equal(ctx.resetCatchbotData('missing'), false);
    assert.deepEqual(db.prepare('SELECT * FROM users WHERE id = ?').get('other'), {
      id: 'other', catchbot_runs: 7, catchbot_end: 456, coins: 9000, total_catches: 80,
    });
  } finally {
    db.close();
  }
});

test('server-wide channel boosts stay capped in the designated server and stack elsewhere', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE channel_catch_rate_boosts (
      user_id TEXT NOT NULL, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      PRIMARY KEY (user_id, guild_id, channel_id)
    )`);
    const server = '1560102297198006274';
    const otherBoostedServer = '1565161395496943709';
    db.prepare('INSERT INTO channel_catch_rate_boosts (user_id, guild_id, channel_id) VALUES (?, ?, ?)')
      .run('owner', server, 'existing-channel');
    const ctx = vm.createContext({ db, assertUserId: (id) => assert.ok(id) });
    vm.runInContext(extract(dbSource, 'const GUILD_CHANNEL_CATCH_RATE_BOOSTS =', '\nfunction getPokemonFormBySlug('), ctx);
    for (const channel of ['existing-channel', 'new-channel']) {
      assert.equal(ctx.getChannelCatchRateBoost('user', server, channel), 5);
      assert.equal(ctx.getChannelCatchRateBoost('another-user', server, channel), 5);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM channel_catch_rate_boosts WHERE guild_id = ?').get(server).count, 0);
    assert.equal(ctx.addChannelCatchRateBoost('owner', server, 'new-channel'), 'already');
    assert.equal(ctx.getChannelCatchRateBoost('another-user', server, 'new-channel'), 5);
    assert.equal(ctx.getChannelCatchRateBoost('user', otherBoostedServer, 'channel'), 5);
    assert.equal(ctx.getChannelCatchRateBoost('user', 'other-server', 'channel'), 0);
    assert.equal(ctx.addChannelCatchRateBoost('owner', otherBoostedServer, 'channel'), 'added');
    assert.equal(ctx.getChannelCatchRateBoost('another-user', otherBoostedServer, 'channel'), 10);
    assert.equal(ctx.setChannelCatchRateBoost('owner', otherBoostedServer, 'channel', false), true);
    assert.equal(ctx.getChannelCatchRateBoost('user', otherBoostedServer, 'channel'), 5);

    const rateCtx = vm.createContext({
      Math: Object.assign(Object.create(Math), { random: () => 1.02 / 167 }),
      LEGENDARY_BASE_CHANCE: 1 / 167, LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 125,
      HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
      ENCOUNTER_RARITY_WEIGHTS: { normal: { Common: 1 } },
    });
    vm.runInContext(extract(indexSource, 'function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
      + extract(indexSource, 'function chooseEncounterRarity(', '\nfunction getRandomLegendaryFromGenerations('), rateCtx);
    vm.runInContext(extract(indexSource, 'function getCatchChance(', '\nfunction getCatchCoinReward('), rateCtx);
    const boost = ctx.getChannelCatchRateBoost('user', server, 'new-channel');
    assert.equal(rateCtx.getCatchChance(50, 0, 0, boost), 55);
    assert.equal(rateCtx.chooseEncounterRarity('normal', false, boost), 'Legendary');
    assert.equal(rateCtx.chooseEncounterRarity('normal', false, 0), 'Common');
  } finally {
    db.close();
  }
});

test('channel boost command shows the current automatic boost separately from manual channels', async () => {
  const source = extract(indexSource, "    if (command === 'channel') {", "\n    if (command === 'rarespawn')");
  const ctx = vm.createContext({
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    client: { guilds: { cache: new Map() } },
    getBoostedChannels: () => [],
    getMessageChannelCatchRateBoost: (_userId, message) => message.guildId === '1560102297198006274' || !message.guildId ? 5 : 0,
    UNLIMITED_CHANNEL_BOOSTER_IDS: new Set(),
  });
  vm.runInContext(`async function run(message, args) {
    const command = 'channel'; const userId = 'user'; ${source}
  }`, ctx);
  let payload;
  const message = {
    guildId: '1560102297198006274', channelId: 'channel',
    author: { username: 'Trainer' }, reply: async (value) => { payload = value; return {}; },
  };
  await ctx.run(message, ['boost']);
  let embed = payload.embeds[0].toJSON();
  assert.match(embed.description, /not manually boosted/);
  assert.match(embed.fields.find((field) => field.name === 'Current channel').value, /\+5 percentage points.*\+5% relative.*server-wide/);
  message.guildId = 'other-server';
  await ctx.run(message, ['boost']);
  embed = payload.embeds[0].toJSON();
  assert.match(embed.fields.find((field) => field.name === 'Current channel').value, /No channel or server-wide/);
  message.guildId = null;
  await ctx.run(message, ['boost']);
  const dmField = payload.embeds[0].toJSON().fields.find((field) => field.name === 'Your DM channel');
  assert.match(dmField.value, /\+5 percentage points.*\+5% relative.*in this DM/);
});

test('channel boost listing checks each viewer and hides server names', async () => {
  const source = extract(indexSource, "    if (command === 'channel') {", "\n    if (command === 'rarespawn')");
  const handlers = {};
  const channel = {
    name: 'private-channel',
    isThread: () => false,
    permissionsFor: (member) => ({ has: () => member.id === 'allowed' }),
  };
  const guild = {
    name: 'Boosted Server',
    channels: { fetch: async () => channel },
    members: { fetch: async ({ user }) => ({ id: user }) },
  };
  const ctx = vm.createContext({
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ComponentType, PermissionsBitField,
    client: { guilds: { cache: new Map([['boosted-guild', guild]]) } },
    DIRECT_MESSAGE_CHANNEL_GUILD_ID: '@me',
    getBoostedChannels: () => [
      { guild_id: 'boosted-guild', channel_id: 'private-channel' },
      { guild_id: '@me', channel_id: 'dm-channel' },
    ],
    getMessageChannelCatchRateBoost: () => 0,
    UNLIMITED_CHANNEL_BOOSTER_IDS: new Set(),
  });
  vm.runInContext(`async function run(message, args) {
    const command = 'channel'; const userId = 'user'; ${source}
  }`, ctx);
  let payload;
  const message = {
    guildId: 'current-guild', channelId: 'current-channel',
    author: { username: 'Trainer' },
    reply: async (value) => {
      payload = value;
      return { createMessageComponentCollector: () => ({ on: (event, handler) => { handlers[event] = handler; } }) };
    },
  };

  await ctx.run(message, ['boost']);
  assert.doesNotMatch(payload.embeds[0].toJSON().description, /private-channel|Boosted Server/);
  const view = async (viewerId) => {
    let response;
    await handlers.collect({
      user: { id: viewerId },
      deferReply: async (options) => assert.equal(options.ephemeral, true),
      editReply: async (value) => { response = value; return {}; },
    });
    return response.embeds[0].toJSON().description;
  };
  assert.equal(await view('allowed'), '• [#private-channel](https://discord.com/channels/boosted-guild/private-channel)\n• #Unknown');
  assert.equal(await view('denied'), '• #Unknown\n• #Unknown');
  assert.equal(await view('user'), '• #Unknown\n• [Your DM channel](https://discord.com/channels/@me/dm-channel)');
});

test('channel boost listing checks private thread membership and reports lookup errors', async () => {
  const source = extract(indexSource, "    if (command === 'channel') {", "\n    if (command === 'rarespawn')");
  const handlers = {};
  let members = new Collection();
  let failure = null;
  const channel = {
    name: 'private-thread', type: ChannelType.PrivateThread,
    isThread: () => true,
    permissionsFor: () => ({ has: (permission) => permission === PermissionsBitField.Flags.ViewChannel }),
    members: { fetch: async () => { if (failure) throw failure; return members; } },
  };
  const errors = [];
  const ctx = vm.createContext({
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ComponentType, PermissionsBitField,
    console: { error: (...args) => errors.push(args) },
    client: { guilds: { cache: new Map([['guild', {
      channels: { fetch: async () => channel },
      members: { fetch: async () => ({}) },
    }]]) } },
    DIRECT_MESSAGE_CHANNEL_GUILD_ID: '@me',
    getBoostedChannels: () => [{ guild_id: 'guild', channel_id: 'thread' }],
    getMessageChannelCatchRateBoost: () => 0,
    UNLIMITED_CHANNEL_BOOSTER_IDS: new Set(),
  });
  vm.runInContext(`async function run(message, args) {
    const command = 'channel'; const userId = 'user'; ${source}
  }`, ctx);
  await ctx.run({
    guildId: 'guild', author: { username: 'Trainer' },
    reply: async () => ({ createMessageComponentCollector: () => ({ on: (event, handler) => { handlers[event] = handler; } }) }),
  }, ['boost']);
  const view = async () => {
    let response;
    await handlers.collect({
      user: { id: 'viewer' }, deferReply: async () => {},
      editReply: async (value) => { response = value; return {}; },
    });
    return response;
  };
  assert.equal((await view()).embeds[0].toJSON().description, '• #Unknown');
  members = new Collection([['viewer', {}]]);
  assert.match((await view()).embeds[0].toJSON().description, /\[#private-thread\]/);
  failure = new Error('network error');
  assert.match((await view()).content, /Could not load boosted channels/);
  assert.equal(errors.length, 1);
});

test('channel boost pages recheck viewer access and only load the requested page', async () => {
  const source = extract(indexSource, "    if (command === 'channel') {", "\n    if (command === 'rarespawn')");
  const publicHandlers = {};
  const pageHandlers = {};
  const fetched = [];
  let allowed = true;
  const ctx = vm.createContext({
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ComponentType, PermissionsBitField,
    client: { guilds: { cache: new Map([['guild', {
      channels: { fetch: async (id) => {
        fetched.push(id);
        return { name: id, isThread: () => false, permissionsFor: () => ({ has: () => allowed }) };
      } },
      members: { fetch: async () => ({}) },
    }]]) } },
    DIRECT_MESSAGE_CHANNEL_GUILD_ID: '@me',
    getBoostedChannels: () => Array.from({ length: 11 }, (_, i) => ({ guild_id: 'guild', channel_id: `channel-${i}` })),
    getMessageChannelCatchRateBoost: () => 0,
    UNLIMITED_CHANNEL_BOOSTER_IDS: new Set(),
  });
  vm.runInContext(`async function run(message, args) {
    const command = 'channel'; const userId = 'user'; ${source}
  }`, ctx);
  await ctx.run({
    guildId: 'guild', author: { username: 'Trainer' },
    reply: async () => ({ createMessageComponentCollector: () => ({ on: (event, handler) => { publicHandlers[event] = handler; } }) }),
  }, ['boost']);
  let payload;
  await publicHandlers.collect({
    user: { id: 'viewer' }, deferReply: async () => {},
    editReply: async (value) => {
      payload = value;
      return { createMessageComponentCollector: () => ({ on: (event, handler) => { pageHandlers[event] = handler; } }) };
    },
  });
  assert.equal(fetched.length, 10);
  assert.match(payload.embeds[0].toJSON().description, /#channel-0/);
  allowed = false;
  await pageHandlers.collect({
    user: { id: 'viewer' }, customId: 'chboost:next', deferUpdate: async () => {},
    editReply: async (value) => { payload = value; },
  });
  assert.equal(fetched.length, 11);
  assert.equal(payload.embeds[0].toJSON().description, '• #Unknown');
});

test('DMs get the automatic Legendary+ rate boost and a private incense scope', () => {
  const ctx = vm.createContext({
    PATREON_TIER_ORDER: ['common', 'uncommon', 'rare', 'superRare', 'legendary', 'shiny', 'golden'],
    getUser: (userId) => ({ patreon_tier: userId === 'legendary' ? 'legendary' : 'rare' }),
    getChannelCatchRateBoost: (userId, guildId, channelId) =>
      guildId === '@me' && channelId === 'dm-channel' ? 2 : 0,
  });
  vm.runInContext(
    extract(indexSource, 'const DIRECT_MESSAGE_CHANNEL_GUILD_ID =', '\nconst WORLD_BOSS_SPAWN_ALLOWED_USER_IDS'),
    ctx
  );
  assert.equal(ctx.getMessageChannelCatchRateBoost('legendary', { guildId: null, channelId: 'dm-channel' }), 7);
  assert.equal(ctx.getMessageChannelCatchRateBoost('rare', { guildId: null, channelId: 'dm-channel' }), 2);
  assert.equal(ctx.getMessageChannelCatchRateBoost('legendary', { guildId: 'server', channelId: 'dm-channel' }), 0);
  assert.equal(ctx.getMessageIncenseScope({ guildId: 'server', author: { id: 'alice' } }), 'server');
  assert.equal(ctx.getMessageIncenseScope({ guildId: null, author: { id: 'alice' } }), 'dm:alice');
});

test('incense can be activated with charges scoped to the invoking DM', async () => {
  const start = indexSource.indexOf("    if (command === 'incense' || command === 'inc') {");
  const end = indexSource.indexOf("\n\n    if (command === 'doublexp'", start);
  assert.ok(start >= 0 && end > start);
  const changes = [];
  const context = vm.createContext({
    command: 'inc', args: ['2'], userId: 'alice', BASE_INCENSE_CHARGES: 100,
    EMOJIS: { incense: ':incense:' }, PREFIX: '.',
    PATREON_TIER_ORDER: ['common', 'uncommon', 'rare', 'superRare', 'legendary', 'shiny', 'golden'],
    getPatreonPerks: () => ({ incenseBonus: 0 }), parseAmount: Number,
    db: { transaction: (callback) => callback },
    getUserItems: () => [{ item_name: 'Incense', amount: 2 }],
    takeUserItem: () => true,
    addIncenseCharges: (...args) => changes.push(['charges', ...args]),
    recordIncenseContribution: (...args) => changes.push(['contribution', ...args]),
    getIncenseCharges: () => 200,
    message: {
      guildId: null, guild: null, channelId: 'dm-channel', author: { id: 'alice' },
      reply: async (content) => content,
    },
  });
  const scopeHelpers = extract(
    indexSource,
    'const DIRECT_MESSAGE_CHANNEL_GUILD_ID =',
    '\nconst WORLD_BOSS_SPAWN_ALLOWED_USER_IDS'
  );
  vm.runInContext(
    `${scopeHelpers}\nasync function run() { ${indexSource.slice(start, end)} }`,
    context
  );
  const reply = await context.run();
  assert.deepEqual(changes, [
    ['charges', 'dm:alice', 200],
    ['contribution', 'dm:alice', 'alice', 2, 200],
  ]);
  assert.match(reply, /Your DM channel now has \*\*200\*\* charges/);
});

test('DM battles and Egg hatches consume incense from the private DM scope', async () => {
  const consumeScopes = [];
  const context = vm.createContext({
    getActivePromos: () => [{ drops: { egg: {} } }],
    consumeIncenseCharge: (scope) => { consumeScopes.push(scope); return true; },
    getPromoChanceMultiplier: (_userId, incenseActive) => (incenseActive ? 1.1 : 1),
    rollPromoItemDrop: () => false,
    console: { error: (...args) => { throw new Error(args.join(' ')); } },
  });
  const scopeHelpers = extract(
    indexSource,
    'const DIRECT_MESSAGE_CHANNEL_GUILD_ID =',
    '\nconst WORLD_BOSS_SPAWN_ALLOWED_USER_IDS'
  );
  const promoDrops = extract(
    indexSource,
    'async function rollActivityPromoDrops(',
    '\nasync function announcePromoClaim('
  );
  vm.runInContext(`${scopeHelpers}\n${promoDrops}`, context);
  await context.rollActivityPromoDrops({ id: 'alice' }, null, {}, 'egg');
  assert.deepEqual(consumeScopes, ['dm:alice']);
});

test('claiming a promo Golden Pokémon records it as seen', () => {
  const seen = [];
  const form = {
    id: 123, name: 'Promo Pokémon', species_name: 'Promo Pokémon', base_hp: 50,
    base_atk: 50, base_def: 50, base_spd: 50,
  };
  const ctx = vm.createContext({
    userId: 'trainer',
    promo: { costCoins: 500, costItems: 2, itemName: 'Promo Token', speciesId: 123 },
    isPromoActive: () => true,
    getUser: () => ({ coins: 1000 }),
    isPokemonVariantRemoved: () => false,
    db: {
      prepare: (sql) => ({
        get: () => sql.includes('user_items') ? { amount: 2 } : form,
      }),
      transaction: (callback) => ({ immediate: callback }),
    },
    incrementUser: () => {},
    takeUserItem: () => true,
    saveGoldenCatch: () => {},
    recordPokemonSeen: (...args) => seen.push(args),
  });
  const claimHelper = extract(
    indexSource,
    '      const promoItemCount =',
    '\n      const buildClaimEmbed ='
  );
  const result = vm.runInContext(`${claimHelper}\nclaimPromo(promo)`, ctx);

  assert.equal(result.form, form);
  assert.deepEqual(seen, [['trainer', 123, false, true]]);
});

test('promo scheduling respects its start and end timestamps', () => {
  const ctx = vm.createContext({ Date });
  vm.runInContext(extract(promoSource, 'function isPromoActive(', '\n// Reads promo.json'), ctx);
  const promo = {
    startsAt: '2026-11-24T05:00:00.000Z',
    endsAt: '2026-11-29T05:00:00.000Z',
  };
  assert.equal(ctx.isPromoActive(promo, Date.parse('2026-11-24T04:59:59.999Z')), false);
  assert.equal(ctx.isPromoActive(promo, Date.parse('2026-11-24T05:00:00.000Z')), true);
  assert.equal(ctx.isPromoActive(promo, Date.parse('2026-11-29T04:59:59.999Z')), true);
  assert.equal(ctx.isPromoActive(promo, Date.parse('2026-11-29T05:00:00.000Z')), false);
});

test('December promos activate and enter history at their exact 05:00 UTC boundaries', () => {
  const promo = require('../promo');
  const names = (time) => promo.getActivePromos(Date.parse(time)).map((entry) => entry.name);
  const history = (time) => promo.getPastPromos(Date.parse(time));
  assert.deepEqual(names('2026-12-21T04:59:59.999Z'), ['Golden Groudon']);
  assert.deepEqual(names('2026-12-21T05:00:00.000Z'), []);
  assert.deepEqual(names('2026-12-24T04:59:59.999Z'), []);
  assert.deepEqual(names('2026-12-24T05:00:00.000Z'), ['Golden Delibird']);
  assert.deepEqual(names('2026-12-28T04:59:59.999Z'), ['Golden Delibird']);
  assert.deepEqual(names('2026-12-28T05:00:00.000Z'), []);
  assert.equal(history('2026-12-21T04:59:59.999Z').some((entry) => entry.name === 'Golden Groudon'), false);
  const between = history('2026-12-21T05:00:00.000Z');
  assert.equal(between[0].name, 'Golden Groudon');
  assert.equal(between[0].start, 'December 16, 2026');
  assert.equal(between[0].end, 'December 21, 2026');
  assert.equal(between[0].emoji, '<:goldenmagmacore:1581315185950597191>');
  assert.equal(between.some((entry) => entry.name === 'Golden Delibird'), false);
  const ended = history('2026-12-28T05:00:00.000Z');
  assert.deepEqual(ended.slice(0, 2).map((entry) => entry.name), ['Golden Delibird', 'Golden Groudon']);
  assert.equal(ended[0].end, 'December 28, 2026');
  assert.equal(ended.filter((entry) => entry.name === 'Golden Groudon').length, 1);
});

test('the New Years Promo schedules Golden Jirachi and Golden Stars at the exact UTC boundaries', () => {
  const promo = require('../promo');
  const before = Date.parse('2026-12-30T04:59:59.999Z');
  const start = Date.parse('2026-12-30T05:00:00.000Z');
  const last = Date.parse('2027-01-05T04:59:59.999Z');
  const end = Date.parse('2027-01-05T05:00:00.000Z');
  assert.equal(promo.getActivePromos(before).some((entry) => entry.speciesId === 385), false);
  for (const time of [start, last]) {
    const active = promo.getActivePromos(time);
    assert.deepEqual(active.map((entry) => entry.name), ['Golden Jirachi']);
    assert.equal(active[0].promoName, 'New Years Promo');
    assert.equal(active[0].emoji, '<:9385:1587156042385588255>');
    assert.equal(active[0].img, 'https://graphics.tppcrpg.net/xy/golden/385M.gif');
    assert.equal(active[0].itemName, 'Golden Star');
    assert.equal(active[0].itemEmoji, '<:goldenstar:1581424865620135947>');
    assert.equal(active[0].costCoins, 1000000);
    assert.equal(active[0].costItems, 3);
    assert.deepEqual({ ...active[0].drops }, {
      catch: { oneIn: 1500 }, fish: { oneIn: 1000 }, battle: { oneIn: 500 }, egg: { oneIn: 250 },
    });
  }
  assert.equal(promo.getActivePromos(end).some((entry) => entry.speciesId === 385), false);
  const history = promo.getPastPromos(end);
  assert.equal(history[0].name, 'Golden Jirachi');
  assert.equal(history[0].promoName, 'New Years Promo');
  assert.equal(history[0].start, 'December 30, 2026');
  assert.equal(history[0].end, 'January 5, 2027');
  assert.equal(history[0].emoji, '<:9385:1587156042385588255>');
});

test('a promo button cannot claim after its configured end', () => {
  const ctx = vm.createContext({
    userId: 'trainer', promo: { endsAt: '2026-12-21T05:00:00.000Z' },
    isPromoActive: (entry) => require('../promo').isPromoActive(entry, Date.parse('2026-12-21T05:00:00.000Z')),
    getUser: () => assert.fail('An expired promo must not charge the trainer'),
  });
  const claimHelper = extract(indexSource, '      const promoItemCount =', '\n      const buildClaimEmbed =');
  assert.equal(vm.runInContext(`${claimHelper}\nclaimPromo(promo).error`, ctx), 'inactive');
});

test('promo history displays Golden Munchlax as a previous promotion', () => {
  const history = require('../promo').getPastPromos();
  const ctx = vm.createContext({
    history, promos: [], perPage: 8, totalPages: Math.ceil(history.length / 8), page: 0,
    EMOJIS: { golden: '[golden]' }, EmbedBuilder,
  });
  const buildHistory = extract(indexSource, '        const buildHistoryEmbed =', '\n        const buildHistoryRows =');
  const description = vm.runInContext(`${buildHistory}\nbuildHistoryEmbed().toJSON().description`, ctx);
  assert.match(description, /Current Promo:\*\* None/);
  assert.match(description, /Past Promos:[\s\S]*Golden Munchlax[\s\S]*Golden Apple Promo/);
  assert.match(description, /November 24, 2026 — November 28, 2026/);
});

function battleContext() {
  const player = mon('Attacker', ['psychic']);
  const enemy = mon('Defender', ['ghost']);
  return {
    field: battle.createField(), log: [], player, enemy, turn: 0,
    calc: () => 10,
    typeEff: (type, types) => type === 'normal' && types.includes('ghost') ? 0 : 1,
    typeChart: {}, party: { player: [player], enemy: [enemy] },
  };
}

test('Max Moves set weather and terrain in NPC battles', () => {
  const ctx = battleContext();
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const fieldMoves = [
    ['Max Flare (Physical)', 'weather', 'sun'],
    ['Max Geyser (Special)', 'weather', 'rain'],
    ['Max Rockfall (Physical)', 'weather', 'sand'],
    ['Max Hailstorm (Special)', 'weather', 'hail'],
    ['Max Lightning (Physical)', 'terrain', 'electric'],
    ['Max Overgrowth (Special)', 'terrain', 'grass'],
    ['Max Mindstorm (Physical)', 'terrain', 'psychic'],
    ['Max Starfall (Special)', 'terrain', 'misty'],
  ];

  for (const [name, field, value] of fieldMoves) {
    ctx.field.weather = null;
    ctx.field.terrain = null;
    battle.performMove(ctx, player, enemy,
      { name, type: 'fire', power: 100, category: 'special', accuracy: 100 }, () => {});
    assert.equal(ctx.field[field], value, `${name} sets ${field} to ${value}`);
    assert.equal(ctx.field[`${field}Turns`], 5);
  }
});

test('Corrosion bypasses poison-type immunities but not other protections', () => {
  const ctx = battleContext();
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const toxic = { name: 'Toxic', type: 'poison', power: 0, category: 'status', accuracy: 100 };
  const use = () => battle.performMove(ctx, player, enemy, toxic, () => {});
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    for (const type of ['steel', 'poison']) {
      ctx.enemy.types = [type];
      ctx.player.ability = null;
      use();
      assert.equal(battle.fx(ctx.enemy).status, null);
      ctx.player.ability = 'Corrosion';
      use();
      assert.equal(battle.fx(ctx.enemy).status, 'tox');
      battle.cureStatus(ctx.enemy);
    }
    ctx.enemy.ability = 'Immunity';
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
    ctx.enemy.ability = null;
    ctx.field.sides.enemy.safeguard = 2;
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
    ctx.field.sides.enemy.safeguard = 0;
    battle.fx(ctx.enemy).sub = 10;
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
    battle.fx(ctx.enemy).sub = 0;
    ctx.player.ability = null;
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
  } finally { Math.random = originalRandom; }
});

test('Toxic used by a Poison type cannot miss, but still respects protections', () => {
  const ctx = battleContext();
  ctx.enemy.types = ['normal'];
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const toxic = { name: 'Toxic', type: 'poison', power: 0, category: 'status', accuracy: 90 };
  const logs = [];
  const use = (move = toxic) => battle.performMove(ctx, player, enemy, move, (text) => logs.push(text));
  const originalRandom = Math.random;
  Math.random = () => 0.95;
  try {
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
    assert.match(logs.at(-1), /missed/);

    ctx.player.types = ['grass', 'poison'];
    battle.fx(ctx.player).stages.acc = -6;
    battle.fx(ctx.enemy).stages.eva = 6;
    use();
    assert.equal(battle.fx(ctx.enemy).status, 'tox');
    battle.cureStatus(ctx.enemy);

    ctx.enemy.types = ['steel'];
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
    ctx.enemy.types = ['normal'];
    battle.fx(ctx.enemy).protect = 'protect';
    use();
    assert.equal(battle.fx(ctx.enemy).status, null);
    battle.fx(ctx.enemy).protect = false;
    use({ ...toxic, name: 'Poison Powder', accuracy: 75 });
    assert.equal(battle.fx(ctx.enemy).status, null);
    assert.match(logs.at(-1), /missed/);
  } finally { Math.random = originalRandom; }
});

test('World Bosses reject status effects but allow stat-decreasing status moves', () => {
  const ctx = battleContext();
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    ctx.worldBoss = true;
    for (const name of ['Toxic', 'Thunder Wave', 'Leech Seed', 'Confuse Ray', 'Taunt', 'Perish Song']) {
      battle.performMove(ctx, player, enemy, { name, power: 0, category: 'status', accuracy: 100 }, () => {});
    }
    assert.equal(battle.fx(ctx.enemy).status, null);
    assert.equal(battle.fx(ctx.enemy).leech, undefined);
    assert.equal(battle.fx(ctx.enemy).confuse, 0);
    assert.equal(battle.fx(ctx.enemy).stages.atk, 0);
    assert.equal(battle.fx(ctx.enemy).taunt, undefined);
    assert.equal(battle.fx(ctx.enemy).perish, undefined);

    battle.performMove(ctx, player, enemy,
      { name: 'Growl', power: 0, category: 'status', accuracy: 100 }, () => {});
    assert.equal(battle.fx(ctx.enemy).stages.atk, -1);

    ctx.enemy.types = ['dark', 'poison'];
    battle.performMove(ctx, player, enemy,
      { name: 'Miracle Eye', type: 'psychic', power: 0, category: 'status', accuracy: 100 }, () => {});
    assert.equal(battle.fx(ctx.enemy).miracleEye, true);
    assert.deepEqual(battle.miracleEyeTypes('psychic', ctx.enemy.types, ctx.enemy), ['poison']);
    ctx.enemy.types = ['normal'];

    ctx.player.types = ['ghost'];
    battle.performMove(ctx, player, enemy, { name: 'Curse', power: 0, category: 'status', accuracy: 100 }, () => {});
    assert.equal(battle.fx(ctx.enemy).cursed, undefined);
    assert.equal(ctx.player.hp, 100);

    ctx.worldBoss = false;
    battle.performMove(ctx, player, enemy,
      { name: 'Toxic', type: 'poison', power: 0, category: 'status', accuracy: 100 }, () => {});
    assert.equal(battle.fx(ctx.enemy).status, 'tox');
  } finally { Math.random = originalRandom; }
});

test('World Bosses allow Confide, Screech and Tearful Look with their protections and accuracy', () => {
  const ctx = battleContext();
  ctx.worldBoss = true;
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const logs = [];
  const move = (name, accuracy) => ({ name, power: 0, category: 'status', accuracy });
  const use = (name, accuracy = 100) => battle.performMove(ctx, player, enemy, move(name, accuracy), (line) => logs.push(line));
  const originalRandom = Math.random;
  try {
    Math.random = () => 0.99;
    battle.fx(ctx.player).stages.acc = -6;
    battle.fx(ctx.enemy).stages.eva = 6;
    battle.fx(ctx.enemy).protect = 'protect';
    battle.fx(ctx.enemy).sub = 10;
    use('Confide');
    assert.equal(battle.fx(ctx.enemy).stages.spa, -1);
    use('Tearful Look');
    assert.deepEqual([battle.fx(ctx.enemy).stages.atk, battle.fx(ctx.enemy).stages.spa], [-1, -2]);
    battle.fx(ctx.enemy).protect = 'crafty';
    use('Confide');
    assert.equal(battle.fx(ctx.enemy).stages.spa, -2);
    assert.match(logs.at(-1), /protected itself/);
    battle.fx(ctx.enemy).protect = null;
    ctx.enemy.ability = 'Soundproof';
    use('Screech', 85);
    assert.equal(battle.fx(ctx.enemy).stages.def, 0);
    assert.match(logs.at(-1), /Soundproof/);
    ctx.enemy.ability = null;
    battle.fx(ctx.player).stages.acc = 0;
    battle.fx(ctx.enemy).stages.eva = 0;
    use('Screech', 85);
    assert.equal(battle.fx(ctx.enemy).stages.def, 0);
    assert.match(logs.at(-1), /missed/);
    Math.random = () => 0.1;
    use('Screech', 85);
    assert.equal(battle.fx(ctx.enemy).stages.def, -2);
  } finally { Math.random = originalRandom; }
});

test('Soak and Entrainment work on World Bosses and persist across that trainer’s switches', () => {
  const ctx = battleContext();
  ctx.worldBoss = true;
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const use = (name) => battle.performMove(ctx, player, enemy,
    { name, power: 0, category: 'status', accuracy: 100 }, () => {});
  ctx.enemy.types = ['grass'];
  ctx.enemy.ability = 'Grassy Surge';
  ctx.player.ability = 'Pressure';
  use('Soak');
  assert.deepEqual(ctx.enemy.types, ['water']);
  use('Soak');
  assert.deepEqual(ctx.enemy.types, ['water']);
  use('Entrainment');
  assert.equal(ctx.enemy.ability, 'Pressure');
  assert.equal(ctx.player.ability, 'Pressure');
  assert.equal(battle.fx(ctx.enemy).originalAbility, 'Grassy Surge');
  use('Entrainment');
  assert.equal(ctx.enemy.ability, 'Pressure');
  ctx.player.ability = 'Compound Eyes';
  use('Skill Swap');
  assert.equal(ctx.player.ability, 'Pressure');
  assert.equal(ctx.enemy.ability, 'Compound Eyes');

  const pool = [{ id: 1, formId: 1, name: 'Boss', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }];
  const vmCtx = vm.createContext({
    battleFx: battle, WORLD_BOSS_POOL: pool, WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_DEFENSE_MULTIPLIER: 3,
    db: { prepare: () => ({ get: () => ({ types: '["grass"]' }) }) },
    createBattleField: battle.createField, combatStats: () => ({}),
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nfunction worldBossCtx('), vmCtx);
  const teamStates = new Map();
  const state = (id) => ({
    pokemon: { ...mon('Raider', ['normal']), id }, hp: 100, types: ['normal'], moves: [], teamStates,
  });
  const first = state(1);
  const bs = vmCtx.getWorldBossBattle(first, { name: 'Boss' });
  const bossCtx = { ...ctx, field: bs.field, player: bs.mon, enemy: bs.boss };
  battle.performMove(bossCtx, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Soak', power: 0, category: 'status', accuracy: 100 }, () => {});
  bs.boss.ability = 'Pressure';
  assert.deepEqual(Array.from(bs.boss.types), ['water']);
  const next = state(2);
  const nextBattle = vmCtx.getWorldBossBattle(next, { name: 'Boss' });
  assert.deepEqual(Array.from(nextBattle.boss.types), ['water']);
  assert.equal(nextBattle.boss.ability, 'Pressure');
  assert.equal(teamStates.sharedBoss.fx, battle.fx(bs.boss));
});

test('Tar Shot doubles Fire effectiveness once and works for World Boss damage', () => {
  const ctx = battleContext();
  ctx.worldBoss = true;
  ctx.enemy.types = ['grass'];
  ctx.enemy.ability = null;
  ctx.player.ability = null;
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const logs = [];
  const tar = { name: 'Tar Shot', type: 'rock', power: 0, category: 'status', accuracy: 100 };
  const fire = { name: 'Ember', type: 'fire', power: 40, category: 'special', accuracy: 100 };
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    const chart = { fire: { grass: 2, water: 0.5, fire: 0.5 } };
    ctx.typeEff = (type, types) => types.reduce((mult, entry) => mult * (chart[type]?.[entry] ?? 1), 1);
    ctx.calc = (move, _atk, _def, types) => 10 * ctx.typeEff(move.type, types);
    battle.performMove(ctx, player, enemy, fire, () => {});
    assert.equal(ctx.enemy.hp, 80);
    battle.performMove(ctx, player, enemy, tar, (line) => logs.push(line));
    assert.equal(battle.fx(ctx.enemy).stages.spe, -1);
    assert.equal(battle.fx(ctx.enemy).tarShot, true);
    assert.match(battle.summarize(ctx.enemy), /TAR SHOT/);
    assert.match(logs.at(-1), /weaker to Fire/);
    battle.performMove(ctx, player, enemy, fire, () => {});
    assert.equal(ctx.enemy.hp, 40);
    battle.performMove(ctx, player, enemy, tar, (line) => logs.push(line));
    assert.equal(battle.fx(ctx.enemy).stages.spe, -2);
    assert.equal(logs.filter((line) => line.includes('weaker to Fire')).length, 1);
    battle.performMove(ctx, player, enemy, fire, () => {});
    assert.equal(ctx.enemy.hp, 0);
    assert.equal(battle.tarShotMultiplier('fire', { types: ['water'] }), 1);
    ctx.enemy.types = ['water'];
    ctx.enemy.hp = 100;
    battle.performMove(ctx, player, enemy, fire, () => {});
    assert.equal(ctx.enemy.hp, 90);

    const math = Object.create(Math);
    math.random = () => 0.99;
    const boss = { id: 42, name: 'Boss' };
    const raid = vm.createContext({
      Math: math, battleFx: battle, WORLD_BOSS_POOL: [], WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1,
      WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {}, worldBossDefenceDrops: new Map(),
      getWorldBossTeamMoves: (team) => team.map((entry) => ({
        pokemon: entry, teamIndex: 0, types: ['normal'], moves: [fire],
      })),
      getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
      getHeldItemDamageMultiplier: () => 1, typeEffectiveness: ctx.typeEff,
      CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
      applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss }),
    });
    vm.runInContext(extract(indexSource, 'function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), raid);
    const target = { ...mon('Boss', ['grass']), ability: null };
    const attacker = { ...mon('Raider', ['normal']), atk_iv: 15, ability: null };
    const damage = () => raid.runWorldBossMove('user', [attacker], boss, 0, 0, 1, attacker, target,
      { field: battle.createField(), turn: 1 }).damage;
    const normal = damage();
    battle.fx(target).tarShot = true;
    assert.equal(damage(), normal * 2);
    target.types = ['water'];
    const soaked = damage();
    battle.fx(target).tarShot = false;
    assert.ok(Math.abs(soaked - damage() * 2) <= 1);
    battle.fx(target).tarShot = true;
    battle.onSwitchOut(ctx, target, 'player');
    assert.equal(battle.fx(target).tarShot, false);
  } finally { Math.random = originalRandom; }
});

test('Focus Energy stacks critical stages, respects abilities, and passes or clears on switching', () => {
  const ctx = battleContext();
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const focus = { name: 'Focus Energy', power: 0, category: 'status' };
  const attack = { name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 100 };
  const use = () => battle.performMove(ctx, player, enemy, focus, () => {});
  use();
  assert.equal(battle.fx(ctx.player).focus, 2);
  assert.equal(battle.abilities.critChance(ctx.player, ctx.enemy, 0.0625, 2), 0.5);
  ctx.player.ability = 'Super Luck';
  assert.equal(battle.abilities.critChance(ctx.player, ctx.enemy, 0.0625, 2), 1);
  ctx.enemy.ability = 'Battle Armor';
  assert.equal(battle.abilities.critChance(ctx.player, ctx.enemy, 0.0625, 2), 0);
  ctx.enemy.ability = null;
  use();
  use();
  assert.equal(battle.fx(ctx.player).focus, 4);
  assert.match(battle.summarize(ctx.player), /CRIT \+4/);
  assert.equal(battle.abilities.critChance(ctx.player, ctx.enemy, 0.0625, 4), 1);
  ctx.enemy.types = ['normal'];
  const originalRandom = Math.random;
  Math.random = () => 0.9;
  try {
    battle.performMove(ctx, player, enemy, attack, () => {});
    assert.equal(ctx.enemy.hp, 85);
    ctx.enemy.ability = 'Shell Armor';
    battle.performMove(ctx, player, enemy, attack, () => {});
    assert.equal(ctx.enemy.hp, 75);
  } finally { Math.random = originalRandom; }
  const passed = battle.takeBatonState(ctx.player);
  const bench = mon('Bench', ['normal']);
  battle.onSwitchOut(ctx, ctx.player, 'player');
  battle.giveBatonState(bench, passed);
  assert.equal(battle.fx(ctx.player).focus, 0);
  assert.equal(battle.fx(bench).focus, 4);
  battle.onSwitchOut(ctx, bench, 'player');
  assert.equal(battle.fx(bench).focus, 0);
});

test('coin moves scatter on successful hits and pay once on collection', () => {
  const ctx = battleContext();
  ctx.enemy.types = ['normal'];
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const move = (name, type = 'normal', accuracy = 100) => ({ name, type, power: 40, category: 'physical', accuracy });
  const use = (m, a = player, b = enemy) => battle.performMove(ctx, a, b, m, () => {});
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    use(move('Pay Day'));
    use(move('Make It Rain', 'steel'));
    use(move('Pay Day'), enemy, player);
    assert.equal(ctx.field.scatteredCoins, 750);
    battle.fx(ctx.enemy).protect = 'protect';
    use(move('Pay Day'));
    battle.fx(ctx.enemy).protect = null;
    battle.fx(ctx.enemy).sub = 20;
    use(move('Pay Day'));
    battle.fx(ctx.enemy).sub = 0;
    ctx.enemy.types = ['ghost'];
    use(move('Pay Day'));
    ctx.enemy.types = ['normal'];
    use(move('Pay Day', 'normal', 1));
    ctx.worldBoss = true;
    use(move('Pay Day'));
    assert.equal(ctx.field.scatteredCoins, 750);

    ctx.player.held_item = 'Luck Incense';
    battle.onSwitchIn(ctx, ctx.player, 'player', () => {});
    let paid = 0;
    const awards = [];
    const vmCtx = vm.createContext({
      EMOJIS: { pokecoin: '$' },
      awardCoinsWithBoost: (_id, amount, options) => {
        paid += amount;
        awards.push(options?.applyAmuletBoost);
        return { finalAmount: amount };
      },
    });
    vm.runInContext(extract(indexSource, 'function collectScatteredBattleCoins(', '\nasync function runPlayerSpar('), vmCtx);
    assert.match(vmCtx.collectScatteredBattleCoins('user', ctx.field, ctx.log), /1,500/);
    assert.equal(vmCtx.collectScatteredBattleCoins('user', ctx.field, ctx.log), '');
    assert.equal(paid, 1500);
    assert.deepEqual(awards, [false]);
  } finally { Math.random = originalRandom; }
});

test('Insomnia and Own Tempo prevent and cure their conditions when gained', () => {
  const ctx = battleContext();
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const use = (name, a = player, b = enemy) =>
    battle.performMove(ctx, a, b, { name, power: 0, category: 'status', accuracy: 100 }, () => {});
  ctx.enemy.ability = 'Insomnia';
  use('Hypnosis');
  assert.equal(battle.fx(ctx.enemy).status, null);
  ctx.enemy.hp = 50;
  use('Rest', enemy, player);
  assert.equal(ctx.enemy.hp, 50);
  assert.equal(battle.fx(ctx.enemy).status, null);
  ctx.player.ability = 'Pressure';
  battle.fx(ctx.player).status = 'slp';
  battle.fx(ctx.player).sleep = 2;
  use('Skill Swap', enemy, player);
  assert.equal(ctx.player.ability, 'Insomnia');
  assert.equal(battle.fx(ctx.player).status, null);

  ctx.player.ability = 'Own Tempo';
  ctx.enemy.ability = 'Pressure';
  battle.fx(ctx.enemy).confuse = 3;
  use('Skill Swap');
  assert.equal(battle.fx(ctx.enemy).confuse, 0);
  use('Confuse Ray');
  assert.equal(battle.fx(ctx.enemy).confuse, 0);
  ctx.player.gender = 'male';
  ctx.enemy.gender = 'female';
  use('Attract');
  assert.equal(battle.fx(ctx.enemy).attract, ctx.player);
  battle.abilities.entry(ctx, { mon: { ...ctx.player, ability: 'Intimidate' }, side: 'player' }, enemy, () => {});
  assert.equal(battle.fx(ctx.enemy).stages.atk, 0);
});

test('Skill Swap activates gained abilities and restores each original ability on switching', () => {
  const ctx = battleContext();
  ctx.player.ability = 'Pressure';
  ctx.enemy.ability = 'Intimidate';
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' },
    { name: 'Skill Swap', power: 0, category: 'status' }, () => {});
  assert.equal(ctx.player.ability, 'Intimidate');
  assert.equal(ctx.enemy.ability, 'Pressure');
  assert.equal(battle.fx(ctx.enemy).stages.atk, -1);
  battle.onSwitchOut(ctx, ctx.player, 'player');
  assert.equal(ctx.player.ability, 'Pressure');
  assert.equal(ctx.enemy.ability, 'Pressure');
  battle.onSwitchOut(ctx, ctx.enemy, 'enemy');
  assert.equal(ctx.enemy.ability, 'Intimidate');
});

test('Role Play copies a World Boss ability assigned by Simple Beam and restores the user on switching', () => {
  const ctx = battleContext();
  ctx.worldBoss = true;
  ctx.player.ability = 'Pressure';
  ctx.enemy.ability = null;
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const logs = [];
  const use = (name) => battle.performMove(ctx, player, enemy,
    { name, type: 'psychic', power: 0, category: 'status', accuracy: 100 }, (text) => logs.push(text));
  use('Role Play');
  assert.match(logs.at(-1), /Role Play failed:.*no ability to copy/);
  assert.equal(ctx.player.ability, 'Pressure');
  assert.equal(battle.fx(ctx.player).originalAbility, undefined);
  use('Simple Beam');
  assert.equal(ctx.enemy.ability, 'Simple');
  use('Role Play');
  assert.match(logs.at(-1), /copied Defender's \*\*Simple\*\*/);
  assert.equal(ctx.player.ability, 'Simple');
  assert.equal(ctx.enemy.ability, 'Simple');
  assert.equal(battle.fx(ctx.player).originalAbility, 'Pressure');
  battle.onSwitchOut(ctx, ctx.player, 'player');
  assert.equal(ctx.player.ability, 'Pressure');
  assert.equal(ctx.enemy.ability, 'Simple');
});

test('Role Play activates copied entry abilities and does not change the target', () => {
  const ctx = battleContext();
  ctx.player.ability = 'Pressure';
  ctx.enemy.ability = 'Intrepid Sword';
  const logs = [];
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' },
    { name: 'Role Play', type: 'psychic', power: 0, category: 'status', accuracy: 100 },
    (text) => logs.push(text));
  assert.equal(ctx.player.ability, 'Intrepid Sword');
  assert.equal(ctx.enemy.ability, 'Intrepid Sword');
  assert.equal(battle.fx(ctx.player).stages.atk, 1);
  assert.ok(logs.some((line) => line.includes("Attacker's Intrepid Sword")));
});

test('Role Play and Skill Swap can use a World Boss natural ability', () => {
  for (const moveName of ['Role Play', 'Skill Swap']) {
    const ctx = battleContext();
    ctx.worldBoss = true;
    ctx.player.ability = 'Pressure';
    ctx.enemy.ability = 'Compound Eyes';
    const logs = [];
    battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' },
      { name: moveName, type: 'psychic', power: 0, category: 'status', accuracy: 100 },
      (text) => logs.push(text));
    assert.equal(ctx.player.ability, 'Compound Eyes');
    assert.equal(ctx.enemy.ability, moveName === 'Role Play' ? 'Compound Eyes' : 'Pressure');
    assert.doesNotMatch(logs.at(-1), /doesn't affect/);
  }
});

test('Stench gives eligible damaging hits a non-stacking flinch chance', () => {
  const ctx = battleContext();
  ctx.player.ability = 'Stench';
  const move = { name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 100 };
  ctx.enemy.types = ['normal'];
  const originalRandom = Math.random;
  Math.random = () => 0.09;
  try {
    battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }, move, () => {});
    assert.equal(battle.fx(ctx.enemy).flinch, true);
    battle.fx(ctx.enemy).flinch = false;
    ctx.enemy.ability = 'Shield Dust';
    battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }, move, () => {});
    assert.equal(battle.fx(ctx.enemy).flinch, false);
    ctx.enemy.ability = null;
    ctx.player.held_item = "King's Rock";
    let rolls = 0;
    Math.random = () => { rolls += 1; return 0.5; };
    battle.applyFlinchEffect(ctx.player, ctx.enemy, move, 1, () => {});
    assert.equal(rolls, 1);
    rolls = 0;
    battle.applyFlinchEffect(ctx.player, ctx.enemy, { ...move, name: 'Rock Slide' }, 1, () => {});
    assert.equal(rolls, 1);
    assert.equal(battle.fx(ctx.enemy).flinch, false);
    Math.random = () => 0.2;
    battle.applyFlinchEffect(ctx.player, ctx.enemy, { ...move, name: 'Rock Slide' }, 1, () => {});
    assert.equal(battle.fx(ctx.enemy).flinch, true);
  } finally { Math.random = originalRandom; }
});

test('Geomancy charges for a turn and can be accelerated with Power Herb', () => {
  const ctx = battleContext();
  const geomancy = { name: 'Geomancy', type: 'fairy', power: 0, category: 'status' };
  const coil = { name: 'Coil', type: 'poison', power: 0, category: 'status' };
  const player = { mon: ctx.player, side: 'player', move: geomancy };
  const enemy = { mon: ctx.enemy, side: 'enemy', move: coil };
  battle.runAction(ctx, player, enemy);
  assert.equal(battle.fx(ctx.player).stages.spa, 0);
  assert.equal(battle.fx(ctx.player).chargingMove, geomancy);
  battle.runAction(ctx, { ...player, move: coil }, enemy);
  assert.deepEqual([battle.fx(ctx.player).stages.spa, battle.fx(ctx.player).stages.spdef,
    battle.fx(ctx.player).stages.spe, battle.fx(ctx.player).stages.atk], [2, 2, 2, 0]);
  ctx.player.held_item = 'Power Herb';
  battle.runAction(ctx, player, enemy);
  assert.equal(battle.fx(ctx.player).stages.spa, 4);
  battle.runAction(ctx, player, enemy);
  assert.equal(battle.fx(ctx.player).chargingMove, geomancy);
});

test('Geomancy release completes through flinch and major status conditions', () => {
  const ctx = battleContext();
  const geomancy = { name: 'Geomancy', type: 'fairy', power: 0, category: 'status' };
  const player = { mon: ctx.player, side: 'player', move: geomancy };
  const enemy = { mon: ctx.enemy, side: 'enemy', move: geomancy };

  battle.runAction(ctx, player, enemy);
  battle.fx(ctx.player).flinch = true;
  battle.runAction(ctx, player, enemy);
  assert.equal(battle.fx(ctx.player).stages.spa, 2);
  assert.equal(battle.fx(ctx.player).chargingMove, null);
  assert.equal(battle.fx(ctx.player).flinch, false);

  battle.runAction(ctx, player, enemy);
  battle.fx(ctx.player).status = 'slp';
  battle.fx(ctx.player).sleep = 2;
  battle.runAction(ctx, player, enemy);
  assert.equal(battle.fx(ctx.player).stages.spa, 4);
  assert.equal(battle.fx(ctx.player).chargingMove, null);
  assert.equal(battle.fx(ctx.player).status, 'slp');
  assert.ok(ctx.log.some((line) => line.includes("fast asleep, but Geomancy's charge continued")));
});

test('Octolock traps its target and ends with its source while respecting stat-drop immunity', () => {
  const ctx = battleContext();
  ctx.enemy.types = ['normal'];
  const logs = [];
  const use = () => battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' },
    { name: 'Octolock', power: 0, category: 'status', accuracy: 100 }, (line) => logs.push(line));
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    ctx.enemy.ability = 'Clear Body';
    use();
    assert.equal(battle.isOctolocked(ctx.enemy, ctx.player), true);
    use();
    assert.match(logs.at(-1), /already locked in an octopus grip/);
    battle.endOfTurn(ctx);
    assert.equal(battle.fx(ctx.enemy).stages.def, 0);
    ctx.enemy.ability = null;
    battle.endOfTurn(ctx);
    assert.equal(battle.fx(ctx.enemy).stages.spdef, -1);
    battle.onSwitchOut(ctx, ctx.player, 'player');
    assert.equal(battle.isOctolocked(ctx.enemy, ctx.player), false);
    battle.endOfTurn(ctx);
    assert.equal(battle.fx(ctx.enemy).stages.spdef, -1);
    battle.fx(ctx.enemy).sub = 10;
    use();
    assert.equal(battle.fx(ctx.enemy).octolock, null);
    battle.fx(ctx.enemy).sub = 0;
    ctx.enemy.types = ['ghost'];
    use();
    assert.equal(battle.fx(ctx.enemy).octolock, null);
  } finally { Math.random = originalRandom; }
});

test('World Boss Memento persists both attack drops after its user faints', () => {
  const math = Object.create(Math);
  math.random = () => 0.1;
  const boss = { id: 42, name: 'Boss' };
  const move = { name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 100 };
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }],
    WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_COUNTER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_DEFENSE_MULTIPLIER: 3,
    db: { prepare: () => ({ get: () => ({ types: '["normal"]', species_id: 1 }) }) },
    createBattleField: battle.createField, combatStats: () => ({ atk: 100, def: 50, spd: 50 }),
    makeBattleCtx: (field, log, player, enemy) => ({ ...battleContext(), worldBoss: true, player, enemy, field, log }),
    chooseEnemyMove: () => move, typeEffectiveness: () => 1,
    calculateMoveDamage: (_move, atk, def) => Math.floor(100 * atk / def),
    getActiveWorldBoss: () => null,
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const teamStates = new Map();
  const first = { pokemon: { ...mon('First', ['normal']), id: 1 }, hp: 100, types: ['normal'], moves: [], teamStates };
  const bs = ctx.getWorldBossBattle(first, boss);
  const fight = ctx.worldBossCtx(bs, []);
  battle.performMove(fight, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Memento', power: 0, category: 'status', accuracy: 100 }, () => {});
  assert.equal(bs.mon.hp, 0);
  assert.equal(battle.fx(bs.boss).stages.atk, -2);
  assert.equal(battle.fx(bs.boss).stages.spa, -2);

  const second = { pokemon: { ...mon('Second', ['normal']), id: 2, max_hp: 1000 }, hp: 1000, types: ['normal'], moves: [], teamStates };
  const nextBattle = ctx.getWorldBossBattle(second, boss);
  assert.equal(battle.fx(nextBattle.boss).stages.atk, -2);
  assert.equal(battle.fx(nextBattle.boss).stages.spa, -2);
  nextBattle.boss.moves = [move];
  ctx.runWorldBossCounterattack(nextBattle, second, boss, { defeated: false, battleLog: [] }, 'user', boss);
  assert.equal(second.hp, 900);
});

test('Octolock lowers World Boss defenses each turn until its source switches out', () => {
  const ctx = battleContext();
  ctx.worldBoss = true;
  ctx.enemy.types = ['normal'];
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const move = { name: 'Octolock', power: 0, category: 'status', accuracy: 100 };
  const attack = { name: 'Tackle', type: 'normal', power: 40, category: 'physical' };
  const math = Object.create(Math);
  math.random = () => 0.5;
  const raid = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss' }],
    WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {},
    db: { prepare: () => ({ get: () => ({ types: '["normal"]' }) }) },
    getWorldBossTeamMoves: (team) => team.map((pokemon) => ({ pokemon, teamIndex: 0, types: ['normal'], moves: [attack] })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss: { name: 'Boss' } }),
    bs: { mon: ctx.player, boss: ctx.enemy, field: ctx.field }, chosenMove: attack,
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), raid);
  const damageMultiplier = extract(indexSource, '        const attackFx = battleFx.fx(bs.mon);',
    '\n        if (chosenMove) { attackFx.protectStreak');
  const dealDamage = () => {
    const multiplier = vm.runInContext(`(() => { ${damageMultiplier}\n return damageMult; })()`, raid);
    return raid.runWorldBossMove('user', [ctx.player], { id: 42, name: 'Boss' }, 0, 0, multiplier).damage;
  };
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    const initialDamage = dealDamage();
    battle.performMove(ctx, player, enemy, move, () => {});
    assert.equal(battle.isOctolocked(ctx.enemy, ctx.player), true);
    battle.endOfTurn(ctx);
    battle.endOfTurn(ctx);
    assert.equal(battle.fx(ctx.enemy).stages.def, -2);
    assert.equal(battle.fx(ctx.enemy).stages.spdef, -2);
    assert.equal(dealDamage(), initialDamage * 2);
    battle.onSwitchOut(ctx, ctx.player, 'player');
    battle.endOfTurn(ctx);
    assert.equal(battle.fx(ctx.enemy).stages.def, -2);
    assert.equal(battle.fx(ctx.enemy).stages.spdef, -2);
  } finally { Math.random = originalRandom; }
});

test('Baton Pass switches before the slower foe acts and passes effects before entry abilities', () => {
  const ctx = battleContext();
  const bench = mon('Bench', ['normal']);
  bench.ability = 'Intrepid Sword';
  ctx.party.player.push(bench);
  ctx.player.spd = 100;
  ctx.enemy.spd = 10;
  ctx.enemy.types = ['normal'];
  battle.fx(ctx.player).stages.atk = 2;
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    battle.runTurn(ctx, { name: 'Baton Pass', power: 0, category: 'status' },
      { name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 100 });
    assert.equal(ctx.player.hp, 100);
    const state = battle.takeBatonState(ctx.player);
    battle.onSwitchOut(ctx, ctx.player, 'player');
    ctx.player = bench;
    battle.giveBatonState(bench, state);
    battle.onSwitchIn(ctx, bench, 'player', () => {});
    battle.resumeBatonTurn(ctx);
    assert.equal(bench.hp, 90);
    assert.equal(battle.fx(bench).stages.atk, 3);
    assert.equal(ctx.field.pendingBatonTurn, null);
  } finally { Math.random = originalRandom; }
});

test('World Boss Defense triples its original stat and reduces physical and special move damage', () => {
  const math = Object.create(Math);
  math.random = () => 0.99;
  const boss = { id: 42, name: 'Boss' };
  const pokemon = { ...mon('Raider', ['normal']), id: 1, team_slot: 1, level: 100, atk: 100, atk_iv: 15 };
  const moves = [
    { name: 'Tackle', type: 'normal', power: 40, category: 'physical' },
    { name: 'Swift', type: 'normal', power: 40, category: 'special' },
  ];
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }],
    WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {},
    db: { prepare: () => ({ get: () => ({ types: '["normal"]' }) }) },
    createBattleField: battle.createField,
    getWorldBossTeamMoves: (team) => team.map((entry) => ({ pokemon: entry, teamIndex: 0, types: ['normal'], moves })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss }),
  });
  vm.runInContext(extract(indexSource, 'function combatStats(', '\nfunction makeLeagueButtons('), ctx);
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const state = { pokemon, hp: 100, types: ['normal'], moves };
  const bs = ctx.getWorldBossBattle(state, boss);
  assert.equal(bs.boss.stats.def, 315);
  const fight = { ...battleContext(), worldBoss: true, player: bs.mon, enemy: bs.boss, field: bs.field };
  for (const index of [0, 1]) {
    const ordinary = ctx.runWorldBossMove('user', [pokemon], boss, 0, index, 1, bs.mon, bs.boss, fight);
    assert.equal(ordinary.damage, 153);
    const stageDrop = ctx.runWorldBossMove('user', [pokemon], boss, 0, index, 2, bs.mon, bs.boss, fight);
    assert.equal(stageDrop.damage, 306);
  }
});

test('World Boss voucher activation displays the canonical World Boss emoji', async () => {
  const announced = [];
  const replied = [];
  const ctx = vm.createContext({
    command: 'bo', args: ['a', 'wb'], userId: 'user', PREFIX: '.', EmbedBuilder,
    EMOJIS: { eventvoucher: ':voucher:' }, BONUS_EFFECT_TEXT: { wb: '+25% World Boss Pokémon drop rate.' },
    BONUS_ANNOUNCEMENT_CHANNEL_ID: 'channel', BONUS_ANNOUNCEMENT_ROLE_ID: 'role',
    getUser: () => ({ vouchers_used: 5 }),
    activateEventVoucherBonus: (userId, username, query) => {
      assert.deepEqual([userId, username, query], ['user', 'Trainer', 'wb']);
      return { bonusKey: 'wb', powerful: true, cost: 5, duration: 7200000, expiresAt: 2000000000000 };
    },
    client: { channels: { fetch: async (id) => {
      assert.equal(id, 'channel');
      return { send: async (payload) => announced.push(payload) };
    } } },
    message: { author: { username: 'Trainer' }, reply: async (payload) => replied.push(payload) },
  });
  vm.runInContext(extract(dbSource, 'const PLAYER_BONUSES =', '\nconst EVENT_VOUCHER_ITEM'), ctx);
  vm.runInContext(`async function bonus() { ${extract(indexSource, "    if (command === 'bonus' ||", "\n    if (command === 'counters'")} }`, ctx);
  await ctx.bonus();
  const emoji = '<:worldboss:1559925077167054978>';
  assert.ok(indexSource.includes(`const WORLD_BOSS_EMOJI = '${emoji}'`));
  assert.match(replied[0].content, new RegExp(emoji));
  assert.match(announced[0].embeds[0].toJSON().description, new RegExp(emoji));
  assert.equal(announced[0].embeds[0].toJSON().thumbnail.url, 'https://cdn.discordapp.com/emojis/1559925077167054978.png?size=128');
});

test('World Boss damage uses accuracy stages and blocks status moves', () => {
  const math = Object.create(Math);
  math.random = () => 0.75;
  const move = { name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 60 };
  const boss = { id: 42, name: 'Boss' };
  const pokemon = { ...mon('Raider', ['normal']), id: 1, team_slot: 1 };
  let hits = 0;
  let formLookups = 0;
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }],
    WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 0.25, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {},
    db: { prepare: () => { formLookups += 1; return { get: () => ({ types: '["normal"]' }) }; } },
    createBattleField: battle.createField, combatStats: () => ({}),
    getWorldBossTeamMoves: (team) => team.map((entry) => ({ pokemon: entry, teamIndex: 0, types: ['normal'], moves: [move] })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => { hits += 1; return { damage, defeated: false, boss }; },
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const state = { pokemon, hp: 100, types: ['normal'], moves: [move], teamStates: new Map() };
  const bs = ctx.getWorldBossBattle(state, boss);
  const fight = { ...battleContext(), worldBoss: true, player: bs.mon, enemy: bs.boss, field: bs.field };
  assert.equal(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, fight).damage, 0);
  assert.equal(hits, 0);
  assert.equal(formLookups, 1);
  battle.performMove(fight, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Coil', power: 0, category: 'status' }, () => {});
  assert.ok(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, fight).damage > 0);
  assert.equal(hits, 1);
  battle.performMove(fight, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Focus Energy', power: 0, category: 'status' }, () => {});
  assert.doesNotMatch(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, fight).battleLog[0], /CRITICAL/);
  battle.performMove(fight, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Focus Energy', power: 0, category: 'status' }, () => {});
  assert.match(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, fight).battleLog[0], /CRITICAL/);
  assert.equal(formLookups, 1);
  bs.boss.ability = 'Battle Armor';
  assert.doesNotMatch(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, fight).battleLog[0], /CRITICAL/);
  bs.boss.ability = null;
  bs.mon.ability = 'Insomnia';
  const logs = [];
  battle.performMove(fight, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Skill Swap', power: 0, category: 'status' }, (text) => logs.push(text));
  assert.match(logs.at(-1), /doesn't affect Boss/);
  assert.equal(bs.mon.ability, 'Insomnia');
});

test('World Boss battles carry perfect special IVs and apply them to special damage', () => {
  const math = Object.create(Math);
  math.random = () => 0.75;
  const move = { name: 'Swift', type: 'normal', power: 60, category: 'special' };
  const boss = { id: 42, name: 'Boss' };
  const pokemon = { ...mon('Raider', ['normal']), id: 1, level: 100, atk: 110,
    ev_spa: 200, ev_spdef: 200, spa_iv: 31, spdef_iv: 31 };
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }],
    WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 0.25, WORLD_BOSS_DEFENSE_MULTIPLIER: 3,
    db: { prepare: () => ({ get: () => ({ types: '["normal"]' }) }) },
    createBattleField: battle.createField, combatStats: () => ({}),
    getWorldBossTeamMoves: (team) => team.map((entry) => ({ pokemon: entry, teamIndex: 0, types: ['normal'], moves: [move] })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss }),
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const bs = ctx.getWorldBossBattle({ pokemon, hp: 100, types: ['normal'], moves: [move] }, boss);
  assert.equal(bs.mon.spa_iv, 31);
  assert.equal(bs.mon.spdef_iv, 31);
  const boosted = ctx.runWorldBossMove('user', [pokemon], boss, 0, 0).damage;
  pokemon.spa_iv = 30;
  const unboosted = ctx.runWorldBossMove('user', [pokemon], boss, 0, 0).damage;
  assert.ok(boosted > unboosted);
});

test('World Boss Baton Pass resumes the counterattack against the selected replacement', async () => {
  const source = extract(indexSource, "      if (action === 'choose') {", '\n      const pokemonId = Number(parts[3]);');
  const old = { ...mon('Old', ['normal']), id: 1, team_slot: 1 };
  const next = { ...mon('Next', ['normal']), id: 2, team_slot: 2, ability: 'Intrepid Sword' };
  const bossMon = mon('Boss', ['normal']);
  const switchedBoss = mon('Boss', ['normal']);
  const field = battle.createField();
  const oldBattle = { mon: old, boss: bossMon, field, turn: 1 };
  battle.fx(old).stages.atk = 2;
  battle.fx(old).octolock = { source: bossMon };
  const teamStates = new Map();
  const playerState = { pokemon: old, hp: 100, battle: oldBattle, batonPass: true, teamStates };
  const players = new Map([['user', playerState]]);
  const events = [];
  const interaction = {
    user: { id: 'user' }, message: { id: 'panel' },
    deferUpdate: async () => events.push('deferred'),
    editReply: async (payload) => events.push(payload),
  };
  const ctx = vm.createContext({
    action: 'choose', parts: ['worldboss', 'choose', '42', '2'], playerTeam: [old, next],
    playerState, playerId: 'user', teamStatesByPlayer: new Map([['user', teamStates]]),
    faintedTeam: new Set(), players, battleFx: battle, boss: { id: 42 }, currentBoss: { name: 'Boss' },
    bossMessage: { id: 'post' }, interaction, PREFIX: '.',
    isWorldBossTeamFainted: () => false,
    getWorldBossTeamMoves: (team) => team.map((pokemon) => ({ types: pokemon.types, moves: [{ name: 'Tackle' }] })),
    attachBattleAbilities: async () => {},
    getWorldBossBattle: (state) => {
      state.battle = { mon: state.pokemon, boss: switchedBoss, field, turn: 1 };
      return state.battle;
    },
    worldBossCtx: (bs, log) => ({ ...battleContext(), player: bs.mon, enemy: bs.boss, field: bs.field, log }),
    runWorldBossCounterattack: (bs, state, _boss, attack) => {
      events.push('counterattack');
      assert.equal(bs.mon, next);
      assert.equal(battle.fx(next).stages.atk, 3);
      assert.equal(battle.isOctolocked(next, switchedBoss), true);
      state.hp -= 10;
      attack.battleLog.push('Counterattack!');
    },
    createWorldBossPanelEmbed: (_boss, details) => details,
    createWorldBossPlayerMoveRows: () => [], createWorldBossSwitchRows: () => [],
    createWorldBossForfeitRow: () => [], createWorldBossPlayerSelectRows: () => [],
  });
  vm.runInContext(`async function run() { ${source} }`, ctx);
  await ctx.run();
  assert.equal(events[0], 'deferred');
  assert.equal(events[1], 'counterattack');
  assert.match(events[2].embeds[0].log.at(-1), /Counterattack/);
  assert.equal(players.get('user').hp, 90);
});

test('World Boss counterattack respects evasion and Miracle Eye', () => {
  const math = Object.create(Math);
  math.random = () => 0.2;
  const player = mon('Raider', ['normal']);
  const bossMon = mon('Boss', ['normal']);
  const move = { name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 100 };
  bossMon.moves = [move];
  const bs = { mon: player, boss: bossMon, field: battle.createField(), turn: 1 };
  const playerState = { hp: 100 };
  const boss = { id: 42, name: 'Boss' };
  battle.fx(player).stages.eva = 6;
  let formLookups = 0;
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss' }],
    WORLD_BOSS_COUNTER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_CHIP_PER_HP: 1,
    db: { prepare: () => { formLookups += 1; return { get: () => ({ species_id: 1 }) }; } },
    worldBossCtx: (_bs, log) => ({ ...battleContext(), player, enemy: bossMon, field: bs.field, log }),
    chooseEnemyMove: () => move, typeEffectiveness: () => 1,
    calculateMoveDamage: () => 10, getActiveWorldBoss: () => null,
  });
  vm.runInContext(extract(indexSource, 'function runWorldBossCounterattack(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const attack = { defeated: false, battleLog: [] };
  ctx.runWorldBossCounterattack(bs, playerState, boss, attack, 'user', boss);
  assert.equal(playerState.hp, 100);
  assert.match(attack.battleLog.join(' '), /missed/);
  battle.fx(player).miracleEye = true;
  ctx.runWorldBossCounterattack(bs, playerState, boss, attack, 'user', boss);
  assert.equal(playerState.hp, 90);
  battle.fx(bossMon).focus = 2;
  ctx.runWorldBossCounterattack(bs, playerState, boss, attack, 'user', boss);
  assert.equal(playerState.hp, 75);
  assert.match(attack.battleLog.at(-1), /critical hit/);
  player.ability = 'Shell Armor';
  ctx.runWorldBossCounterattack(bs, playerState, boss, attack, 'user', boss);
  assert.equal(playerState.hp, 65);
  assert.equal(formLookups, 0);
});

test('World Boss status damage is capped below 1,000', () => {
  const math = Object.create(Math);
  math.random = () => 0.2;
  const player = mon('Raider', ['normal']);
  const bossMon = mon('Boss', ['normal']);
  bossMon.hp = 1600;
  bossMon.max_hp = 1600;
  bossMon.moves = [{ name: 'Tackle', type: 'normal', power: 40, category: 'physical', accuracy: 100 }];
  const bs = { mon: player, boss: bossMon, field: battle.createField(), turn: 1 };
  const playerState = { hp: 100 };
  const boss = { id: 42, name: 'Boss' };
  let requestedDamage;
  const bossEffects = Object.create(battle);
  bossEffects.endOfTurn = () => { bossMon.hp -= 200; };
  const ctx = vm.createContext({
    Math: math, battleFx: bossEffects, WORLD_BOSS_POOL: [{ id: 1, name: 'Boss' }],
    WORLD_BOSS_COUNTER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_MAX_STATUS_DAMAGE: 999,
    db: { prepare: () => ({ get: () => ({ species_id: 1 }) }) },
    worldBossCtx: (_bs, log) => ({ ...battleContext(), player, enemy: bossMon, field: bs.field, log }),
    chooseEnemyMove: () => bossMon.moves[0], typeEffectiveness: () => 1,
    calculateMoveDamage: () => 10,
    getActiveWorldBoss: () => ({ max_hp: 5_000_000, current_hp: 3_000_000 }),
    applyWorldBossDamage: (_userId, _bossId, damage) => {
      requestedDamage = damage;
      return { damage: Math.floor(damage * 0.5), error: false };
    },
  });
  vm.runInContext(extract(indexSource, 'function runWorldBossCounterattack(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);

  const attack = { defeated: false, battleLog: [] };
  ctx.runWorldBossCounterattack(bs, playerState, boss, attack, 'user', boss);

  assert.equal(requestedDamage, 1998);
  assert.match(attack.battleLog.join(' '), /took \*\*999\*\* damage from status effects/);
});

test('Oblivion Wing heals three quarters of actual damage without overhealing', () => {
  const ctx = battleContext();
  const attacker = { mon: ctx.player, side: 'player' };
  const defender = { mon: ctx.enemy, side: 'enemy' };
  const move = { name: 'Oblivion Wing', type: 'flying', power: 80, category: 'special', accuracy: 100 };
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    ctx.player.hp = 40;
    battle.performMove(ctx, attacker, defender, move, () => {});
    assert.equal(ctx.player.hp, 47);
    ctx.enemy.hp = 4;
    battle.performMove(ctx, attacker, defender, move, () => {});
    assert.equal(ctx.player.hp, 50);
    ctx.player.hp = 99;
    ctx.enemy.hp = 100;
    battle.performMove(ctx, attacker, defender, move, () => {});
    assert.equal(ctx.player.hp, 100);
  } finally {
    Math.random = originalRandom;
  }
});

test('inventory selects the equipped fishing rod emoji', () => {
  const ctx = vm.createContext({
    FISHING_COOLDOWN_MS: 1,
    EMOJIS: { oldrod: 'old', goodRod: 'good', superRod: 'super', goldenRod: 'golden' },
  });
  vm.runInContext(extract(indexSource, 'const ROD_CONFIGS =', '\nconst EMOJIS ='), ctx);
  for (const [name, emoji] of [['Old Rod', 'old'], ['Good Rod', 'good'], ['Super Rod', 'super'], ['Golden Rod', 'golden']]) {
    assert.equal(ctx.getFishingRodEmoji({ fish_rods: name }), emoji);
  }
  assert.match(indexSource, /\$\{getFishingRodEmoji\(bagUser\)\} \*\*\$\{bagUser\.fish_rods\}\*\*/);
});

test('admin Pokémon grants count each regular, shiny and Golden copy as seen and owned', async () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (
      id INTEGER, species_id INTEGER, name TEXT, slug TEXT, is_default INTEGER, rarity TEXT,
      base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER
    );
    INSERT INTO pokemon_forms VALUES (1,1,'Bulbasaur','bulbasaur',1,'Common',45,49,49,45);
    CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
    CREATE TABLE pokemon_user_seen_counts (
      user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER, seen_count INTEGER,
      PRIMARY KEY (user_id, pokemon_id, is_shiny, is_golden)
    );
  `);
  const save = (userId, pokemon, shiny, golden) => db.prepare('INSERT INTO catches VALUES (?,?,?,?)')
    .run(userId, pokemon.id, shiny ? 1 : 0, golden ? 1 : 0);
  const ctx = vm.createContext({
    db, assertUserId: () => {}, subtype: 'pokemon', action: '', args: [], rawTargetId: '123',
    isPokemonVariantRemoved: () => false,
    target: { id: '123' }, PREFIX: '.', EMOJIS: { golden: 'golden' },
    message: { author: { username: 'Admin' }, content: '.admin pokemon', guild: null, reply: async (value) => value },
    client: { users: { fetch: async (id) => ({ id }) } },
    getPokemonDexNumbers: () => new Map([[1, { dexNumber: 1, shinyDexNumber: 1001 }]]),
    isGoldenDexNumber: (number) => number === 9001,
    isGoldenFormSupported: () => true, getGoldenDexNumber: () => 9001,
    findPokemonForms: (name) => db.prepare('SELECT * FROM pokemon_forms WHERE lower(name) = ?').all(name.toLowerCase()),
    saveCatch: (userId, pokemon, shiny) => save(userId, pokemon, shiny, false),
    saveGoldenCatch: (userId, pokemon) => save(userId, pokemon, false, true),
    notifyAdminIfRareGrant: async () => {}, formatPokemonReward: (pokemon) => pokemon.name,
  });
  vm.runInContext(extract(dbSource, 'function recordPokemonSeen(', '\nfunction getUserBuddyHistory('), ctx);
  vm.runInContext(`async function run() { ${extract(indexSource,
    "      if (['pokemon', 'mon', 'p'].includes(subtype)) {",
    "\n      return message.reply(\`Invalid sub-command.")} }`, ctx);
  ctx.args = ['pokemon', '123', 'Bulbasaur', '2', 'shiny'];
  await ctx.run();
  ctx.args = ['pokemon', '123', '9001', 'shiny'];
  await ctx.run();
  ctx.action = 'multi';
  ctx.args = ['pokemon', 'multi', '123', 'Bulbasaur,', 'golden Bulbasaur,', 'shiny Bulbasaur'];
  await ctx.run();
  assert.deepEqual(db.prepare(`SELECT is_shiny, is_golden, seen_count FROM pokemon_user_seen_counts
    ORDER BY is_golden, is_shiny`).all(), [
    { is_shiny: 0, is_golden: 0, seen_count: 1 },
    { is_shiny: 1, is_golden: 0, seen_count: 3 },
    { is_shiny: 0, is_golden: 1, seen_count: 2 },
  ]);
  assert.deepEqual(db.prepare(`SELECT is_shiny, is_golden, COUNT(*) AS count FROM catches
    GROUP BY is_shiny, is_golden ORDER BY is_golden, is_shiny`).all().map((row) => row.count), [1, 3, 2]);
  db.close();
});

test('weather and terrain modify move accuracy and power', () => {
  const ctx = battleContext();
  ctx.calc = (move) => move.power;
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const earthquake = { name: 'Earthquake', type: 'ground', power: 100, category: 'physical', accuracy: 100 };
  ctx.field.terrain = 'grassy';
  battle.performMove(ctx, player, enemy, earthquake, () => {});
  assert.equal(ctx.enemy.hp, 50);

  ctx.enemy.hp = 100;
  ctx.field.terrain = null;
  const thunder = { name: 'Thunder', type: 'electric', power: 100, category: 'special', accuracy: 70 };
  const originalRandom = Math.random;
  Math.random = () => 0.9;
  try {
    ctx.field.weather = 'rain';
    battle.performMove(ctx, player, enemy, thunder, () => {});
    assert.ok(ctx.enemy.hp < 100);
    ctx.enemy.hp = 100;
    ctx.field.weather = null;
    battle.performMove(ctx, player, enemy, thunder, () => {});
    assert.equal(ctx.enemy.hp, 100);
  } finally {
    Math.random = originalRandom;
  }
});

test('primal weather abilities boost their corresponding damage in battle', () => {
  const originalRandom = Math.random;
  Math.random = () => 0.9;
  try {
    for (const [ability, weather, boosted, weakened] of [
      ['Desolate Land', 'sun', 'fire', 'water'],
      ['Primordial Sea', 'rain', 'water', 'fire'],
    ]) {
      const ctx = battleContext();
      ctx.player.ability = ability;
      const player = { mon: ctx.player, side: 'player' };
      const enemy = { mon: ctx.enemy, side: 'enemy' };
      const log = [];
      battle.onSwitchIn(ctx, ctx.player, 'player', (text) => log.push(text));
      assert.equal(ctx.field.weather, weather);
      assert.ok(log.some((line) => line.includes(ability)));
      for (const [type, damage] of [[boosted, 15], [weakened, 0], ['ground', 10]]) {
        ctx.enemy.hp = 100;
        battle.performMove(ctx, player, enemy, { name: 'Test attack', type, power: 50, category: 'special' }, () => {});
        assert.equal(100 - ctx.enemy.hp, damage, `${ability}: ${type}`);
      }
      ctx.enemy.ability = 'Cloud Nine';
      battle.onSwitchIn(ctx, ctx.enemy, 'enemy', () => {});
      assert.equal(battle.fieldDamageMultiplier(boosted, ctx.player, ctx.enemy, ctx.field), 1);
    }
  } finally { Math.random = originalRandom; }
});

test('primal weather boosts World Boss damage', () => {
  const math = Object.assign(Object.create(Math), { random: () => 0.9 });
  let selectedMove;
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, WORLD_BOSS_POOL: [],
    worldBossDefenceDrops: new Map(), CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    TYPE_BOOSTING_HELD_ITEMS: {}, EMOJIS: {},
    getWorldBossTeamMoves: (team) => [{ teamIndex: 0, pokemon: team[0], types: team[0].types, moves: [selectedMove] }],
    getHeldItemMoveType: (_name, type) => type,
    getHeldItemDamageMultiplier: () => 1,
    typeEffectiveness: () => 1,
    isPlateItem: () => false,
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss: {} }),
  });
  vm.runInContext(extract(indexSource, 'function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), ctx);
  for (const [ability, type] of [['Desolate Land', 'fire'], ['Primordial Sea', 'water']]) {
    const battleCtx = battleContext();
    battleCtx.player.ability = ability;
    selectedMove = { name: 'Test attack', type, power: 100, category: 'special' };
    const attack = () => ctx.runWorldBossMove('user', [battleCtx.player], { id: 1 }, 0, 0,
      1, battleCtx.player, battleCtx.enemy, battleCtx).damage;
    const baseline = attack();
    battle.onSwitchIn(battleCtx, battleCtx.player, 'player', () => {});
    assert.equal(attack(), baseline * 1.5, ability);
    selectedMove = { name: 'Blocked attack', type: type === 'fire' ? 'water' : 'fire', power: 100, category: 'special' };
    const blocked = ctx.runWorldBossMove('user', [battleCtx.player], { id: 1 }, 0, 0,
      1, battleCtx.player, battleCtx.enemy, battleCtx);
    assert.equal(blocked.damage, 0);
    assert.match(blocked.battleLog[0], /failed in the harsh weather/);
  }
});

test('chamber species has 2.5 times the selection weight', () => {
  const species = ['ordinary', 'chamber'];
  let boosted = 0;
  for (let i = 0; i < 7000; i += 1) {
    const chosen = pickWeighted(species, (value) => value === 'chamber' ? 2.5 : 1, () => (i + 0.5) / 7000);
    if (chosen === 'chamber') boosted += 1;
  }
  assert.equal(boosted, 5000);
  assert.throws(() => pickWeighted([], () => 1), RangeError);
});

test('only open Mega Chambers contribute boosted species, without duplicates', () => {
  const event = { id: 'event', startsAt: '2026-11-01T00:00:00Z', endsAt: '2026-11-30T00:00:00Z' };
  const ctx = vm.createContext({
    ALL_EVENTS: [event],
    CHAMBER_CONFIG: {
      first: { pokemonId: 150, eventId: 'event', closesAfterEvent: 'event' },
      duplicate: { pokemonId: 150, eventId: 'event', closesAfterEvent: 'event' },
      closed: { pokemonId: 1, closesWith: 'event' },
    },
    Date: class extends Date { static now() { return Date.parse('2026-11-08T00:00:00Z'); } },
  });
  vm.runInContext(extract(indexSource, 'function isChamberOpen(', '\nconst { parseAmount }'), ctx);
  assert.deepEqual(Array.from(ctx.getChamberSpawnSpecies()), [150]);
});

test('ordinary Legendary and event rolls apply their own base thresholds and boosts', () => {
  const legendarySource = extract(indexSource, 'function chooseEncounterRarity(', '\nfunction getRandomLegendaryFromGenerations(');
  const eventSource = extract(indexSource, 'function getChanceFromFlooredOdds(', '\nlet eventSpawnFormIds');
  let roll = 0;
  const math = Object.create(Math);
  math.random = () => roll;
  const ctx = vm.createContext({
    Math: math, INCENSE_BOOST: 1.1, HARD_RARITY_USER_IDS: new Set(),
    HARD_RARITY_RATE_MULTIPLIER: 1, ENCOUNTER_RARITY_WEIGHTS: { normal: { Common: 1 } },
  });
  vm.runInContext(`${extract(indexSource, 'const LEGENDARY_BASE_CHANCE =', '\n// A hunt')}
    ${legendarySource}\n${eventSource}`, ctx);
  roll = 1 / 333 - 1e-10;
  assert.equal(ctx.chooseEncounterRarity('normal', false, 0), 'Legendary');
  roll = 1 / 333;
  assert.equal(ctx.chooseEncounterRarity('normal', false, 0), 'Common');
  roll = 1 / 250 - 1e-10;
  assert.equal(ctx.chooseEncounterRarity('normal', true, 0), 'Legendary');
  roll = 1 / 250;
  assert.equal(ctx.chooseEncounterRarity('normal', true, 0), 'Common');
  assert.equal(ctx.getEventSpawnChance(), 1 / 500);
  assert.equal(ctx.getEventSpawnChance(5), 1.05 / 500);
  assert.equal(ctx.getEventSpawnChance(0, 5), 1.05 / 500);
  assert.equal(ctx.getEventSpawnChance(0, 30), 1.3 / 500);
  assert.equal(ctx.getEventSpawnChance(0, 0, true), 1.25 / 500);
  assert.equal(ctx.getEventSpawnChance(0, 0, false, true), 1.1 / 500);
  assert.equal(ctx.getEventSpawnChance(5, 30, true, true), 1.05 * 1.3 * 1.25 * 1.1 / 500);
  assert.equal(ctx.getEventSpawnChance(30000), 301 / 500);
  assert.equal(ctx.getEventSpawnChance(49900), 1);
  assert.equal(ctx.getEventSpawnChance(50000), 1);
  assert.equal(ctx.getEventSpawnChance(0, 0, false, false, 1.1, 'water'), 1 / 750);
  assert.equal(ctx.getEventSpawnChance(5, 0, false, false, 1.1, 'water'), 1.05 / 750);
  assert.equal(ctx.getEventSpawnChance(0, 30, false, false, 1.1, 'water'), 1.3 / 750);
  assert.equal(ctx.getEventSpawnChance(0, 0, true, true, 1.1, 'water'), 1.25 * 1.1 / 750);
  assert.equal(ctx.getEventSpawnChance(5, 30, true, true, 1.1, 'water'), 1.05 * 1.3 * 1.25 * 1.1 / 750);
  assert.equal(ctx.getEventSpawnChance(74900, 0, false, false, 1.1, 'water'), 1);
  const shinyRate = 0.001 * 1.5 * (1 / (1 - 1 / 100));
  assert.equal(ctx.getChanceFromFlooredOdds(shinyRate), 1 / 660);
});

test('event shiny targets use a 1-in-500 base rate for all users', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'const EVENT_TICKET_SHINY_RATES = Object.freeze({', '\nconst CATCHBOT_GOLDEN_BASE_CHANCE')
      + '\nthis.rates = EVENT_TICKET_SHINY_RATES;',
    ctx
  );
  const rates = JSON.parse(JSON.stringify(ctx.rates));
  assert.equal(rates.standard.event, 1 / 500);
  assert.equal(rates.patreon.event, 1 / 500);
});

test('event ticket help distinguishes the land and fishing spawn rates', async () => {
  const ctx = vm.createContext({
    user: { event_ticket: 1 }, eventOpen: true, EVENT_SPAWN_ODDS: 500, EVENT_FISH_SPAWN_ODDS: 750,
    EVENT_EMBED_COLOR: 1, EmbedBuilder, eventLinkRow: null, eventLinkNotice: '',
    halloweenEvent: { name: 'Event', endsAt: '2026-12-30T00:00:00Z', ticketPrice: 100, premierballPrice: 50,
      emojis: { ticket: 'ticket', endDate: 'date', pokecoin: 'coin', premierball: 'ball' } },
    message: { reply: async (payload) => payload },
  });
  const branch = extract(indexSource, 'const ticketStatus = user.event_ticket', '\nasync function getUsernameById');
  vm.runInContext(`async function help() { ${branch.slice(0, branch.lastIndexOf('}'))} }`, ctx);
  const embed = (await ctx.help()).embeds[0].toJSON();
  assert.match(embed.description, /land encounters have a base \*\*1 in 500\*\* event spawn chance/);
  assert.match(embed.description, /fishing encounters have a base \*\*1 in 750\*\* chance/);
});

test('specific help lookup matches command names, subcommands, and aliases', () => {
  const context = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'function formatHelpDescription(', '\nasync function sendPagedEmbeds('),
    context
  );
  assert.equal(
    context.formatHelpDescription('Header\n• First command\n• Second command'),
    'Header\n\n• First command\n\n• Second command'
  );
  const descriptions = [
    '• `.p` / `.pokemon` — Spawn a wild Pokémon\n\n• `.fish` / `.f` — Fish',
    '• `.market buy <listing_id>` / `.m b <listing_id>` — Buy Pokémon\n' +
      '• `.highscore coins|faction points|pokemon|icons` — Player leaderboards',
  ];
  assert.deepEqual(
    Array.from(context.findCommandHelpLines('pokemon', descriptions, '.')),
    ['• `.p` / `.pokemon` — Spawn a wild Pokémon']
  );
  assert.deepEqual(
    Array.from(context.findCommandHelpLines('market buy', descriptions, '.')),
    ['• `.market buy <listing_id>` / `.m b <listing_id>` — Buy Pokémon']
  );
  assert.deepEqual(
    Array.from(context.findCommandHelpLines('highscore icons', descriptions, '.')),
    ['• `.highscore coins|faction points|pokemon|icons` — Player leaderboards']
  );
  assert.deepEqual(Array.from(context.findCommandHelpLines('unknown', descriptions, '.')), []);
});

test('full-odds shiny rolls use each trainer tier and charm without Patreon base doubling', () => {
  let rolls = [];
  const math = Object.create(Math);
  math.random = () => {
    assert.ok(rolls.length, 'Unexpected shiny-roll random value');
    return rolls.shift();
  };
  const users = {
    standard: { patreon_tier: null, has_patreon: 0, shiny_charms: 0 },
    common: { patreon_tier: 'common', has_patreon: 1, shiny_charms: 0 },
    legendary: { patreon_tier: 'legendary', has_patreon: 1, shiny_charms: 0 },
    shiny: { patreon_tier: 'shiny', has_patreon: 1, shiny_charms: 0 },
    extra: { patreon_tier: 'common', has_patreon: 1, shiny_charms: 3 },
  };
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, isPokemonVariantRemoved: () => false,
    getUser: (id) => users[id], getPlayerClan: () => null,
    getClanPerkMultipliers: () => ({ srBonus: 0, erBonus: 0 }),
    consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isEventOpen: () => true, halloweenEvent: {},
    eventSpawnEntries: [{ ids: [2], shiny: true, fish: false }],
    getEventSpawnChance: () => 1 / 400, isPlayerBonusActive: () => false,
    isEventChecklistSpawn: () => false, isEventShinyTarget: () => false,
    getEventPokemonKey: () => null,
    consumeEncounterModifier: () => 'normal', getChamberSpawnSpecies: () => [],
    rollSpecialLegendarySpawn: () => null, getActiveHuntTarget: () => null,
    chooseEncounterRarity: () => 'Common', getEncounterRarityRate: () => 1,
    formatPercent: () => '100%', getRandomPokemon: () => ({
      id: 1, speciesId: 1, name: 'Test', speciesName: 'Test', rarity: 'Common',
    }),
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(), HARD_RARITY_USER_IDS: new Set(),
    HARD_RARITY_RATE_MULTIPLIER: 1, DAILY_HUNT_SPAWN_BOOST_CHANCE: 0.1,
    eventSpawnFormIds: [], EVENT_FISH_SPAWN_FORM_IDS: [], INCENSE_BOOST: 1.1,
  });
  vm.runInContext(
    extract(dbSource, 'const NO_PATREON_PERKS =', '\nconst BASE_INCENSE_CHARGES') + '\n'
    + extract(dbSource, 'function getPatreonPerks(', '\ndb.exec(') + '\n'
    + extract(dbSource, 'function getTotalEffectiveShinyBonus(', '\n// Amethyst and Onyx') + '\n'
    + extract(indexSource, 'function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract(indexSource, 'const BASE_SHINY_RATE =', '\nconst CATCHBOT_GOLDEN_BASE_CHANCE') + '\n'
    + extract(indexSource, 'function rollSpawn(', '\nconst EXPLORE_GOLDEN_CHANCE'),
    ctx
  );
  for (const [user, chance] of [
    ['standard', 1 / 3000], ['common', 1 / 2400], ['legendary', 1 / 2000],
    ['shiny', 1 / 1980], ['extra', 1.25 / (3000 * 0.97)], ['standard', 1 / 3000],
  ]) {
    for (const ticket of [0, 1]) {
      users[user].event_ticket = ticket;
      rolls = ticket ? [0.5, 0.5, chance - 1e-12] : [0.5, chance - 1e-12];
      assert.equal(ctx.rollSpawn('land', user).isShiny, true, `${user}, ticket ${ticket}`);
      rolls = ticket ? [0.5, 0.5, chance + 1e-12] : [0.5, chance + 1e-12];
      assert.equal(ctx.rollSpawn('land', user).isShiny, false, `${user}, ticket ${ticket}`);
    }
  }
});

test('event spawn pity is persistent and isolated by event and trainer', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE event_spawn_pity (
      event_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      encounters_since_spawn INTEGER NOT NULL DEFAULT 0 CHECK (encounters_since_spawn >= 0),
      PRIMARY KEY (event_id, user_id)
    )
  `);
  const ctx = vm.createContext({ db });
  vm.runInContext(
    extract(dbSource, 'function advanceEventSpawnPity(', '\nfunction trackEventCatch('),
    ctx
  );

  assert.equal(ctx.advanceEventSpawnPity('event-a', 'user-a'), 1);
  assert.equal(ctx.advanceEventSpawnPity('event-a', 'user-a'), 2);
  assert.equal(ctx.advanceEventSpawnPity('event-a', 'user-b'), 1);
  assert.equal(ctx.advanceEventSpawnPity('event-b', 'user-a'), 1);
  ctx.resetEventSpawnPity('event-a', 'user-a');
  assert.equal(ctx.advanceEventSpawnPity('event-a', 'user-a'), 1);
  db.close();
});

test('Legendary and full-odds Shiny pity is persistent, separate, and resettable', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE encounter_spawn_pity (
      user_id TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('legendary', 'shiny')),
      encounters_since_spawn INTEGER NOT NULL DEFAULT 0 CHECK (encounters_since_spawn >= 0),
      PRIMARY KEY (user_id, category)
    )
  `);
  const ctx = vm.createContext({ db, assertUserId: () => {} });
  vm.runInContext(
    extract(dbSource, 'function advanceEncounterPity(', '\nfunction trackEventCatch('),
    ctx
  );

  for (let encounter = 0; encounter < 332; encounter += 1) {
    ctx.advanceEncounterPity('trainer', 'legendary');
  }
  assert.equal(ctx.advanceEncounterPity('trainer', 'legendary'), 333);
  for (let encounter = 0; encounter < 749; encounter += 1) {
    ctx.advanceEncounterPity('trainer', 'shiny');
  }
  assert.equal(ctx.advanceEncounterPity('trainer', 'shiny'), 750);
  assert.equal(ctx.advanceEncounterPity('other-trainer', 'shiny'), 1);
  ctx.resetEncounterPity('trainer', 'legendary');
  assert.equal(ctx.advanceEncounterPity('trainer', 'legendary'), 1);
  db.close();
});

test('wild shiny pity persists independently from Explore pity and resets per trainer', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE wild_shiny_spawn_pity (
    user_id TEXT PRIMARY KEY, encounters_since_spawn INTEGER NOT NULL DEFAULT 0
  )`);
  const ctx = vm.createContext({ db, assertUserId: () => {} });
  vm.runInContext(extract(dbSource, 'function advanceWildShinyPity(', '\nfunction trackEventCatch('), ctx);
  assert.equal(ctx.advanceWildShinyPity('trainer'), 1);
  assert.equal(ctx.advanceWildShinyPity('trainer'), 2);
  assert.equal(ctx.advanceWildShinyPity('other'), 1);
  ctx.resetWildShinyPity('trainer');
  assert.equal(ctx.advanceWildShinyPity('trainer'), 1);
  assert.equal(ctx.advanceWildShinyPity('other'), 2);
  db.close();
});

test('repels increase Rare and Super Rare odds while preserving total encounter rate', () => {
  const weightsSource = extract(indexSource, 'const ENCOUNTER_RARITY_WEIGHTS =', '\nconst LEGENDARY_GENERATION_ORDER');
  const rateSource = extract(indexSource, 'function getEncounterRarityRate(', '\nfunction formatEncounterWeights(');
  const ctx = vm.createContext({});
  vm.runInContext(`${weightsSource}\n${rateSource}\nglobalThis.testWeights = ENCOUNTER_RARITY_WEIGHTS;`, ctx);

  for (const [modifier, baseRare, baseSuperRare] of [
    ['repel', 31, 3],
    ['super_repel', 35, 4],
    ['max_repel', 39, 5],
  ]) {
    const weights = ctx.testWeights[modifier];
    assert.equal(weights.Rare, baseRare * 1.5);
    assert.equal(weights['Super Rare'], baseSuperRare * 1.5);
    assert.ok(ctx.getEncounterRarityRate(modifier, 'Rare') > baseRare / 99);
    assert.ok(ctx.getEncounterRarityRate(modifier, 'Super Rare') > baseSuperRare / 99);
  }
  assert.equal(ctx.getEncounterRarityRate('honey', 'Rare'), 8 / 99);
});

test('Grimer, Muk, and Walking Wake use their supplied sprite emojis', () => {
  const spriteMap = extract(indexSource, 'const POKEMON_SPRITE_EMOJIS = Object.freeze(', '\nconst EXACT_ONLY_SPRITE_KEYS');
  const exactOnly = extract(indexSource, 'const EXACT_ONLY_SPRITE_KEYS =', '\nfunction getPokemonSpriteEmoji(');
  const ctx = vm.createContext({});
  vm.runInContext(
    `${spriteMap}\n${exactOnly}\n${extract(indexSource, 'function getPokemonSpriteEmoji(', '\nfunction formatFactionFavorites(')}`,
    ctx
  );
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Grimer', isShiny: true }), '<:1088:1569451545236611152>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Muk', isShiny: true }), '<:1089:1569451543160430724>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Walking Wake' }), '<:7973:1568037632376569968>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Walking Wake', isShiny: true }), '<:7974:1568037630292140142>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Ditto' }), '<:132:1581334082334363709>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Ditto', isGolden: true }), '<:9132:1579561071868518512>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Skitty' }), '<:300:1581348384227336292>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Skitty', isGolden: true }), '<:9300:1579561063148687461>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Gimmighoul' }), '<:999:1581369376458801312>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Gimmighoul', isGolden: true }), '<:9999:1579561068114747465>');
});

test('Durant and Deino use their dex sprite emoji IDs', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('),
    ctx
  );
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Durant' }), '<:632:1581368304587505695>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Deino' }), '<:633:1581367255323779082>');
});

test('new shiny and golden sprite emojis are used for their Pokémon variants', () => {
  const spriteMap = extract(indexSource, 'const POKEMON_SPRITE_EMOJIS = Object.freeze(', '\nconst EXACT_ONLY_SPRITE_KEYS');
  const exactOnly = extract(indexSource, 'const EXACT_ONLY_SPRITE_KEYS =', '\nfunction getPokemonSpriteEmoji(');
  const ctx = vm.createContext({});
  vm.runInContext(
    `${spriteMap}\n${exactOnly}\n${extract(indexSource, 'function getPokemonSpriteEmoji(', '\nfunction formatFactionFavorites(')}`,
    ctx
  );
  for (const [name, emoji] of [
    ['Noibat', '<:1714:1577664313588580493>'],
    ['Sandshrew', '<:1027:1577664311638102026>'],
    ['Machop', '<:1066:1577664309201473546>'],
    ['Horsea', '<:1116:1577664306638618766>'],
    ['Wishiwashi Solo', '<:1746:1577664304386281632>'],
    ['Wailmer', '<:1320:1577664302125686946>'],
    ['Venonat', '<:1048:1577664296962494586>'],
    ['Shroomish', '<:1285:1577664294546444398>'],
    ['Electrike', '<:1309:1577664291522478203>'],
    ['Vibrava', '<:1329:1577664288250667140>'],
    ['Grotle', '<:1388:1577664286199644170>'],
    ['Carnivine', '<:1455:1577664283381342308>'],
    ['Togepi', '<:1175:1577664281200173127>'],
    ['Diancie', '<:1719:1577664279090569296>'],
  ]) {
    assert.equal(ctx.getPokemonSpriteEmoji({ name, isShiny: true }), emoji, name);
  }
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Wailmer', isGolden: true }), '<:9320:1577664300112158720>');
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Jirachi', isGolden: true }), '<:9385:1587156042385588255>');
});

test('requested item, currency, ball, rarity and mega stone emojis are used', () => {
  const emojiContext = vm.createContext({});
  vm.runInContext(
    `${extract(indexSource, 'const EMOJIS = {', '\n};\nconst EXP_CANDY_EMOJIS')}\n};\nglobalThis.botEmojis = EMOJIS;`,
    emojiContext
  );
  const expected = {
    pokeball: '<:pokeball:1558834600770412685>',
    greatball: '<:greatball:1558834599210254388>',
    ultraball: '<:ultraball:1558834597771608125>',
    masterball: '<:masterball:1558834595741307062>',
    premierball: '<:premierball:1558834593757405294>',
    votecoin: '<:votecoin:1559925066484023366>',
    shinyCharm: '<:shinycharm:1558859955308593242>',
    questReset: '<:questreset:1563198665408122970>',
    sitrusBerry: '<:sitrusberry:1564308675793789031>',
    shiny: '<:shiny:1584258073248399547>',
    golden: '<:golden:1584258089463316590>',
    eventvoucher: '<:eventvoucher:1565709116670746754>',
    goldenRazz: '<:goldenrazzberry:1560291015183573062>',
    gem: '<:GemRarity:1564704119359541408>',
    expcandyxs: '<:expcandyxs:1564316648163385465>',
    expcandys: '<:expcandys:1564316646791843870>',
    expcandym: '<:expcandym:1564316645323841546>',
    expcandyl: '<:expcandyl:1564316643885326397>',
    expcandyxl: '<:expcandyxl:1564316641427193947>',
  };
  for (const [name, emoji] of Object.entries(expected)) {
    assert.equal(emojiContext.botEmojis[name], emoji, name);
  }
  assert.equal(LOOTBOX_EMOJI, '<:lootbox:1559925075191402586>');

  const ballContext = vm.createContext({ EMOJIS: emojiContext.botEmojis });
  vm.runInContext(
    `${extract(indexSource, 'const BALL_CONFIG = {', '\n};\n\nfunction getTextBallKey')}\n};\nglobalThis.ballConfig = BALL_CONFIG;`,
    ballContext
  );
  for (const [key, id] of [
    ['pb', '1558834600770412685'], ['gb', '1558834599210254388'],
    ['ub', '1558834597771608125'], ['mb', '1558834595741307062'],
    ['prb', '1558834593757405294'],
  ]) {
    assert.equal(ballContext.ballConfig[key].buttonEmoji.id, id, key);
  }

  const spriteContext = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('),
    spriteContext
  );
  assert.equal(
    spriteContext.getPokemonSpriteEmoji({ name: 'Eternatus Eternamax' }),
    '<:7244:1581359814397792366>'
  );

  const stoneContext = vm.createContext({});
  vm.runInContext(
    `${extract(indexSource, 'const MEGA_STONE_EMOJIS = {', '\n};\nconst stoneLabel')}\n};\nglobalThis.megaStoneEmojis = MEGA_STONE_EMOJIS;`,
    stoneContext
  );
  for (const [name, emoji] of [
    ['Sablenite', '<:sablenite:1561781020464906441>'],
    ['Banettite', '<:banettite:1561781109027639316>'],
    ['Gengarite', '<:gengarite:1561781061174698004>'],
    ['Mawilite', '<:mawilite:1561781038634631179>'],
  ]) {
    assert.equal(stoneContext.megaStoneEmojis[name], emoji, name);
  }
});

test('repel all resolves to every owned Repel and is not accepted for other modifiers', () => {
  const source = extract(
    indexSource,
    'function parseEncounterModifierAmount(',
    '\nfunction chooseEncounterRarity('
  );
  const ctx = vm.createContext({ parseAmount: Number });
  vm.runInContext(source, ctx);

  assert.equal(ctx.parseEncounterModifierAmount('repel', 'all', 4), 4);
  assert.equal(ctx.parseEncounterModifierAmount('repel', '2', 4), 2);
  assert.equal(ctx.parseEncounterModifierAmount('repel', undefined, 4), 1);
  assert.ok(Number.isNaN(ctx.parseEncounterModifierAmount('super_repel', 'all', 4)));
});

test('World Boss defense summary combines duplicated stages and clamps them to six levels', () => {
  const context = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'function formatWorldBossStageSummary(', '\nfunction createWorldBossPanelEmbed('),
    context
  );
  assert.equal(
    context.formatWorldBossStageSummary('Sp. Def -6 · Attack +1', { spdef: -6 }),
    'Attack +1 · Sp. Def -6'
  );
  assert.equal(
    context.formatWorldBossStageSummary('Sp. Def -3', { spdef: -4 }),
    'Sp. Def -6'
  );
});

test('World Boss damage uses the same capped defense stages shown on the panel', () => {
  const math = Object.create(Math);
  math.random = () => 0.01;
  const move = { name: 'Stored Power', type: 'psychic', power: 20, category: 'special', accuracy: 100 };
  const pokemon = { ...mon('Mega Mewtwo Y', ['psychic']), id: 1, team_slot: 1, level: 100, atk: 100, atk_iv: 15 };
  const boss = { id: 42, name: 'Rillaboom Gmax' };
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [], WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1,
    WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {},
    getWorldBossTeamMoves: (team) => team.map((entry) => ({
      pokemon: entry, teamIndex: 0, types: entry.types, moves: [move],
    })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss }),
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  vm.runInContext(extract(indexSource, 'function formatWorldBossStageSummary(', '\nfunction createWorldBossPanelEmbed('), ctx);
  const damageMultiplier = extract(indexSource, '        const attackFx = battleFx.fx(bs.mon);',
    '\n        if (chosenMove) { attackFx.protectStreak');
  const attack = (battleStage, raiderStage, focus = 0, category = 'special', bossName = boss.name) => {
    const player = { ...pokemon };
    const enemy = { ...mon(bossName, ['grass']) };
    battle.fx(player).stages = { atk: 6, def: 6, spa: 6, spdef: 6, spe: 6, acc: 6, eva: 6 };
    battle.fx(player).focus = focus;
    const key = category === 'special' ? 'spdef' : 'def';
    battle.fx(enemy).stages[key] = battleStage;
    ctx.chosenMove = { ...move, category };
    ctx.bs = { mon: player, boss: enemy, field: battle.createField() };
    ctx.bossId = boss.id;
    ctx.raiderStage = raiderStage;
    ctx.key = key;
    vm.runInContext('worldBossDefenceDrops.set(`${bossId}:user`, { def: 0, spdef: 0, [key]: raiderStage });', ctx);
    const multiplier = vm.runInContext(`(() => { ${damageMultiplier}\n return damageMult; })()`, ctx);
    const fight = { field: ctx.bs.field, turn: 1 };
    const result = ctx.runWorldBossMove('user', [pokemon], { ...boss, name: bossName }, 0, 0, multiplier, player, enemy, fight);
    assert.match(result.battleLog[0], /CRITICAL HIT/);
    return result.damage;
  };
  const baseline = attack(0, 0);
  const capped = attack(-6, 0);
  assert.ok(Math.abs(capped - baseline * 4) <= 3);
  assert.equal(attack(-3, -3), capped);
  assert.equal(attack(0, -6), capped);
  assert.equal(attack(-6, -6), capped);
  assert.equal(attack(-6, -6, 4, 'special', 'Shiny Rillaboom Gmax'), capped);
  assert.ok(Math.abs(attack(-3, -1) - baseline * 3) <= 3);
  assert.equal(attack(-6, -6, 4, 'physical'), attack(-6, 0, 0, 'physical'));
  assert.equal(ctx.formatWorldBossStageSummary('Sp. Def -6', { spdef: -6 }), 'Sp. Def -6');
});

test('Acid Spray keeps lowering a World Boss with positive Special Defense to -6', () => {
  const math = Object.create(Math);
  math.random = () => 0.5;
  const acid = { name: 'Acid Spray', type: 'poison', power: 40, category: 'special', accuracy: 100 };
  const pokemon = { ...mon('Octillery', ['water']), id: 1, team_slot: 1, level: 100, atk: 100, atk_iv: 15 };
  const boss = { id: 42, name: 'Eternatus-Eternamax' };
  const target = { ...mon(boss.name, ['poison', 'dragon']), ability: 'Pressure' };
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [], WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1,
    WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {}, worldBossDefenceDrops: new Map(),
    getWorldBossTeamMoves: (team) => team.map((entry) => ({
      pokemon: entry, teamIndex: 0, types: entry.types, moves: [acid],
    })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 0.5,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss }),
  });
  vm.runInContext(extract(indexSource, 'function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), ctx);
  vm.runInContext(extract(indexSource, 'function formatWorldBossStageSummary(', '\nfunction createWorldBossPanelEmbed('), ctx);
  const field = battle.createField();
  const fight = { ...battleContext(), worldBoss: true, field, player: pokemon, enemy: target };
  for (let i = 0; i < 3; i += 1) {
    battle.performMove(fight, { mon: target, side: 'enemy' }, { mon: pokemon, side: 'player' },
      { name: 'Cosmic Power', power: 0, category: 'status' }, () => {});
  }
  assert.equal(battle.fx(target).stages.spdef, 3);
  const attack = () => ctx.runWorldBossMove('user', [pokemon], boss, 0, 0,
    1 / battle.stageMult(battle.fx(target).stages.spdef), pokemon, target, fight);
  const displayed = () => ctx.formatWorldBossStageSummary(battle.summarize(target), ctx.worldBossDefenceDrops.get('42:user'));
  for (const [stage, damageText] of [[1, /harshly fell/], [-1, /harshly fell/], [-3, /harshly fell/]]) {
    const hit = attack();
    assert.match(hit.battleLog[0], damageText);
    assert.match(displayed(), new RegExp(`Sp\\. Def ${stage > 0 ? '\\+' : ''}${stage}$`));
  }
  assert.equal(ctx.worldBossDefenceDrops.get('42:user').spdef, -6);
  assert.match(attack().battleLog[0], /harshly fell/);
  assert.match(displayed(), /Sp\. Def -5$/);
  assert.equal(ctx.worldBossDefenceDrops.get('42:user').spdef, -8);
  assert.match(attack().battleLog[0], /Sp\. Def of the boss fell/);
  assert.match(displayed(), /Sp\. Def -6$/);
  assert.equal(ctx.worldBossDefenceDrops.get('42:user').spdef, -9);
  assert.doesNotMatch(attack().battleLog[0], /fell/);
  assert.equal(ctx.worldBossDefenceDrops.get('42:user').spdef, -9);
  battle.performMove(fight, { mon: target, side: 'enemy' }, { mon: pokemon, side: 'player' },
    { name: 'Cosmic Power', power: 0, category: 'status' }, () => {});
  assert.match(displayed(), /Sp\. Def -5$/);
  assert.match(attack().battleLog[0], /Sp\. Def of the boss fell/);
  assert.match(displayed(), /Sp\. Def -6$/);
});

test('rare-spawn channels receive local catches and optionally subscribe globally', async () => {
  const modes = { 'guild-a': 'server', 'guild-b': 'global' };
  const context = vm.createContext({
    getAllRareSpawnAnnouncementChannels: () => [
      { guild_id: 'guild-a', channel_id: 'channel-a' },
      { guild_id: 'guild-b', channel_id: 'channel-b' },
    ],
    getRareSpawnAnnouncementMode: (guildId) => modes[guildId] || 'global',
    resolveAnnouncementChannels: async (rows) => rows,
  });
  vm.runInContext(
    extract(indexSource, 'async function resolveRareSpawnAnnouncementChannels(', '\nasync function sendToChannels('),
    context
  );
  assert.deepEqual(
    await context.resolveRareSpawnAnnouncementChannels('guild-a'),
    [
      { guild_id: 'guild-a', channel_id: 'channel-a' },
      { guild_id: 'guild-b', channel_id: 'channel-b' },
    ]
  );
  modes['guild-b'] = 'server';
  assert.deepEqual(
    JSON.parse(JSON.stringify(await context.resolveRareSpawnAnnouncementChannels('guild-a'))),
    [{ guild_id: 'guild-a', channel_id: 'channel-a' }]
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await context.resolveRareSpawnAnnouncementChannels('guild-b'))),
    [{ guild_id: 'guild-b', channel_id: 'channel-b' }]
  );
});

test('promo drops and claims reach global rare-spawn channels and respect name privacy', async () => {
  const messages = [];
  let hidden = false;
  const ctx = vm.createContext({
    EmbedBuilder, RARITY_COLORS: { golden: 0xf1c40f }, PREFIX: '.',
    EMOJIS: { fishingtoken: 'fish', pokeball: 'ball', pokecoin: 'coin', golden: 'gold' },
    client: { user: { username: 'Bot', displayAvatarURL: () => 'https://example.com/icon.png' } },
    getRareSpawnNameHidden: () => hidden,
    getAllRareSpawnAnnouncementChannels: () => [
      { guild_id: 'origin', channel_id: 'local' },
      { guild_id: 'remote', channel_id: 'global' },
      { guild_id: 'private', channel_id: 'private' },
    ],
    getRareSpawnAnnouncementMode: (id) => id === 'remote' ? 'global' : 'server',
    resolveAnnouncementChannels: async (rows) => rows,
    sendToChannels: async (channels, payload) => {
      messages.push({ channels: Array.from(channels, (channel) => channel.channel_id), embed: payload.embeds[0].toJSON() });
      return true;
    },
  });
  vm.runInContext(
    extract(indexSource, 'async function resolveRareSpawnAnnouncementChannels(', '\nasync function sendToChannels(')
    + '\n' + extract(indexSource, 'async function sendRareSpawnChannelEmbed(', '\n// Promo drop odds')
    + '\n' + extract(indexSource, 'async function announcePromoClaim(', '\nfunction createEventLinkRow('),
    ctx
  );
  const user = { id: 'trainer', username: 'Trainer' };
  const promo = { itemEmoji: 'leaf', itemName: 'Leaf', name: 'Golden Pokémon', costItems: 5,
    costCoins: 100, drops: { catch: { oneIn: 1000 } },
    img: 'https://example.com/promo.png', endsAtFooter: 'soon' };
  await ctx.announcePromoItemFound({ id: 'origin' }, user, promo, 'catch', 1);
  assert.deepEqual(messages[0].channels, ['local', 'global']);
  assert.match(messages[0].embed.description, /\*\*Trainer\*\* just found/);
  hidden = true;
  await ctx.announcePromoClaim(null, user, promo);
  assert.deepEqual(messages[1].channels, ['global']);
  assert.match(messages[1].embed.description, /\*\*somebody\*\* claimed/);
  assert.doesNotMatch(messages[1].embed.description, /Trainer/);
});

test('player highscores rank coin balances, faction points, and lifetime catches', () => {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, coins INTEGER, total_catches INTEGER);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, counted_as_catch INTEGER);
      CREATE TABLE user_factions (user_id TEXT PRIMARY KEY, points INTEGER);
      CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO users VALUES ('alice', 800, 5), ('bob', 1200, 12), ('cara', 500, 0), ('zero', 0, 0);
      INSERT INTO user_factions VALUES ('alice', 200), ('bob', 500), ('cara', 0);
    `);
    const addCatches = database.prepare('INSERT INTO catches (user_id, counted_as_catch) VALUES (?, 1)');
    for (let count = 0; count < 7; count += 1) addCatches.run('alice');
    for (let count = 0; count < 2; count += 1) addCatches.run('bob');
    for (let count = 0; count < 3; count += 1) addCatches.run('cara');

    const ctx = vm.createContext({ db: database, assertUserId: () => {} });
    vm.runInContext(
      extract(dbSource, 'const HIGHSCORE_PRIVACY_CATEGORIES =', '\nconst BALL_BUTTON_KEYS'),
      ctx
    );
    vm.runInContext(extract(dbSource, 'function getPlayerHighscores(', '\ntry {'), ctx);
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('coins'), ({ user_id, score }) => [user_id, score]),
      [['bob', 1200], ['alice', 800], ['cara', 500]]
    );
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('faction_points'), ({ user_id, score }) => [user_id, score]),
      [['bob', 500], ['alice', 200]]
    );
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('pokemon'), ({ user_id, score }) => [user_id, score]),
      [['bob', 12], ['alice', 7], ['cara', 3]]
    );
    assert.throws(() => ctx.getPlayerHighscores('unknown'), /Unknown player highscore category/);
    assert.throws(() => ctx.getPlayerHighscores('coins', 0), /highscore limit/);
    database.prepare('INSERT INTO bot_settings VALUES (?, ?)').run('hide_global_highscores:alice', 'true');
    assert.equal(ctx.getHighscoreListHidden('alice', 'coins'), true);
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('coins'), ({ user_id }) => user_id),
      ['bob', 'cara']
    );
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('faction_points'), ({ user_id }) => user_id),
      ['bob']
    );
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('pokemon'), ({ user_id }) => user_id),
      ['bob', 'cara']
    );
    ctx.setHighscoreListHidden('alice', 'coins', false);
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('coins'), ({ user_id }) => user_id),
      ['bob', 'alice', 'cara']
    );
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('faction_points'), ({ user_id }) => user_id),
      ['bob']
    );
    database.prepare('UPDATE bot_settings SET value = ? WHERE key = ?')
      .run('false', 'hide_global_highscores:alice');
    ctx.setHighscoreListHidden('alice', 'faction_points', true);
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('faction_points'), ({ user_id }) => user_id),
      ['bob']
    );
    assert.deepEqual(
      Array.from(ctx.getPlayerHighscores('pokemon'), ({ user_id }) => user_id),
      ['bob', 'alice', 'cara']
    );
    assert.throws(() => ctx.getHighscoreListHidden('alice', 'unknown'), /Unknown highscore privacy category/);
  } finally {
    database.close();
  }
});

test('profile highscore visibility toggles each list independently', async () => {
  const visibility = {};
  const changes = [];
  const replies = [];
  const context = vm.createContext({
    args: ['toggle', 'hs', 'coins'],
    userId: 'alice',
    PREFIX: '.',
    getHighscoreListHidden: (_userId, category) => Boolean(visibility[category]),
    setHighscoreListHidden: (_userId, category, hidden) => {
      visibility[category] = hidden;
      changes.push([category, hidden]);
    },
    message: { reply: async (text) => { replies.push(text); return text; } },
  });
  const block = extract(
    indexSource,
    "      if (args[0]?.toLowerCase() === 'toggle' && args[1]?.toLowerCase() === 'hs') {",
    "\n      if (args.length === 3 && args.join(' ').toLowerCase() === 'toggle worldboss image') {"
  );
  vm.runInContext(`async function run() { ${block} }`, context);
  await context.run();
  assert.deepEqual(changes, [['coins', true]]);
  assert.equal(visibility.faction_points, undefined);
  assert.match(replies[0], /\*\*PokéCoins\*\* highscore visibility is now \*\*hidden\*\*/);

  context.args = ['toggle', 'hs', 'faction points', 'off'];
  await context.run();
  assert.deepEqual(changes[1], ['faction_points', true]);
  context.args = ['toggle', 'hs', 'coins', 'on'];
  await context.run();
  assert.deepEqual(changes[2], ['coins', false]);

  context.args = ['toggle', 'hs'];
  await context.run();
  assert.match(replies[3], /\*\*PokéCoins:\*\* visible/);
  assert.match(replies[3], /\*\*Faction Points:\*\* hidden/);
  assert.match(replies[3], /Battle Icons:/);
});

test('profile collections show rarity and variant sprite emojis, excluding private entries and limiting to ten', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE global_collections (
        id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER,
        pokemon_name TEXT, is_private INTEGER, updated_at TEXT
      );
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_id INTEGER, slug TEXT, name TEXT, rarity TEXT);
      CREATE TABLE catches (id INTEGER, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT, is_shiny INTEGER,
        is_golden INTEGER, is_fav INTEGER);
      INSERT INTO pokemon_forms VALUES
        (1, 1, 'bulbasaur', 'Bulbasaur', 'Common'),
        (10103, 37, 'vulpix-alola', 'Alolan Vulpix', 'Rare'),
        (10061, 670, 'floette-eternal', 'Floette Eternal', 'Super Rare');
    `);
    const register = db.prepare('INSERT INTO global_collections VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    register.run(1, 'alice', 1, 0, 0, 'Bulbasaur', 0, '2026-12-28');
    register.run(2, 'alice', 1, 1, 0, 'Shiny Bulbasaur', 0, '2026-12-28');
    register.run(3, 'alice', 10103, 0, 1, 'Alolan Vulpix', 0, '2026-12-28');
    register.run(4, 'alice', 10061, 0, 0, 'Floette Eternal', 0, '2026-12-28');
    register.run(5, 'alice', 1, 0, 0, 'Private Bulbasaur', 1, '2026-12-28');
    register.run(6, 'bob', 1, 0, 0, 'Bob Bulbasaur', 0, '2026-12-28');
    const channel = { id: 'channel' };
    const spriteCalls = [];
    const replies = [];
    const target = { id: 'alice', username: 'Alice', displayAvatarURL: () => 'https://example.com/avatar.png' };
    const ctx = vm.createContext({
      db, command: 'pro', userId: 'bob', args: [], PREFIX: '.', EmbedBuilder,
      EMOJIS: { shiny: '[shiny]', golden: '[golden]' },
      RARITY_EMOJIS: { common: '[common]', rare: '[rare]', 'super rare': '[super]', shiny: '[shiny]' },
      CLAN_PERK_RANKS: [], CLAN_RANK_EMOJIS: {}, assertUserId: () => {},
      resolveCommandUser: async () => ({ user: target }),
      isUserBanned: () => false, getUser: () => ({}), getUserFaction: () => null,
      getTrainerIconUrl: () => null,
      getPokemonSpriteEmoji: (pokemon, actualChannel) => {
        assert.equal(actualChannel, channel);
        spriteCalls.push({ ...pokemon });
        if (pokemon.slug === 'floette-eternal') return '';
        return `:${pokemon.slug}:${pokemon.isGolden ? 'golden' : pokemon.isShiny ? 'shiny' : 'normal'}:`;
      },
      message: { channel, reply: async (payload) => { replies.push(payload); } },
    });
    vm.runInContext(
      extract(dbSource, 'function getUserRegisteredCollections(', '\nfunction registerCollection(')
      + '\n' + extract(indexSource, 'function getDisplayRarity(', '\nfunction getRarityColor(')
      + '\n' + extract(indexSource, 'function getRarityEmojis(', '\nfunction formatPokemonReward('),
      ctx
    );
    const profile = extract(indexSource, "    if (command === 'profile' ||", "\n    if (command === 'time')");
    vm.runInContext(`async function run() { ${profile} }`, ctx);
    await ctx.run();
    assert.equal(replies[0].embeds[0].toJSON().description,
      '**Badges:** None\n\n• No favorite Pokémon to show! *Your favorite Pokémon will show on your profile if your box is unlocked.*\n' +
      '• **Collections:** [super] Floette Eternal, [golden] :vulpix-alola:golden: Golden Alolan Vulpix, ' +
      '[shiny] :bulbasaur:shiny: Shiny Bulbasaur, [common] :bulbasaur:normal: Bulbasaur');
    assert.deepEqual(spriteCalls.map(({ name, pokemon_id, slug, form_name, isShiny, isGolden }) =>
      [name, pokemon_id, slug, form_name, isShiny, isGolden]), [
      ['Floette Eternal', 10061, 'floette-eternal', 'Floette Eternal', false, false],
      ['Alolan Vulpix', 10103, 'vulpix-alola', 'Alolan Vulpix', false, true],
      ['Bulbasaur', 1, 'bulbasaur', 'Bulbasaur', true, false],
      ['Bulbasaur', 1, 'bulbasaur', 'Bulbasaur', false, false],
    ]);
    for (let id = 7; id <= 15; id += 1) {
      register.run(id, 'alice', 1, 0, 0, `Bulbasaur ${id}`, 0, '2026-12-28');
    }
    await ctx.run();
    const description = replies[1].embeds[0].toJSON().description;
    assert.match(description, /Bulbasaur 15/);
    assert.match(description, /Bulbasaur 7/);
    assert.match(description, /Floette Eternal/);
    assert.doesNotMatch(description, /Private|Vulpix|Shiny Bulbasaur/);
    assert.equal(description.split('**Collections:** ')[1].split(', ').length, 10);
    ctx.resolveCommandUser = async () => ({ user: { ...target, id: 'empty' } });
    await ctx.run();
    assert.match(replies[2].embeds[0].toJSON().description, /No collections to show!/);
  } finally {
    db.close();
  }
});

test('battle icon highscores omit players who opted out', () => {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE battle_icons (user_id TEXT, npc_index INTEGER);
      CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO battle_icons VALUES ('alice', 1), ('alice', 2), ('bob', 1);
      INSERT INTO bot_settings VALUES ('hide_highscore:icons:alice', 'true');
      INSERT INTO bot_settings VALUES ('hide_highscore:coins:bob', 'true');
    `);
    const ctx = vm.createContext({ db: database });
    vm.runInContext(
      extract(dbSource, 'function getBattleIconHighscores(', '\nfunction setSelectedBattleIcon('),
      ctx
    );
    assert.deepEqual(ctx.getBattleIconHighscores(), [{ user_id: 'bob', score: 1 }]);
  } finally {
    database.close();
  }
});

test('daily catcher leaderboard omits opted-out trainers', () => {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE daily_catch_counts (reset_day TEXT, user_id TEXT, username TEXT, catches INTEGER);
      CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO daily_catch_counts VALUES ('day', 'alice', 'Alice', 2), ('day', 'bob', 'Bob', 5);
      INSERT INTO bot_settings VALUES ('hide_highscore:dailycatchers:bob', 'true');
    `);
    const context = vm.createContext({ db: database, getDailyResetDay: () => 'day' });
    vm.runInContext(
      extract(dbSource, 'function getDailyCatchLeaderboard(', '\nfunction recordWildEncounterCounter('),
      context
    );
    assert.deepEqual(
      Array.from(context.getDailyCatchLeaderboard(), ({ user_id }) => user_id),
      ['alice']
    );
  } finally {
    database.close();
  }
});

test('active World Boss contributor leaderboard omits opted-out trainers', () => {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE boss_damage (user_id TEXT, damage INTEGER, last_hit INTEGER);
      CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO boss_damage VALUES ('alice', 200, 1), ('bob', 100, 2);
      INSERT INTO bot_settings VALUES ('hide_highscore:worldboss:alice', 'true');
    `);
    const context = vm.createContext({ db: database });
    vm.runInContext(
      extract(dbSource, 'function getBossLeaderboard(', '\nfunction recordWorldBossFight('),
      context
    );
    assert.deepEqual(
      Array.from(context.getBossLeaderboard(5, true), ({ user_id }) => user_id),
      ['bob']
    );
    assert.deepEqual(
      Array.from(context.getBossLeaderboard(5), ({ user_id }) => user_id),
      ['alice', 'bob']
    );
  } finally {
    database.close();
  }
});

test('rare-spawn announcement modes persist independently per guild', () => {
  const database = new Database(':memory:');
  try {
    database.exec('CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT)');
    const ctx = vm.createContext({ db: database });
    vm.runInContext(
      extract(dbSource, 'function getRareSpawnAnnouncementMode(', '\nfunction setRareSpawnAnnouncementChannel('),
      ctx
    );
    assert.equal(ctx.getRareSpawnAnnouncementMode('guild-a'), 'global');
    assert.equal(ctx.setRareSpawnAnnouncementMode('guild-a', 'server'), 'server');
    assert.equal(ctx.getRareSpawnAnnouncementMode('guild-a'), 'server');
    assert.equal(ctx.getRareSpawnAnnouncementMode('guild-b'), 'global');
    assert.throws(
      () => ctx.setRareSpawnAnnouncementMode('guild-a', 'invalid'),
      /must be "server" or "global"/
    );
  } finally {
    database.close();
  }
});

test('admin rarespawns mode changes the current server channel scope', async () => {
  const replies = [];
  const changes = [];
  const context = vm.createContext({
    command: 'admin',
    args: ['rarespawns', 'mode', 'server'],
    PREFIX: '.',
    isBotAdmin: () => true,
    getRareSpawnAnnouncementMode: () => 'server',
    setRareSpawnAnnouncementMode: (guildId, mode) => changes.push([guildId, mode]),
    message: { guild: { id: 'guild-a' }, reply: async (text) => replies.push(text) },
  });
  const branch = extract(
    indexSource,
    "    if (command === 'admin' && args[0]?.toLowerCase() === 'rarespawns') {",
    "\n    adminCommands: if (command === 'admin' || command === 'admingive')"
  );
  vm.runInContext(`async function run() { ${branch} }`, context);
  await context.run();
  assert.deepEqual(changes, [['guild-a', 'server']]);
  assert.match(replies[0], /This server's rare-spawn channel now uses \*\*server\*\* mode/);
});

test('admin rarespawns setup forwards the selected scope to its shared handler', async () => {
  const replies = [];
  const changes = [];
  const context = vm.createContext({
    command: 'admin',
    args: ['rarespawns', 'setup', 'server'],
    PREFIX: '.',
    isBotAdmin: () => true,
    setupRareSpawnAnnouncementChannel: async (_message, mode) => {
      changes.push(mode);
      return 'setup-complete';
    },
    message: {
      guild: { id: 'guild-a' },
      reply: async (text) => replies.push(text),
    },
  });
  const branch = extract(
    indexSource,
    "    if (command === 'admin' && args[0]?.toLowerCase() === 'rarespawns') {",
    "\n    adminCommands: if (command === 'admin' || command === 'admingive')"
  );
  vm.runInContext(`async function run() { ${branch} }`, context);
  assert.equal(await context.run(), 'setup-complete');
  assert.deepEqual(changes, ['server']);
});

test('rarespawns shortcut lets server managers choose the setup scope', async () => {
  const changes = [];
  const context = vm.createContext({
    command: 'rarespawns',
    args: ['setup', 'global'],
    PREFIX: '.',
    PermissionsBitField: { Flags: { ManageGuild: 1 } },
    isBotAdmin: () => false,
    setupRareSpawnAnnouncementChannel: async (_message, mode) => {
      changes.push(mode);
      return 'setup-complete';
    },
    message: {
      guild: {},
      member: { permissions: { has: () => true } },
      reply: async () => {},
    },
  });
  const branch = extract(
    indexSource,
    "    if (command === 'rarespawns') {",
    "\n    if (command === 'admin' && args[0]?.toLowerCase() === 'rarespawns') {"
  );
  vm.runInContext(`async function run() { ${branch} }`, context);
  assert.equal(await context.run(), 'setup-complete');
  assert.deepEqual(changes, ['global']);
});

test('rare-spawn setup persists the chosen channel and per-server scope', async () => {
  const changes = [];
  const channel = {
    id: 'channel-a',
    name: 'rarespawns',
    type: 0,
    permissionsFor: () => ({ has: () => true }),
  };
  const context = vm.createContext({
    ChannelType: { GuildText: 0 },
    PermissionsBitField: { Flags: { ManageChannels: 1, SendMessages: 2, EmbedLinks: 3 } },
    getRareSpawnAnnouncementMode: () => 'global',
    setRareSpawnAnnouncementChannel: (...args) => changes.push(['channel', ...args]),
    setRareSpawnAnnouncementMode: (...args) => changes.push(['mode', ...args]),
    message: {
      guild: {
        id: 'guild-a',
        channels: { cache: { find: (predicate) => (predicate(channel) ? channel : null) } },
        members: { me: {} },
      },
      author: { tag: 'admin' },
      reply: async (text) => text,
    },
  });
  vm.runInContext(
    extract(indexSource, 'async function setupRareSpawnAnnouncementChannel(', '\nasync function resolveRareSpawnAnnouncementChannels('),
    context
  );
  await context.setupRareSpawnAnnouncementChannel(context.message, 'server');
  assert.deepEqual(changes, [
    ['channel', 'guild-a', 'channel-a'],
    ['mode', 'guild-a', 'server'],
  ]);
});

test('highscore and hs route all supported categories including Balldex and battle icons', async () => {
  const branch = extract(
    indexSource,
    "    if (command === 'highscore' || command === 'hs') {",
    "\n    if (command === 'leaderboard'"
  );
  const run = vm.runInNewContext(
    `(async (command, args, message, handleBalldexHighscore, handlePlayerHighscore, handleBattleIconHighscore, PREFIX) => {\n${branch}\n})`
  );
  const message = { reply: async (payload) => payload };
  const balldex = (payload) => `balldex:${payload}`;
  const highscore = (payload, category) => `highscore:${category}`;
  const iconHighscore = () => 'highscore:icons';
  for (const command of ['highscore', 'hs']) {
    assert.equal(await run(command, ['coins'], message, balldex, highscore, iconHighscore, '.'), 'highscore:coins');
    assert.equal(await run(command, ['faction', 'points'], message, balldex, highscore, iconHighscore, '.'), 'highscore:faction_points');
    assert.equal(await run(command, ['pokemon'], message, balldex, highscore, iconHighscore, '.'), 'highscore:pokemon');
    assert.equal(await run(command, ['balldex'], message, balldex, highscore, iconHighscore, '.'), 'balldex:[object Object]');
    assert.equal(await run(command, ['icons'], message, balldex, highscore, iconHighscore, '.'), 'highscore:icons');
  }
});

test('Balldex browse replies with an embed containing the current page', async () => {
  const replies = [];
  const species = [{ species_id: 25, name: 'Pikachu', dex_number: 25 }];
  const context = vm.createContext({
    command: 'bd',
    args: [],
    BALLDEX_BALLS: [{ key: 'pb' }],
    db: { prepare: () => ({ all: () => species }) },
    getBallDexCaughtMap: () => new Map(),
    formatBallDexRow: () => ({ icons: '🔴', count: 0 }),
    getPokemonSpriteEmoji: () => '⚡',
    message: {
      author: { id: 'trainer', username: 'Trainer' },
      mentions: { users: { first: () => null } },
      reply: async (payload) => { replies.push(payload); return payload; },
    },
    EmbedBuilder,
    PREFIX: '.',
  });
  const branch = extract(
    indexSource,
    "    if (command === 'balldex' || command === 'bd') {",
    "\n    if (command === 'dex' || command === 'd') {"
  );
  vm.runInContext(`async function run() { ${branch} }`, context);
  await context.run();
  assert.equal(replies[0].embeds.length, 1);
  assert.match(replies[0].embeds[0].toJSON().title, /Trainer's Balldex/);
  assert.match(replies[0].embeds[0].toJSON().description, /Pikachu #25/);
});

test('Balldex highscore omits opted-out trainers', async () => {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE user_balldex (user_id TEXT, species_id INTEGER, ball TEXT);
      CREATE TABLE pokemon_forms (id INTEGER, is_default INTEGER);
      CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO pokemon_forms VALUES (1, 1);
      INSERT INTO bot_settings VALUES ('hide_highscore:balldex:alice', 'true');
    `);
    const insert = database.prepare('INSERT INTO user_balldex VALUES (?, 1, ?)');
    for (const userId of ['alice', 'bob']) {
      for (const ball of ['pb', 'gb', 'ub', 'prb', 'mb']) insert.run(userId, ball);
    }
    const context = vm.createContext({
      db: database,
      BALLDEX_BALLS: ['pb', 'gb', 'ub', 'prb', 'mb'].map((key) => ({ key })),
      client: { users: { fetch: async (id) => ({ username: id }) } },
      EmbedBuilder,
    });
    vm.runInContext(
      extract(indexSource, 'async function handleBalldexHighscore(', '\nconst HELD_ITEM_EMOJI'),
      context
    );
    const response = await context.handleBalldexHighscore({
      reply: async (payload) => payload,
    });
    const description = response.embeds[0].toJSON().description;
    assert.match(description, /bob/);
    assert.doesNotMatch(description, /alice/);
  } finally {
    database.close();
  }
});

test('weekly clan highscores use current Monday reset and include fishing catches', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE clans (id INTEGER PRIMARY KEY, name TEXT, clan_rank TEXT, treasury INTEGER,
        bonus_catches INTEGER, bonus_fishes INTEGER, bonus_hatches INTEGER, bonus_swaps INTEGER, bonus_catchbot INTEGER);
      CREATE TABLE clan_members (user_id TEXT, clan_id INTEGER, catches INTEGER, fishes INTEGER,
        hatches INTEGER, swaps INTEGER, catchbot INTEGER);
      CREATE TABLE clan_activity_periods (clan_id INTEGER, user_id TEXT, period TEXT, period_start INTEGER,
        catches INTEGER, fishes INTEGER);
      INSERT INTO clans VALUES (1, 'Alpha', 'starter', 0, 100, 0, 0, 0, 0),
        (2, 'Beta', 'starter', 0, 0, 0, 0, 0, 0), (3, 'Empty', 'starter', 0, 0, 0, 0, 0, 0);
      INSERT INTO clan_members VALUES ('a', 1, 0, 0, 0, 0, 0), ('b', 1, 0, 0, 0, 0, 0),
        ('c', 2, 0, 0, 0, 0, 0);
    `);
    const ctx = vm.createContext({ db, CLAN_PERIOD_OFFSET_MS: 5 * 60 * 60 * 1000, CLAN_DAY_MS: 24 * 60 * 60 * 1000 });
    vm.runInContext(
      `${extract(dbSource, 'function getClanPeriodBounds(', '\nfunction getClanActivityStats(')}\n` +
        extract(dbSource, 'function getClanHighScores(', '\nfunction createClan('), ctx
    );
    const start = Date.parse('2026-11-23T05:00:00Z');
    const nextStart = Date.parse('2026-11-30T05:00:00Z');
    const insert = db.prepare('INSERT INTO clan_activity_periods VALUES (?, ?, ?, ?, ?, ?)');
    insert.run(1, 'a', 'weekly', start, 3, 2);
    insert.run(1, 'b', 'weekly', start, 1, 1);
    insert.run(2, 'c', 'weekly', start, 6, 2);
    insert.run(1, 'a', 'weekly', start - 7 * 86400000, 50, 0);
    insert.run(1, 'a', 'monthly', start, 1000, 0);
    insert.run(1, 'a', 'weekly', nextStart, 2, 1);
    const scores = ctx.getClanHighScores('weekly', 100, nextStart - 1);
    assert.deepEqual(Array.from(scores, (row) => [row.name, row.score, row.member_count]), [
      ['Beta', 8, 1], ['Alpha', 7, 2], ['Empty', 0, 0],
    ]);
    assert.deepEqual(Array.from(ctx.getClanHighScores('weekly', 1, nextStart), (row) => [row.name, row.score]),
      [['Alpha', 3]]);
    assert.equal(ctx.getClanHighScores('catches', 100, nextStart)[0].score, 100);
  } finally { db.close(); }
});

test('clan hs weekly displays and pages the weekly leaderboard', async () => {
  const events = {};
  const categories = [];
  const replies = [];
  const clans = Array.from({ length: 16 }, (_, index) => ({
    rank: index + 1, name: `Clan ${index + 1}`, score: 100 - index, member_count: 1, clan_rank: 'starter',
  }));
  const ctx = vm.createContext({
    subcommand: 'hs', args: ['hs', 'weekly'], userId: 'u', PREFIX: '.', console,
    getClanHighScores: (category) => { categories.push(category); return clans; },
    CLAN_RANK_EMOJIS: { starter: '⭐' }, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
    message: { reply: async (payload) => {
      replies.push(payload);
      return { createMessageComponentCollector: () => ({ on: (name, handler) => { events[name] = handler; } }) };
    } },
  });
  vm.runInContext(`async function run() { ${extract(indexSource, "      if (subcommand === 'hs') {", "\n      if (subcommand === 'lb'")} }`, ctx);
  await ctx.run();
  assert.equal(categories[0], 'weekly');
  assert.match(replies[0].embeds[0].toJSON().title, /Weekly Catches/);
  assert.match(replies[0].embeds[0].toJSON().footer.text, /Page 1\/2/);
  let updated;
  await events.collect({
    user: { id: 'u' }, customId: 'clan-hs-next',
    update: async (payload) => { updated = payload; },
  });
  assert.equal(categories.at(-1), 'weekly');
  assert.match(updated.embeds[0].toJSON().description, /Clan 16/);
  assert.match(updated.embeds[0].toJSON().footer.text, /Page 2\/2/);
  ctx.args = ['hs'];
  await ctx.run();
  assert.equal(categories.at(-1), 'catches');
  ctx.args = ['hs', 'unknown'];
  await ctx.run();
  assert.match(replies.at(-1), /weekly/);
});

test('wiping a trainer clears catches, stats and snapshots while preserving clan lifetime totals', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE clans (
      id INTEGER PRIMARY KEY, name TEXT, clan_rank TEXT, treasury INTEGER DEFAULT 0,
      bonus_catches INTEGER DEFAULT 0, bonus_fishes INTEGER DEFAULT 0,
      bonus_hatches INTEGER DEFAULT 0, bonus_swaps INTEGER DEFAULT 0,
      bonus_catchbot INTEGER DEFAULT 0, bonus_battles INTEGER DEFAULT 0
    );
    CREATE TABLE clan_members (
      user_id TEXT PRIMARY KEY, clan_id INTEGER, catches INTEGER DEFAULT 0, fishes INTEGER DEFAULT 0,
      hatches INTEGER DEFAULT 0, swaps INTEGER DEFAULT 0, catchbot INTEGER DEFAULT 0,
      battles INTEGER DEFAULT 0, donated_coins INTEGER DEFAULT 0
    );
    CREATE TABLE clan_activity_periods (
      clan_id INTEGER, user_id TEXT, period TEXT, period_start INTEGER,
      catches INTEGER DEFAULT 0, fishes INTEGER DEFAULT 0
    );
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, rarity TEXT,
      counted_as_catch INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE users (id TEXT PRIMARY KEY, total_catches INTEGER, unique_caught_base INTEGER,
      shiny_catches INTEGER, legendaries_caught INTEGER);
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
    CREATE TABLE user_pokemon_state_snapshots (user_id TEXT);
    CREATE TRIGGER catch_snapshot BEFORE DELETE ON catches BEGIN
      INSERT INTO user_pokemon_state_snapshots VALUES (OLD.user_id);
    END;
    CREATE TABLE pokemon_gifts (sender_id TEXT, recipient_id TEXT);
    INSERT INTO clans (id, name, clan_rank) VALUES (1, 'Test Clan', 'starter');
    INSERT INTO clan_members VALUES ('trainer', 1, 10, 3, 4, 5, 6, 7, 8);
    INSERT INTO clan_activity_periods VALUES (1, 'trainer', 'weekly', 1, 10, 0);
    INSERT INTO catches VALUES (1, 'trainer', 1, 1, 'Legendary', 1);
    INSERT INTO catches VALUES (2, 'other', 2, 0, 'Common', 1);
    INSERT INTO users VALUES ('trainer', 10, 5, 2, 1), ('other', 1, 1, 0, 0);
    INSERT INTO user_items VALUES ('trainer', 'Candy', 2);
    INSERT INTO pokemon_gifts VALUES ('other', 'trainer');
  `);
  const ctx = vm.createContext({ db, auctions: {
    settle: () => {}, cancelLeadingBids: () => {}, confiscate: () => 0,
  } });
  vm.runInContext(
    extract(dbSource, 'function wipeUserData(', '\nfunction deleteClanByName('),
    ctx
  );
  vm.runInContext(
    `${extract(dbSource, 'function getClanPeriodBounds(', '\nfunction getClanActivityStats(')}\n` +
      extract(dbSource, 'function getClanHighScores(', '\nfunction createClan('),
    ctx
  );

  ctx.wipeUserData('trainer');

  const clan = db.prepare('SELECT * FROM clans WHERE id = 1').get();
  const member = db.prepare('SELECT * FROM clan_members WHERE user_id = ?').get('trainer');
  assert.deepEqual(
    [clan.bonus_catches, clan.bonus_fishes, clan.bonus_hatches, clan.bonus_swaps, clan.bonus_catchbot, clan.bonus_battles],
    [13, 3, 4, 5, 6, 7]
  );
  assert.deepEqual(
    [member.catches, member.fishes, member.hatches, member.swaps, member.catchbot, member.battles, member.donated_coins],
    [0, 0, 0, 0, 0, 0, 0]
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM clan_activity_periods WHERE user_id = ?').get('trainer').count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catches WHERE user_id = ?').get('trainer').count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catches WHERE user_id = ?').get('other').count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM user_pokemon_state_snapshots WHERE user_id = ?').get('trainer').count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM pokemon_gifts').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users WHERE id = ?').get('trainer').count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM user_items WHERE user_id = ?').get('trainer').count, 0);
  ctx.getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id)
    || { total_catches: 0, unique_caught_base: 0, shiny_catches: 0, legendaries_caught: 0 };
  vm.runInContext(extract(dbSource, 'function getUserStatsSummary(', '\ntry {'), ctx);
  const stats = ctx.getUserStatsSummary('trainer');
  assert.deepEqual([stats.lifetimeCaught, stats.uniqueInBox, stats.shiniesCaught, stats.legendariesCaught], [0, 0, 0, 0]);
  assert.equal(ctx.getClanHighScores('catches')[0].score, 13);
  assert.equal(ctx.getClanHighScores('fishes')[0].score, 3);
  assert.equal(ctx.getClanHighScores('hatches')[0].score, 4);
  assert.equal(ctx.getClanHighScores('swaps')[0].score, 5);
  assert.equal(ctx.getClanHighScores('catchbot')[0].score, 6);
  db.close();
});

test('trades retain held items for the sender without duplicating shared items', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER,
      is_shiny INTEGER, is_golden INTEGER, held_item TEXT);
    INSERT INTO catches VALUES
      (1,'a',1,0,0,'Nugget'), (2,'a',1,0,0,'Nugget'),
      (3,'a',1,1,0,'Leftovers'), (4,'b',1,0,0,'Silk Scarf'),
      (5,'a',2,0,0,NULL);
  `);
  const returned = [];
  const ctx = vm.createContext({ db, addUserItem: (user, item) => returned.push([user, item]) });
  vm.runInContext(extract(indexSource, 'function prepareTradeHeldItems(', '\nasync function handleNameTrade('), ctx);
  ctx.prepareTradeHeldItems([
    { from: 'a', pokemon: { id: 1 } }, { from: 'a', pokemon: { id: 3 } },
    { from: 'a', pokemon: { id: 5 } }, { from: 'b', pokemon: { id: 4 } },
  ]);
  assert.deepEqual(returned, [['a', 'Leftovers'], ['b', 'Silk Scarf']]);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id = 2').get().held_item, 'Nugget');
  for (const id of [1, 3, 4, 5]) {
    assert.equal(db.prepare('SELECT held_item FROM catches WHERE id = ?').get(id).held_item, null);
  }
  db.prepare("UPDATE catches SET user_id = 'b' WHERE id = 1").run();
  ctx.prepareTradeHeldItems([{ from: 'a', pokemon: { id: 2 } }]);
  assert.deepEqual(returned, [['a', 'Leftovers'], ['b', 'Silk Scarf'], ['a', 'Nugget']]);
  for (const start of ['async function handleNameTrade(', 'function executeMultiTrade(', 'async function handleTrade(']) {
    const flow = extract(indexSource, start, '\nasync function ');
    assert.match(flow, /prepareTradeHeldItems\(/);
  }
  db.close();
});

test('multi-trade returns the last shared item once and preserves recipient equipment', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER,
      is_shiny INTEGER, is_golden INTEGER, held_item TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
    CREATE TABLE items (user_id TEXT, item TEXT);
    INSERT INTO users VALUES ('a', NULL), ('b', NULL);
    INSERT INTO catches VALUES (1,'a',1,0,0,'Nugget'), (2,'a',1,0,0,'Nugget'),
      (3,'b',1,0,0,'Leftovers');
  `);
  const ctx = vm.createContext({
    db, getTransferEligibilityError: () => null, getTradeBalances: () => ({ coins: 0, tokens: 0 }),
    addUserItem: (id, item) => db.prepare('INSERT INTO items VALUES (?, ?)').run(id, item),
    getTradeableCatchRows: (id) => db.prepare('SELECT * FROM catches WHERE user_id = ? ORDER BY id').all(id),
    recordPokemonTradeStats: () => {}, rebaseTransferredPokemon: () => {},
    syncNewCatchState: (id, catchId) => {
      const copy = db.prepare('SELECT held_item FROM catches WHERE user_id = ? AND id != ? ORDER BY id LIMIT 1').get(id, catchId);
      if (copy) db.prepare('UPDATE catches SET held_item = ? WHERE id = ?').run(copy.held_item, catchId);
    },
  });
  vm.runInContext(extract(indexSource, 'function prepareTradeHeldItems(', '\nasync function handleNameTrade('), ctx);
  vm.runInContext(extract(indexSource, 'function executeMultiTrade(', '\nasync function handleMultiTrade('), ctx);
  const session = { sides: [
    { user: { id: 'a', username: 'A' }, coins: 0, tokens: 0,
      pokemon: new Map([['one', { name: 'One', amount: 2 }]]) },
    { user: { id: 'b', username: 'B' }, coins: 0, tokens: 0, pokemon: new Map() },
  ] };
  assert.equal(ctx.executeMultiTrade(session), null);
  assert.deepEqual(db.prepare('SELECT user_id, item FROM items').all(), [{ user_id: 'a', item: 'Nugget' }]);
  assert.deepEqual(db.prepare('SELECT held_item FROM catches WHERE user_id = ? ORDER BY id').all('b'),
    [{ held_item: 'Leftovers' }, { held_item: 'Leftovers' }, { held_item: 'Leftovers' }]);
  db.close();
});

test('spawn selection applies chamber weights and Legendary Box exclusions', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, evolution_chain_id INTEGER, is_default INTEGER,
      rarity TEXT, is_water INTEGER, name TEXT, species_name TEXT
    );
    CREATE TABLE removed_pokemon_variants (
      pokemon_id INTEGER, variant TEXT, PRIMARY KEY (pokemon_id, variant)
    );
    INSERT INTO pokemon_forms VALUES (1,1,1,1,'Common',0,'Ordinary','Ordinary');
    INSERT INTO pokemon_forms VALUES (2,2,2,1,'Common',0,'Chamber','Chamber');
    INSERT INTO pokemon_forms VALUES (3,2,2,0,'Common',0,'Chamber Alternate','Chamber');
    INSERT INTO pokemon_forms VALUES (1001,1001,1001,1,'Legendary',0,'Wo Chien','Wo Chien');
    INSERT INTO pokemon_forms VALUES (898,898,898,1,'Legendary',0,'Calyrex','Calyrex');
  `);
  let roll = 0;
  const math = Object.create(Math);
  math.random = () => roll;
  const ctx = vm.createContext({
    db, Math: math, pickWeighted: (candidates, weightOf) => pickWeighted(candidates, weightOf, () => roll),
    randomPokemonCache: new Map(), RANDOM_POKEMON_CACHE_MS: 5000,
    getStarterChainIds: () => new Set(), STARTER_SPAWN_WEIGHT: 1,
    getCachedPokemonForm: (id) => ({ ...db.prepare('SELECT * FROM pokemon_forms WHERE id=?').get(id), types: '["normal"]' }),
  });
  vm.runInContext(extract(dbSource, 'function getRandomPokemon(', '\nlet raritySettingsCache'), ctx);
  roll = 0.3;
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, [], [], null, [2]).speciesId, 2);
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, [], [], null, []).speciesId, 1);
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, []).id, 1);
  db.prepare('INSERT INTO removed_pokemon_variants VALUES (?, ?)').run(1, 'base');
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, [], [], null, [], 'base').id, 2);
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, [], [], null, [], 'shiny').id, 1);
  db.prepare('DELETE FROM removed_pokemon_variants WHERE pokemon_id = ? AND variant = ?').run(1, 'base');
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, [], [], null, [], 'base').id, 1);
  db.prepare('INSERT INTO removed_pokemon_variants VALUES (?, ?)').run(1, 'golden');
  assert.equal(ctx.getRandomPokemon('Common', false, true, true, [], [], null, [], 'golden').id, 2);
  assert.equal(
    ctx.getRandomPokemon('Legendary', false, true, true, [], BOXES['Legendary Box'].excludedSpeciesNames).speciesId,
    898
  );
  assert.match(indexSource, /box\.rarity, false, true, true, \[\],\s*\[\.\.\.SPECIAL_SPAWN_RESERVED_SPECIES, \.\.\.\(box\.excludedSpeciesNames \|\| \[\]\)\]/);
  db.close();
});

test('starter and Daily Hunt encounters use their configured spawn chances', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, evolution_chain_id INTEGER, is_default INTEGER,
      rarity TEXT, is_water INTEGER, name TEXT, species_name TEXT, slug TEXT,
      base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER, types TEXT,
      is_legendary INTEGER, is_mythical INTEGER
    );
    INSERT INTO pokemon_forms VALUES
      (1,1,1,1,'Uncommon',0,'Ordinary','Ordinary','ordinary',50,50,50,50,'["normal"]',0,0),
      (725,725,375,1,'Uncommon',0,'Litten','Litten','litten',50,50,50,50,'["fire"]',0,0);
  `);
  let roll = 0;
  const math = Object.create(Math);
  math.random = () => roll;
  const ctx = vm.createContext({
    db, Math: math, pickWeighted: (candidates, weightOf) => pickWeighted(candidates, weightOf, () => roll),
    randomPokemonCache: new Map(), RANDOM_POKEMON_CACHE_MS: 5000,
    getStarterChainIds: () => new Set([375]),
    getCachedPokemonForm: (id) => db.prepare('SELECT * FROM pokemon_forms WHERE id=?').get(id),
  });
  vm.runInContext(extract(dbSource, 'const STARTER_SPECIES_NAMES =', '\nconst RANDOM_POKEMON_CACHE_MS'), ctx);
  vm.runInContext(extract(dbSource, 'function getRandomPokemon(', '\nlet raritySettingsCache'), ctx);
  roll = 0.1;
  assert.equal(ctx.getRandomPokemon('Uncommon').name, 'Ordinary');
  roll = 0.6;
  assert.equal(ctx.getRandomPokemon('Uncommon').name, 'Litten');

  const huntChanceContext = vm.createContext({});
  vm.runInContext(
    extract(indexSource, 'const DAILY_HUNT_SPAWN_BOOST_CHANCE =', '\nfunction getActiveHuntTarget'),
    huntChanceContext
  );
  assert.equal(vm.runInContext('DAILY_HUNT_SPAWN_BOOST_CHANCE', huntChanceContext), 0.1);
  db.close();
});

test('wild and fishing rolls ignore saved pity guarantees', () => {
  let pityCalls = 0;
  const math = Object.create(Math);
  math.random = () => 0.999999;
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter,
    isPokemonVariantRemoved: () => false,
    consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isEventOpen: () => true, halloweenEvent: { id: 'event' },
    eventSpawnEntries: [{ ids: [7], shiny: false, fish: false }],
    getUser: () => ({ event_ticket: 1, has_patreon: 0 }),
    getClanPerkMultipliers: () => ({ erBonus: 0 }),
    getTotalEffectiveShinyBonus: () => 0,
    getPatreonPerks: () => ({ shinyRatePct: 0, eventShinyPct: 0 }),
    consumeEncounterModifier: () => 'normal', getChamberSpawnSpecies: () => [],
    getRaritySettings: () => [
      { name: 'Common', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Legendary', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Silver', spawn_weight: 1000, pokemon_count: 1 },
      { name: 'Shadow', spawn_weight: 1000, pokemon_count: 1 },
    ],
    rollSpecialLegendarySpawn: () => null, getActiveHuntTarget: () => null,
    getLegendaryEncounterRateText: () => '', getEncounterRarityRate: () => 1,
    formatPercent: () => '100%', getEventPokemonKey: () => null,
    isEventShinyTarget: () => false, isEventChecklistSpawn: () => false,
    BASE_SHINY_RATE: 1 / 3000,
    getRandomPokemon: (rarity) => ({
      id: 2, speciesId: 2, speciesName: 'Test', name: 'Test', rarity: rarity || 'Common', types: [],
    }),
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [], eventSpawnFormIds: [],
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(), HARD_RARITY_USER_IDS: new Set(),
    HARD_RARITY_RATE_MULTIPLIER: 1, isPlayerBonusActive: () => false,
    DAILY_HUNT_SPAWN_BOOST_CHANCE: 0, INCENSE_BOOST: 1.1,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 0.01, nonEvent: 0.001 }, patreon: { event: 0.02, nonEvent: 0.002 } },
    ENCOUNTER_RARITY_WEIGHTS: { normal: { Common: 1 } },
    getWildSpawnGuarantee: () => { pityCalls++; return { encounters_since_spawn: 10000, threshold_fraction: 0 }; },
    initializeWildSpawnGuarantees: () => { pityCalls++; },
    recordWildSpawnGuarantees: () => { pityCalls++; },
  });
  const source = [
    extract(indexSource, 'function getChanceFromFlooredOdds(', '\nlet eventSpawnFormIds'),
    extract(indexSource, 'const LEGENDARY_BASE_CHANCE =', '\n// A hunt'),
    extract(indexSource, 'function chooseEncounterRarity(', '\nfunction getRandomLegendaryFromGenerations('),
    extract(indexSource, 'function rollSpawn(', '\nfunction isEventChecklistSpawn('),
  ].join('\n');
  vm.runInContext(source, ctx);

  const land = ctx.rollSpawn('land', 'trainer', null, { useSpawnPity: true });
  const fishing = ctx.rollSpawn('water', 'trainer', { enablesLegendary: true, enablesShiny: true }, { useSpawnPity: true });
  for (const spawn of [land, fishing]) {
    assert.equal(spawn.isEventSpawn, undefined);
    assert.equal(spawn.rarity, 'Common');
    assert.equal(spawn.isShiny, false);
    assert.equal(spawn.spawnPity, undefined);
  }
  assert.equal(pityCalls, 0);
  let nextId = 0;
  const consumed = [];
  ctx.getRandomPokemon = () => ({
    id: ++nextId, speciesId: 2, speciesName: 'Test', name: 'Test',
    rarity: 'Common', types: [], researchShard: 'Shard',
  });
  ctx.isPokemonVariantRemoved = (id) => id === 1;
  ctx.consumeLegendaryResearchShard = (pokemon) => consumed.push(pokemon.id);
  assert.equal(ctx.rollSpawn('water', 'trainer', { enablesLegendary: true, enablesShiny: true }).id, 2);
  assert.deepEqual(consumed, [2]);
});

test('natural spawns exclude Shadow Mewtwo and Pink Rhyhorn unless an event checklist adds them', () => {
  const math = Object.create(Math);
  math.random = () => 0.9;
  const calls = [];
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isPokemonVariantRemoved: () => false, isEventOpen: () => false, halloweenEvent: {},
    eventSpawnEntries: [], eventSpawnFormIds: [], EVENT_FISH_SPAWN_FORM_IDS: [],
    getUser: () => ({ has_patreon: 0 }), getClanPerkMultipliers: () => ({ erBonus: 0 }),
    getTotalEffectiveShinyBonus: () => 0, consumeEncounterModifier: () => 'normal',
    getChamberSpawnSpecies: () => [], rollSpecialLegendarySpawn: () => null,
    getActiveHuntTarget: () => null, chooseEncounterRarity: () => 'Super Rare',
    getEncounterRarityRate: () => 1, getPatreonPerks: () => ({ shinyRatePct: 0 }),
    getRandomPokemon: (...args) => {
      calls.push(args);
      return { id: 111, speciesId: 111, speciesName: 'Rhyhorn', slug: 'rhyhorn', name: 'Rhyhorn', rarity: 'Super Rare', types: [] };
    },
    getChanceFromFlooredOdds: (chance) => chance,
    getEventPokemonKey: () => null, isEventShinyTarget: () => false,
    isEventChecklistSpawn: () => false, isPlayerBonusActive: () => false,
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
    DAILY_HUNT_SPAWN_BOOST_CHANCE: 0, BASE_SHINY_RATE: 1 / 3000,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 0 }, patreon: { event: 0 } },
  });
  vm.runInContext(extract(indexSource, 'function rollSpawn(', '\nfunction isEventChecklistSpawn('), ctx);
  ctx.rollSpawn('land', 'trainer');
  assert.equal(calls[0][4].length, 0);
});

test('fishing and CatchBot apply the Legendary base rate and CatchBot modifier', () => {
  let rolls = [];
  const math = Object.create(Math);
  math.random = () => rolls.shift() ?? 0.9;
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isPokemonVariantRemoved: () => false,
    isEventOpen: () => false, halloweenEvent: {}, eventSpawnEntries: [],
    getUser: () => ({ has_patreon: 0 }), getPlayerClan: () => null,
    getClanPerkMultipliers: () => ({ erBonus: 0 }), getTotalEffectiveShinyBonus: () => 0,
    getChamberSpawnSpecies: () => [], getEventPokemonKey: () => null,
    isEventShinyTarget: () => false, isEventChecklistSpawn: () => false,
    getPatreonPerks: () => ({ shinyRatePct: 0, eventShinyPct: 0 }),
    isPlayerBonusActive: () => false, HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    advanceEncounterPity: () => 0, resetEncounterPity: () => {},
    advanceWildShinyPity: () => 1000, resetWildShinyPity: () => {},
    getRaritySettings: () => [
      { name: 'Common', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Legendary', spawn_weight: 1, pokemon_count: 1 },
    ],
    getRandomPokemon: (rarity) => ({ id: 1, speciesName: rarity, name: rarity, rarity, types: [] }),
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [],
    eventSpawnFormIds: [], getEventSpawnChance: () => 1 / 500,
    LEGENDARY_BASE_CHANCE: 1 / 167, LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 125,
    LEGENDARY_SPAWN_PITY_LIMIT: 167, FULL_ODDS_SHINY_PITY_LIMIT: 750,
    WILD_SHINY_PITY_MIN: 1000, WILD_SHINY_PITY_LIMIT: 2000,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 0, nonEvent: 0 }, patreon: { event: 0, nonEvent: 0 } },
    BASE_SHINY_RATE: 1 / 1000, PATREON_SHINY_RATE: 1 / 500,
    CATCHBOT_SHINY_MULTIPLIER: 0.25, INCENSE_BOOST: 1.1,
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
  });
  vm.runInContext(
    extract(indexSource, 'function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract(indexSource, 'const CATCHBOT_GOLDEN_BASE_CHANCE =', '\nconst GRAZZ_ENCOUNTERS_PER_BERRY'),
    ctx,
  );
  vm.runInContext(
    extract(indexSource, 'function getChanceFromFlooredOdds(', '\nconst EVENT_SPAWN_ODDS') + '\n'
    + extract(indexSource, 'function rollSpawn(', '\nfunction isEventChecklistSpawn('), ctx
  );
  const rod = { enablesLegendary: true, enablesShiny: true, baseShinyRate: 1 / 1000 };
  rolls = [0.0015, 0.9];
  assert.equal(ctx.rollSpawn('water', 'user', rod).rarity, 'Legendary');
  rolls = [1 / 167, 0.9, 0.9];
  assert.equal(ctx.rollSpawn('water', 'user', rod).rarity, 'Common');
  rolls = [1 / 6666 - 1e-9, 0.9];
  assert.equal(ctx.rollSpawn('water', 'user', rod, { catchbot: true }).rarity, 'Legendary');
  rolls = [1 / 6666 + 1e-9, 0.9, 0.9];
  assert.equal(ctx.rollSpawn('water', 'user', rod, { catchbot: true }).rarity, 'Common');
});

test('CatchBot uses configured rarity weights, odds, and per-level Luck bonuses', () => {
  let rolls = [];
  const math = Object.create(Math);
  math.random = () => rolls.shift() ?? 0.9;
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, consumeIncenseCharge: () => false, consumePokeradarCharge: () => false,
    isPokemonVariantRemoved: () => false,
    isEventOpen: () => false, halloweenEvent: {}, eventSpawnEntries: [],
    getUser: () => ({ has_patreon: 0 }), getPlayerClan: () => null,
    getClanPerkMultipliers: () => ({ erBonus: 0 }), getTotalEffectiveShinyBonus: () => 0,
    getChamberSpawnSpecies: () => [], getEventPokemonKey: () => null,
    isEventShinyTarget: () => false, isEventChecklistSpawn: () => false,
    getPatreonPerks: () => ({ shinyRatePct: 0, eventShinyPct: 0 }),
    isPlayerBonusActive: () => false, HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    advanceEncounterPity: () => 0, resetEncounterPity: () => {},
    advanceWildShinyPity: () => 0, resetWildShinyPity: () => {},
    getRaritySettings: () => [
      { name: 'Common', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Uncommon', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Rare', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Super Rare', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Legendary', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Silver', spawn_weight: 1000, pokemon_count: 1 },
      { name: 'Shadow', spawn_weight: 1000, pokemon_count: 1 },
    ],
    getRandomPokemon: (rarity) => ({ id: 1, speciesId: 1, speciesName: rarity, name: rarity, rarity, types: [] }),
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EVENT_NON_FISH_SPECIES: [], EVENT_FISH_SPAWN_FORM_IDS: [], eventSpawnFormIds: [],
    getEventSpawnChance: () => 1 / 500,
    LEGENDARY_BASE_CHANCE: 1 / 167, LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 125,
    LEGENDARY_SPAWN_PITY_LIMIT: 167, FULL_ODDS_SHINY_PITY_LIMIT: 750,
    WILD_SHINY_PITY_MIN: 1000, WILD_SHINY_PITY_LIMIT: 2000,
    EVENT_TICKET_SHINY_RATES: { standard: { event: 0, nonEvent: 0 }, patreon: { event: 0, nonEvent: 0 } },
    BASE_SHINY_RATE: 1 / 1000, PATREON_SHINY_RATE: 1 / 500,
    INCENSE_BOOST: 1.1, EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
  });
  vm.runInContext(
    extract(indexSource, 'const CATCHBOT_GOLDEN_BASE_CHANCE =', '\nconst GRAZZ_ENCOUNTERS_PER_BERRY'),
    ctx,
  );
  vm.runInContext(extract(indexSource, 'function rollSpawn(', '\nfunction isEventChecklistSpawn('), ctx);

  for (const [weightRoll, expectedRarity] of [
    [0.54, 'Common'],
    [0.56, 'Uncommon'],
    [0.82, 'Rare'],
    [0.99, 'Super Rare'],
  ]) {
    rolls = [0.9, weightRoll, 0.9];
    assert.equal(ctx.rollSpawn('water', 'user', null, { catchbot: true }).rarity, expectedRarity);
  }

  rolls = [1 / 6666 - 1e-9, 0.9];
  assert.equal(ctx.rollSpawn('water', 'user', null, { catchbot: true }).rarity, 'Legendary');
  rolls = [1 / 6666 + 1e-9, 0.2, 0.9];
  assert.notEqual(ctx.rollSpawn('water', 'user', null, { catchbot: true }).rarity, 'Legendary');
  rolls = [1 / 5000 - 1e-9, 0.9];
  assert.equal(
    ctx.rollSpawn('water', 'user', null, { catchbot: true, catchbotLuckLevel: 10 }).rarity,
    'Legendary',
  );

  rolls = [0.9, 0.2, 0.000013];
  assert.equal(ctx.rollSpawn('water', 'user', null, { catchbot: true }).isShiny, false);
  rolls = [0.9, 0.2, 0.000013];
  assert.equal(
    ctx.rollSpawn('water', 'user', null, { catchbot: true, catchbotLuckLevel: 10 }).isShiny,
    true,
  );

  const goldenRolls = [];
  const goldenMath = Object.create(Math);
  goldenMath.random = () => goldenRolls.shift() ?? 0;
  const goldenCtx = vm.createContext({
    Math: goldenMath,
    isPokemonVariantRemoved: () => false,
    CATCHBOT_GOLDEN_EXCLUSIVES: [{ name: 'Aron', types: '[]' }],
  });
  vm.runInContext(
    extract(indexSource, 'const CATCHBOT_GOLDEN_BASE_CHANCE =', '\nconst GRAZZ_ENCOUNTERS_PER_BERRY'),
    goldenCtx,
  );
  vm.runInContext(
    extract(indexSource, 'function rollCatchbotGoldenExclusive(', '\nfunction getSwapMultiplier('),
    goldenCtx,
  );
  goldenCtx.CB_CONFIG = { luck: { maxLvl: 10 } };
  goldenRolls.push(0.0000041);
  assert.equal(goldenCtx.rollCatchbotGoldenExclusive(0), null);
  goldenRolls.push(0.0000051);
  assert.equal(goldenCtx.rollCatchbotGoldenExclusive(10), null);
  goldenRolls.push(0.0000049, 0);
  assert.equal(goldenCtx.rollCatchbotGoldenExclusive(10).isGolden, true);
});

test('checklist shiny bonus weights only eligible event spawns', () => {
  let rolls = [];
  let bonusActive = false;
  let eventOpen = true;
  let ticket = true;
  let patreon = false;
  let eventShinyPct = 0;
  let shinyBonus = 0;
  let clanEventBonus = 0;
  let incense = false;
  let pokeradar = false;
  let selectedWeights = [];
  let tierPerks = null;
  let raritySettings = [{ name: 'Common', spawn_weight: 1, pokemon_count: 1 }];
  const configuredPerks = vm.runInNewContext(
    extract(dbSource, 'const NO_PATREON_PERKS =', '\nconst BASE_INCENSE_CHARGES')
      + '\n({ tiers: PATREON_TIER_PERKS, none: NO_PATREON_PERKS })'
  );
  const math = Object.create(Math);
  math.random = () => {
    assert.ok(rolls.length, 'Unexpected random roll');
    return rolls.shift();
  };
  const entries = [
    { ids: [1], shiny: true, fish: true },
    { ids: [2], shiny: false, fish: true },
    { ids: [3], shiny: true, fish: false },
  ];
  const names = { 1: 'Shiny target', 2: 'Regular target', 3: 'Land target', 4: 'Ordinary' };
  const event = { pokemon: [
    { key: 'shiny', shiny: true, matchNames: ['Shiny target'] },
    { key: 'regular', shiny: false, matchNames: ['Regular target'] },
    { key: 'land', shiny: true, matchNames: ['Land target'] },
  ] };
  const ctx = vm.createContext({
    Math: math, isPaldeaEventOnlyEncounter, pickWeighted: (pool, weightOf) => {
      selectedWeights = Array.from(pool, weightOf);
      return pickWeighted(pool, weightOf, math.random);
    },
    isPokemonVariantRemoved: () => false,
    consumeIncenseCharge: () => incense, consumePokeradarCharge: () => pokeradar,
    isEventOpen: () => eventOpen, halloweenEvent: event, eventSpawnEntries: entries,
    getUser: () => ({ event_ticket: ticket, has_patreon: patreon }),
    getPlayerClan: () => null, getClanPerkMultipliers: () => ({ erBonus: clanEventBonus }),
    getTotalEffectiveShinyBonus: () => shinyBonus + (tierPerks ? tierPerks.shinyCharms : 0),
    getChamberSpawnSpecies: () => [],
    consumeEncounterModifier: () => 'normal', rollSpecialLegendarySpawn: () => null,
    getActiveHuntTarget: () => null, DAILY_HUNT_SPAWN_BOOST_CHANCE: 0,
    chooseEncounterRarity: () => 'Common', getEncounterRarityRate: () => 1,
    getPatreonPerks: () => tierPerks || { shinyRatePct: 0, eventShinyPct },
    isPlayerBonusActive: (key) => key === 'shiny' && bonusActive,
    HARD_RARITY_USER_IDS: new Set(), HARD_RARITY_RATE_MULTIPLIER: 1,
    getRaritySettings: () => raritySettings,
    getRandomPokemon: (rarity, water, a, b, excluded, species, ids) => {
      const id = ids ? ids[0] : 4;
      return { id, name: names[id], speciesName: names[id], rarity: rarity || 'Common' };
    },
    SPECIAL_SPAWN_RESERVED_SPECIES: [], EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(),
    EVENT_NON_FISH_SPECIES: [],
    EVENT_FISH_SPAWN_FORM_IDS: [], eventSpawnFormIds: [],
    LEGENDARY_BASE_CHANCE: 1 / 666,
    LEGENDARY_GOLDEN_RAZZ_CHANCE: 1 / 500,
    EVENT_TICKET_SHINY_RATES: {
      standard: { event: 0.01, nonEvent: 0.001 }, patreon: { event: 0.02, nonEvent: 0.002 },
    },
    BASE_SHINY_RATE: 1 / 1500, INCENSE_BOOST: 1.1,
    CATCHBOT_RARITY_WEIGHTS: { Common: 55 },
    CATCHBOT_SHINY_DENOMINATORS: [100000],
    CATCHBOT_LEGENDARY_DENOMINATORS: [6666],
    EGG_ONLY_SHINY_SPECIES_KEYS: new Set(), FISH_ONLY_SHINY_KEYS: new Set(),
    FISH_PATREON_ONLY_SHINY_KEYS: new Set(),
  });
  vm.runInContext(
    extract(indexSource, 'function getChanceFromFlooredOdds(', '\nlet eventSpawnFormIds')
      + '\n' + extract(indexSource, 'function rollSpawn(', '\nconst EXPLORE_GOLDEN_CHANCE')
      + '\n' + extract(indexSource, 'function getEventPokemonKey(', '\nfunction getRarityInfo('),
    ctx
  );
  const rod = { enablesLegendary: true, enablesShiny: true, baseShinyRate: 1 / 1250 };
  const fishEvent = (selectionRoll, options = {}) => {
    rolls = [0, selectionRoll];
    return ctx.rollSpawn('water', 'user', rod, options);
  };
  const eventAt = (chance, pool = 'water', options = {}) => {
    rolls = [chance, 0.5, 0, 1];
    return ctx.rollSpawn(pool, 'user', pool === 'water' ? rod : null, options);
  };
  const eventOdds = (pool) => pool === 'water' ? 750 : 500;
  const eventChance = (pool, role = 0, patreon = 0, bonus = false, incense = false) =>
    ctx.getEventSpawnChance(role, patreon, bonus, incense, ctx.INCENSE_BOOST, pool);
  rolls = [1 / 750 - 1e-10, 0];
  assert.equal(ctx.rollSpawn('water', 'user', rod).id, 1);
  rolls = [1 / 750, 0.5, 1];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isEventSpawn, undefined);
  rolls = [1 / 500 - 1e-10, 0];
  assert.equal(ctx.rollSpawn('land', 'user').isEventSpawn, true);
  rolls = [1 / 500, 0.5, 1];
  assert.equal(ctx.rollSpawn('land', 'user').isEventSpawn, undefined);
  rolls = [eventChance('water', 5) - 1e-10, 0];
  assert.equal(ctx.rollSpawn('water', 'user', rod, { roleChanceBoost: 5 }).id, 1);
  rolls = [eventChance('water', 5), 0.5, 0.1, 0.001];
  assert.equal(ctx.rollSpawn('water', 'user', rod, { roleChanceBoost: 5 }).id, 4);
  assert.equal(fishEvent(0.52).id, 2);
  assert.deepEqual(selectedWeights, [1 / 0.95, 1]);
  bonusActive = true;
  assert.equal(eventAt(1.25 / 750 - 1e-12).isEventSpawn, true);
  assert.equal(eventAt(1.25 / 750 + 1e-12).isEventSpawn, undefined);
  const boundary = 1.25 / (1.25 + 0.95);
  assert.equal(fishEvent(boundary - 1e-8).id, 1);
  assert.equal(fishEvent(boundary + 1e-8).id, 2);
  assert.equal(fishEvent(0.9).id, 2);
  rolls = [0, 0.99];
  assert.equal(ctx.rollSpawn('land', 'user').id, 3);

  bonusActive = false;
  const baseline = 1 / 0.95;
  for (const [tier, eventPct, ordinaryPct, charm] of [
    [null, 0, 0, 0],
    ['common', 5, 25, 0],
    ['uncommon', 5, 25, 0],
    ['rare', 5, 25, 0],
    ['superRare', 5, 25, 0],
    ['legendary', 30, 50, 0],
    ['shiny', 30, 50, 1],
    ['golden', 30, 50, 1],
  ]) {
    tierPerks = tier ? configuredPerks.tiers[tier] : configuredPerks.none;
    patreon = Boolean(tier);
    assert.equal(tierPerks.eventShinyPct, eventPct, `${tier} event perk`);
    assert.equal(tierPerks.shinyRatePct, ordinaryPct, `${tier} ordinary shiny perk`);
    assert.equal(tierPerks.shinyCharms, charm, `${tier} shiny charms`);
    for (const pool of ['land', 'water']) {
      const threshold = eventChance(pool, 0, eventPct);
      assert.equal(eventAt(threshold - 1e-12, pool).isEventSpawn, true, `${tier} ${pool} event below threshold`);
      assert.equal(eventAt(threshold + 1e-12, pool).isEventSpawn, undefined, `${tier} ${pool} event above threshold`);
    }
    fishEvent(0);
    const weight = baseline * (tier ? 2 : 1) * (1 + eventPct / 100) / (1 - charm / 100);
    assert.ok(Math.abs(selectedWeights[0] - weight) < 1e-12, `${tier} event shiny weight`);
    assert.equal(selectedWeights[1], 1, `${tier} regular event weight`);
    const ordinaryChance = ctx.getChanceFromFlooredOdds(
      rod.baseShinyRate * (1 + ordinaryPct / 100) / (1 - charm / 100)
    );
    const fishEventChance = eventChance('water', 0, eventPct);
    rolls = [fishEventChance, 0.5, ordinaryChance - 1e-10];
    assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, true, `${tier} ordinary shiny below threshold`);
    rolls = [fishEventChance, 0.5, ordinaryChance + 1e-10];
    assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, false, `${tier} ordinary shiny above threshold`);
  }
  tierPerks = configuredPerks.tiers.legendary;
  bonusActive = true;
  const globalBoostEventChance = eventChance('water', 0, tierPerks.eventShinyPct, true);
  rolls = [globalBoostEventChance - 1e-12, 0];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isEventSpawn, true);
  rolls = [globalBoostEventChance + 1e-12, 0.5, 1];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isEventSpawn, undefined);
  bonusActive = false;
  tierPerks = null;
  patreon = true;
  fishEvent(0);
  assert.ok(Math.abs(selectedWeights[0] - baseline * 2) < 1e-12);
  patreon = false;
  eventShinyPct = 5;
  fishEvent(0);
  assert.ok(Math.abs(selectedWeights[0] - baseline * 1.05) < 1e-12);
  eventShinyPct = 0;
  clanEventBonus = 20;
  fishEvent(0);
  assert.ok(Math.abs(selectedWeights[0] - baseline / 0.8) < 1e-12);
  clanEventBonus = 0;
  shinyBonus = 10;
  fishEvent(0);
  assert.ok(Math.abs(selectedWeights[0] - baseline / 0.9) < 1e-12);
  shinyBonus = 0;
  fishEvent(0, { channelRateBoost: 5 });
  assert.ok(Math.abs(selectedWeights[0] - baseline * 1.05) < 1e-12);
  incense = true;
  for (const pool of ['land', 'water']) {
    assert.equal(eventAt(1.1 / eventOdds(pool) - 1e-12, pool).isEventSpawn, true);
    assert.equal(eventAt(1.1 / eventOdds(pool) + 1e-12, pool).isEventSpawn, undefined);
  }
  ctx.INCENSE_BOOST = 1.2;
  assert.equal(eventAt(1.15 / 750).isEventSpawn, true);
  ctx.INCENSE_BOOST = 1.1;
  assert.equal(eventAt(1.1 / 750 - 1e-12, 'water', { catchbot: true }).isEventSpawn, undefined);
  fishEvent(0);
  assert.ok(Math.abs(selectedWeights[0] - baseline * 1.1) < 1e-12);
  incense = false;
  pokeradar = true;
  fishEvent(0);
  assert.ok(Math.abs(selectedWeights[0] - baseline * 1.1) < 1e-12);
  pokeradar = false;
  patreon = true;
  eventShinyPct = 30;
  shinyBonus = 10;
  clanEventBonus = 20;
  incense = true;
  pokeradar = true;
  bonusActive = true;
  for (const pool of ['land', 'water']) {
    const boostedChance = eventChance(pool, 5, 30, true, true);
    assert.equal(eventAt(boostedChance - 1e-12, pool, { roleChanceBoost: 5 }).isEventSpawn, true);
    assert.equal(eventAt(boostedChance + 1e-12, pool, { roleChanceBoost: 5 }).isEventSpawn, undefined);
  }
  fishEvent(0, { channelRateBoost: 5 });
  const expectedWeight = 2 * 1.3 / 0.7 / 0.95 * 1.25 * 1.05 * 1.1 * 1.1;
  assert.ok(Math.abs(selectedWeights[0] - expectedWeight) < 1e-12);
  assert.equal(selectedWeights[1], 1);
  patreon = false;
  eventShinyPct = 0;
  shinyBonus = 0;
  clanEventBonus = 0;
  incense = false;
  pokeradar = false;
  bonusActive = false;

  // A non-event encounter above the base event threshold stays non-shiny.
  rolls = [1 / 750 + 1e-10, 0.5, 0.001];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, false);
  ticket = false;
  bonusActive = true;
  incense = true;
  assert.equal(eventAt(0).isEventSpawn, undefined);
  bonusActive = false;
  incense = false;
  rolls = [0.5, 0.001];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, false);
  ticket = true;
  eventOpen = false;
  bonusActive = true;
  incense = true;
  assert.equal(eventAt(0).isEventSpawn, undefined);
  bonusActive = false;
  incense = false;
  rolls = [0.5, 0.001];
  assert.equal(ctx.rollSpawn('water', 'user', rod).isShiny, false);
  eventOpen = true;
  rolls = [0.5, 0.00001];
  assert.equal(ctx.rollSpawn('water', 'user', rod, { catchbot: true }).isShiny, false);
});

test('Future Sight resolves two turns later and does not hit a replacement after a faint', () => {
  const move = { name: 'Future Sight', type: 'psychic', power: 100, category: 'special', accuracy: 100 };
  let ctx = battleContext();
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }, move, () => {});
  battle.endOfTurn(ctx);
  battle.endOfTurn(ctx);
  assert.equal(ctx.enemy.hp, 100);
  battle.endOfTurn(ctx);
  assert.equal(ctx.enemy.hp, 90);

  ctx = battleContext();
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }, move, () => {});
  battle.endOfTurn(ctx);
  ctx.enemy.hp = 0;
  ctx.enemy = mon('Replacement', ['normal']);
  battle.endOfTurn(ctx);
  battle.endOfTurn(ctx);
  assert.equal(ctx.enemy.hp, 100);
});

test('normal moves do not damage Ghost types unless Scrappy applies', () => {
  const move = { name: 'Last Resort', type: 'normal', power: 100, category: 'physical', accuracy: 100 };
  const ctx = battleContext();
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }, move, () => {});
  assert.equal(ctx.enemy.hp, 100);
  ctx.player.ability = 'Scrappy';
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }, move, () => {});
  assert.ok(ctx.enemy.hp < 100);
});

test('Miracle Eye marks the target until it switches, bypassing Dark immunity and positive evasion', () => {
  const ctx = battleContext();
  ctx.enemy.types = ['dark', 'poison'];
  ctx.typeEff = (type, types) => type === 'psychic'
    ? (types.includes('dark') ? 0 : types.includes('poison') ? 2 : 1) : 1;
  ctx.calc = (move, _atk, _def, types) => 10 * ctx.typeEff(move.type, types);
  const psychic = { name: 'Psychic', type: 'psychic', power: 90, category: 'special', accuracy: 100 };
  const eye = { name: 'Miracle Eye', type: 'psychic', power: 0, category: 'status', accuracy: 100 };
  const player = { mon: ctx.player, side: 'player' };
  const enemy = { mon: ctx.enemy, side: 'enemy' };
  const logs = [];
  const originalRandom = Math.random;
  Math.random = () => 0.5;
  try {
    battle.performMove(ctx, player, enemy, psychic, (text) => logs.push(text));
    assert.equal(ctx.enemy.hp, 100);
    battle.fx(ctx.enemy).stages.eva = 6;
    battle.performMove(ctx, player, enemy, eye, (text) => logs.push(text));
    assert.equal(battle.fx(ctx.enemy).miracleEye, true);
    assert.equal(battle.fx(ctx.enemy).stages.eva, 0);
    const doubleTeam = { name: 'Double Team', type: 'normal', power: 0, category: 'status', accuracy: 100 };
    battle.performMove(ctx, enemy, player, doubleTeam, (text) => logs.push(text));
    assert.equal(battle.fx(ctx.enemy).stages.eva, 0);
    battle.fx(ctx.enemy).stages.eva = -2;
    battle.performMove(ctx, enemy, player, doubleTeam, (text) => logs.push(text));
    assert.equal(battle.fx(ctx.enemy).stages.eva, -2);
    battle.performMove(ctx, player, enemy, { name: 'Topsy-Turvy', type: 'dark', power: 0, category: 'status', accuracy: 100 }, (text) => logs.push(text));
    assert.equal(battle.fx(ctx.enemy).stages.eva, -2);
    battle.fx(ctx.player).stages.eva = 3;
    battle.performMove(ctx, player, enemy, { name: 'Heart Swap', type: 'psychic', power: 0, category: 'status', accuracy: 100 }, (text) => logs.push(text));
    assert.equal(battle.fx(ctx.enemy).stages.eva, -2);
    assert.equal(battle.fx(ctx.player).stages.eva, -2);
    battle.performMove(ctx, player, enemy, eye, (text) => logs.push(text));
    assert.match(logs.at(-1), /failed/i);
    battle.performMove(ctx, player, enemy, psychic, (text) => logs.push(text));
    assert.equal(ctx.enemy.hp, 80);
    battle.onSwitchIn(ctx, ctx.enemy, 'enemy', () => {});
    assert.equal(battle.fx(ctx.enemy).miracleEye, false);
    battle.performMove(ctx, enemy, player, doubleTeam, (text) => logs.push(text));
    assert.equal(battle.fx(ctx.enemy).stages.eva, -1);
    battle.performMove(ctx, player, enemy, psychic, (text) => logs.push(text));
    assert.equal(ctx.enemy.hp, 80);
  } finally {
    Math.random = originalRandom;
  }
});

test('Miracle Eye also resets negative evasion stages', () => {
  const ctx = battleContext();
  battle.fx(ctx.enemy).stages.eva = -3;
  battle.performMove(ctx, { mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' },
    { name: 'Miracle Eye', type: 'psychic', power: 0, category: 'status', accuracy: 100 }, () => {});
  assert.equal(battle.fx(ctx.enemy).stages.eva, 0);
});

test('World Boss team revival retains the boss Miracle Eye state', () => {
  const team = new Map([['old', { hp: 0 }]]);
  const boss = { fx: { miracleEye: true } };
  team.sharedBoss = { fx: boss.fx };
  const states = new Map([['trainer', team]]);
  const ctx = vm.createContext({
    playerTeam: [], faintedTeam: new Set(['old']), playerId: 'trainer', players: new Map(),
    teamStatesByPlayer: states, isWorldBossTeamFainted: () => true,
  });
  vm.runInContext(extract(indexSource, '        const revivedTeam = isWorldBossTeamFainted(', '\n        if (faintedTeam.has(pokemon.id))'), ctx);
  assert.equal(states.get('trainer'), team);
  assert.equal(team.size, 0);
  assert.equal(team.sharedBoss.fx.miracleEye, true);
});

test('rejoining a World Boss after the team faints preserves boss stages and ability', async () => {
  const teamStates = new Map([['old', { hp: 0 }]]);
  const bossFx = battle.fx({ name: 'Boss' });
  bossFx.stages.spdef = -4;
  teamStates.sharedBoss = { fx: bossFx, ability: 'Compound Eyes', abilityEntered: true };
  const byPlayer = new Map([['user', teamStates]]);
  const players = new Map([['user', {}]]);
  const fainted = new Set(['old']);
  const ctx = vm.createContext({
    boss: { id: 42 }, userId: 'user',
    activeWorldBossFainted: new Map([[42, new Map([['user', fainted]])]]),
    activeWorldBossTeamStates: new Map([[42, byPlayer]]),
    activeWorldBossPlayers: new Map([[42, players]]),
    isWorldBossTeamFainted: () => true, team: [{ id: 'old' }], recordWorldBossFight: () => {},
  });
  vm.runInContext(`async function revive() {
    ${extract(indexSource, '        const faintedTeam = activeWorldBossFainted.get(boss.id)?.get(userId) || new Set();',
      '\n        await startWorldBossBattle(message, boss, userId, team);')}
    return revived;
  }`, ctx);
  vm.runInContext(extract(indexSource, 'function formatWorldBossStageSummary(', '\nfunction createWorldBossPanelEmbed('), ctx);
  assert.equal(await ctx.revive(), true);
  assert.equal(byPlayer.get('user'), teamStates);
  assert.equal(teamStates.size, 0);
  assert.equal(teamStates.sharedBoss.fx.stages.spdef, -4);
  assert.equal(teamStates.sharedBoss.ability, 'Compound Eyes');
  assert.equal(teamStates.sharedBoss.abilityEntered, true);
  assert.equal(ctx.formatWorldBossStageSummary(battle.summarize({ fx: bossFx }), { spdef: -2 }), 'Sp. Def -6');
  assert.equal(players.size, 0);
  assert.equal(fainted.size, 0);
});

test('World Bosses load their Dex form ability and enter it once across team switches', async () => {
  const lookups = [];
  const pool = [{ id: 10198, formId: 10198, name: 'Butterfree Gmax', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }];
  const ctx = vm.createContext({
    battleFx: battle, WORLD_BOSS_POOL: pool, WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_DEFENSE_MULTIPLIER: 3,
    db: { prepare: () => ({ get: () => ({ types: '["bug","flying"]' }) }) },
    createBattleField: battle.createField, combatStats: () => ({}),
    fetchPokemonAbilities: async (id) => {
      lookups.push(id);
      return [{ name: 'Compound Eyes', hidden: false }, { name: 'Tinted Lens', hidden: true }];
    },
    console, makeBattleCtx: (field, log, player, enemy) => ({ ...battleContext(), worldBoss: true, field, player, enemy, log }),
  });
  vm.runInContext(extract(indexSource, 'async function attachBattleAbilities(', '\nasync function fetchAllPokemonAbilities('), ctx);
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst worldBossDefenceDrops'), ctx);
  const teamStates = new Map();
  const state = (id) => ({
    pokemon: { ...mon('Raider', ['normal']), id, ability: 'Pressure' }, hp: 100, types: ['normal'], moves: [], teamStates,
  });
  const first = state(1);
  const bs = ctx.getWorldBossBattle(first, { name: 'Butterfree Gmax' });
  assert.equal(bs.boss.pokemon_id, 10198);
  await ctx.attachBattleAbilities(bs.boss);
  assert.deepEqual(lookups, [10198]);
  assert.equal(bs.boss.ability, 'Compound Eyes');
  const logs = [];
  ctx.enterWorldBossAbility(bs, first, logs);
  assert.equal(teamStates.sharedBoss.abilityEntered, true);
  const next = state(2);
  const nextBattle = ctx.getWorldBossBattle(next, { name: 'Butterfree Gmax' });
  await ctx.attachBattleAbilities(nextBattle.boss);
  assert.equal(nextBattle.boss.ability, 'Compound Eyes');
  assert.deepEqual(lookups, [10198]);
  nextBattle.boss.ability = 'Intimidate';
  ctx.enterWorldBossAbility(nextBattle, next, logs);
  assert.equal(battle.fx(nextBattle.mon).stages.atk, 0);
  teamStates.sharedBoss.abilityEntered = false;
  ctx.enterWorldBossAbility(nextBattle, next, logs);
  assert.equal(battle.fx(nextBattle.mon).stages.atk, -1);
  assert.equal(nextBattle.boss.ability, 'Intimidate');
  await ctx.attachBattleAbilities(nextBattle.boss);
  assert.deepEqual(lookups, [10198]);
});

test('Simple Beam affects world boss stat changes across switches and damaging moves', () => {
  const math = Object.create(Math);
  math.random = () => 0.5;
  const acid = { name: 'Acid Spray', type: 'poison', power: 40, category: 'special' };
  const pool = [{ id: 1, name: 'Boss', baseHp: 50, baseAtk: 50, baseDef: 50, baseSpd: 50 }];
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: pool, WORLD_BOSS_DUMMY_HP: 1600,
    WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 0.25, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, EMOJIS: {},
    db: { prepare: () => ({ get: () => ({ types: '["normal"]' }) }) },
    createBattleField: battle.createField, combatStats: () => ({}),
    getWorldBossTeamMoves: (team) => team.map((pokemon) => ({
      pokemon, teamIndex: 0, types: ['poison'], moves: [acid],
    })),
    getHeldItemMoveType: (_name, type) => type, isPlateItem: () => false,
    getHeldItemDamageMultiplier: () => 1, typeEffectiveness: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(),
    applyWorldBossDamage: (_userId, _bossId, damage) => ({ damage, defeated: false, boss: { name: 'Boss' } }),
  });
  vm.runInContext(extract(indexSource, 'function getWorldBossBattle(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const teamStates = new Map();
  const pokemon = { ...mon('Raider', ['poison']), id: 1, team_slot: 1 };
  const state = { pokemon, hp: 100, types: ['poison'], moves: [acid], teamStates };
  const boss = { id: 42, name: 'Boss' };
  const bs = ctx.getWorldBossBattle(state, boss);
  const moveCtx = { ...battleContext(), worldBoss: true, player: bs.mon, enemy: bs.boss, field: bs.field };
  const logs = [];
  battle.performMove(moveCtx, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Simple Beam', accuracy: 100, power: 0 }, (text) => logs.push(text));
  assert.equal(bs.boss.ability, 'Simple');
  const second = ctx.getWorldBossBattle({ ...state, pokemon: { ...pokemon, id: 2 } }, boss);
  assert.equal(second.boss.ability, 'Simple');
  const firstHit = ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, second.boss, moveCtx);
  const secondHit = ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, second.boss, moveCtx);
  assert.match(firstHit.battleLog[0], /harshly fell/);
  assert.equal(secondHit.damage, firstHit.damage * 3);
  assert.equal(vm.runInContext('worldBossDefenceDrops.get("42:user").spdef', ctx), -6);
  const untrained = ctx.runWorldBossMove('untrained', [pokemon], boss, 0, 0);
  const trained = ctx.runWorldBossMove('trained', [{ ...pokemon, ev_spa: 40 }], boss, 0, 0);
  assert.ok(trained.damage > untrained.damage);

  const maxFlare = { name: 'Max Flare (Physical)', type: 'fire', power: 100, category: 'physical' };
  ctx.getWorldBossTeamMoves = (team) => team.map((entry) => ({
    pokemon: entry, teamIndex: 0, types: ['fire'], moves: [maxFlare],
  }));
  moveCtx.field.weather = null;
  const maxFlareHit = ctx.runWorldBossMove('max-flare', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx);
  assert.ok(maxFlareHit.damage > 0);
  assert.equal(moveCtx.field.weather, 'sun');
  assert.equal(moveCtx.field.weatherTurns, 5);

  const oblivionWing = { name: 'Oblivion Wing', type: 'flying', power: 80, category: 'special' };
  ctx.getWorldBossTeamMoves = (team) => team.map((entry) => ({
    pokemon: entry, teamIndex: 0, types: ['poison'], moves: [oblivionWing],
  }));
  bs.mon.hp = 1;
  bs.mon.max_hp = 10000;
  const drainingHit = ctx.runWorldBossMove('draining', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx);
  assert.equal(bs.mon.hp, 1 + Math.max(1, Math.floor(drainingHit.damage * 0.75)));

  const surf = { name: 'Surf', type: 'water', power: 90, category: 'special' };
  const thunderbolt = { name: 'Thunderbolt', type: 'electric', power: 90, category: 'special' };
  ctx.getWorldBossTeamMoves = (team) => team.map((entry) => ({
    pokemon: entry, teamIndex: 0, types: ['poison'], moves: [surf],
  }));
  moveCtx.field.weather = null;
  const clearWeather = ctx.runWorldBossMove('clear-weather', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx);
  moveCtx.field.weather = 'rain';
  const rainy = ctx.runWorldBossMove('rainy-weather', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx);
  assert.equal(clearWeather.damage, 87);
  assert.equal(rainy.damage, 131);

  ctx.getWorldBossTeamMoves = (team) => team.map((entry) => ({
    pokemon: entry, teamIndex: 0, types: ['poison'], moves: [thunderbolt],
  }));
  moveCtx.field.weather = null;
  moveCtx.field.terrain = 'electric';
  const terrainBoosted = ctx.runWorldBossMove('electric-terrain', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx);
  assert.equal(terrainBoosted.damage, 114);

  const normal = battleContext();
  battle.performMove(normal, { mon: normal.player, side: 'player' }, { mon: normal.enemy, side: 'enemy' },
    { name: 'Simple Beam', accuracy: 100, power: 0 }, () => {});
  assert.equal(normal.enemy.ability, undefined);

  const psychic = { name: 'Psychic', type: 'psychic', power: 90, category: 'special' };
  ctx.db = { prepare: () => ({ get: () => ({ types: '["dark","poison"]' }) }) };
  bs.boss.types = ['dark', 'poison'];
  ctx.typeEffectiveness = (type, types) => type === 'psychic' && types.includes('dark') ? 0 : 1;
  ctx.getWorldBossTeamMoves = (team) => team.map((entry) => ({
    pokemon: entry, teamIndex: 0, types: ['psychic'], moves: [psychic],
  }));
  assert.equal(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx).error, 'no_effect');
  battle.performMove(moveCtx, { mon: bs.mon, side: 'player' }, { mon: bs.boss, side: 'enemy' },
    { name: 'Miracle Eye', accuracy: 100, power: 0 }, () => {});
  assert.equal(second.boss.fx.miracleEye, true);
  assert.match(battle.summarize(second.boss), /IDENTIFIED/);
  assert.ok(ctx.runWorldBossMove('user', [pokemon], boss, 0, 0, 1, bs.mon, bs.boss, moveCtx).damage > 0);
});

test('NPC coin rewards use the requested ranges on clears and rematches without Amulet Coins', () => {
  const math = Object.create(Math);
  let rolls = [];
  math.random = () => {
    assert.ok(rolls.length, 'Unexpected NPC reward roll');
    return rolls.shift();
  };
  const awards = [];
  const ctx = vm.createContext({
    Math: math, ...battleRewards,
    awardCoinsWithBoost: (userId, amount, options) => {
      awards.push([amount, options?.applyAmuletBoost]);
      return { finalAmount: amount * (options?.applyAmuletBoost === false ? 1 : 2) };
    },
    clearLeagueChallenge: (userId, index, amount) => amount,
  });
  const rewardCode = extract(indexSource, '        const battleCoinRange =', '\n        if (reward === false)');
  vm.runInContext(
      `function calculateNpcRewards(challenge, isRematch, luckIncenseMultiplier) {
        const userId = 'user', challengeIndex = 0;
        ${rewardCode}
        return { reward, rematchCoins, voloCoins, challengerCoins, npcCoins };
      }`,
    ctx
  );
  const gym = { name: 'Kanto Gym — Brock' };
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards(gym, false, 1).reward, 1000);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards(gym, false, 2).reward, 5000);
  rolls = [0.9, 0.9];
  const rematch = ctx.calculateNpcRewards(gym, true, 1);
  assert.equal(rematch.rematchCoins, 2350);
  assert.equal(rematch.reward, 2350);
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards({ name: 'Johto Elite Four — Will' }, false, 1).reward, 2500);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards({ name: 'Galar Champion Cup — Hop' }, false, 1).reward, 4000);
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards({ name: 'Paldea Champion — Geeta' }, false, 1).reward, 4000);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards({ name: 'Paldea Champion — Geeta' }, false, 1).reward, 5000);
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards({ factionNpc: true, special: true }, true, 1).reward, 5000);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards({ factionNpc: true, special: true }, true, 2).reward, 12000);
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards({ invited: true, special: true, challengerTier: 'basic' }, true, 1).challengerCoins, 7000);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards({ invited: true, special: true, challengerTier: 'master' }, true, 2).challengerCoins, 20000);
  rolls = [0, 0.9];
  assert.equal(ctx.calculateNpcRewards({ volo: true, special: true }, true, 1).voloCoins, 7000);
  rolls = [0.99999, 0.9];
  assert.equal(ctx.calculateNpcRewards({ volo: true, special: true }, true, 2).voloCoins, 20000);
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards({ npcId: 171, special: true }, true, 1).npcCoins, 7000);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards({ npcId: 171, special: true }, true, 2).npcCoins, 20000);
  rolls = [0];
  assert.equal(ctx.calculateNpcRewards({ evStat: 'atk', special: true }, true, 1).reward, 7000);
  rolls = [0.99999];
  assert.equal(ctx.calculateNpcRewards({ expBattle: true, special: true }, true, 1).reward, 10000);
  assert.equal(ctx.calculateNpcRewards({ special: true, chamberIcon: true }, true, 1).reward, 0);
  assert.ok(awards.length);
  assert.ok(awards.every(([, applyAmuletBoost]) => applyAmuletBoost === false));
  assert.match(indexSource, /Rematch won![\s\S]*?\$\{reward\.toLocaleString\(\)\}/);
});

test('EV and EXP battles do not award faction points', () => {
  let factionPointCalls = 0;
  const ctx = vm.createContext({
    challenge: { evStat: 'atk' },
    userId: 'user',
    minFactionPoints: 1000,
    maxFactionPoints: 5000,
    addFactionPoints: () => { factionPointCalls += 1; return 2500; },
  });
  const award = extract(
    indexSource,
    'const factionPointsAwarded = challenge.evStat',
    '\n          let evResults = [];'
  );
  vm.runInContext(`function getAward() { ${award}; return factionPointsAwarded; }`, ctx);
  assert.equal(ctx.getAward(), 0);
  assert.equal(factionPointCalls, 0);
  ctx.challenge = { expBattle: true };
  assert.equal(ctx.getAward(), 0);
  assert.equal(factionPointCalls, 0);
  ctx.challenge = {};
  assert.equal(ctx.getAward(), 2500);
  assert.equal(factionPointCalls, 1);
});

test('battle victory summary separates rewards and includes faction and item emojis', () => {
  const ctx = vm.createContext({
    challenge: { name: 'Ace Trainer', invited: false, volo: false, factionNpc: false, expBattle: false, evStat: false },
    challengerCoins: 0, voloCoins: 0, reward: 3000,
    rematchItem: ['rare_candies', 2, 'Rare Candy'], voloItem: null,
    npcCandy: { amount: 1, name: 'Exp. Candy S' },
    factionPointsAwarded: 1250,
    getUserFaction: () => ({ team: { emoji: '<:faction:123>' } }),
    npcExperienceResult: { awarded: true }, npcExperience: 600,
    EMOJIS: { pokecoin: '<:coin:123>' }, getItemEmoji: (name) => `<:${name.replace(/[^a-z]/gi, '').toLowerCase()}:123>`,
    PREFIX: '.', log: [], userId: 'trainer', evText: '',
  });
  const summaryCode = extract(
    indexSource,
    'const awardedCoins = reward;',
    '\n          resultSummary += collectScatteredBattleCoins'
  );
  vm.runInContext(`function buildSummary() { let resultSummary = ''; ${summaryCode}\nreturn resultSummary; }`, ctx);

  const summary = ctx.buildSummary();
  assert.match(summary, /^🏆 \*\*Victory!\*\*\n\n\*\*Rewards:\*\*/);
  assert.match(summary, /<:coin:123> \*\*3,000 PokéCoins\*\*/);
  assert.match(summary, /<:rarecandy:123> \*\*2x Rare Candy\*\*/);
  assert.match(summary, /<:expcandys:123> \*\*1x Exp\. Candy S\*\*/);
  assert.match(summary, /<:faction:123> \*\*1,250 faction points\*\*/);
  assert.match(summary, /✨ \*\*EXP earned:\*\* 600/);
});

test('battle cooldown is bypassed only for configured users', async () => {
  const notifications = [];
  let teamReady = true;
  const exemptIds = new Set(['1514082847609061541', '1573782664773767301']);
  const ctx = vm.createContext({
    battleCooldowns: new Set(), BATTLE_COOLDOWN_MS: 45000,
    activeUserBattles: new Set(),
    activeBattleMessage: () => 'finish your current battle',
    COOLDOWN_EXEMPT_USER_IDS: exemptIds,
    getCooldownReadyTimestamp: () => 'later',
    getUserTeam: () => teamReady ? [{}] : [],
    runLeagueChallenge: async () => 'started',
    scheduleCooldownNotification: (_cooldowns, id) => notifications.push(id),
    console,
  });
  vm.runInContext(extract(indexSource, 'function isCooldownExemptUser(', '\nconst catchCooldowns'), ctx);
  vm.runInContext(extract(indexSource, 'function startLeagueChallengeWithCooldown(', '\nconst ROD_CONFIGS'), ctx);
  const message = { author: { username: 'Trainer' }, channel: {}, reply: (text) => text };
  ctx.activeUserBattles.add('in-battle');
  assert.equal(await ctx.startLeagueChallengeWithCooldown(message, 'in-battle', 0, []), 'finish your current battle');
  ctx.activeUserBattles.delete('in-battle');
  for (const id of exemptIds) {
    assert.equal(await ctx.startLeagueChallengeWithCooldown(message, id, 0, []), 'started');
    assert.equal(await ctx.startLeagueChallengeWithCooldown(message, id, 0, []), 'started');
  }
  const removedId = '537500331953881088';
  assert.equal(await ctx.startLeagueChallengeWithCooldown(message, removedId, 0, []), 'started');
  assert.match(await ctx.startLeagueChallengeWithCooldown(message, removedId, 0, []), /battle again later/);
  assert.deepEqual(notifications, [removedId]);
  assert.equal(await ctx.startLeagueChallengeWithCooldown(message, 'ordinary', 0, []), 'started');
  assert.match(await ctx.startLeagueChallengeWithCooldown(message, 'ordinary', 0, []), /battle again later/);
  assert.deepEqual(notifications, [removedId, 'ordinary']);
  teamReady = false;
  assert.equal(await ctx.startLeagueChallengeWithCooldown(message, 'no-team', 0, []), 'started');
  assert.equal(ctx.battleCooldowns.has('no-team'), false);
});

test('active battle reservations block both spar participants until released', () => {
  const ctx = vm.createContext({ activeUserBattles: new Set() });
  vm.runInContext(extract(indexSource, 'function reserveUserBattle(', '\nfunction activeBattleMessage'), ctx);

  const release = ctx.reserveUserBattle(['challenger', 'opponent']);
  assert.equal(typeof release, 'function');
  assert.equal(ctx.reserveUserBattle(['other', 'opponent']), null);
  release();
  release();
  const nextRelease = ctx.reserveUserBattle(['opponent']);
  assert.equal(typeof nextRelease, 'function');
  nextRelease();
});

test('EV and EXP battle cooldowns are independent and last 15 seconds', () => {
  let now = 1000;
  const timers = [];
  const ctx = vm.createContext({
    evBattleCooldownEndsAt: new Map(),
    expBattleCooldownEndsAt: new Map(),
    EV_BATTLE_COOLDOWN_MS: 15000,
    EXP_BATTLE_COOLDOWN_MS: 15000,
    Date: { now: () => now },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
  });
  vm.runInContext(
    extract(indexSource, 'function replyTrainingBattleCooldown(', '\nfunction isInteractionAlreadyAcknowledgedOrExpired('),
    ctx
  );
  const message = { reply: (content) => content };
  assert.equal(ctx.replyEvBattleCooldown(message, 'user'), null);
  ctx.startEvBattleCooldown('user');
  assert.equal(timers[0].delay, 15000);
  assert.match(ctx.replyEvBattleCooldown(message, 'user'), /<t:16:R>/);
  assert.equal(ctx.replyExpBattleCooldown(message, 'user'), null);
  now = 2000;
  ctx.startExpBattleCooldown('user');
  assert.equal(timers[1].delay, 15000);
  assert.match(ctx.replyExpBattleCooldown(message, 'user'), /EXP battle <t:17:R>/);
  assert.equal(ctx.replyExpBattleCooldown(message, 'other'), null);
  now = 16000;
  assert.equal(ctx.replyEvBattleCooldown(message, 'user'), null);
  assert.equal(ctx.evBattleCooldownEndsAt.has('user'), false);
  timers[0].callback();
  assert.equal(ctx.evBattleCooldownEndsAt.has('user'), false);
  assert.match(ctx.replyExpBattleCooldown(message, 'user'), /EXP battle/);
  now = 17000;
  assert.equal(ctx.replyExpBattleCooldown(message, 'user'), null);
  assert.equal(ctx.expBattleCooldownEndsAt.has('user'), false);
});

test('EXP training starts its cooldown on battle end and blocks another start', async () => {
  const ctx = vm.createContext({
    EV_TRAINING_NPCS: [], EXP_TRAINING_NPCS: [], activeUserBattles: new Set(),
    replyExpBattleCooldown: () => 'EXP cooldown', replyEvBattleCooldown: () => null,
    activeBattleMessage: () => 'active battle',
  });
  const start = extract(indexSource, 'async function runLeagueChallenge(', '\n  const challenge = challenges[challengeIndex];');
  vm.runInContext(`${start}\n  return 'eligible';\n}`, ctx);
  assert.equal(await ctx.runLeagueChallenge({}, 'u', 0, ctx.EXP_TRAINING_NPCS), 'EXP cooldown');
  assert.equal(await ctx.runLeagueChallenge({}, 'u', 0, ctx.EV_TRAINING_NPCS), 'eligible');
  const events = [];
  Object.assign(ctx, {
    collector: { once: (_event, callback) => callback() },
    releaseBattle: () => events.push('released'),
    startExpBattleCooldown: () => events.push('exp'),
    startEvBattleCooldown: () => events.push('ev'),
    challenges: ctx.EXP_TRAINING_NPCS,
    userId: 'u',
  });
  vm.runInContext(extract(indexSource, "  collector.once('end', () => {", '\n  if (trainerStatsIndex >= 0)'), ctx);
  assert.deepEqual(events, ['released', 'exp']);
});

test('configured users bypass faction-change cooldown but not other faction requirements', () => {
  const exemptIds = new Set(['1514082847609061541', '1573782664773767301']);
  const faction = { user_id: '1573782664773767301', faction_key: 'rocket', last_changed_at: 1000 };
  const updates = [];
  const ctx = vm.createContext({
    COOLDOWN_EXEMPT_USER_IDS: exemptIds,
    FACTION_TEAMS: { rocket: {}, aqua: {} },
    FACTION_CHANGE_COOLDOWN_MS: 30 * 24 * 60 * 60 * 1000,
    TEAM_MEDALLION_ITEM: 'Team Medallion',
    assertUserId: () => {},
    takeUserItem: () => true,
    db: {
      transaction: (callback) => ({ immediate: callback }),
      prepare: (sql) => sql.startsWith('SELECT')
        ? { get: () => faction }
        : { run: (...args) => updates.push(args) },
    },
  });
  vm.runInContext(
    extract(dbSource, 'function changeUserFaction(', '\nfunction getFactionGoldenPurchase('),
    ctx
  );

  assert.equal(ctx.changeUserFaction('1573782664773767301', 'aqua', 1001).faction, ctx.FACTION_TEAMS.aqua);
  assert.equal(updates.length, 1);
  faction.faction_key = 'rocket';
  const cooldown = ctx.changeUserFaction('ordinary', 'aqua', 1001);
  assert.equal(cooldown.error, 'cooldown');
  assert.equal(cooldown.cooldownUntil, 30 * 24 * 60 * 60 * 1000 + 1000);
  assert.equal(updates.length, 1);
});

test('faction daily earnings accumulate across spending and reset at the daily boundary', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE user_factions (user_id TEXT PRIMARY KEY, faction_key TEXT, rank TEXT,
        points INTEGER, last_changed_at INTEGER, daily_points INTEGER DEFAULT 0, daily_points_day INTEGER DEFAULT -1);
      INSERT INTO user_factions VALUES ('trainer', 'rocket', 'Recruit', 0, 0, 0, -1);
    `);
    let now = Date.parse('2026-12-17T04:59:59Z');
    const ctx = vm.createContext({
      db, Date: { now: () => now },
      getDailyResetDay: (timestamp) => Math.floor((timestamp - 5 * 3600000) / 86400000),
      getUserFaction: (id) => db.prepare('SELECT * FROM user_factions WHERE user_id = ?').get(id),
      getPokemonFactionTeam: () => null, getUserItemAmount: () => 0,
      FACTION_RANKS: { Recruit: { mult: 1 }, Grunt: { mult: 1.5 } },
      FACTION_POKEMON_POINT_BONUS: 2, FACTION_TEAM_BOOST_PER_ITEM: 0.1,
      FACTION_TEAMS: { rocket: {}, aqua: {} }, COOLDOWN_EXEMPT_USER_IDS: new Set(),
      FACTION_CHANGE_COOLDOWN_MS: 1, TEAM_MEDALLION_ITEM: 'Team Medallion',
      assertUserId: () => {}, takeUserItem: () => true,
    });
    vm.runInContext(
      extract(dbSource, 'function addFactionPoints(', '\n// Consumes points')
      + '\n' + extract(dbSource, 'function changeUserFaction(', '\nfunction getFactionGoldenPurchase('),
      ctx
    );
    const dailyCode = extract(indexSource, '        const dailyPoints = faction.daily_points_day', '\n        const dailyBall =');
    vm.runInContext(`function currentDailyPoints(faction) { ${dailyCode} return dailyPoints; }`, ctx);
    assert.equal(ctx.addFactionPoints('trainer', 200), 200);
    db.prepare("UPDATE user_factions SET points = 50, rank = 'Grunt' WHERE user_id = 'trainer'").run();
    assert.equal(ctx.addFactionPoints('trainer', 100), 150);
    assert.deepEqual(db.prepare('SELECT points, daily_points FROM user_factions').get(), { points: 200, daily_points: 350 });
    assert.equal(ctx.currentDailyPoints(ctx.getUserFaction('trainer')), 350);
    now += 1000;
    assert.equal(ctx.currentDailyPoints(ctx.getUserFaction('trainer')), 0);
    assert.equal(ctx.addFactionPoints('trainer', 100), 150);
    assert.deepEqual(db.prepare('SELECT points, daily_points FROM user_factions').get(), { points: 350, daily_points: 150 });
    assert.equal(ctx.currentDailyPoints(ctx.getUserFaction('trainer')), 150);
    assert.equal(ctx.changeUserFaction('trainer', 'aqua', now).faction, ctx.FACTION_TEAMS.aqua);
    assert.deepEqual(db.prepare('SELECT points, daily_points, daily_points_day FROM user_factions').get(),
      { points: 0, daily_points: 0, daily_points_day: -1 });
    assert.match(indexSource, /Points: \$\{team\.emoji\} \$\{faction\.points\.toLocaleString\(\)\} \(\+\$\{dailyPoints\.toLocaleString\(\)\} today\)/);
  } finally {
    db.close();
  }
});

test('faction role claims match the stored faction and remove outdated faction roles', async () => {
  const replies = [];
  const ctx = vm.createContext({
    PREFIX: '.',
    console: { error: () => {} },
    getUserFaction: () => ({ faction_key: 'aqua', team: { name: 'Team Aqua', emoji: '🌊' } }),
  });
  vm.runInContext(
    extract(indexSource, 'const FACTION_ROLE_IDS = Object.freeze({', '\nasync function handleMessageCreate('),
    ctx
  );
  const factionRoleIds = JSON.parse(vm.runInContext('JSON.stringify(FACTION_ROLE_IDS)', ctx));
  assert.deepEqual(factionRoleIds, {
    rocket: '1580212348675825774',
    magma: '1580212467299131522',
    aqua: '1580212442427039807',
    flare: '1580212492339257454',
    skull: '1580212840126484520',
    yell: '1580212865988563085',
    plasma: '1580212519644168234',
    galactic: '1580212493287166092',
    star: '1580212900419608596',
  });

  const roles = new Set([factionRoleIds.rocket, 'unrelated-role']);
  const added = [];
  const removed = [];
  const message = {
    guild: { roles: { cache: { get: (id) => ({ id }) } } },
    member: {
      roles: {
        cache: { has: (id) => roles.has(id) },
        add: async (id) => { added.push(id); roles.add(id); },
        remove: async (ids) => {
          removed.push(...ids);
          for (const id of ids) roles.delete(id);
        },
      },
    },
    reply: async (reply) => { replies.push(reply); return reply; },
  };
  await ctx.claimFactionRole(message, 'trainer');
  assert.deepEqual(added, [factionRoleIds.aqua]);
  assert.deepEqual(removed, [factionRoleIds.rocket]);
  assert.ok(roles.has('unrelated-role'));
  assert.match(replies[0], /Team Aqua/);

  ctx.getUserFaction = () => null;
  const noFactionReply = await ctx.claimFactionRole(message, 'trainer');
  assert.match(noFactionReply, /Join a faction/);

  const dispatched = [];
  ctx.claimFactionRole = async (target, userId) => {
    dispatched.push([target, userId]);
    return 'claimed';
  };
  ctx.command = 'role';
  ctx.args = ['claim', 'faction'];
  ctx.message = message;
  ctx.userId = 'trainer';
  vm.runInContext(
    `async function runRoleRoute() { ${
      extract(indexSource, "    if (command === 'role') {", "\n    if (command === 'faction' || command === 'fac')")
    } }`,
    ctx
  );
  assert.equal(await ctx.runRoleRoute(), 'claimed');
  assert.deepEqual(dispatched, [[message, 'trainer']]);
});

test('configured users bypass the swap command cooldown without changing other users', () => {
  let now = 5000;
  const replies = [];
  const timeouts = [];
  const exemptIds = new Set(['1514082847609061541', '1573782664773767301']);
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    SWAP_COOLDOWN_MS: 3000,
    swapCooldowns: new Map([...exemptIds].map((id) => [id, 10000])),
    COOLDOWN_EXEMPT_USER_IDS: exemptIds,
    message: { reply: (text) => { replies.push(text); return text; } },
    setTimeout: (_callback, delay) => {
      const timer = { delay, unref() {} };
      timeouts.push(timer);
      return timer;
    },
  });
  vm.runInContext(extract(indexSource, 'function isCooldownExemptUser(', '\nconst catchCooldowns'), ctx);
  const cooldownBlock = extract(
    indexSource,
    '        const swapNow = Date.now();',
    '\n        const now = Date.now();'
  );
  vm.runInContext(`function runCooldown(userId) { ${cooldownBlock} return 'allowed'; }`, ctx);

  for (const id of exemptIds) assert.equal(ctx.runCooldown(id), 'allowed');
  assert.equal(ctx.swapCooldowns.size, exemptIds.size);
  assert.deepEqual(replies, []);
  assert.equal(timeouts.length, 0);
  ctx.swapCooldowns.set('ordinary', 10000);
  assert.match(ctx.runCooldown('ordinary'), /swap again/);
  assert.deepEqual(replies, ['⏳ You can swap again <t:10:R>.']);
});

test('Patreon reward wait starts on activation, survives tier changes and restarts on reactivation', () => {
  let now = 1000000000;
  const user = { patreon_tier: null, has_patreon: 0, patreon_rewards_available_at: 0 };
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    PATREON_TIER_OVERRIDES: {},
    PATREON_TIER_ROLES: [
      { key: 'rare', roleId: 'rare' }, { key: 'common', roleId: 'common' },
    ],
    getUser: () => user,
    updateUser: (id, updates) => Object.assign(user, updates),
    patreonTierSyncedAt: new Map(),
    getPatreonPerks: () => ({}), buildPatreonWelcomeEmbed: () => ({}),
    client: { users: { fetch: async () => ({ send: async () => {} }) } },
  });
  vm.runInContext(extract(indexSource, 'function syncPatreonTier(', '\nasync function getPatreonTier('), ctx);
  ctx.syncPatreonTier('user', new Set(['common']));
  assert.equal(user.patreon_rewards_available_at, now + 86400000);
  now += 1000;
  ctx.syncPatreonTier('user', new Set(['rare']));
  assert.equal(user.patreon_rewards_available_at, 1000000000 + 86400000);
  ctx.syncPatreonTier('user', new Set());
  assert.equal(user.patreon_rewards_available_at, 0);
  now += 1000;
  ctx.syncPatreonTier('user', new Set(['common']));
  assert.equal(user.patreon_rewards_available_at, now + 86400000);
  user.patreon_rewards_available_at = 0;
  ctx.syncPatreonTier('user', new Set(['rare']));
  assert.equal(user.patreon_rewards_available_at, 0);
});

test('unavailable support server does not clear an existing Patreon tier', async () => {
  const user = { patreon_tier: 'common', has_patreon: 1, patreon_rewards_available_at: 123 };
  const ctx = vm.createContext({
    client: { guilds: { cache: new Map() } }, ENCOUNTER_BOOST_GUILD_ID: 'support',
    PATREON_TIER_OVERRIDES: {},
    PATREON_TIER_ROLES: [{ key: 'common', name: 'Common', roleId: 'common' }],
    EMOJIS: { common: '⭐' }, console: { warn: () => {} },
    getUser: () => user,
    syncPatreonTier: () => { throw new Error('Should not clear an unverified tier'); },
  });
  vm.runInContext(extract(indexSource, 'async function getPatreonTier(', "\nclient.on('guildMemberUpdate'"), ctx);
  const tier = await ctx.getPatreonTier('user');
  assert.equal(tier.key, 'common');
  assert.equal(user.patreon_rewards_available_at, 123);
});

test('Patreon daily rewards wait 24 hours while the normal daily remains available', () => {
  const perks = { dailyCoinMult: 2, dailyCoins: 5000, dailyTokens: 1 };
  const ctx = vm.createContext({
    getPatreonPerks: () => perks,
    awardCoinsWithBoost: (id, coins) => ({ finalAmount: coins }),
    incrementUser: (id, values) => ctx.increments.push(values),
    increments: [],
  });
  const dailyCode = extract(indexSource, '        const dailyPerks = getPatreonPerks(userId);', '\n        for (const [boxName, quantity]');
  vm.runInContext(`function dailyReward(now, currentUser) {
    const userId = 'user';
    const rewards = { coins: 1000 };
    ${dailyCode}
    return rewards;
  }`, ctx);
  let rewards = ctx.dailyReward(99, { patreon_tier: 'common', patreon_rewards_available_at: 100 });
  assert.equal(rewards.coins, 1000);
  assert.equal(rewards.patreonRewardsAvailableAt, 100);
  assert.equal(rewards.patreonCoins, 0);
  assert.equal(rewards.patreonTokens, 0);
  assert.equal(ctx.increments.length, 0);
  rewards = ctx.dailyReward(100, { patreon_tier: 'common', patreon_rewards_available_at: 100 });
  assert.equal(rewards.coins, 2000);
  assert.equal(rewards.patreonCoins, 5000);
  assert.equal(rewards.patreonTokens, 1);
  assert.equal(ctx.increments.length, 1);
});

test('monthly Patreon snapshot ignores the daily wait and remains fixed and idempotent', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE patreon_monthly_sent (user_id TEXT, month_key TEXT, PRIMARY KEY (user_id, month_key));
    CREATE TABLE patreon_monthly_snapshots (month_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
    CREATE TABLE patreon_monthly_recipients (month_key TEXT, user_id TEXT, tier TEXT, PRIMARY KEY (month_key, user_id));
  `);
  const user = { patreon_tier: 'common', patreon_rewards_available_at: 101 };
  let grants = 0;
  const ctx = vm.createContext({
    db, getUser: () => user, assertUserId: () => {}, PATREON_TIER_OVERRIDES: {},
    PATREON_TIER_PERKS: { common: { monthly: { coins: 10, masterballs: 1, rare_candies: 1, eggs: 1 } } },
    incrementUser: () => { grants += 1; }, addUserItem: () => {},
  });
  vm.runInContext(extract(dbSource, 'function savePatreonMonthlySnapshot(', '\nfunction getPatreonUserIds('), ctx);
  assert.equal(ctx.getPatreonMonthlySnapshot('2026-11'), null);
  assert.equal(ctx.savePatreonMonthlySnapshot('2026-11', [{ userId: 'user', tier: 'common' }], 100), true);
  assert.equal(ctx.savePatreonMonthlySnapshot('2026-11', [{ userId: 'other', tier: 'common' }], 101), false);
  user.patreon_tier = null;
  assert.ok(ctx.grantPatreonMonthly('user', '2026-11').reward);
  assert.equal(ctx.grantPatreonMonthly('user', '2026-11').error, 'already_sent');
  assert.equal(ctx.grantPatreonMonthly('other', '2026-11').error, 'not_in_snapshot');
  assert.equal(grants, 1);
  assert.throws(() => ctx.savePatreonMonthlySnapshot('2026-12', [{ userId: 'user', tier: 'invalid' }], 100));
  assert.equal(ctx.getPatreonMonthlySnapshot('2026-12'), null);
  assert.equal(ctx.savePatreonMonthlySnapshot('2026-12', [], 100), true);
  assert.equal(ctx.getPatreonMonthlySnapshot('2026-12').length, 0);
  db.close();
});

test('monthly distribution retries the original role snapshot after a role transfer', async () => {
  let members = new Map([['first', { id: 'first', roles: { cache: new Set(['role']) } }]]);
  let snapshot = null;
  const grants = [];
  let failOnce = true;
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return Date.parse('2026-12-01T03:00:00Z'); } },
    getPatreonMonthlySnapshot: () => snapshot,
    savePatreonMonthlySnapshot: (month, recipients) => { snapshot = recipients; },
    ensurePatreonMonthlyOverrides: () => {}, getPatreonTierOverrides: () => ({}),
    ENCOUNTER_BOOST_GUILD_ID: 'support',
    PATREON_TIER_ROLES: [{ key: 'common', name: 'Common', roleId: 'role' }],
    client: {
      guilds: { cache: new Map([['support', { members: { fetch: async () => members } }]]) },
      users: { fetch: async () => ({ send: async () => {} }) },
      channels: { fetch: async () => ({ send: async () => {} }) },
    },
    grantPatreonMonthly: (userId) => {
      if (failOnce) { failOnce = false; throw new Error('temporary'); }
      grants.push(userId);
      return { reward: {} };
    },
    EmbedBuilder, monthlyRewardLines: () => [], console: { error: () => {} },
  });
  vm.runInContext(
    extract(indexSource, 'const PATREON_PAYOUT_UTC_OFFSET_HOURS', '\nconst MEGA_STONE_EMOJIS'),
    ctx
  );
  await ctx.runPatreonMonthlyPayout();
  members = new Map([['second', { id: 'second', roles: { cache: new Set(['role']) } }]]);
  await ctx.runPatreonMonthlyPayout();
  assert.deepEqual(grants, ['first']);
});

test('event rollover retains configured announcement channels and does not undo opt-outs', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (event_ticket INTEGER, event_reg_claimed INTEGER, event_gold_claimed INTEGER);
    CREATE TABLE active_event_state (id INTEGER PRIMARY KEY, event_id TEXT);
    CREATE TABLE event_announcement_channels (event_id TEXT, guild_id TEXT, channel_id TEXT, PRIMARY KEY(event_id, guild_id));
    CREATE TABLE event_checklist_announcement_events (event_id TEXT PRIMARY KEY, targets_prepared INTEGER NOT NULL DEFAULT 0);
    INSERT INTO users VALUES (1, 1, 1);
    INSERT INTO active_event_state VALUES (1, 'old');
    INSERT INTO event_announcement_channels VALUES ('old', 'guild', 'eventspawns');
  `);
  const next = { id: 'new' };
  const context = vm.createContext({
    db, ALL_EVENTS: [{ id: 'old' }, next], getCurrentEvent: () => next,
    halloweenEvent: next, eventSpawnEntries: [1], buildEventSpawnData: () => {}, console,
  });
  const source = extract(indexSource, 'function refreshCurrentEvent()', '\nrefreshCurrentEvent();');
  vm.runInContext(`${source}\nrefreshCurrentEvent();`, context);
  assert.equal(db.prepare("SELECT channel_id FROM event_announcement_channels WHERE event_id='new'").get().channel_id, 'eventspawns');
  assert.equal(db.prepare("SELECT targets_prepared FROM event_checklist_announcement_events WHERE event_id='new'").get().targets_prepared, 0);
  assert.equal(db.prepare('SELECT event_ticket FROM users').get().event_ticket, 0);
  db.prepare("DELETE FROM event_announcement_channels WHERE event_id='new'").run();
  vm.runInContext('refreshCurrentEvent();', context);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM event_announcement_channels WHERE event_id='new'").get().n, 0);
  db.close();
});

test('new event checklists post once per configured channel and retry failures', async () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE event_announcement_channels (event_id TEXT, guild_id TEXT, channel_id TEXT, PRIMARY KEY(event_id, guild_id));
    CREATE TABLE event_checklist_announcement_events (event_id TEXT PRIMARY KEY, targets_prepared INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE event_checklist_announcement_targets (event_id TEXT, guild_id TEXT, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event_id, guild_id));
    INSERT INTO event_checklist_announcement_events VALUES ('november-part-2-2026', 0);
    INSERT INTO event_announcement_channels VALUES
      ('november-part-2-2026', 'one', 'channel-one'),
      ('november-part-2-2026', 'two', 'channel-two');
  `);
  const sent = [];
  let eventOpen = false;
  let failSecond = true;
  const ctx = vm.createContext({
    db, EmbedBuilder, EVENT_EMBED_COLOR: 0xabcdef,
    halloweenEvent: require('../events/november-part-2-2026'),
    isEventOpen: () => eventOpen,
    getPokemonSpriteEmoji: () => '',
    resolveAnnouncementChannels: async (rows) => rows,
    sendToChannels: async ([channel], payload) => {
      sent.push({ channel: channel.channel_id, embed: payload.embeds[0].toJSON() });
      if (channel.guild_id === 'two' && failSecond) return false;
      return true;
    },
  });
  vm.runInContext(
    extract(indexSource, 'let eventChecklistAnnouncementInProgress =', '\nasync function announceEventCatch('),
    ctx
  );
  vm.runInContext(
    extract(indexSource, 'function getEventChecklistTitle(', '\nlet eventChecklistAnnouncementInProgress'),
    ctx
  );
  db.prepare('DELETE FROM event_checklist_announcement_events').run();
  eventOpen = true;
  await ctx.sendEventChecklistAnnouncements();
  assert.equal(sent.length, 0);
  db.prepare("INSERT INTO event_checklist_announcement_events VALUES ('november-part-2-2026', 0)").run();
  eventOpen = false;
  await ctx.sendEventChecklistAnnouncements();
  assert.equal(sent.length, 0);
  assert.equal(db.prepare('SELECT targets_prepared FROM event_checklist_announcement_events').get().targets_prepared, 0);

  eventOpen = true;
  await ctx.sendEventChecklistAnnouncements();
  assert.deepEqual(sent.map((entry) => entry.channel), ['channel-one', 'channel-two']);
  assert.equal(sent[0].embed.title, 'November Part 2 Event Checklist');
  assert.match(sent[0].embed.description, /Shiny Gastly/);
  assert.match(sent[0].embed.description, /<:7973:1568037632376569968>/);
  assert.match(sent[0].embed.description, /Turquoise Rookidee/);
  assert.match(sent[0].embed.description, /`\.e cl`/);

  db.prepare("INSERT INTO event_announcement_channels VALUES ('november-part-2-2026', 'three', 'channel-three')").run();
  db.prepare("UPDATE event_announcement_channels SET channel_id = 'channel-updated' WHERE guild_id = 'two'").run();
  failSecond = false;
  await ctx.sendEventChecklistAnnouncements();
  await ctx.sendEventChecklistAnnouncements();
  assert.deepEqual(sent.map((entry) => entry.channel), ['channel-one', 'channel-two', 'channel-updated']);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM event_checklist_announcement_targets WHERE sent = 1').get().count, 2);
  db.close();
});

test('a completed event reward is granted once and announces the claim', async () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, event_ticket INTEGER, event_reg_claimed INTEGER, event_gold_claimed INTEGER);
    CREATE TABLE event_catches (event_id TEXT, user_id TEXT, pokemon_key TEXT);
    CREATE TABLE rewards (user_id TEXT, pokemon TEXT);
    INSERT INTO users VALUES ('user',1,0,0);
    INSERT INTO event_catches VALUES ('event','user','one');
  `);
  const event = {
    id: 'event', name: 'Test event', pokemon: [{ key: 'one' }], checklistTargets: { regular: null },
    rewards: { full: { pokemonSlug: 'reward', displayName: 'Reward', announcementName: 'Reward', shiny: false } },
    emojis: { claimFull: 'X' },
  };
  let announcements = 0;
  const context = vm.createContext({
    db, halloweenEvent: event, getUser: (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id),
    getUserEventProgress: () => new Set(['one']), getUserEventCatchCounts: () => new Map(),
    isEventOpen: () => true, createEventLinkRow: () => null,
    getPokemonFormBySlug: () => ({ id: 1, name: 'Reward' }),
    isPokemonVariantRemoved: () => false,
    updateUser: (id, fields) => db.prepare('UPDATE users SET event_gold_claimed=? WHERE id=?').run(fields.event_gold_claimed, id),
    saveCatch: (id, pokemon) => db.prepare('INSERT INTO rewards VALUES (?,?)').run(id, pokemon.name),
    announceEventChecklistCompletion: async () => { announcements += 1; },
    notifyAdminIfRareGrant: async () => {},
    formatPokemonReward: (pokemon) => pokemon.name, PREFIX: '.',
  });
  vm.runInContext(extract(indexSource, 'async function handleEventCommand(', '\nasync function getUsernameById('), context);
  const message = { guild: {}, author: {}, channel: {}, reply: (content) => content };
  const first = await context.handleEventCommand(message, 'user', ['claim'], true);
  const second = await context.handleEventCommand(message, 'user', ['cl', 'claim']);
  assert.match(first, /Reward Claimed/);
  assert.match(second, /No checklist reward is ready/);
  assert.equal(announcements, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rewards').get().n, 1);
  db.close();
});

test('World Boss team types respect Ghost Arceus and held plates', () => {
  const source = extract(indexSource, 'function getBattleTypes(', '\nfunction getEquippedBattleMovesBase(');
  const ctx = vm.createContext({
    isPlateItem: (item) => item === 'Spooky Plate',
    TYPE_BOOSTING_HELD_ITEMS: { 'Spooky Plate': 'ghost' },
  });
  vm.runInContext(source, ctx);
  assert.equal(ctx.getBattleTypes({}, { species_id: 493, types: '["ghost"]' })[0], 'ghost');
  assert.equal(ctx.getBattleTypes({ held_item: 'Spooky Plate' }, { species_id: 493, types: '["normal"]' })[0], 'ghost');
});

test('one-time giveaway cleanup cancels other servers and preserves lottery destinations', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE bot_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE active_giveaways (id INTEGER PRIMARY KEY, guild_id TEXT, ended INTEGER);
      CREATE TABLE giveaway_channels (guild_id TEXT PRIMARY KEY, channel_id TEXT);
      CREATE TABLE lottery_channels (guild_id TEXT PRIMARY KEY, channel_id TEXT);
      INSERT INTO active_giveaways VALUES (1, 'keep', 0), (2, 'other', 0), (3, 'other', 1);
      INSERT INTO giveaway_channels VALUES ('keep', 'a'), ('other', 'b'), ('third', 'c');
      INSERT INTO lottery_channels VALUES ('third', 'existing');
    `);
    const ctx = vm.createContext({ db, WORLD_BOSS_GUILD_ID: 'keep' });
    vm.runInContext(extract(indexSource, 'function clearOtherServerGiveaways(', '\nasync function concludeGiveaway('), ctx);
    assert.deepEqual(Array.from(ctx.clearOtherServerGiveaways(), (row) => row.id), [2]);
    assert.deepEqual(db.prepare('SELECT id, ended FROM active_giveaways ORDER BY id').all(),
      [{ id: 1, ended: 0 }, { id: 2, ended: 1 }, { id: 3, ended: 1 }]);
    assert.deepEqual(db.prepare('SELECT * FROM giveaway_channels').all(), [{ guild_id: 'keep', channel_id: 'a' }]);
    assert.deepEqual(db.prepare('SELECT * FROM lottery_channels ORDER BY guild_id').all(),
      [{ guild_id: 'other', channel_id: 'b' }, { guild_id: 'third', channel_id: 'existing' }]);
    db.exec("INSERT INTO giveaway_channels VALUES ('other', 'new'); INSERT INTO active_giveaways VALUES (4, 'other', 0)");
    assert.equal(ctx.clearOtherServerGiveaways().length, 0);
    assert.equal(db.prepare('SELECT ended FROM active_giveaways WHERE id = 4').get().ended, 0);
    assert.equal(db.prepare("SELECT channel_id FROM giveaway_channels WHERE guild_id = 'other'").get().channel_id, 'new');
  } finally { db.close(); }
});

test('giveaway channel setup requires bot admin, but managers can still set the role', async () => {
  const branch = extract(indexSource, "    if (command === 'giveaway' || command === 'gstart') {",
    "\n    if (command === 'autospawn') {");
  let botAdmin = false;
  let canManage = true;
  const changes = [];
  const channel = { id: 'channel', guildId: 'guild', type: ChannelType.GuildText };
  const ctx = vm.createContext({
    command: 'giveaway', args: ['set'], PREFIX: '.', ChannelType, PermissionsBitField,
    client: { users: { fetch: () => assert.fail('Giveaway setup must not DM users') } },
    console: { error: () => {} },
    isBotAdmin: () => botAdmin,
    setGiveawayChannel: (...args) => changes.push(args),
    setGiveawayRole: (...args) => changes.push(args),
    message: { guild: { name: 'Test server' }, guildId: 'guild', channel,
      author: { id: 'admin', username: 'Admin' }, mentions: { channels: { first: () => null } },
      member: { permissions: { has: () => canManage } }, reply: (text) => text },
  });
  const run = () => vm.runInContext(`(async () => { ${branch} })()`, ctx);
  assert.match(await run(), /Only bot admins/);
  assert.equal(changes.length, 0);
  botAdmin = true;
  canManage = false;
  assert.match(await run(), /Giveaway channel set/);
  assert.match(await run(), /Giveaway channel set/);
  botAdmin = false;
  canManage = true;
  ctx.args = ['role', 'clear'];
  assert.match(await run(), /role cleared/);
  assert.deepEqual(changes, [['guild', 'channel'], ['guild', 'channel'], ['guild', null]]);
});

test('manual and automatic giveaway starts save and schedule without sending DMs', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE active_giveaways (
      id INTEGER PRIMARY KEY, message_id TEXT, channel_id TEXT, guild_id TEXT, prize_title TEXT,
      prize_data TEXT, winner_count INTEGER, ends_at INTEGER, started_by TEXT, started_by_name TEXT
    )`);
    const scheduled = [];
    let messageId = 0;
    const channel = { id: 'channel', guild: { name: 'Test server' },
      send: async () => ({ id: String(++messageId) }) };
    const ctx = vm.createContext({
      db, channel, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
      WORLD_BOSS_GUILD_ID: 'other', GIVEAWAY_PING_ROLE_ID: 'role',
      getGiveawayRole: () => null, getGiveawayPokemonSprite: () => null,
      formatGiveawayRewards: () => 'reward',
      scheduleGiveaway: (id) => scheduled.push(id),
      console: { log: () => {} },
      client: { users: { fetch: () => assert.fail('Giveaway starts must not DM users') } },
    });
    vm.runInContext(extract(indexSource, 'async function postGiveaway(', '\nasync function runDailyGiveaways('), ctx);
    assert.equal(await ctx.postGiveaway('guild', channel, 'Coins', {}, 1, 60000,
      { id: 'admin', username: 'Admin' }), true);
    assert.equal(await ctx.postGiveaway('guild', channel, 'Daily Items', {}, 1, 60000), true);
    assert.deepEqual(scheduled, [1, 2]);
    assert.deepEqual(db.prepare('SELECT started_by FROM active_giveaways ORDER BY id').all(),
      [{ started_by: 'admin' }, { started_by: null }]);
  } finally { db.close(); }
});

test('manual giveaway confirms the start without checking a notification DM', async () => {
  const branch = extract(indexSource, "    if (command === 'giveaway' || command === 'gstart') {",
    "\n    if (command === 'autospawn') {");
  const channel = { id: 'channel', guildId: 'guild' };
  const ctx = vm.createContext({
    command: 'gstart', args: ['items', '1'], PREFIX: '.', PermissionsBitField,
    isBotAdmin: () => true, rollGiveawayItems: () => ({}), GIVEAWAY_MAX_MINUTES: 100,
    getGiveawayChannel: () => null, postGiveaway: async () => true,
    message: { guild: {}, guildId: 'guild', channel, author: {}, reply: (text) => text },
  });
  const result = await vm.runInContext(`(async () => { ${branch} })()`, ctx);
  assert.equal(result, undefined);
  ctx.message.isSlashCommand = true;
  assert.match(await vm.runInContext(`(async () => { ${branch} })()`, ctx), /Giveaway started/);
});

test('World Boss Pokémon buttons show names with sprites or a question mark', () => {
  const source = extract(
    indexSource,
    'function getWorldBossPokemonButtonEmoji(',
    '\nfunction createWorldBossPlayerMoveRows('
  );
  const ctx = vm.createContext({
    ActionRowBuilder, ButtonBuilder, ButtonStyle,
    getPokemonSpriteEmoji: (pokemon, channel, options) => {
      assert.equal(options.requireUsable, true);
      if (pokemon.noSprite || pokemon.staleSprite) return '';
      if (pokemon.externalSprite) {
        return channel.permissionsFor().has() ? '<:external:300>' : '';
      }
      return '<:pokemon:100>';
    },
    client: {
      user: {},
      emojis: {
        cache: new Map([
          ['100', { available: true, guildId: 'guild1' }],
          ['200', { available: true, guildId: 'guild1' }],
          ['300', { available: true, guildId: 'guild2' }],
        ]),
      },
    },
    PermissionsBitField: { Flags: { UseExternalEmojis: 'UseExternalEmojis' } },
    isWorldBossTeamFainted: () => false,
  });
  vm.runInContext(source, ctx);
  const channel = { guildId: 'guild1', permissionsFor: () => ({ has: () => false }) };
  const team = [
    { id: 1, team_slot: 1, name: 'Sprite Mon' },
    { id: 2, team_slot: 2, name: 'Item Mon', noSprite: true, held_item: 'Known Item' },
    { id: 3, team_slot: 3, name: 'Unknown Mon', noSprite: true },
  ];
  const getButtons = (rows) => rows.flatMap((row) => row.toJSON().components);
  const selectButtons = getButtons(ctx.createWorldBossSelectRows(42, team, channel));
  assert.equal(selectButtons.map((button) => button.emoji.name).join(','), 'pokemon,❔,❔');
  assert.equal(selectButtons.map((button) => button.label).join(','), 'Sprite Mon,Item Mon,Unknown Mon');

  const playerButtons = getButtons(ctx.createWorldBossPlayerSelectRows(42, team, new Set(), new Map(), channel));
  assert.equal(playerButtons.map((button) => button.emoji.name).join(','), 'pokemon,❔,❔');
  const switchButtons = getButtons(ctx.createWorldBossSwitchRows(42, team, 1, new Set(), channel));
  assert.equal(switchButtons.map((button) => button.emoji.name).join(','), '❔,❔');
  assert.equal(switchButtons.map((button) => button.label).join(','), 'Item Mon,Unknown Mon');
  assert.equal(ctx.getWorldBossPokemonButtonEmoji({ staleSprite: true }, channel), '❔');
  assert.equal(ctx.getWorldBossPokemonButtonEmoji({ externalSprite: true }, channel), '❔');
  const externalEmojiChannel = {
    ...channel,
    permissionsFor: () => ({ has: () => true }),
  };
  assert.equal(
    ctx.getWorldBossPokemonButtonEmoji({ externalSprite: true }, externalEmojiChannel),
    '<:external:300>'
  );
});

test('World Boss panel keeps Pokémon names and sprites and respects image preference', () => {
  const source =
    extract(indexSource, 'function formatWorldBossStageSummary(', '\nfunction createWorldBossPanelEmbed(')
    + extract(indexSource, 'function createWorldBossPanelEmbed(', '\nfunction isWorldBossTeamFainted(');
  let showBossImage = 1;
  const ctx = vm.createContext({
    EmbedBuilder,
    WORLD_BOSS_POOL: [{ name: 'Raid Boss', rarity: 'Legendary' }],
    db: { prepare: () => ({ get: () => ({ players: 1, user_damage: 250 }) }) },
    battleFx: battle,
    getUser: () => ({ world_boss_show_image: showBossImage }),
    getWorldBossMinimumDamage: () => 25000,
    getPokemonSpriteEmoji: () => '<:raider:1>',
    getRarityEmojis: () => '⭐',
  });
  vm.runInContext(`const worldBossDefenceDrops = new Map();\n${source}`, ctx);
  const pokemon = { id: 1, name: 'Raider Name', max_hp: 100, held_item: 'Leftovers' };
  const boss = {
    id: 42, name: 'Raid Boss', current_hp: 900, max_hp: 1000,
    image_url: 'https://example.com/world-boss.png',
  };
  const details = {
    state: { pokemon, hp: 80, teamStates: new Map() },
    team: [pokemon],
    faintedIds: new Set(),
    user: { id: 'user', username: 'Trainer' },
  };
  const shown = ctx.createWorldBossPanelEmbed(boss, details).toJSON();
  assert.match(shown.description, /<:raider:1> Raider Name 80 \/ 100/);
  assert.match(shown.footer.text, /Minimum DMG for rewards: 25,000/);
  assert.equal(shown.image.url, boss.image_url);
  assert.equal(shown.thumbnail.url, boss.image_url);
  details.state.battle = { boss: { name: boss.name, ability: 'Compound Eyes' } };
  assert.match(ctx.createWorldBossPanelEmbed(boss, details).toJSON().description, /Ability: Compound Eyes/);

  showBossImage = 0;
  const hidden = ctx.createWorldBossPanelEmbed(boss, details).toJSON();
  assert.equal(hidden.image, undefined);
  assert.equal(hidden.thumbnail, undefined);
  assert.equal(hidden.author.icon_url, undefined);
});

test('World Boss image profile preference toggles and persists', () => {
  const source = extract(indexSource, 'function toggleWorldBossImage(', '\nfunction getWorldBossPokemonButtonEmoji(');
  const preference = { show: 1, userId: null };
  const ctx = vm.createContext({
    getUser: () => ({ world_boss_show_image: preference.show }),
    updateUser: (userId, updates) => {
      preference.userId = userId;
      preference.show = updates.world_boss_show_image;
    },
  });
  vm.runInContext(source, ctx);
  assert.equal(ctx.toggleWorldBossImage('trainer-1'), false);
  assert.equal(preference.userId, 'trainer-1');
  assert.equal(preference.show, 0);
  assert.equal(ctx.toggleWorldBossImage('trainer-1'), true);
  assert.equal(preference.show, 1);
});

test('forfeit confirmation and cancellation preserve the other World Boss controls', async () => {
  const source = extract(indexSource, 'async function handleForfeitPrompt(', '\nfunction makeSparButtons(');
  const ctx = vm.createContext({ ActionRowBuilder, ButtonBuilder, ButtonStyle });
  vm.runInContext(source, ctx);
  const wrap = (rows) => rows.map((row) => {
    const data = row.toJSON();
    return { components: data.components.map((button) => ({ customId: button.custom_id, toJSON: () => button })) };
  });
  let rows = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('worldboss:forfeit:1').setLabel('Forfeit Battle').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('worldboss:restore:1').setLabel('Restore').setStyle(ButtonStyle.Success)
  )];
  const run = async (customId) => ctx.handleForfeitPrompt({
    customId, message: { components: wrap(rows) }, update: async (payload) => { rows = payload.components; },
  }, 'worldboss:forfeit:1', 'worldboss:forfeit-confirm:1', 'worldboss:forfeit-cancel:1');
  await run('worldboss:forfeit:1');
  assert.deepEqual(rows[0].toJSON().components.map((button) => button.custom_id),
    ['worldboss:forfeit-confirm:1', 'worldboss:forfeit-cancel:1', 'worldboss:restore:1']);
  await run('worldboss:forfeit-cancel:1');
  assert.deepEqual(rows[0].toJSON().components.map((button) => button.custom_id),
    ['worldboss:forfeit:1', 'worldboss:restore:1']);
});

test('World Boss team updates are blocked during active battles', async () => {
  const source = extract(
    indexSource,
    "      if (subCommand === 'update') {",
    "\n      if (subCommand === 'fight'"
  );
  const replies = [];
  const ctx = vm.createContext({
    activeWorldBossPlayers: new Map([[42, new Map([['player', {}]])]]),
    boss: { id: 42, name: 'Test Boss' },
    subCommand: 'update',
    userId: 'player',
    PREFIX: '.',
    message: { reply: async (content) => replies.push(content) },
    getUserTeam: () => { throw new Error('Active battle check should run before reading the team.'); },
  });
  vm.runInContext(`async function updateTeam() { ${source} }`, ctx);

  await ctx.updateTeam();
  assert.equal(replies.length, 1);
  assert.match(replies[0], /cannot update your World Boss team during an active battle/);
  assert.match(replies[0], /Forfeit the battle/);
});

test('evolution keeps held items on original forms and preserves target-form items', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER);
    CREATE TABLE user_pokemon_state_snapshots (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER,
      rarity TEXT, held_item TEXT, level INTEGER, experience INTEGER, hp_iv INTEGER, atk_iv INTEGER,
      def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER, ev_hp INTEGER, ev_atk INTEGER,
      ev_def INTEGER, ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER, hp INTEGER, max_hp INTEGER,
      atk INTEGER, def INTEGER, spd INTEGER, in_team INTEGER DEFAULT 0, team_slot INTEGER
    );
    INSERT INTO pokemon_forms VALUES (16, 40, 45, 40, 56);
    INSERT INTO catches (id,user_id,pokemon_id,is_shiny,is_golden,rarity,held_item,level)
      VALUES (1,'user',16,0,0,'Common','Nugget',10), (2,'user',16,0,0,'Common','Nugget',10),
        (3,'user',17,0,0,'Uncommon','Leftovers',10);
  `);
  const source = extract(dbSource, 'function prepareEvolutionHeldItems(', '\nfunction applyPokemonEvolution(');
  const evolution = extract(dbSource, 'function applyPokemonEvolution(', '\nfunction ');
  const ctx = vm.createContext({
    db, calculateStat: () => 10, carryOverEvolutionMoves: () => {},
    isPokemonVariantRemoved: () => false,
    syncEvolvedCatchState: () => false, recordPokemonSeen: () => {},
  });
  vm.runInContext(source, ctx);
  vm.runInContext(evolution, ctx);
  const original = db.prepare('SELECT * FROM catches WHERE id=1').get();
  ctx.applyPokemonEvolution('user', original, { id: 17, name: 'Pidgeotto', rarity: 'Common' });
  const remaining = db.prepare('SELECT held_item, level FROM catches WHERE id = 2').get();
  assert.equal(remaining.held_item, 'Nugget');
  assert.equal(remaining.level, 1);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id = 1').get().held_item, 'Leftovers');
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id = 3').get().held_item, 'Leftovers');
  db.close();
});

test('Golden Munchlax and Happiny cannot evolve, while their regular forms can', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_id INTEGER, slug TEXT, is_default INTEGER);
    INSERT INTO pokemon_forms VALUES
      (446, 446, 'munchlax', 1), (143, 143, 'snorlax', 1),
      (440, 440, 'happiny', 1), (113, 113, 'chansey', 1);
  `);
  const ctx = vm.createContext({ db });
  vm.runInContext(extract(dbSource, 'function resolveSpeciesEvolution(', '\nfunction resolveItemEvolution('), ctx);
  for (const [fromId, toId, fromSlug, toSlug] of [
    [446, 143, 'munchlax', 'snorlax'],
    [440, 113, 'happiny', 'chansey'],
  ]) {
    const golden = { form_rarity: 'Golden', form_default: 1, form_slug: fromSlug, is_golden: 1 };
    const regular = { ...golden, form_rarity: 'Rare', is_golden: 0 };
    assert.equal(ctx.resolveSpeciesEvolution(fromId, toId, golden), null);
    assert.equal(ctx.resolveSpeciesEvolution(fromId, toId, regular).slug, toSlug);
  }
  db.close();
});

test('evolution preserves a last original copy holding its item and consumes evolution items', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER);
    CREATE TABLE user_pokemon_state_snapshots (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER,
      rarity TEXT, held_item TEXT, level INTEGER, experience INTEGER, hp_iv INTEGER, atk_iv INTEGER,
      def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER, ev_hp INTEGER, ev_atk INTEGER,
      ev_def INTEGER, ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER, hp INTEGER, max_hp INTEGER,
      atk INTEGER, def INTEGER, spd INTEGER, in_team INTEGER DEFAULT 0, team_slot INTEGER
    );
    INSERT INTO pokemon_forms VALUES (16,40,45,40,56), (19,30,30,30,30);
    INSERT INTO catches (id,user_id,pokemon_id,name,is_shiny,is_golden,rarity,held_item,level,in_team,team_slot)
      VALUES (1,'user',16,'Pidgey',0,0,'Common','Nugget',10,1,1),
        (2,'user',19,'Base',0,0,'Common','Link Cable',10,0,NULL),
        (3,'user',19,'Base',0,0,'Common','Link Cable',10,0,NULL);
  `);
  const ctx = vm.createContext({
    db, calculateStat: () => 10, carryOverEvolutionMoves: () => {},
    isPokemonVariantRemoved: () => true,
    syncEvolvedCatchState: () => false, recordPokemonSeen: () => {},
  });
  vm.runInContext(extract(dbSource, 'function prepareEvolutionHeldItems(', '\nfunction applyPokemonEvolution('), ctx);
  vm.runInContext(extract(dbSource, 'function applyPokemonEvolution(', '\nfunction '), ctx);
  const blocked = ctx.applyPokemonEvolution('user', db.prepare('SELECT * FROM catches WHERE id=1').get(),
    { id: 17, name: 'Pidgeotto', rarity: 'Uncommon' });
  assert.equal(blocked.error, 'variant_removed');
  assert.equal(db.prepare('SELECT pokemon_id, held_item FROM catches WHERE id=1').get().pokemon_id, 16);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=1').get().held_item, 'Nugget');
  ctx.isPokemonVariantRemoved = () => false;
  ctx.applyPokemonEvolution('user', db.prepare('SELECT * FROM catches WHERE id=1').get(),
    { id: 17, name: 'Pidgeotto', rarity: 'Uncommon' });
  const original = db.prepare('SELECT * FROM catches WHERE pokemon_id=16').get();
  assert.equal(original.held_item, 'Nugget');
  assert.equal(original.level, 1);
  assert.equal(original.in_team, 0);
  assert.equal(original.team_slot, null);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=1').get().held_item, null);
  ctx.applyPokemonEvolution('user', db.prepare('SELECT * FROM catches WHERE id=2').get(),
    { id: 20, name: 'Evolved', rarity: 'Rare' }, 'Link Cable', true);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=3').get().held_item, null);
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=2').get().held_item, null);
  db.close();
});

test('Mega Evolution preserves the original item and an existing Mega form item', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
    CREATE TABLE pokemon_forms (
      id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT, rarity TEXT,
      is_default INTEGER, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER
    );
    INSERT INTO pokemon_forms VALUES (1,1,'Venusaur','Venusaur','venusaur','Rare',1,80,82,83,80),
      (2,1,'Venusaur','Mega Venusaur','venusaur-mega','Mega',0,80,100,123,80);
    CREATE TABLE catches (
      id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER,
      rarity TEXT, held_item TEXT, level INTEGER, experience INTEGER, hp_iv INTEGER, atk_iv INTEGER,
      def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER, ev_hp INTEGER, ev_atk INTEGER,
      ev_def INTEGER, ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER, hp INTEGER, max_hp INTEGER,
      atk INTEGER, def INTEGER, spd INTEGER, in_team INTEGER DEFAULT 0, team_slot INTEGER
    );
    INSERT INTO catches (id,user_id,pokemon_id,name,is_shiny,is_golden,rarity,held_item,level)
      VALUES (1,'user',1,'Venusaur',0,0,'Rare','Nugget',10), (2,'user',2,'Mega Venusaur',0,0,'Mega','Leftovers',10);
    CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
    INSERT INTO user_items VALUES ('user','Mega Bracelet',1);
    CREATE TABLE mega_stones (user_id TEXT, stone_name TEXT, amount INTEGER);
    INSERT INTO mega_stones VALUES ('user','Venusaurite',1);
    CREATE TABLE user_pokemon_state_snapshots (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER);
  `);
  const ctx = vm.createContext({
    db, assertUserId: () => {}, getMegaStoneForForm: () => 'Venusaurite', calculateStat: () => 10,
    isPokemonVariantRemoved: () => false,
    syncEvolvedCatchState: () => false, recordPokemonSeen: () => {},
    getPokemonDexNumbersForForms: () => new Map([[2, { dexNumber: 2 }]]),
  });
  vm.runInContext(extract(dbSource, 'function prepareEvolutionHeldItems(', '\nfunction applyPokemonEvolution('), ctx);
  vm.runInContext(extract(dbSource, 'function megaEvolvePokemon(', '\nconst ROTOM_ITEMS'), ctx);
  const result = ctx.megaEvolvePokemon('user', 'venusaur');
  assert.equal(result.pokemon.held_item, 'Leftovers');
  assert.equal(db.prepare('SELECT held_item FROM catches WHERE id=1').get().held_item, 'Leftovers');
  const base = db.prepare('SELECT held_item, level FROM catches WHERE pokemon_id=1').get();
  assert.equal(base.held_item, 'Nugget');
  assert.equal(base.level, 1);
  assert.equal(db.prepare('SELECT amount FROM mega_stones').get().amount, 0);
  db.close();
});

test('regular and Mega Evolution preserve existing target profiles, including snapshots', () => {
  for (const mega of [false, true]) {
    for (const profile of ['copy', 'snapshot', 'none']) {
      const db = new Database(':memory:');
      db.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
        CREATE TABLE pokemon_forms (
          id INTEGER PRIMARY KEY, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT,
          rarity TEXT, is_default INTEGER, base_hp INTEGER, base_atk INTEGER, base_def INTEGER, base_spd INTEGER
        );
        INSERT INTO pokemon_forms VALUES (1,1,'Venusaur','Venusaur','venusaur','Rare',1,80,82,83,80),
          (2,1,'Venusaur','Mega Venusaur','venusaur-mega','Mega',0,80,100,123,80);
        CREATE TABLE catches (
          id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER DEFAULT 0,
          is_golden INTEGER DEFAULT 0, rarity TEXT, held_item TEXT, level INTEGER DEFAULT 1,
          experience INTEGER DEFAULT 0, hp_iv INTEGER DEFAULT 1, atk_iv INTEGER DEFAULT 2,
          def_iv INTEGER DEFAULT 3, spa_iv INTEGER DEFAULT 2, spdef_iv INTEGER DEFAULT 3,
          spd_iv INTEGER DEFAULT 4, ev_hp INTEGER DEFAULT 0, ev_atk INTEGER DEFAULT 0,
          ev_def INTEGER DEFAULT 0, ev_spa INTEGER DEFAULT 0, ev_spdef INTEGER DEFAULT 0,
          ev_spe INTEGER DEFAULT 0, hp INTEGER DEFAULT 10, max_hp INTEGER DEFAULT 10,
          atk INTEGER DEFAULT 10, def INTEGER DEFAULT 10, spd INTEGER DEFAULT 10,
          friendship INTEGER DEFAULT 0, moves TEXT DEFAULT '[]', sketched_moves TEXT DEFAULT '[]',
          ability TEXT, in_team INTEGER DEFAULT 0, team_slot INTEGER
        );
        CREATE TABLE user_pokemon_state_snapshots (
          user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER,
          level INTEGER, experience INTEGER, hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER,
          spa_iv INTEGER, spdef_iv INTEGER, spd_iv INTEGER, friendship INTEGER, moves TEXT, sketched_moves TEXT,
          ev_hp INTEGER, ev_atk INTEGER, ev_def INTEGER, ev_spa INTEGER, ev_spdef INTEGER, ev_spe INTEGER
        );
        CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
        INSERT INTO user_items VALUES ('user','Mega Bracelet',1);
        CREATE TABLE mega_stones (user_id TEXT, stone_name TEXT, amount INTEGER);
        INSERT INTO mega_stones VALUES ('user','Venusaurite',1);
        INSERT INTO catches (id,user_id,pokemon_id,name,rarity,level,experience,hp_iv)
          VALUES (1,'user',1,'Venusaur','Rare',10,100,5);
      `);
      if (profile === 'copy') {
        db.prepare(`INSERT INTO catches (id,user_id,pokemon_id,name,rarity,level,experience,hp_iv,moves)
          VALUES (2,'user',2,'Mega Venusaur','Mega',100,5000,25,'["target-move"]')`).run();
      } else if (profile === 'snapshot') {
        db.prepare(`INSERT INTO user_pokemon_state_snapshots VALUES
          ('user',2,0,0,100,5000,25,2,3,2,3,4,0,'["target-move"]','[]',0,0,0,0,0,0)`).run();
      }
      const ctx = vm.createContext({
        db, assertUserId: () => {}, getUser: () => ({ buddy_catch_id: 1 }),
        calculateStat: () => 10, parseSketchedMoves: (raw) => JSON.parse(raw || '[]'),
        isPokemonVariantRemoved: () => false,
        EV_STATS: ['hp', 'atk', 'def', 'spa', 'spdef', 'spe'],
        carryOverEvolutionMoves: () => {}, recordPokemonSeen: () => {},
        getMegaStoneForForm: () => 'Venusaurite',
        getPokemonDexNumbersForForms: () => new Map([[2, { dexNumber: 2 }]]),
      });
      vm.runInContext(
        extract(dbSource, 'function getCatchStateSnapshot(', '\nconst EV_STATS')
        + '\n' + extract(dbSource, 'const DUPLICATE_CATCH_STATE_FIELDS', '\n// Startup self-heal')
        + '\n' + extract(dbSource, 'function syncNewCatchState(', '\n// Brings every group')
        + '\n' + extract(dbSource, 'function prepareEvolutionHeldItems(', '\nfunction holdEvolutionItem(')
        + '\n' + extract(dbSource, 'function megaEvolvePokemon(', '\nconst ROTOM_ITEMS'), ctx);
      const result = mega
        ? ctx.megaEvolvePokemon('user', 'venusaur')
        : ctx.applyPokemonEvolution('user', db.prepare('SELECT * FROM catches WHERE id=1').get(),
          db.prepare('SELECT * FROM pokemon_forms WHERE id=2').get());
      assert.equal(result.error, undefined);
      if (!mega) assert.equal(result.targetProfilePreserved, profile !== 'none');
      const evolved = db.prepare('SELECT level, experience, hp_iv, moves FROM catches WHERE id=1').get();
      if (profile === 'none') {
        assert.deepEqual(evolved, { level: 10, experience: 100, hp_iv: 5, moves: '[]' });
      } else {
        assert.deepEqual(evolved, { level: 100, experience: 5000, hp_iv: 25, moves: '["target-move"]' });
      }
      if (profile === 'copy') {
        assert.deepEqual(db.prepare('SELECT level, experience, hp_iv, moves FROM catches WHERE id=2').get(), evolved);
      }
      db.close();
    }
  }
});

function autospawnContext() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE autospawn_channels (guild_id TEXT PRIMARY KEY, channel_id TEXT, enabled INTEGER, message_count INTEGER, message_target INTEGER);
    INSERT INTO autospawn_channels VALUES ('1560102297198006274','allowed-channel',1,12,500);
    INSERT INTO autospawn_channels VALUES ('1566723679994380288','new-allowed-channel',1,0,15);
    INSERT INTO autospawn_channels VALUES ('other','other-channel',1,3,20);
    CREATE TABLE pokemon_forms (name TEXT, is_default INTEGER);
    INSERT INTO pokemon_forms VALUES ('Decoy',1);
  `);
  let roll = 0;
  const math = Object.create(Math);
  math.random = () => roll;
  const progress = [];
  const ctx = vm.createContext({
    db, Math: math, console, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder,
    setAutoSpawnProgress: (guildId, count, target) => {
      progress.push({ guildId, count, target });
      db.prepare('UPDATE autospawn_channels SET message_count=?, message_target=? WHERE guild_id=?').run(count, target, guildId);
    },
    getAutoSpawnChannel: (id) => db.prepare('SELECT * FROM autospawn_channels WHERE guild_id=? AND enabled=1').get(id),
    getAllAutoSpawnChannels: () => db.prepare('SELECT * FROM autospawn_channels WHERE enabled=1').all(),
    getChamberSpawnSpecies: () => [], SPECIAL_SPAWN_RESERVED_SPECIES: [],
    getRaritySettings: () => [
      { name: 'Common', spawn_weight: 1, pokemon_count: 1 },
      { name: 'Legendary', spawn_weight: 100, pokemon_count: 1 },
      { name: 'Shiny', spawn_weight: 100, pokemon_count: 1 },
      { name: 'Event Shiny', spawn_weight: 100, pokemon_count: 1 },
    ],
    getRandomPokemon: (rarity) => ({ id: 1, name: rarity, rarity, slug: rarity, isShiny: true }),
    getDisplayRarity: (rarity) => rarity, getRarityEmojis: () => '', getRarityColor: () => 0,
    getPokemonShowdownSprite: () => null,
    client: { guilds: { fetch: async () => { throw new Error('Unexpected guild fetch'); } } },
  });
  vm.runInContext(extract(indexSource, 'const autospawnStates = new Map();', '\nasync function runLotteryDrawIfDue()'), ctx);
  return { ctx, db, progress, setRoll: (value) => { roll = value; } };
}

test('autospawn targets include 500 and only that chat target rolls a Legendary', () => {
  const { ctx, db, setRoll } = autospawnContext();
  assert.equal(db.prepare("SELECT enabled FROM autospawn_channels WHERE guild_id='other'").get().enabled, 1);
  assert.equal(db.prepare("SELECT enabled FROM autospawn_channels WHERE guild_id='1560102297198006274'").get().enabled, 1);
  assert.equal(db.prepare("SELECT enabled FROM autospawn_channels WHERE guild_id='1566723679994380288'").get().enabled, 1);
  setRoll(0);
  assert.equal(ctx.getAutospawnThreshold(), 15);
  setRoll(0.999999);
  assert.equal(ctx.getAutospawnThreshold(), 500);
  assert.equal(ctx.createAutoSpawnState({ guild_id: '1560102297198006274', message_target: 500, message_count: 12 }).nextTarget, 500);
  for (const threshold of [15, 30, 45, 60, 499, 500]) {
    const target = ctx.rollAutospawnTarget({ messageThreshold: threshold });
    assert.equal(target.rarity === 'Legendary', threshold === 500);
    assert.equal(target.isShiny, false);
  }
  const scheduled = ctx.rollAutospawnTarget();
  assert.equal(scheduled.rarity, 'Common');
  assert.equal(scheduled.isShiny, false);
  ctx.getRandomPokemon = () => ({ rarity: 'Legendary' });
  assert.throws(() => ctx.rollAutospawnTarget({ messageThreshold: 499 }), /No eligible Super Rare/);
  ctx.getRandomPokemon = () => ({ rarity: 'Common' });
  assert.throws(() => ctx.rollAutospawnTarget({ messageThreshold: 500 }), /No eligible Legendary/);
  db.close();
});

test('scheduled autospawns preserve chat progress and work in any configured server', async () => {
  const { ctx, db } = autospawnContext();
  const config = { guild_id: '1560102297198006274', channel_id: 'allowed-channel', message_count: 12, message_target: 500 };
  const state = ctx.createAutoSpawnState(config);
  let sent = 0;
  const channel = {
    id: 'allowed-channel', guildId: config.guild_id,
    send: async () => {
      sent += 1;
      return { createMessageComponentCollector: () => ({ on: () => {} }) };
    },
  };
  await ctx.triggerAutoSpawn(channel, config, state);
  assert.equal(sent, 1);
  assert.equal(state.count, 12);
  assert.equal(state.nextTarget, 500);
  assert.equal(db.prepare('SELECT message_count FROM autospawn_channels WHERE guild_id=?').get(config.guild_id).message_count, 12);
  state.active = false;
  await ctx.triggerAutoSpawn(channel, config, state, { messageThreshold: 500 });
  assert.equal(state.count, 0);
  assert.equal(state.nextTarget, 15);
  state.active = false;
  await ctx.triggerAutoSpawn({ ...channel, guildId: 'other' }, { ...config, guild_id: 'other' }, state);
  ctx.trackAutoSpawnMessage({ guild: { id: 'other' } });
  assert.equal(sent, 3);
  const secondGuildId = '1566723679994380288';
  const secondConfig = { guild_id: secondGuildId, channel_id: 'new-allowed-channel', message_count: 0, message_target: 15 };
  await ctx.triggerAutoSpawn(
    { ...channel, id: secondConfig.channel_id, guildId: secondGuildId },
    secondConfig,
    { count: 0, nextTarget: 15, active: false }
  );
  assert.equal(sent, 4);
  db.close();
});

test('scheduler processes all enabled servers and the chat counter triggers at 500', async () => {
  const { ctx, db } = autospawnContext();
  const guildId = '1560102297198006274';
  const titles = [];
  const channel = {
    id: 'allowed-channel', guildId, isTextBased: () => true,
    send: async ({ embeds }) => {
      titles.push(embeds[0].toJSON().title);
      return { createMessageComponentCollector: () => ({ on: () => {} }) };
    },
  };
  const guild = {
    id: guildId,
    channels: {
      cache: new Map([[channel.id, channel]]),
      fetch: async (channelId) => channelId === channel.id ? channel : null,
    },
  };
  const fetched = [];
  ctx.client.guilds.fetch = async (id) => { fetched.push(id); return guild; };
  ctx.getAllAutoSpawnChannels = () => [
    { guild_id: 'other', channel_id: 'other-channel', message_count: 0, message_target: 15 },
    { guild_id: guildId, channel_id: channel.id, message_count: 499, message_target: 500 },
  ];
  db.prepare('UPDATE autospawn_channels SET message_count=499 WHERE guild_id=?').run(guildId);
  await ctx.runScheduledAutospawns();
  assert.deepEqual(fetched, ['other', guildId]);
  assert.match(titles[0], /Common/);
  vm.runInContext(`autospawnStates.get('${guildId}').active = false`, ctx);
  ctx.trackAutoSpawnMessage({ guild });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(titles[1], /Legendary/);
  assert.equal(db.prepare('SELECT message_count FROM autospawn_channels WHERE guild_id=?').get(guildId).message_count, 0);
  db.close();
});

test('catching an autospawn awards the Pokémon without advancing eggs', async () => {
  const { ctx, db } = autospawnContext();
  const guildId = '1560102297198006274';
  const handlers = {};
  let choices;
  let saved = 0;
  let eggProgress = 0;
  ctx.saveCatch = () => { saved += 1; };
  ctx.advanceEggCatchProgress = () => { eggProgress += 1; };
  ctx.hasEggBoostAbility = async () => true;
  ctx.trackClanActivity = () => {};
  ctx.announceRareSpawn = async () => {};
  ctx.factionLogoPrefix = () => '';
  ctx.PREFIX = '.';
  db.exec('CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, is_golden INTEGER)');
  const channel = {
    id: 'allowed-channel', guildId,
    send: async (payload) => {
      choices = payload.components[0].toJSON().components;
      return { createMessageComponentCollector: () => ({ on: (event, fn) => { handlers[event] = fn; }, stop: () => {} }) };
    },
  };
  const state = ctx.createAutoSpawnState({ guild_id: guildId, message_count: 0, message_target: 15 });
  await ctx.triggerAutoSpawn(channel, { guild_id: guildId }, state);
  const button = choices.find((choice) => choice.label === 'Common');
  let updated = false;
  await handlers.collect({
    customId: button.custom_id, user: { id: 'player', username: 'Player' }, guild: {}, channel,
    update: async () => { updated = true; }, reply: async (payload) => { throw new Error(payload.content); },
  });
  assert.equal(saved, 1);
  assert.equal(eggProgress, 0);
  assert.equal(updated, true);
  const normalCatch = extract(indexSource, 'async function askForBall(', '\nasync function ');
  assert.match(normalCatch, /advanceEggCatchProgress\(userId, 1, message\.channel, eggAbilityBoost\)/);
  db.close();
});

test('autospawn command is available to server members in any server', async () => {
  const source = extract(indexSource, "    if (command === 'autospawn') {", "\n    if (command === 'lottery'");
  const ctx = vm.createContext({
    PREFIX: '.', ChannelType: { GuildText: 0 },
    setAutoSpawnChannel: () => { ctx.setCalled = true; }, autospawnStates: new Map(),
  });
  vm.runInContext(`async function run(message, args) { const command = 'autospawn'; ${source} }`, ctx);
  const message = {
    guildId: 'other', member: { permissions: { has: () => true } },
    channel: { guildId: 'other', type: 0, id: 'channel' },
    mentions: { channels: { first: () => null } }, reply: (text) => text,
  };
  assert.match(await ctx.run(message, ['set']), /15–500/);
  assert.equal(ctx.setCalled, true);
});

test('World Boss registration servers include the added guild', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    extract(indexSource, "const WORLD_BOSS_GUILD_ID =", '\nconst WORLD_BOSS_EMOJI'),
    ctx
  );
  assert.equal(vm.runInContext("WORLD_BOSS_GUILD_IDS.has('1560102297198006274')", ctx), true);
  assert.equal(vm.runInContext("WORLD_BOSS_GUILD_IDS.has('1570468039206506546')", ctx), true);
  assert.equal(vm.runInContext("WORLD_BOSS_GUILD_IDS.has('other')", ctx), false);
});

test('World Boss public progress edits are coalesced without refreshing every raid panel', async () => {
  const timers = [];
  const announcementUpdates = [];
  const raidEdits = [];
  const boss = { id: 1 };
  const ctx = vm.createContext({
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout: () => {},
    getActiveWorldBoss: () => boss,
    createWorldBossEmbed: () => ({}),
    activeWorldBossPosts: new Map([
      [1, new Map([
        ['post', { message: { edit: async (payload) => raidEdits.push(payload) } }],
      ])],
    ]),
    updateWorldBossAnnouncement: async (...args) => announcementUpdates.push(args),
  });
  vm.runInContext(
    extract(indexSource, 'const WORLD_BOSS_PROGRESS_INTERVAL_MS', '\nfunction cancelWorldBossProgressUpdate('),
    ctx
  );
  for (let i = 0; i < 10; i += 1) ctx.scheduleWorldBossProgressUpdate(boss.id, {});
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 5000);
  await timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(announcementUpdates.length, 1);
  assert.equal(raidEdits.length, 0);
});

test('World Boss progress refreshes do not overlap and flush pending HP changes', async () => {
  const timers = [];
  let resolveAnnouncementUpdate;
  const announcementUpdate = new Promise((resolve) => { resolveAnnouncementUpdate = resolve; });
  let updateCount = 0;
  const boss = { id: 1 };
  const ctx = vm.createContext({
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout: () => {},
    getActiveWorldBoss: () => boss,
    createWorldBossEmbed: () => ({}),
    activeWorldBossPosts: new Map(),
    updateWorldBossAnnouncement: () => {
      updateCount += 1;
      return updateCount === 1 ? announcementUpdate : Promise.resolve();
    },
  });
  vm.runInContext(
    extract(indexSource, 'const WORLD_BOSS_PROGRESS_INTERVAL_MS', '\nfunction cancelWorldBossProgressUpdate('),
    ctx
  );
  ctx.scheduleWorldBossProgressUpdate(boss.id, {});
  const firstUpdate = timers[0].callback();
  ctx.scheduleWorldBossProgressUpdate(boss.id, {});
  assert.equal(timers.length, 1);
  resolveAnnouncementUpdate();
  await firstUpdate;
  assert.equal(timers.length, 2);
  assert.ok(timers[1].delay >= 0 && timers[1].delay <= 5000);
  await timers[1].callback();
  assert.equal(updateCount, 2);
});

test('wild item rolls use 5% for Pokémon and fishing encounters while retaining boosts', () => {
  const math = Object.create(Math);
  let rolls = [];
  math.random = () => {
    assert.ok(rolls.length, 'Unexpected random roll');
    return rolls.shift();
  };
  const ordinary = { name: 'Stone' };
  const researchItem = { name: 'Vest', requiresRelicExchange: true };
  const relic = { name: 'Relic' };
  const valuable = { name: 'Nugget' };
  let relicActive = false;
  const ctx = vm.createContext({
    Math: math, Date,
    WILD_HELD_ITEMS_BY_SPECIES: new Map([['test', [ordinary]], ['research', [researchItem]]]),
    getUser: () => ({ research_relic_unlock_until: relicActive ? Date.now() + 10000 : 0 }),
    getUserItems: () => [], RESEARCH_RELICS: [relic],
    RESEARCH_DROP_VALUABLES: ['Nugget'], RESEARCH_VALUABLES: [valuable],
  });
  vm.runInContext(
    extract(indexSource, 'const WILD_HELD_ITEM_SPAWN_CHANCE =', '\nconst RESEARCH_RELIC_COOLDOWN_MS')
      + '\n' + extract(indexSource, 'function rollWildHeldItem(', '\nconst FACTION_CATCH_POINTS'),
    ctx
  );
  const roll = (source, values, target = { speciesName: 'Test' }, research = false) => {
    rolls = values;
    return ctx.rollWildHeldItem(target, 'trainer', research, source);
  };
  for (const source of ['pokemon', 'fishing']) {
    assert.equal(roll(source, [0, 0.049999]), ordinary);
    assert.equal(roll(source, [0, 0.05]), null);
  }
  assert.equal(roll(null, [0, 0.099999]), ordinary);
  assert.equal(roll(null, [0, 0.1]), null);
  assert.equal(roll('pokemon', [0, 0.0599], { speciesName: 'Test', overworldAbility: 'compound-eyes' }), ordinary);
  assert.equal(roll('pokemon', [0, 0.0601], { speciesName: 'Test', overworldAbility: 'compound-eyes' }), null);
  assert.equal(roll('pokemon', [0, 0.0649], { speciesName: 'Test', researchToolBoosts: { fluffyTail: true } }), ordinary);
  assert.equal(roll('pokemon', [0, 0.0651], { speciesName: 'Test', researchToolBoosts: { fluffyTail: true } }), null);
  assert.equal(roll('pokemon', [0.0499, 0], { speciesName: 'Other' }, true), relic);
  assert.equal(roll('pokemon', [0.05, 0.0499, 0], { speciesName: 'Other' }, true), valuable);
  assert.equal(roll('pokemon', [0.05, 0.05], { speciesName: 'Other' }, true), null);
  relicActive = true;
  assert.equal(roll('pokemon', [0, 0.05, 0.0499, 0], { speciesName: 'Research' }, true), researchItem);
  assert.equal(roll('pokemon', [0, 0.05, 0.05, 0.05, 0.05], { speciesName: 'Research' }, true), null);
});

test('wild encounter item rolls receive their Pokémon or fishing source', () => {
  const calls = [];
  const ctx = vm.createContext({
    target: { speciesName: 'Test' }, userId: 'trainer', mode: 'catch', counterSource: 'pokemon',
    rollWildHeldItem: (...args) => { calls.push(args); return null; },
  });
  const snippet = extract(indexSource, '  if (!target.isExplore && !target.heldItem && !target.heldItemRolled) {', '\n  const user = getUser(userId);');
  for (const [mode, source] of [['catch', 'pokemon'], ['fish', 'fishing'], ['catch', null]]) {
    ctx.mode = mode;
    ctx.counterSource = source;
    vm.runInContext(snippet, ctx);
  }
  assert.deepEqual(calls.map((args) => [args[2], args[3]]), [
    [true, 'pokemon'], [false, 'fishing'], [false, null],
  ]);
});

test('held-item encounters identify the item only with Frisk and do not alone trigger rare advice', () => {
  const hint = extract(indexSource, 'function heldItemEncounterHint(', '\n// Held-item emoji');
  const advice = extract(indexSource, 'function buildRareEncounterAlert(', '\nasync function askForBall(');
  const ctx = vm.createContext({
    HELD_ITEM_EMOJI: 'item', EmbedBuilder,
    isEventOpen: () => false, isEventChecklistSpawn: () => false, halloweenEvent: {},
    getBallCatchRate: () => 100, getCollectionDexNumber: () => 42,
    getRarityEmojis: () => '✨', getRarityColor: () => 0x123456,
    BALL_CONFIG: { pb: { emoji: 'ball', name: 'Poké Ball' } },
    getMarketSaleHistory: () => ({ recent: [{ sale_price: 400, quantity: 2, sold_at: '2026-11-07 18:00:00' }] }),
    EMOJIS: { pokecoin: 'coin' },
  });
  vm.runInContext(`${hint}\n${advice}`, ctx);
  const target = { heldItem: 'Nugget', rarity: 'Common', name: 'Pokemon', id: 1 };
  const options = { userId: '123', catchDisplayRarity: 'Common', rarityData: { catchChance: 1 }, catchBonus: 0 };
  assert.equal(ctx.buildRareEncounterAlert(target, options), null);
  assert.match(ctx.heldItemEncounterHint(target), /holding an item/);
  assert.doesNotMatch(ctx.heldItemEncounterHint(target), /Nugget/);
  assert.match(ctx.heldItemEncounterHint({ ...target, friskReveal: true }), /Nugget/);
  assert.equal(ctx.heldItemEncounterHint({ friskReveal: true }), '');
  const heldAlert = ctx.buildHeldItemEncounterAlert(target, '123');
  assert.equal(heldAlert.content, '<@123> the Pokémon is holding item an item!');
  assert.deepEqual(Array.from(heldAlert.allowedMentions.users), ['123']);
  assert.doesNotMatch(heldAlert.content, /Nugget/);
  assert.match(ctx.buildHeldItemEncounterAlert({ ...target, friskReveal: true, heldItemEmoji: 'coin' }, '123').content, /coin \*\*Nugget\*\*/);
  assert.equal(ctx.buildHeldItemEncounterAlert({ friskReveal: true }, '123'), null);
  const alert = ctx.buildRareEncounterAlert({ ...target, rarity: 'Legendary' }, options);
  assert.match(alert.content, /<@123> a Legendary Pokémon/);
  assert.match(alert.embeds[0].toJSON().title, /Pokemon #42/);
  assert.match(alert.embeds[0].toJSON().description, /Value as of <t:1794074400:R>/);
  assert.match(alert.embeds[0].toJSON().description, /coin 200/);
  assert.match(alert.embeds[0].toJSON().description, /Poké Ball — 100% catch rate/);
  assert.match(indexSource, /friskReveal: String\(overworldAbility\)\.toLowerCase\(\) === 'frisk'/);
});

test('rare encounter alerts handle shiny, event, no sales, and shared encounters', () => {
  const ctx = vm.createContext({
    EmbedBuilder, halloweenEvent: {}, EVENT_EMBED_COLOR: 0xabcdef,
    isEventOpen: () => true, isEventChecklistSpawn: (target) => !!target.event,
    getBallCatchRate: () => 10, getCollectionDexNumber: (target) => target.is_shiny ? 101 : 100,
    getRarityEmojis: () => '✨', getRarityColor: () => 0x123456,
    BALL_CONFIG: { mb: { emoji: 'master', name: 'Master Ball' } },
    getMarketSaleHistory: () => ({ recent: [] }), EMOJIS: { pokecoin: 'coin' },
  });
  vm.runInContext(extract(indexSource, 'function buildRareEncounterAlert(', '\nasync function askForBall('), ctx);
  const options = { userId: '123', catchDisplayRarity: 'Shiny', rarityData: { catchChance: 1 }, allowAnyUserCatch: true };
  const shiny = ctx.buildRareEncounterAlert({ id: 1, name: 'Diglett', rarity: 'Common', isShiny: true }, options);
  assert.match(shiny.content, /a Shiny Pokémon/);
  assert.match(shiny.embeds[0].toJSON().title, /Shiny Diglett #101/);
  assert.match(shiny.embeds[0].toJSON().description, /No recorded sales/);
  assert.match(shiny.embeds[0].toJSON().description, /Master Ball — 100% catch rate/);
  assert.match(shiny.embeds[0].toJSON().description, /initiator/);
  const event = ctx.buildRareEncounterAlert({ id: 1, name: 'Diglett', rarity: 'Common', event: true }, options);
  assert.match(event.content, /an? event Pokémon/);
  assert.equal(event.embeds[0].toJSON().color, 0xabcdef);
  const eventShiny = ctx.buildRareEncounterAlert({ id: 1, name: 'Diglett', rarity: 'Common', isShiny: true, event: true }, options);
  assert.equal(eventShiny.content, '<@123> an event Pokémon has appeared!');
  assert.equal(eventShiny.embeds[0].toJSON().color, 0xabcdef);
  const encounter = extract(indexSource, 'async function askForBall(', '\nasync function ');
  assert.match(encounter, /message\.channel\.send\(rareAlert\)/);
  assert.match(encounter, /message\.channel\.send\(heldItemAlert\)/);
  assert.match(encounter, /message\.channel\.send\(factionAlert\)/);
  assert.doesNotMatch(encounter, /embed\.addFields\([\s\S]*?Market last sold/);
});

test('faction hunt alerts use the daily species mapping and mention the trainer', () => {
  const ctx = vm.createContext({
    getPokemonFactionTeam: (id) => id === 25 ? { id: 'rocket', emoji: '🚀' } : null,
  });
  vm.runInContext(extract(indexSource, 'function buildFactionEncounterAlert(', '\n// Held-item emoji'), ctx);
  const alert = ctx.buildFactionEncounterAlert({ speciesId: 25 }, '123');
  assert.equal(alert.content, '<@123> the Pokémon is a 🚀 faction hunt!');
  assert.deepEqual(Array.from(alert.allowedMentions.users), ['123']);
  assert.equal(ctx.buildFactionEncounterAlert({ species_id: 25 }, '123').content, alert.content);
  assert.equal(ctx.buildFactionEncounterAlert({ speciesId: 26 }, '123'), null);
  assert.equal(ctx.buildFactionEncounterAlert({ speciesId: 25, isExplore: true }, '123'), null);
});

test('ability details retain and validate Pokémon ability slots', async () => {
  let requests = 0;
  const data = {
    id: 1, name: 'test-ability', effect_entries: [],
    pokemon: [
      { pokemon: { name: 'primary' }, slot: 1, is_hidden: false },
      { pokemon: { name: 'secondary' }, slot: 2, is_hidden: false },
      { pokemon: { name: 'hidden' }, slot: 3, is_hidden: true },
    ],
  };
  const ctx = vm.createContext({
    pokemonAbilityDetails: new Map(), AbortSignal,
    fetch: async () => { requests++; return { ok: true, json: async () => data }; },
  });
  vm.runInContext(extract(indexSource, 'async function fetchPokemonAbilityDetails(', '\nasync function fetchBulbapediaItemSummary('), ctx);
  const result = await ctx.fetchPokemonAbilityDetails('test ability');
  assert.deepEqual(JSON.parse(JSON.stringify(result.pokemon)), [
    { name: 'primary', hidden: false, slot: 1 },
    { name: 'secondary', hidden: false, slot: 2 },
    { name: 'hidden', hidden: true, slot: 3 },
  ]);
  assert.equal(await ctx.fetchPokemonAbilityDetails('test ability'), result);
  assert.equal(requests, 1);
  data.pokemon[0].slot = null;
  await assert.rejects(ctx.fetchPokemonAbilityDetails('another ability'), /invalid detail data/);
});

test('ability details group and page the complete Pokémon list with available sprites', async () => {
  const entries = [
    { name: 'mr-mime', hidden: true, slot: 3 },
    ...Array.from({ length: 300 }, (_, index) => ({
      name: `pokemon-${String(index).padStart(3, '0')}`,
      hidden: index >= 270 && index < 290,
      slot: index < 250 ? 1 : index < 270 ? 2 : index < 290 ? 3 : 4,
    })),
  ];
  const handlers = {};
  const displayed = [];
  const panel = {
    createMessageComponentCollector: () => ({ on: (name, handler) => { handlers[name] = handler; } }),
    edit: async () => {},
  };
  const message = {
    author: { id: 'user' },
    reply: async (payload) => { displayed.push(payload.embeds[0].toJSON()); return panel; },
  };
  const ctx = vm.createContext({
    command: 'ability', args: ['test ability'], message, PREFIX: '.', console,
    resolvePokemonForm: () => null,
    fetchPokemonAbilityDetails: async () => ({
      id: 1, name: 'Test Ability', effect: 'The detailed effect.', shortEffect: 'Summary.',
      pokemon: entries,
    }),
    db: { prepare: () => ({ all: () => [{ name: 'Mr. Mime', slug: 'mr-mime' }] }) },
    pokemonInfoName,
    getPokemonSpriteEmoji: (pokemon) => pokemon.form_slug === 'mr-mime' ? '<:mime:123456789012345678>' : '',
    EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
  });
  vm.runInContext(extract(indexSource, 'async function sendPagedEmbeds(', '\nfunction summarizeWorldBossStats('), ctx);
  vm.runInContext(`async function run() { ${extract(indexSource, "    if (command === 'ability' || command === 'ab') {", "\n    if (command === 'pokemon' || command === 'p') {")} }`, ctx);
  await ctx.run();
  assert.equal(displayed[0].description, 'The detailed effect.');
  assert.equal(displayed[0].fields[0].value, 'Summary.');
  assert.match(displayed[0].footer.text, /^Page 1\/\d+$/);
  assert.doesNotMatch(JSON.stringify(displayed[0]), /PokéAPI|PokeAPI/);
  let denied;
  await handlers.collect({ user: { id: 'other' }, reply: async (payload) => { denied = payload; } });
  assert.equal(denied.ephemeral, true);
  const pageCount = Number(displayed[0].footer.text.match(/Page 1\/(\d+)/)[1]);
  assert.ok(pageCount > 2);
  for (let page = 2; page <= pageCount; page++) {
    await handlers.collect({
      user: { id: 'user' }, customId: 'page_next',
      update: async (payload) => { displayed.push(payload.embeds[0].toJSON()); },
    });
  }
  const list = displayed.slice(1).map((page) => page.description).join(' · ');
  assert.match(list, /\*\*Primary Ability \(250\)\*\*/);
  assert.match(list, /\*\*Secondary Ability \(20\)\*\*/);
  assert.match(list, /\*\*Hidden Ability \(21\)\*\*/);
  assert.match(list, /\*\*Other Standard Ability \(10\)\*\*/);
  assert.match(list, /\*\*Primary Ability \(250\)\*\* \(continued\)/);
  assert.ok(list.indexOf('**Primary Ability') < list.indexOf('**Pokemon 000**'));
  assert.ok(list.indexOf('**Secondary Ability') < list.indexOf('**Pokemon 250**'));
  assert.ok(list.indexOf('**Hidden Ability') < list.indexOf('<:mime:123456789012345678> **Mr. Mime**'));
  assert.ok(list.indexOf('**Other Standard Ability') < list.indexOf('**Pokemon 290**'));
  for (let index = 0; index < 300; index++) {
    assert.ok(list.includes(`**Pokemon ${String(index).padStart(3, '0')}**`));
  }
  for (const page of displayed.slice(1)) {
    assert.ok(page.description.length <= 4000);
    assert.doesNotMatch(JSON.stringify(page), /PokéAPI|PokeAPI/);
    assert.match(page.footer.text, /^Page \d+\/\d+$/);
  }
  assert.match(displayed[1].footer.text, /Page 2\//);

  ctx.fetchPokemonAbilityDetails = async () => ({
    id: 2, name: 'Empty', effect: null, shortEffect: null, pokemon: [],
  });
  displayed.length = 0;
  await ctx.run();
  await handlers.collect({
    user: { id: 'user' }, customId: 'page_next',
    update: async (payload) => { displayed.push(payload.embeds[0].toJSON()); },
  });
  assert.equal(displayed[1].description, 'No Pokémon are currently listed with this ability.');

  ctx.resolvePokemonForm = () => ({ id: 1, name: 'Mr. Mime', form_slug: 'mr-mime' });
  ctx.fetchPokemonAbilities = async () => [
    { name: 'Primary', hidden: false, slot: 1 },
    { name: 'Secondary', hidden: false, slot: 2 },
    { name: 'Hidden', hidden: true, slot: 3 },
  ];
  ctx.getPokemonFormDexNumber = () => 122;
  displayed.length = 0;
  await ctx.run();
  assert.match(displayed[0].description, /<:mime:123456789012345678> \*\*Mr\. Mime\*\*/);
  assert.match(displayed[0].description, /\*\*Primary\*\* — Primary Ability/);
  assert.match(displayed[0].description, /\*\*Secondary\*\* — Secondary Ability/);
  assert.match(displayed[0].description, /\*\*Hidden\*\* — Hidden Ability/);
});

test('move and ability info display both Nidoran names without corrupted text or duplicates', async () => {
  const catalog = require('../data/pokemon-catalog.json');
  const female = catalog.find((pokemon) => pokemon.slug === 'nidoran-f');
  const male = catalog.find((pokemon) => pokemon.slug === 'nidoran-m');
  const move = require('../data/move-info.json').captivate;
  assert.ok(move.learners.includes('Nidoran\u2640'));
  let payload;
  const ctx = vm.createContext({
    command: 'move', args: ['info', 'captivate'], PREFIX: '.', pokemonInfoName,
    findMoveInfo: () => ({ ...move, learners: ['Nidoran\u2640', female.species_name, 'Nidoran\u2642', male.species_name] }),
    isMaxMove: () => false, getTypeEmoji: () => '', EmbedBuilder,
    message: { reply: async (value) => { payload = value; } },
  });
  vm.runInContext(`async function runMove() { ${extract(indexSource,
    "    if ((command === 'moves' || command === 'move') && args[0]?.toLowerCase() === 'info') {",
    "\n    if (command === 'faction' || command === 'fac') {")} }`, ctx);
  await ctx.runMove();
  assert.match(payload.embeds[0].toJSON().description, /Learned by\*\*\nNidoran F Nidoran M$/);

  Object.assign(ctx, {
    command: 'ability', args: ['test'], console,
    resolvePokemonForm: () => null,
    fetchPokemonAbilityDetails: async () => ({ name: 'Test', pokemon: [
      { name: 'nidoran-f', slot: 1 }, { name: 'nidoran-m', slot: 1 },
    ] }),
    db: { prepare: () => ({ all: () => [
      { name: female.species_name, slug: female.slug }, { name: male.species_name, slug: male.slug },
    ] }) },
    getPokemonSpriteEmoji: () => '',
    sendPagedEmbeds: (_message, pages) => { payload = pages.map((page) => page.toJSON()); },
  });
  vm.runInContext(`async function runAbility() { ${extract(indexSource,
    "    if (command === 'ability' || command === 'ab') {",
    "\n    if (command === 'pokemon' || command === 'p') {")} }`, ctx);
  await ctx.runAbility();
  assert.match(payload[1].description, /\*\*Nidoran F\*\*.*\*\*Nidoran M\*\*/);
  assert.doesNotMatch(payload[1].description, /â/);
});

test('Daily Hunt excludes exclusive species, Mythicals and later Legendaries and replaces unfinished ineligible hunts', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_name TEXT, rarity TEXT, generation TEXT, is_default INTEGER, is_mythical INTEGER);
      INSERT INTO pokemon_forms VALUES (1, 'Allowed', 'Legendary', 'generation-iv', 1, 0);
      INSERT INTO pokemon_forms VALUES (2, 'Shard Locked', 'Legendary', 'generation-iv', 1, 0);
      INSERT INTO pokemon_forms VALUES (11, 'Egg Exclusive', 'Common', 'generation-iv', 1, 0);
      INSERT INTO pokemon_forms VALUES (12, 'Special Exclusive', 'Rare', 'generation-iv', 1, 0);
      INSERT INTO pokemon_forms VALUES (13, 'Mythical', 'Legendary', 'generation-i', 1, 1);
      INSERT INTO pokemon_forms VALUES (14, 'Alternate', 'Rare', 'generation-iv', 0, 0);
      CREATE TABLE users (id TEXT PRIMARY KEY, hunt_target_id INTEGER, hunt_target_name TEXT,
        hunt_target_rarity TEXT, hunt_progress INTEGER, hunt_required INTEGER, hunt_completed INTEGER,
        hunt_expires_at INTEGER, hunt_rerolls_left INTEGER);
      INSERT INTO users VALUES ('u', 5, 'Old', 'Legendary', 1, 1, 0, 10000, 0);
    `);
    const insert = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, 1, 0)');
    for (const [id, generation] of [[5, 'generation-v'], [6, 'generation-vi'], [7, 'generation-vii'],
      [8, 'generation-viii'], [9, 'generation-ix']]) insert.run(id, `Gen ${id}`, 'Legendary', generation);
    const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const ctx = vm.createContext({
      db, getUser,
      updateUser: (id, updates) => db.prepare(
        `UPDATE users SET ${Object.keys(updates).map((key) => `${key} = ?`).join(', ')} WHERE id = ?`
      ).run(...Object.values(updates), id),
      SPECIAL_SPAWN_RESERVED_SPECIES: ['Egg Exclusive', 'Special Exclusive'],
      RESEARCH_SHARD_BY_SPECIES: new Map([['shard locked', {}]]),
      EGG_HATCH_POOLS: {}, EGG_RARE_HATCHES: [], SWAP_EXCLUSIVE_SHINIES: [], SWAP_GOLDEN_EXCLUSIVE: '',
      EXPLORE_EXCLUSIVE_SHINY_IDS: new Set(), EXPLORE_GOLDENS: {}, EXPLORE_TYPE_SHINIES: {}, EXPLORE_LEGENDARIES: {},
    });
    vm.runInContext(extract(indexSource, 'const DAILY_HUNT_CONFIG =', '\nfunction formatPercent('), ctx);
    for (let i = 0; i < 20; i++) assert.equal(ctx.chooseDailyHuntTarget().id, 1);
    assert.throws(() => ctx.chooseDailyHuntTarget(1), /No Pokémon are available/);
    for (const id of [5, 6, 7, 8, 9]) {
      db.prepare("UPDATE users SET hunt_target_id = ?, hunt_progress = 1 WHERE id = 'u'").run(id);
      const replaced = ctx.replaceIneligibleDailyHunt('u', getUser('u'), 100);
      assert.equal(replaced.hunt_target_id, 1);
      assert.equal(replaced.hunt_progress, 0);
      assert.equal(replaced.hunt_rerolls_left, 0);
      assert.equal(replaced.hunt_expires_at, 10000);
    }
    for (const [id, rarity] of [[11, 'Common'], [12, 'Rare'], [13, 'Legendary'], [14, 'Rare']]) {
      db.prepare("UPDATE users SET hunt_target_id = ?, hunt_target_rarity = ?, hunt_progress = 1 WHERE id = 'u'")
        .run(id, rarity);
      const replaced = ctx.replaceIneligibleDailyHunt('u', getUser('u'), 100);
      assert.equal(replaced.hunt_target_id, 1, `ineligible target ${id}`);
      assert.equal(replaced.hunt_progress, 0);
      assert.equal(replaced.hunt_rerolls_left, 0);
      assert.equal(replaced.hunt_expires_at, 10000);
    }
    db.prepare(`
      UPDATE users SET hunt_target_id = 2, hunt_target_name = 'Shard Locked',
        hunt_target_rarity = 'Legendary', hunt_completed = 0, hunt_expires_at = 10000
      WHERE id = 'u'
    `).run();
    assert.equal(ctx.replaceIneligibleDailyHunt('u', getUser('u'), 100).hunt_target_id, 1);
    db.prepare("UPDATE users SET hunt_target_id = 9, hunt_completed = 1 WHERE id = 'u'").run();
    assert.equal(ctx.replaceIneligibleDailyHunt('u', getUser('u'), 100).hunt_target_id, 9);
    db.prepare("UPDATE users SET hunt_completed = 0, hunt_expires_at = 99 WHERE id = 'u'").run();
    assert.equal(ctx.replaceIneligibleDailyHunt('u', getUser('u'), 100).hunt_target_id, 9);
    db.prepare("UPDATE users SET hunt_expires_at = ? WHERE id = 'u'").run(Date.now() + 100000);
    vm.runInContext(extract(indexSource, 'function getActiveHuntTarget(', '\nfunction rollSpawn('), ctx);
    db.prepare("UPDATE users SET hunt_target_id = 11, hunt_target_rarity = 'Common' WHERE id = 'u'").run();
    assert.equal(ctx.getActiveHuntTarget('u').id, 1);
    db.prepare("UPDATE users SET hunt_target_id = 9, hunt_target_rarity = 'Legendary' WHERE id = 'u'").run();
    let rewards = 0;
    ctx.incrementUser = () => { rewards++; };
    vm.runInContext(extract(indexSource, 'function recordDailyHuntCatch(', '\nfunction consumeEncounterModifier('), ctx);
    assert.equal(ctx.recordDailyHuntCatch('u', { id: 1 }), null);
    assert.equal(getUser('u').hunt_target_id, 1);
    assert.equal(rewards, 0);
    db.prepare('DELETE FROM pokemon_forms WHERE id = 1').run();
    insert.run(10, 'Common Gen IX', 'Common', 'generation-ix');
    assert.equal(ctx.chooseDailyHuntTarget().id, 10);
    insert.run(15, 'Ordinary', 'Common', 'generation-iv');
    assert.equal(ctx.chooseDailyHuntTarget(10).id, 15);
    assert.equal(ctx.chooseDailyHuntTarget(15).id, 10);
  } finally {
    db.close();
  }
});

test('Daily Hunt excludes every listed Egg, Swap and Explore Pokémon, including variant-only exclusives', () => {
  const explore = require('../exploreData');
  const catalog = require('../data/pokemon-catalog.json');
  const config = vm.runInNewContext(`
    ${extract(indexSource, 'const EGG_HATCH_POOLS =', '\n// Paldea Legendaries')}
    ${extract(indexSource, 'const SWAP_EXCLUSIVE_SHINIES =', '\nconst FISH_EXCLUSIVE_SHINIES')}
    ${extract(indexSource, 'const SWAP_GOLDEN_EXCLUSIVE =', '\nconst FISH_EXCLUSIVE_GOLDENS')}
    ; ({ EGG_HATCH_POOLS, EGG_RARE_HATCHES, SWAP_EXCLUSIVE_SHINIES, SWAP_GOLDEN_EXCLUSIVE })
  `);
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_name TEXT, rarity TEXT, generation TEXT, is_default INTEGER, is_mythical INTEGER);
      CREATE TABLE users (id TEXT PRIMARY KEY, hunt_target_id INTEGER, hunt_target_name TEXT,
        hunt_target_rarity TEXT, hunt_progress INTEGER, hunt_required INTEGER, hunt_completed INTEGER,
        hunt_expires_at INTEGER, hunt_rerolls_left INTEGER);
    `);
    const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const ctx = vm.createContext({
      db, getUser, ...config, SPECIAL_SPAWN_RESERVED_SPECIES: [], RESEARCH_SHARD_BY_SPECIES: new Map(),
      EXPLORE_EXCLUSIVE_SHINY_IDS: explore.EXPLORE_EXCLUSIVE_SHINY_IDS, EXPLORE_GOLDENS: explore.EXPLORE_GOLDENS,
      EXPLORE_TYPE_SHINIES: explore.EXPLORE_TYPE_SHINIES, EXPLORE_LEGENDARIES: explore.EXPLORE_LEGENDARIES,
      updateUser: (id, updates) => db.prepare(
        `UPDATE users SET ${Object.keys(updates).map((key) => `${key} = ?`).join(', ')} WHERE id = ?`
      ).run(...Object.values(updates), id),
    });
    vm.runInContext(extract(indexSource, 'const DAILY_HUNT_CONFIG =', '\nfunction formatPercent('), ctx);
    const insert = db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?)');
    for (const form of catalog.filter((entry) => entry.is_default)) {
      insert.run(form.id, form.species_name, form.rarity, form.generation, form.is_default, form.is_mythical);
    }
    const names = new Set([
      ...Object.values(config.EGG_HATCH_POOLS).flat(), ...config.EGG_RARE_HATCHES.map((entry) => entry.name),
      ...config.SWAP_EXCLUSIVE_SHINIES.map((entry) => entry.name), config.SWAP_GOLDEN_EXCLUSIVE,
    ]);
    const ids = new Set([...explore.EXPLORE_EXCLUSIVE_SHINY_IDS, ...Object.values(explore.EXPLORE_GOLDENS),
      ...Object.values(explore.EXPLORE_TYPE_SHINIES).flat(), ...Object.values(explore.EXPLORE_LEGENDARIES).flat()]);
    const excluded = catalog.filter((form) => form.is_default && (names.has(form.species_name) || ids.has(form.id)));
    assert.ok(excluded.length > 75);
    for (const form of excluded) assert.equal(ctx.isDailyHuntTargetEligible(form), false, form.species_name);
    for (const name of ['Gible', 'Chansey', 'Oddish', 'Goomy', 'Bulbasaur', 'Mareep', 'Regieleki']) {
      assert.ok(excluded.some((form) => form.species_name === name), name);
    }
    for (const name of ['Caterpie', 'Pikachu', 'Ivysaur']) {
      const form = catalog.find((entry) => entry.is_default && entry.species_name === name);
      assert.equal(ctx.isDailyHuntTargetEligible(form), true, name);
    }
    const allowed = new Set([10]);
    db.prepare('DELETE FROM pokemon_forms WHERE id != 10').run();
    for (const form of excluded) insert.run(form.id, form.species_name, form.rarity, form.generation, form.is_default, form.is_mythical);
    for (let i = 0; i < 15; i++) assert.ok(allowed.has(ctx.chooseDailyHuntTarget().id));
    for (const id of [443, 43, 704, 1, 179]) {
      const form = excluded.find((entry) => entry.id === id);
      db.prepare('INSERT OR REPLACE INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('u', id, form.species_name, form.rarity, 1, 1, 0, 10000, 0);
      const replaced = ctx.replaceIneligibleDailyHunt('u', getUser('u'), 100);
      assert.equal(replaced.hunt_target_id, 10, form.species_name);
      assert.equal(replaced.hunt_progress, 0);
      assert.equal(replaced.hunt_rerolls_left, 0);
    }
  } finally {
    db.close();
  }
});

test('replacing an ineligible hunt does not consume an explicit reroll', async () => {
  const previous = { hunt_target_id: 5, hunt_target_rarity: 'Legendary', hunt_required: 1,
    hunt_expires_at: Date.now() + 100000, hunt_rerolls_left: 0 };
  const replacement = { ...previous, hunt_target_id: 1, hunt_target_name: 'Allowed' };
  let reply;
  const ctx = vm.createContext({
    command: 'hunt', args: ['reroll'], PREFIX: '.', userId: 'u',
    getUser: () => previous, replaceIneligibleDailyHunt: () => replacement,
    DAILY_HUNT_CONFIG: { Legendary: { required: 1 } },
    message: { reply: async (value) => { reply = value; } },
  });
  vm.runInContext(`async function run() { ${extract(indexSource,
    "    if (command === 'hunt' || command === 'h' || command === 'target' || command === 'hunts') {",
    "\n    if (command === 'quest' || command === 'q') {")} }`, ctx);
  await ctx.run();
  assert.match(reply, /ineligible Daily Hunt target was replaced.*Allowed/);
  assert.match(reply, /Rerolls remaining: 0/);
});

test('completed Daily Hunts cannot be rerolled into an extra hunt', async () => {
  const completed = {
    hunt_target_id: 1, hunt_target_name: 'Completed', hunt_target_rarity: 'Legendary',
    hunt_required: 1, hunt_progress: 1, hunt_completed: 1,
    hunt_expires_at: Date.now() + 100000, hunt_rerolls_left: 1,
  };
  let reply;
  let updated = false;
  const ctx = vm.createContext({
    command: 'hunt', args: ['reroll'], PREFIX: '.', userId: 'u',
    getUser: () => completed,
    replaceIneligibleDailyHunt: (_id, user) => user,
    updateUser: () => { updated = true; },
    DAILY_HUNT_CONFIG: { Legendary: { required: 1 } },
    message: { reply: async (value) => { reply = value; } },
  });
  vm.runInContext(`async function run() { ${extract(indexSource,
    "    if (command === 'hunt' || command === 'h' || command === 'target' || command === 'hunts') {",
    "\n    if (command === 'quest' || command === 'q') {")} }`, ctx);
  await ctx.run();
  assert.match(reply, /already completed today’s Daily Hunt/);
  assert.equal(updated, false);
});

test('hourly World Bosses queue behind any active boss instead of replacing it', () => {
  const queue = [];
  const savedQueues = [];
  let queueChecks = 0;
  const ctx = vm.createContext({
    getHourlyBossQueue: () => queue,
    saveHourlyBossQueue: (nextQueue) => { queue.splice(0, queue.length, ...nextQueue); savedQueues.push([...nextQueue]); },
    scheduleHourlyBossQueueCheck: () => { queueChecks++; },
    console: { log: () => {} },
  });
  const branch = extract(indexSource, 'if (previousBoss) {', '\n        const boss = db.transaction');
  vm.runInContext(`function handleHourlyBoss(previousBoss, template) { ${branch} return 'spawn'; }`, ctx);

  assert.equal(ctx.handleHourlyBoss({ spawned_by: 'trainer', name: 'User Boss' }, { id: 12, name: 'Hourly Boss' }), undefined);
  assert.deepEqual(savedQueues, [[12]]);
  assert.equal(queueChecks, 1);
  assert.equal(ctx.handleHourlyBoss({ spawned_by: null, name: 'Hourly Boss' }, { id: 13, name: 'Next Boss' }), undefined);
  assert.deepEqual(savedQueues, [[12], [12, 13]]);
  assert.equal(queueChecks, 2);
  assert.equal(ctx.handleHourlyBoss(null, { id: 14 }), 'spawn');
});

test('queued hourly World Bosses wait for defeat and spawn in order', async () => {
  const queue = [1, 2];
  const timers = [];
  const spawned = [];
  const announced = [];
  let active = { id: 99, name: 'Current Boss' };
  const ctx = vm.createContext({
    hourlyBossQueueTimer: null,
    getHourlyBossQueue: () => queue,
    saveHourlyBossQueue: (next) => queue.splice(0, queue.length, ...next),
    getActiveWorldBoss: () => active,
    WORLD_BOSS_POOL: [{ id: 1, name: 'First' }, { id: 2, name: 'Second' }],
    db: { transaction: (callback) => ({ immediate: callback }) },
    spawnWorldBoss: (template) => { active = template; spawned.push(template.name); return template; },
    scheduleWorldBossRegistrationClose: () => {},
    announceWorldBossEverywhere: async (boss) => announced.push(boss.name),
    isEternamaxWorldBoss: () => false,
    console: { log: () => {}, error: () => {} },
    setTimeout: (callback, delay) => {
      assert.equal(delay, 15000);
      const timer = { callback, unref() {} };
      timers.push(timer);
      return timer;
    },
  });
  const branch = extract(indexSource, 'const scheduleHourlyBossQueueCheck =', '\n  scheduleHourlyBossQueueCheck();');
  vm.runInContext(`${branch}\nthis.scheduleHourlyBossQueueCheck = scheduleHourlyBossQueueCheck;`, ctx);
  ctx.scheduleHourlyBossQueueCheck();
  await timers.shift().callback();
  assert.equal(active.name, 'Current Boss');
  assert.deepEqual(queue, [1, 2]);
  assert.deepEqual(spawned, []);
  assert.equal(timers.length, 1);
  active = null;
  await timers.shift().callback();
  assert.deepEqual(queue, [2]);
  assert.deepEqual(spawned, ['First']);
  assert.deepEqual(announced, ['First']);
  assert.equal(timers.length, 1);
  await timers.shift().callback();
  assert.equal(active.name, 'First');
  assert.deepEqual(queue, [2]);
  active = null;
  await timers.shift().callback();
  assert.deepEqual(queue, []);
  assert.deepEqual(spawned, ['First', 'Second']);
  assert.deepEqual(announced, ['First', 'Second']);
  assert.equal(timers.length, 0);
});

test('team give and take select the requested Smeargle variant without equipping its shiny copy', async () => {
  const { getPokemonDexNumbers, getGoldenDexNumber, isGoldenDexNumber, isGoldenFormSupported } = require('../pokemon-dex-numbers');
  const forms = require('../data/pokemon-catalog.json').filter((pokemon) => pokemon.slug === 'smeargle');
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, buddy_catch_id INTEGER);
      INSERT INTO users VALUES ('user', NULL);
      CREATE TABLE pokemon_forms (id INTEGER, species_id INTEGER, species_name TEXT, name TEXT, slug TEXT, is_default INTEGER, rarity TEXT);
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER,
        is_golden INTEGER, in_team INTEGER, team_slot INTEGER, held_item TEXT);
      CREATE TABLE user_items (user_id TEXT, item_name TEXT, amount INTEGER);
      INSERT INTO user_items VALUES ('user', 'Nugget', 8);
      INSERT INTO catches VALUES (1, 'user', 235, 'Smeargle', 0, 0, 1, 1, NULL),
        (2, 'user', 235, 'Smeargle', 1, 0, 1, 2, NULL),
        (3, 'user', 235, 'Smeargle', 0, 1, 0, NULL, NULL);
    `);
    const form = forms[0];
    db.prepare('INSERT INTO pokemon_forms VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(form.id, form.species_id, form.species_name, form.name, form.slug, form.is_default, form.rarity);
    const dexNumbers = getPokemonDexNumbers(forms);
    assert.deepEqual(dexNumbers.get(235), { dexNumber: 235, shinyDexNumber: 1235 });
    const replies = [];
    const ctx = vm.createContext({
      db, userId: 'user', PREFIX: '.', action: 'give',
      message: { reply: (value) => { replies.push(value); return value; } },
      getPokemonDexNumbersForForms: () => dexNumbers, getGoldenDexNumber, isGoldenDexNumber, isGoldenFormSupported,
      assertUserId: () => {}, sortedNameWords: (name) => String(name || '').toLowerCase().split(/\s+/).sort().join(' '),
      findUserItemName: (query) => query.toLowerCase() === 'nugget' ? 'Nugget' : null,
      findBox: () => null, getUserTeam: () => db.prepare('SELECT * FROM catches WHERE in_team = 1').all(),
      getUser: () => ({}), getResearchHeldItemError: () => null,
      teamPokemonLabel: (pokemon) => `${pokemon.is_shiny ? 'Shiny ' : pokemon.is_golden ? 'Golden ' : ''}${pokemon.name}`,
      syncDuplicateCatchState: (userId, catchId) => {
        const row = db.prepare('SELECT * FROM catches WHERE id = ? AND user_id = ?').get(catchId, userId);
        db.prepare('UPDATE catches SET held_item = ? WHERE user_id = ? AND pokemon_id = ? AND is_shiny = ? AND is_golden = ?')
          .run(row.held_item, userId, row.pokemon_id, row.is_shiny, row.is_golden);
      },
      takeUserItem: () => {
        db.prepare('UPDATE user_items SET amount = amount - 1 WHERE user_id = ? AND item_name = ?').run('user', 'Nugget');
        return true;
      },
      addUserItem: () => {
        db.prepare('UPDATE user_items SET amount = amount + 1 WHERE user_id = ? AND item_name = ?').run('user', 'Nugget');
      },
      findEvolutionItem: () => null, findBattleHeldItem: () => null, EVOLUTION_ITEMS: {}, BATTLE_HELD_ITEM_NAMES: new Set(['Nugget']),
      TEAM_MEDALLION_ITEM: 'Team Medallion', FACTION_NON_HOLDABLE_ITEMS: new Set(), VITAMIN_ITEMS: {},
    });
    vm.runInContext(extract(dbSource, 'function findOwnedPokemonRows(', '\nfunction setUserPokemonLockByQuery('), ctx);
    vm.runInContext(extract(dbSource, 'function unholdEvolutionItem(', '\nfunction evolvePokemonWithItem('), ctx);
    vm.runInContext(`async function run(args) {
      ${extract(indexSource, "      if (action === 'take') {", "\n      if (action === 'add' || action === 'remove') {")}
    }`, ctx);
    ctx.findBattleHeldItem = (query) => query.toLowerCase() === 'nugget' ? 'Nugget' : null;
    const run = async (action, ...args) => {
      ctx.action = action;
      await ctx.run([action, ...args]);
      return replies.at(-1);
    };
    const held = () => db.prepare('SELECT id, held_item FROM catches ORDER BY id').all().map((row) => row.held_item);
    const inventory = () => db.prepare('SELECT amount FROM user_items').get().amount;

    for (const [query, expected] of [['235', [1]], ['1235', [2]], ['9235', [3]]]) {
      assert.deepEqual(Array.from(ctx.findUserPokemonMatches('user', query), (row) => row.id), expected, query);
    }
    assert.match(await run('give', 'nugget', '235'), /Gave.*Smeargle/);
    assert.deepEqual(held(), ['Nugget', null, null]);
    assert.equal(inventory(), 7);
    assert.match(await run('give', 'nugget', '235'), /already holding/);
    assert.match(await run('give', 'nugget', 'dex', '235'), /already holding/);
    assert.equal(inventory(), 7);
    assert.match(await run('give', 'nugget', '1235'), /Shiny Smeargle/);
    assert.deepEqual(held(), ['Nugget', 'Nugget', null]);
    assert.match(await run('take', 'nugget', '235'), /Took.*Smeargle/);
    assert.deepEqual(held(), [null, 'Nugget', null]);
    assert.match(await run('give', 'nugget', 'Smeargle'), /Gave.*Smeargle/);
    assert.deepEqual(held(), ['Nugget', 'Nugget', null]);
    assert.match(await run('take', 'nugget', '1235'), /Took.*Smeargle/);
    assert.deepEqual(held(), ['Nugget', null, null]);
    assert.match(await run('give', 'nugget', 'shiny', 'Smeargle'), /Shiny Smeargle/);
    assert.match(await run('give', 'nugget', 'golden', 'Smeargle'), /Golden Smeargle/);
    assert.deepEqual(held(), ['Nugget', 'Nugget', 'Nugget']);
    assert.match(await run('give', 'nugget', '9235'), /already holding/);

    db.prepare('UPDATE catches SET held_item = NULL').run();
    assert.match(await run('give', 'nugget', '2'), /Shiny Smeargle/);
    assert.deepEqual(held(), [null, 'Nugget', null]);
    db.prepare('DELETE FROM catches WHERE id = 1').run();
    assert.match(await run('give', 'nugget', '235'), /don't own/);
    assert.deepEqual(held(), ['Nugget', null]);
    assert.equal(inventory(), 4);
  } finally { db.close(); }
});

test('held-item list groups all owned Pokémon by item and pages without counting shared copies twice', async () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER, held_item TEXT)`);
  const insert = db.prepare('INSERT INTO catches VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 12; i += 1) insert.run('user', i + 1, `Mon${i}`, 0, 0, 'Ability Shield');
  insert.run('user', 1, 'Mon0', 0, 0, 'Ability Shield');
  insert.run('user', 1, 'Mon0', 1, 0, 'Ability Shield');
  insert.run('other', 99, 'Other', 0, 0, 'Ability Shield');
  insert.run('user', 90, 'No item', 0, 0, null);
  for (let i = 0; i < 18; i += 1) insert.run('user', 100 + i, `Pokemon${i}`, 0, 0, `Item ${String(i).padStart(2, '0')}`);
  const handlers = {};
  let initial;
  const sent = {
    createMessageComponentCollector: () => ({ on: (event, handler) => { handlers[event] = handler; } }),
    edit: async () => {},
  };
  const message = {
    author: { id: 'user', displayAvatarURL: () => 'https://example.com/avatar.png' },
    reply: async (payload) => { initial = payload; return sent; },
  };
  const ctx = vm.createContext({
    db, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    ComponentType: { Button: 2 }, PREFIX: '.', console,
    getItemEmoji: () => '🎁',
    getPokemonSpriteEmoji: (pokemon) => pokemon.name === 'Mon1' ? '' : `:${pokemon.name}:`,
  });
  vm.runInContext(extract(indexSource, 'async function showHeldItemList(', '\nconst autospawnStates'), ctx);
  await ctx.showHeldItemList(message, 'user');
  const first = initial.embeds[0].toJSON();
  assert.equal(first.author.name, "Your Pokémon's Held Items");
  assert.equal(first.fields.length, 18);
  assert.match(first.fields[0].name, /Ability Shield \(13\)/);
  assert.match(first.fields[0].value, /Showing 10 of 13 Pokémon/);
  assert.match(first.fields[0].value, /Mon1/);
  assert.match(first.footer.text, /Page 1\/2/);
  let denied;
  await handlers.collect({ user: { id: 'other' }, reply: async (payload) => { denied = payload; } });
  assert.equal(denied.ephemeral, true);
  let updated;
  await handlers.collect({
    user: { id: 'user' }, customId: 'helditems:next',
    update: async (payload) => { updated = payload; },
  });
  assert.equal(updated.embeds[0].toJSON().fields.length, 1);
  assert.match(updated.embeds[0].toJSON().footer.text, /Page 2\/2/);
  db.close();
});

test('held-item list handles empty collections separately from favorite-team listing', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE catches (user_id TEXT, pokemon_id INTEGER, name TEXT, is_shiny INTEGER, is_golden INTEGER, held_item TEXT)');
  let payload;
  const ctx = vm.createContext({ db, EmbedBuilder, PREFIX: '.', getItemEmoji: () => '', getPokemonSpriteEmoji: () => '' });
  vm.runInContext(extract(indexSource, 'async function showHeldItemList(', '\nconst autospawnStates'), ctx);
  await ctx.showHeldItemList({
    author: { displayAvatarURL: () => 'https://example.com/avatar.png' },
    reply: async (value) => { payload = value; return {}; },
  }, 'user');
  assert.match(payload.embeds[0].toJSON().description, /None of your Pokémon/);
  assert.equal(payload.components.length, 0);
  assert.match(indexSource, /action === 'list' && args\[1\]\?\.toLowerCase\(\) === 'items' && args\.length === 2/);
  assert.match(indexSource, /if \(command === 't'\) command = 'team'/);
  db.close();
});

test('new accounts start the seven-day clock and only actual catches count toward transfers', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, joined_at INTEGER DEFAULT 0, transfer_account_created_at INTEGER NOT NULL DEFAULT 0,
      transfer_wild_catches INTEGER NOT NULL DEFAULT 0, total_catches INTEGER NOT NULL DEFAULT 0,
      shiny_catches INTEGER NOT NULL DEFAULT 0, buddy_catch_id INTEGER);
    INSERT INTO users (id) VALUES ('legacy');
    CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, species_id INTEGER);
    INSERT INTO pokemon_forms VALUES (1, 25);
    CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, name TEXT, rarity TEXT, is_shiny INTEGER,
      is_golden INTEGER, level INTEGER, hp_iv INTEGER, atk_iv INTEGER, def_iv INTEGER, spa_iv INTEGER, spdef_iv INTEGER,
      spd_iv INTEGER, hp INTEGER, max_hp INTEGER, atk INTEGER, def INTEGER, spd INTEGER, in_team INTEGER, team_slot INTEGER,
      moves TEXT, caught_ball TEXT, counted_as_catch INTEGER NOT NULL DEFAULT 1);
  `);
  const now = 1800000000000;
  const ctx = vm.createContext({
    db, legacyUserIdColumn: false, Date: class extends Date { static now() { return now; } },
    incrementableUserFields: new Set(['total_catches', 'shiny_catches', 'transfer_wild_catches']),
    calculateStat: () => 10, getSpeciesLearnset: () => [], syncNewCatchState: () => {}, recordPokemonSeen: () => {},
  });
  vm.runInContext(extract(dbSource, 'function assertUserId(', '\n// One-time fix: joined_at'), ctx);
  vm.runInContext(extract(dbSource, 'function incrementUser(', '\nfunction grantGlobalUserReward('), ctx);
  vm.runInContext(extract(dbSource, 'function saveCatch(', '\n// abilityBoost:'), ctx);
  assert.equal(ctx.getUser('legacy').transfer_account_created_at, 0);
  assert.equal(ctx.getUser('new').transfer_account_created_at, now);
  ctx.saveCatch('new', { id: 1, name: 'Pikachu' }, false, false);
  assert.equal(ctx.getUser('new').transfer_wild_catches, 0);
  ctx.saveCatch('new', { id: 1, name: 'Pikachu' }, false, true);
  assert.equal(ctx.getUser('new').transfer_wild_catches, 1);
  ctx.saveCatch('new', { id: 1, name: 'Pikachu' }, false, true, false, 'mb', false);
  assert.equal(ctx.getUser('new').transfer_wild_catches, 1);
  ctx.saveCatch('new', { id: 1, name: 'Shiny Mewtwo', rarity: 'Legendary' }, true, false, false, null, false, false);
  assert.equal(ctx.getUser('new').total_catches, 3);
  assert.equal(ctx.getUser('new').shiny_catches, 0);
  assert.equal(db.prepare('SELECT counted_as_catch FROM catches WHERE name = ?').get('Shiny Mewtwo').counted_as_catch, 0);
  db.close();
});

test('claiming a gifted shiny legendary adds it to the box without recording it as seen', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE pokemon_gifts (
      id INTEGER PRIMARY KEY, recipient_id TEXT, sender_id TEXT, sender_catch_id INTEGER, pokemon_id INTEGER, name TEXT, rarity TEXT,
      is_shiny INTEGER, is_golden INTEGER, caught_ball TEXT
    );
    CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT);
    INSERT INTO catches VALUES (7, 'sender');
    INSERT INTO pokemon_gifts VALUES (1, 'recipient', 'sender', 7, 150, 'Mewtwo', 'Legendary', 1, 0, 'mb');
    CREATE TABLE pokemon_gift_history (gift_id INTEGER PRIMARY KEY, claimed_at TEXT);
  `);
  const saveCalls = [];
  const seen = [];
  const ctx = vm.createContext({
    db,
    assertUserId: () => {},
    saveCatchStateSnapshot: () => {},
    saveCatch: (...args) => { saveCalls.push(args); return 42; },
    rebaseTransferredPokemon: () => {},
    syncNewCatchState: () => {},
    recordPokemonSeen: (...args) => seen.push(args),
  });
  vm.runInContext(
    extract(dbSource, 'function getUserGifts(', '\n// Claims pending gifts')
      + '\n' + extract(dbSource, 'function claimPokemonGifts(', '\nconst BASE_MARKET_LISTING_LIMIT'),
    ctx
  );

  ctx.claimPokemonGifts('recipient');

  assert.equal(saveCalls.length, 1);
  assert.deepEqual(saveCalls[0].slice(2), [true, false, false, 'mb', false, false]);
  assert.deepEqual(seen, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM pokemon_gifts').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catches WHERE id = 7').get().count, 0);
  db.close();
});

test('gifted shinies and legendaries are excluded from caught stats', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE catches (
      user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER, rarity TEXT, counted_as_catch INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO catches VALUES
      ('trainer', 150, 1, 'Legendary', 1),
      ('trainer', 150, 1, 'Legendary', 0);
  `);
  const user = {
    total_catches: 0, unique_caught_base: 0, shiny_catches: 0, legendaries_caught: 0,
  };
  const ctx = vm.createContext({
    db,
    getUser: () => user,
    assertUserId: () => {},
  });
  vm.runInContext(extract(dbSource, 'function getUserStatsSummary(', '\ntry {'), ctx);

  const summary = ctx.getUserStatsSummary('trainer');

  assert.deepEqual(
    [summary.lifetimeCaught, summary.shiniesCaught, summary.legendariesCaught],
    [1, 1, 1]
  );
  db.close();
});

test('received Pokémon in trades count toward lifetime, Shiny, and Legendary stats', () => {
  const increments = [];
  const ctx = vm.createContext({
    assertUserId: () => {},
    incrementUser: (userId, fields) => increments.push({ userId, fields }),
  });
  vm.runInContext(
    extract(dbSource, 'function recordPokemonTradeStats(', '\n// abilityBoost:'),
    ctx
  );

  ctx.recordPokemonTradeStats('recipient', { rarity: 'Legendary', is_shiny: 1 });
  ctx.recordPokemonTradeStats('recipient', { rarity: 'Common', is_shiny: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(increments)), [
    { userId: 'recipient', fields: { total_catches: 1, shiny_catches: 1, legendaries_caught: 1 } },
    { userId: 'recipient', fields: { total_catches: 1, shiny_catches: 0, legendaries_caught: 0 } },
  ]);
  assert.match(indexSource, /recordPokemonTradeStats\(targetUser\.id, yourMon\)/);
  assert.match(indexSource, /recordPokemonTradeStats\(userId, theirMon\)/);
  assert.match(indexSource, /recordPokemonTradeStats\(move\.to, pokemon\)/);
});

test('transfer eligibility uses 500 wild catches or exactly seven days for both players', () => {
  const now = 1800000000000;
  const week = 7 * 24 * 60 * 60 * 1000;
  const users = {
    legacy: { transfer_account_created_at: 0, transfer_wild_catches: 0 },
    young: { transfer_account_created_at: now - week + 1, transfer_wild_catches: 499, total_catches: 9999 },
    old: { transfer_account_created_at: now - week, transfer_wild_catches: 0 },
    caught: { transfer_account_created_at: now, transfer_wild_catches: 500 },
  };
  const ctx = vm.createContext({ getUser: (id) => users[id] });
  vm.runInContext(extract(indexSource, 'const TRANSFER_MIN_CATCHES', '\nasync function handleNameTrade('), ctx);
  assert.equal(ctx.getTransferEligibilityError(['legacy', 'caught'], now), null);
  assert.equal(ctx.getTransferEligibilityError(['old', 'caught'], now), null);
  const error = ctx.getTransferEligibilityError(['caught', 'young'], now);
  assert.match(error, /<@young>: 499\/500 wild catches/);
  assert.match(error, /7 days/);
  assert.equal(ctx.getTransferEligibilityError(['young'], now + 1), null);
});

test('trades and Pokémon gifts reject ineligible accounts, but fun-item gifts remain available', async () => {
  const reason = '❌ eligibility denied';
  const target = { id: 'target', bot: false };
  let eligibilityChecks = 0;
  const message = {
    mentions: { users: { first: () => target } },
    reply: async (value) => value,
  };
  const ctx = vm.createContext({
    getTransferEligibilityError: () => {
      eligibilityChecks += 1;
      return reason;
    },
    client: { users: { fetch: async () => target } },
    getGiftTarget: () => 'target', PREFIX: '.',
    parseAmount: Number,
    FUN_ITEM_EMOJIS: { Candy: '🍬' },
    takeUserItem: () => true,
    addUserItem: () => [],
    announceQuestCompletions: () => {},
    db: { transaction: (callback) => ({ immediate: callback }) },
  });
  vm.runInContext(extract(indexSource, 'async function handleGift(', '\nasync function handleTrade('), ctx);
  vm.runInContext(extract(indexSource, 'async function handleTrade(', '\nasync function '), ctx);
  for (const args of [['@target', 'pikachu', 'eevee'], ['@target', '-m'], ['@target', 'pikachu']]) {
    assert.equal((await ctx.handleTrade(message, 'sender', args)).content, reason);
  }
  assert.equal((await ctx.handleGift(message, 'sender', ['@target', 'pikachu'])).content, reason);
  const giveSource = extract(indexSource, "    if (command === 'give') {", '\n  } catch (error) {');
  vm.runInContext(`async function handleGive(message, userId, args) { const command = 'give'; ${giveSource} }`, ctx);
  ctx.EMOJIS = { pokecoin: 'coin', patreonToken: 'token' };
  const checksBeforeGive = eligibilityChecks;
  assert.equal((await ctx.handleGive(message, 'sender', ['coins', '5'])).content, reason);
  assert.equal((await ctx.handleGive(message, 'sender', ['tokens', '5'])).content, reason);
  assert.match((await ctx.handleGive(message, 'sender', ['Candy', '5'])).content, /You gave \*\*5x Candy\*\*/);
  assert.equal(eligibilityChecks, checksBeforeGive + 2);
});

test('.give limits PokéCoins to 50 million per transfer without restricting tokens or items', async () => {
  const { parseAmount } = require('../amounts');
  const target = { id: 'target', bot: false };
  const users = {
    sender: { coins: 200_000_000, patreon_tokens: 100_000_000 },
    target: { coins: 0, patreon_tokens: 0 },
  };
  const ctx = vm.createContext({
    PREFIX: '.', EMOJIS: { pokecoin: 'coin', patreonToken: 'token' }, parseAmount,
    FUN_ITEM_EMOJIS: { Candy: 'candy' },
    getUser: (id) => users[id],
    incrementUser: (id, changes) => {
      for (const [field, value] of Object.entries(changes)) users[id][field] += value;
    },
    getTransferEligibilityError: () => null,
    takeUserItem: () => true, addUserItem: () => [], announceQuestCompletions: () => {},
    db: { transaction: (callback) => ({ immediate: callback }) },
  });
  const source = extract(indexSource, "    if (command === 'give') {", '\n  } catch (error) {');
  vm.runInContext(`async function handleGive(message, userId, args) { const command = 'give'; ${source} }`, ctx);
  const message = { mentions: { users: { first: () => target } }, reply: async (value) => value };
  for (const args of [['coins', '50000001'], ['50.000001m'], ['pokecoins', '1b']]) {
    const result = await ctx.handleGive(message, 'sender', args);
    assert.match(result, /50,000,000.*\.trade/);
    assert.equal(users.sender.coins, 200_000_000);
    assert.equal(users.target.coins, 0);
  }
  assert.match((await ctx.handleGive(message, 'sender', ['coins', '50m'])).content, /50,000,000 PokéCoins/);
  assert.equal(users.sender.coins, 150_000_000);
  assert.equal(users.target.coins, 50_000_000);
  assert.match((await ctx.handleGive(message, 'sender', ['49,999,999'])).content, /49,999,999 PokéCoins/);
  assert.equal(users.target.coins, 99_999_999);
  assert.match((await ctx.handleGive(message, 'sender', ['tokens', '60m'])).content, /60,000,000x Patreon/);
  assert.equal(users.target.patreon_tokens, 60_000_000);
  assert.match((await ctx.handleGive(message, 'sender', ['Candy', '60m'])).content, /60,000,000x Candy/);
});

test('Pokémon transfer paths do not count as fun-item quest progress', () => {
  const transferFlows = [
    extract(indexSource, 'async function handleNameTrade(', '\nconst MULTI_TRADE_MAX_SPECIES'),
    extract(indexSource, 'async function handleGift(', '\nasync function handleTrade('),
    extract(indexSource, 'function executeMultiTrade(', '\nasync function handleMultiTrade('),
  ];
  for (const flow of transferFlows) {
    assert.doesNotMatch(flow, /addUserItem|advanceQuestProgress/);
  }
  assert.doesNotMatch(
    extract(dbSource, 'function recordPokemonTradeStats(', '\n// abilityBoost:'),
    /itemCounts|advanceQuestProgress/
  );
});

test('multi-trade rechecks eligibility before moving balances or Pokémon', () => {
  const db = new Database(':memory:');
  const ctx = vm.createContext({ db, getTransferEligibilityError: () => 'not eligible' });
  vm.runInContext(extract(indexSource, 'function executeMultiTrade(', '\nasync function handleMultiTrade('), ctx);
  assert.equal(ctx.executeMultiTrade({ sides: [{ user: { id: 'one' } }, { user: { id: 'two' } }] }), 'not eligible');
  db.close();
});
