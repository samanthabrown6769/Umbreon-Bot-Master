const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const battle = require('../battle-effects');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function mon(name) {
  return { name, types: ['normal'], hp: 100, max_hp: 100, atk: 50, def: 50, spd: 50, level: 1 };
}

function move(name = 'Tackle', power = 40) {
  return { name, type: 'normal', category: power ? 'physical' : 'status', power, accuracy: 100 };
}

function fieldContext(player, enemy) {
  return {
    player, enemy, field: battle.createField(), log: [], turn: 1, party: { player: [player], enemy: [enemy] },
    typeEff: () => 1, calc: () => 10,
  };
}

test('ordinary battle Substitute absorbs damage, breaks without spillover, and clears on switching except Baton Pass', () => {
  const player = mon('Player');
  const enemy = mon('Enemy');
  player.ability = 'Shell Armor';
  const ctx = fieldContext(player, enemy);
  const playerActor = { mon: player, side: 'player' };
  const enemyActor = { mon: enemy, side: 'enemy' };
  const log = [];
  const say = (text) => log.push(text);
  battle.performMove(ctx, playerActor, enemyActor, move('Substitute', 0), say);
  assert.equal(player.hp, 75);
  assert.equal(battle.fx(player).sub, 25);
  for (const remaining of [15, 5, 0]) {
    battle.performMove(ctx, enemyActor, playerActor, move(), say);
    assert.equal(player.hp, 75);
    assert.equal(battle.fx(player).sub, remaining);
  }
  assert.match(log.at(-1), /substitute took \*\*5\*\* damage and faded/);
  battle.performMove(ctx, enemyActor, playerActor, move(), say);
  assert.equal(player.hp, 65);
  battle.fx(player).sub = 10;
  const baton = battle.takeBatonState(player);
  battle.onSwitchOut(ctx, player, 'player');
  assert.equal(battle.fx(player).sub, 0);
  battle.giveBatonState(enemy, baton);
  assert.equal(battle.fx(enemy).sub, 10);
  battle.onSwitchOut(ctx, enemy, 'enemy');
  assert.equal(battle.fx(enemy).sub, 0);
});

test('counter and delayed attacks cannot bypass Substitute', () => {
  const player = mon('Player');
  const enemy = mon('Enemy');
  const ctx = fieldContext(player, enemy);
  const playerActor = { mon: player, side: 'player' };
  const enemyActor = { mon: enemy, side: 'enemy' };
  const log = [];
  battle.fx(enemy).sub = 5;
  battle.fx(player).lastHit = { dmg: 10, physical: true };
  battle.performMove(ctx, playerActor, enemyActor, move('Counter', 0), (text) => log.push(text));
  assert.equal(enemy.hp, 100);
  assert.equal(battle.fx(enemy).sub, 0);
  assert.match(log.at(-1), /substitute took \*\*5\*\* damage and faded/);
  battle.fx(enemy).sub = 15;
  battle.performMove(ctx, playerActor, enemyActor, move('Future Sight', 120), (text) => log.push(text));
  ctx.field.sides.enemy.futureAttack.turns = 1;
  battle.endOfTurn(ctx);
  assert.equal(enemy.hp, 100);
  assert.equal(battle.fx(enemy).sub, 5);
  assert.match(ctx.log.at(-1), /substitute took \*\*10\*\* damage/);
});

test('World Boss move sets stay locked for a selected Pokémon while held items still refresh', () => {
  const initialMoves = [move('Tackle'), move('Quick Attack')];
  const pokemon = { id: 1, name: 'Player', held_item: 'Life Orb' };
  const state = { pokemon, moves: initialMoves, types: ['normal'], battle: { mon: { moves: initialMoves, held_item: 'Life Orb' } } };
  const fresh = { ...pokemon, held_item: 'Life Orb', moves: '["flamethrower"]' };
  const ctx = vm.createContext({
    getWorldBossTeamMoves: () => [{ types: ['normal'], moves: [move('Flamethrower')] }],
  });
  vm.runInContext(extract('function refreshWorldBossEquipment(', '\nfunction getWorldBossPokemonButtonEmoji('), ctx);
  assert.equal(ctx.refreshWorldBossEquipment(state, [fresh]), false);
  assert.equal(state.moves, initialMoves);
  assert.equal(state.battle.mon.moves, initialMoves);
  assert.equal(state.pokemon, fresh);
  fresh.held_item = 'Choice Band';
  assert.equal(ctx.refreshWorldBossEquipment(state, [{ ...fresh, held_item: 'Choice Scarf' }]), true);
  assert.equal(state.moves, initialMoves);
  assert.equal(state.battle.mon.moves, initialMoves);
  assert.equal(state.battle.mon.held_item, 'Choice Scarf');
  const afterSwitch = { pokemon: fresh, moves: initialMoves, types: ['normal'] };
  assert.equal(ctx.refreshWorldBossEquipment(afterSwitch, [fresh]), false);
  assert.equal(afterSwitch.moves, initialMoves);
});

