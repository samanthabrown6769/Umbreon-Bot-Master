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