test('World Boss repeated turns reuse locked moves without regenerating or querying the learnset', () => {
  const locked = [move('Tackle')];
  const pokemon = { id: 1, team_slot: 1, pokemon_id: 25, form_species_id: 25, form_types: '["normal"]' };
  let generated = 0;
  const ctx = vm.createContext({
    getEquippedBattleMoves: () => { generated += 1; return [move('Flamethrower')]; },
    getBattleTypes: () => ['normal'], isWorldBossMoveAllowed: () => true,
  });
  vm.runInContext(extract('function getWorldBossTeamMoves(', '\n// Re-reads the Pokémon'), ctx);
  for (let i = 0; i < 15; i++) {
    assert.equal(ctx.getWorldBossTeamMoves([pokemon], locked)[0].moves, locked);
  }
  assert.equal(generated, 0);
  assert.equal(ctx.getWorldBossTeamMoves([pokemon])[0].moves[0].name, 'Flamethrower');
  assert.equal(generated, 1);
});

test('World Boss OHKO moves are excluded from player and boss lists without affecting ordinary battles', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extract('const WORLD_BOSS_OHKO_MOVES =', '\nfunction getWorldBossTeamMoves('), ctx);
  const ohko = ['Fissure', 'Guillotine', 'Horn Drill', 'Sheer Cold'];
  for (const name of ohko) {
    assert.equal(ctx.isWorldBossMoveAllowed(name), false, name);
    assert.equal(ctx.isWorldBossMoveAllowed({ name, power: 0 }), false, name);
    assert.equal(ctx.isWorldBossMoveAllowed({ name, power: 0 }, { name: 'Charizard Gmax' }), false, name);
  }
  assert.equal(ctx.isWorldBossMoveAllowed({ name: 'Custom OHKO', ohko: true }), false);
  for (const boss of [
    { name: 'Gengar Gmax' }, { name: 'Shiny Gengar Gmax' }, { name: 'Gigantamax Gengar' }, { id: 110202 },
    { name: 'Eternatus-Eternamax' }, { name: 'Shiny Eternatus Eternamax' }, { formSlug: 'eternatus-eternamax' },
    { id: 110190 }, { name: 'Charizard Gmax' }, { name: 'Other Boss' },
  ]) {
    assert.equal(ctx.isWorldBossMoveAllowed('Perish Song', boss), false);
    assert.equal(ctx.isWorldBossMoveAllowed('Substitute', boss), false);
    assert.equal(ctx.isWorldBossMoveAllowed('Protect', boss), true);
  }
  assert.equal(ctx.isWorldBossMoveAllowed('Perish Song'), true);
  assert.equal(ctx.isWorldBossMoveAllowed('Substitute'), true);
  assert.equal(ctx.isWorldBossMoveAllowed('Tackle'), true);

  const learnset = ['fissure', 'guillotine', 'horn-drill', 'sheer-cold', 'tackle', 'shadow-ball', 'substitute', 'perish-song'];
  const moveData = Object.fromEntries(learnset.map((name) => [name, { name, power: name === 'tackle' ? 40 : 0 }]));
  const pokemon = { id: 1, moves: JSON.stringify(learnset.slice(0, 4)) };
  Object.assign(ctx, {
    restrictStyleExclusiveMoves: (moves) => moves, getSpeciesLearnset: () => learnset,
    getAdditionalPokemonMoves: () => [], getGigantamaxMoves: () => [], getPokemonMove: (name) => moveData[name],
  });
  vm.runInContext(extract('function getEquippedBattleMovesBase(', '\nconst GAUNTLET_POKEMON_IDS'), ctx);
  assert.deepEqual(Array.from(ctx.getEquippedBattleMovesBase(pokemon, 1), (entry) => entry.name), learnset.slice(0, 4));
  assert.deepEqual(Array.from(ctx.getEquippedBattleMovesBase(pokemon, 1, null, ctx.isWorldBossMoveAllowed),
    (entry) => entry.name), ['tackle', 'shadow-ball', 'substitute', 'perish-song']);
});

test('all World Boss move generation filters banned moves before selecting the raid set', () => {
  const ctx = vm.createContext({
    battleFx: battle, WORLD_BOSS_POOL: [
      { id: 1, name: 'Gengar Gmax', formId: 10202 },
      { id: 2, name: 'Eternatus-Eternamax', formId: 10190 },
      { id: 3, name: 'Charizard Gmax', formId: 10196 },
    ],
    db: { prepare: () => ({ get: (id) => ({ id, species_id: id }) }) },
    getSpeciesLearnset: () => ['fissure', 'tackle', 'shadow-ball', 'flamethrower', 'perish-song', 'substitute', 'protect'],
    getPokemonMove: (name) => ({
      name: { fissure: 'Fissure', tackle: 'Tackle', 'shadow-ball': 'Shadow Ball', flamethrower: 'Flamethrower',
        'perish-song': 'Perish Song', substitute: 'Substitute', protect: 'Protect' }[name],
      power: ['tackle', 'shadow-ball', 'flamethrower'].includes(name) ? 80 : 0,
    }),
    buildEnemyMoves: battle.buildEnemyMoves, getWorldBossMoveRoll: () => 0,
  });
  vm.runInContext(extract('const WORLD_BOSS_OHKO_MOVES =', '\nfunction getWorldBossTeamMoves('), ctx);
  const block = extract('    if (!bs.boss.moves) {', '\n    if (!bs.boss.moves.length)');
  vm.runInContext(extract('const worldBossEnemyMoves =', '\nfunction runWorldBossCounterattack('), ctx);
  vm.runInContext(`function roll(bs, playerState, currentBoss) { ${block} return bs.boss.moves; }`, ctx);
  for (const name of ['Gengar Gmax', 'Eternatus-Eternamax', 'Charizard Gmax']) {
    const sharedBoss = {};
    const boss = { name, id: ctx.WORLD_BOSS_POOL.find((entry) => entry.name === name).id };
    const moves = ctx.roll({ boss: {} }, { teamStates: { sharedBoss } }, boss);
    assert.deepEqual(Array.from(moves, (move) => move.name), ['Tackle', 'Shadow Ball', 'Flamethrower', 'Protect'], name);
    assert.equal(sharedBoss.moves, moves);
    assert.equal(ctx.roll({ boss: {} }, { teamStates: { sharedBoss: {} } }, boss), moves);
  }
});

function raidContext(extra = {}) {
  const math = Object.create(Math);
  math.random = () => 0.5;
  return vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [], WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1,
    WORLD_BOSS_DEFENSE_MULTIPLIER: 3, typeEffectiveness: () => 1, isPlateItem: () => false,
    getHeldItemMoveType: (_name, type) => type, getHeldItemDamageMultiplier: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(), worldBossDefenceDrops: new Map(),
    EMOJIS: {}, ...extra,
  });
}

test('World Boss damaging moves use the fight snapshot, not a freshly equipped move', () => {
  const player = { ...mon('Player'), id: 1, team_slot: 1 };
  const boss = { id: 42, name: 'Boss', types: ['normal'] };
  const initialMove = move('Tackle');
  const freshMove = move('Flamethrower');
  const damage = [];
  const ctx = raidContext({
    getWorldBossTeamMoves: () => [{ teamIndex: 0, pokemon: player, types: ['normal'], moves: [freshMove] }],
    applyWorldBossDamage: (_user, _boss, amount) => {
      damage.push(amount);
      return { damage: amount, defeated: false, boss };
    },
  });
  vm.runInContext(extract('function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), ctx);
  const attack = ctx.runWorldBossMove('trainer', [player], boss, 0, 0, 1, player, boss, null, [initialMove]);
  assert.equal(attack.error, undefined);
  assert.match(attack.battleLog[0], /Tackle/);
  assert.doesNotMatch(attack.battleLog[0], /Flamethrower/);
  assert.equal(damage.length, 1);
  assert.equal(ctx.runWorldBossMove('trainer', [player], boss, 0, 1, 1, player, boss, null, [initialMove]).error, 'invalid_move');
  assert.equal(damage.length, 1);
});

test('the World Boss attack handler passes the locked moves to damage resolution', () => {
  const lockedMoves = [move('Tackle')];
  const chosenMove = lockedMoves[0];
  const playerState = { pokemon: { team_slot: 1 }, moves: lockedMoves };
  let received;
  const ctx = vm.createContext({
    playerState, chosenMove, battleFx: battle, damageMult: 1, playerId: 'trainer', currentBoss: {},
    bs: { mon: {}, boss: {} }, turnLog: [], worldBossCtx: () => ({}),
    runWorldBossMove: (...args) => { received = args; return {}; },
  });
  vm.runInContext(extract('        const effectiveMoveIndex = playerState.moves.findIndex(', '\n        if (!attack.error && attack.damage > 0'), ctx);
  assert.equal(received[4], 0);
  assert.equal(received[9], lockedMoves);
});

test('World Boss Substitute absorbs player damage and breaks before the next hit reaches boss HP', () => {
  const player = { ...mon('Player'), id: 1, team_slot: 1 };
  const boss = { ...mon('Boss'), id: 42 };
  const damage = [];
  const attackMove = move('Acid Spray');
  const ctx = raidContext({
    getWorldBossTeamMoves: () => [{ teamIndex: 0, pokemon: player, types: ['normal'], moves: [attackMove] }],
    applyWorldBossDamage: (_user, _boss, amount) => {
      damage.push(amount);
      return { damage: amount, defeated: false, boss };
    },
  });
  vm.runInContext(extract('function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), ctx);
  const run = () => ctx.runWorldBossMove('trainer', [player], boss, 0, 0, 1, player, boss, null, [attackMove]);
  const hit = run().damage;
  damage.length = 0;
  ctx.worldBossDefenceDrops.clear();
  battle.fx(boss).sub = hit + 5;
  assert.equal(run().damage, 0);
  assert.equal(battle.fx(boss).sub, 5);
  assert.equal(damage.length, 0);
  assert.equal(ctx.worldBossDefenceDrops.size, 0);
  const broken = run();
  assert.equal(broken.damage, 0);
  assert.equal(battle.fx(boss).sub, 0);
  assert.match(broken.battleLog[0], /substitute took \*\*5\*\* damage and faded/);
  assert.equal(damage.length, 0);
  assert.equal(ctx.worldBossDefenceDrops.size, 0);
  assert.equal(run().damage, hit);
  assert.deepEqual(damage, [hit]);
  assert.equal(ctx.worldBossDefenceDrops.get('42:trainer').spdef, -2);
});

test('World Boss counterattacks damage and break the player Substitute without hurting the Pokémon', () => {
  const player = mon('Player');
  const boss = { ...mon('Boss'), id: 42 };
  boss.moves = [move()];
  const bs = { mon: player, boss, field: battle.createField(), turn: 1 };
  const state = { hp: 100 };
  const math = Object.create(Math);
  math.random = () => 0.1;
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_COUNTER_DAMAGE_MULTIPLIER: 1,
    worldBossCtx: (_bs, log) => ({ ...fieldContext(player, boss), field: bs.field, log }),
    chooseEnemyMove: () => boss.moves[0], typeEffectiveness: () => 1, calculateMoveDamage: () => 10,
    getActiveWorldBoss: () => null,
  });
  vm.runInContext(extract('function runWorldBossCounterattack(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  battle.fx(player).sub = 15;
  const run = () => {
    const attack = { defeated: false, battleLog: [] };
    ctx.runWorldBossCounterattack(bs, state, boss, attack, 'trainer', boss);
    return attack.battleLog;
  };
  assert.match(run().at(-1), /substitute took \*\*10\*\* damage/);
  assert.equal(state.hp, 100);
  assert.equal(battle.fx(player).sub, 5);
  assert.match(run().at(-1), /substitute took \*\*5\*\* damage and faded/);
  assert.equal(state.hp, 100);
  assert.equal(battle.fx(player).sub, 0);
  assert.match(run().at(-1), /counterattacked.*\*\*10\*\* damage/);
  assert.equal(state.hp, 90);
});

test('World Boss moves stay fixed across switches, trainers, and forfeits, and only their actual effects change Special Defense', () => {
  const moves = require('../data/pokemon-moves.json').moves;
  const pool = [
    { id: 1, name: 'Butterfree Gmax', baseHp: 100, baseAtk: 50, baseDef: 50, baseSpd: 50 },
    { id: 2, name: 'Grimmsnarl Gmax', baseHp: 100, baseAtk: 50, baseDef: 50, baseSpd: 50 },
  ];
  const learnsets = {
    1: require('../data/pokemon-moves.json').learnsets['12'],
    2: require('../data/pokemon-moves.json').learnsets['861'],
  };
  const math = Object.create(Math);
  math.random = () => 0.1;
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: pool, WORLD_BOSS_DUMMY_HP: 1600,
    WORLD_BOSS_DEFENSE_MULTIPLIER: 3, WORLD_BOSS_COUNTER_DAMAGE_MULTIPLIER: 1,
    db: { prepare: (sql) => ({ get: (id) => sql.includes('SELECT types')
      ? { types: '["normal"]' } : { species_id: id } }) },
    createBattleField: battle.createField, combatStats: () => ({ atk: 100, def: 50, spd: 50 }),
    getSpeciesLearnset: (id) => learnsets[id], getPokemonMove: (name) => moves[name], buildEnemyMoves: battle.buildEnemyMoves,
    worldBossCtx: (bs, log) => ({ ...fieldContext(bs.mon, bs.boss), field: bs.field, log, turn: bs.turn, worldBoss: true }),
    chooseEnemyMove: (boss) => boss.moves.find((entry) => entry.name === ctx.selectedMove) || boss.moves[0],
    typeEffectiveness: () => 1, calculateMoveDamage: () => 10, getActiveWorldBoss: () => null,
  });
  vm.runInContext(extract('const WORLD_BOSS_OHKO_MOVES =', '\nfunction getWorldBossTeamMoves('), ctx);
  vm.runInContext(extract('function getWorldBossBattle(', '\nfunction worldBossCtx('), ctx);
  vm.runInContext(extract('function getWorldBossMoveRoll(', '\nconst WORLD_BOSS_PROGRESS_INTERVAL_MS'), ctx);
  const findRaid = (name, status) => {
    const id = pool.find((entry) => entry.name === name).id;
    const statusMoves = learnsets[id].map((entry) => moves[entry]).filter((move) => move && !move.power
      && battle.EFFECTS[battle.slug(move.name)] && !battle.EFFECTS[battle.slug(move.name)].nothing
      && !battle.EFFECTS[battle.slug(move.name)].baton && ctx.isWorldBossMoveAllowed(move, { name }));
    const index = statusMoves.findIndex((entry) => entry.name === status);
    assert.notEqual(index, -1, status);
    for (let id = 1; id < 1000; id += 1) {
      const boss = { id, name };
      if (Math.floor(ctx.getWorldBossMoveRoll(boss) * statusMoves.length) === index) return boss;
    }
    assert.fail(`No raid for ${status}`);
  };
  const state = (teamStates, pokemonId = 1) => ({
    pokemon: { ...mon('Raider'), id: pokemonId }, hp: 100, types: ['normal'], moves: [], teamStates,
  });
  const counter = (bs, playerState, boss, selectedMove) => {
    ctx.selectedMove = selectedMove;
    const attack = { defeated: false, battleLog: [] };
    ctx.runWorldBossCounterattack(bs, playerState, boss, attack, 'trainer', boss);
    return attack.battleLog;
  };

  const grimmsnarl = findRaid('Grimmsnarl Gmax', 'Taunt');
  const grimmsnarlTeam = new Map();
  const grimmsnarlState = state(grimmsnarlTeam);
  const grimmsnarlBattle = ctx.getWorldBossBattle(grimmsnarlState, grimmsnarl);
  counter(grimmsnarlBattle, grimmsnarlState, grimmsnarl, 'Play Rough');
  assert.deepEqual(Array.from(grimmsnarlBattle.boss.moves, (entry) => entry.name),
    ['Hammer Arm', 'Foul Play', 'Play Rough', 'Taunt']);
  for (const name of ['Play Rough', 'Foul Play', 'Hammer Arm', 'Taunt']) {
    counter(grimmsnarlBattle, grimmsnarlState, grimmsnarl, name);
    assert.equal(battle.fx(grimmsnarlBattle.boss).stages.spdef, 0, name);
  }
  assert.equal(battle.fx(grimmsnarlBattle.boss).stages.spe, -1);
  const switched = ctx.getWorldBossBattle(state(grimmsnarlTeam, 2), grimmsnarl);
  assert.equal(switched.boss.moves, grimmsnarlBattle.boss.moves);
  assert.equal(battle.fx(switched.boss).stages.spdef, 0);

  const otherTrainer = new Map();
  const otherState = state(otherTrainer);
  const otherBattle = ctx.getWorldBossBattle(otherState, grimmsnarl);
  counter(otherBattle, otherState, grimmsnarl, 'Taunt');
  assert.deepEqual(Array.from(otherBattle.boss.moves, (entry) => entry.name),
    Array.from(grimmsnarlBattle.boss.moves, (entry) => entry.name));
  const differentRaid = findRaid('Grimmsnarl Gmax', 'Nasty Plot');
  const differentState = state(new Map());
  const differentBattle = ctx.getWorldBossBattle(differentState, differentRaid);
  counter(differentBattle, differentState, differentRaid, 'Nasty Plot');
  assert.equal(battle.fx(differentBattle.boss).stages.spa, 2);
  assert.equal(battle.fx(differentBattle.boss).stages.spdef, 0);

  const butterfree = findRaid('Butterfree Gmax', 'Quiver Dance');
  const butterfreeTeam = new Map();
  const butterfreeState = state(butterfreeTeam);
  const butterfreeBattle = ctx.getWorldBossBattle(butterfreeState, butterfree);
  counter(butterfreeBattle, butterfreeState, butterfree, 'Bug Buzz');
  assert.equal(battle.fx(butterfreeBattle.boss).stages.spdef, 0);
  assert.ok(counter(butterfreeBattle, butterfreeState, butterfree, 'Quiver Dance')
    .some((line) => line.includes("Sp. Def rose")));
  assert.equal(battle.fx(butterfreeBattle.boss).stages.spdef, 1);
  assert.equal(battle.fx(butterfreeBattle.boss).stages.spa, 1);
  const butterfreeSwitch = ctx.getWorldBossBattle(state(butterfreeTeam, 2), butterfree);
  assert.equal(butterfreeSwitch.boss.moves, butterfreeBattle.boss.moves);
  assert.equal(battle.fx(butterfreeSwitch.boss).stages.spdef, 1);

  const byPlayer = new Map([['trainer', butterfreeTeam]]);
  const fainted = new Set([1]);
  const players = new Map([['trainer', butterfreeState]]);
  const faintedPlayers = new Map([['trainer', fainted]]);
  const drops = new Map([['42:trainer', { def: 0, spdef: -2 }]]);
  const raidHandlers = new Map();
  const battles = new Map();
  const handler = () => {};
  const bossMessage = { id: 'panel' };
  const collector = { stop: () => {} };
  const updated = [];
  Object.assign(ctx, {
    action: 'forfeit-confirm', players, faintedPlayers, teamStatesByPlayer: byPlayer,
    worldBossDefenceDrops: drops, activeWorldBossBattles: battles, activeWorldBossRaidHandlers: raidHandlers,
    playerId: 'trainer', boss: { id: 42 }, currentBoss: butterfree, bossMessage, handler, collector, PREFIX: '.',
    interaction: { update: async (payload) => updated.push(payload) }, makeEmbed: (_title, description) => ({ description }),
  });
  raidHandlers.set('42:trainer', handler);
  battles.set('panel', handler);
  vm.runInContext(`async function forfeit() {
    ${extract("      if (action === 'forfeit-confirm') {", "\n      if (getUnclaimedWorldBossReward")}
  }`, ctx);
  return ctx.forfeit().then(() => {
    assert.equal(updated.length, 1);
    assert.equal(byPlayer.size, 0);
    assert.equal(players.size, 0);
    assert.equal(faintedPlayers.size, 0);
    assert.equal(drops.size, 0);
    const rejoinedState = state(new Map());
    const rejoined = ctx.getWorldBossBattle(rejoinedState, butterfree);
    counter(rejoined, rejoinedState, butterfree, 'Quiver Dance');
    assert.deepEqual(Array.from(rejoined.boss.moves, (entry) => entry.name),
      Array.from(butterfreeBattle.boss.moves, (entry) => entry.name));
    assert.equal(battle.fx(rejoined.boss).stages.spdef, 1);
    assert.equal(battle.fx(butterfreeBattle.boss).stages.spdef, 1);
  });
});
