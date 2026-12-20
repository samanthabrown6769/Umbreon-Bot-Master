const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const battle = require('../battle-effects');

const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = indexSource.indexOf(start);
  const to = indexSource.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return indexSource.slice(from, to);
}

function mon(name, speed = 50) {
  return { name, hp: 1000, max_hp: 1000, atk: 50, def: 50, spd: speed, types: ['normal'], level: 50 };
}

function move(name = 'Echoed Voice', power = 40) {
  if (name === 'Tackle') power = 10;
  return { name, type: 'normal', category: power ? 'special' : 'status', power, accuracy: 100 };
}

function context(player = mon('Player', 100), enemy = mon('Enemy', 50)) {
  const powers = [];
  const ctx = {
    player, enemy, field: battle.createField(), log: [], turn: 1,
    party: { player: [player], enemy: [enemy] }, typeEff: () => 1,
    calc: (selected) => { powers.push(selected.power); return 1; },
  };
  return { ctx, powers };
}

test('Echoed Voice builds across turns and Pokémon, only once per round, and caps at 200', () => {
  const { ctx, powers } = context();
  for (let turn = 1; turn <= 7; turn += 1) {
    ctx.turn = turn;
    battle.runTurn(ctx, move(), move());
  }
  assert.deepEqual(powers, [40, 40, 80, 80, 120, 120, 160, 160, 200, 200, 200, 200, 200, 200]);
  ctx.turn = 8;
  battle.runTurn(ctx, move('Tackle'), move('Tackle'));
  ctx.turn = 9;
  battle.runTurn(ctx, move(), move('Tackle'));
  assert.equal(powers.filter((power) => power !== 10).at(-1), 40);
  assert.equal(battle.effectivePower(move('Stored Power'), { atk: 2, def: -1 }, ctx.field, ctx.turn), 60);
});

test('Echoed Voice survives switching users but resets if a round skips it', () => {
  const { ctx, powers } = context();
  battle.runTurn(ctx, move(), move('Tackle'));
  ctx.turn = 2;
  battle.runTurn(ctx, move('Tackle'), move());
  ctx.turn = 3;
  const replacement = mon('Replacement', 100);
  ctx.player = replacement;
  battle.runTurn(ctx, move(), move('Tackle'));
  assert.deepEqual(powers.filter((power) => power !== 10), [40, 80, 120]);
  ctx.turn = 4;
  battle.runSwitchTurn(ctx, move('Tackle'));
  ctx.turn = 5;
  battle.runTurn(ctx, move(), move('Tackle'));
  assert.equal(powers.filter((power) => power !== 10).at(-1), 40);
});

test('misses, protection and immunity still count when Echoed Voice executes', () => {
  const { ctx, powers } = context();
  const originalRandom = Math.random;
  try {
    Math.random = () => 0.99;
    battle.runTurn(ctx, { ...move(), accuracy: 50 }, move('Tackle'));
    assert.deepEqual(powers, [10]);
    Math.random = () => 0.5;
    ctx.turn = 2;
    battle.fx(ctx.enemy).protect = 'protect';
    battle.runTurn(ctx, move(), move('Tackle'));
    assert.deepEqual(powers, [10, 10]);
    ctx.turn = 3;
    ctx.typeEff = () => 0;
    battle.runTurn(ctx, move(), move('Tackle'));
    assert.equal(battle.effectivePower(move(), null, ctx.field, 3), 120);
    ctx.turn = 4;
    ctx.typeEff = () => 1;
    battle.runTurn(ctx, move(), move('Tackle'));
    assert.ok(powers.includes(160));
  } finally { Math.random = originalRandom; }
});

test('an Echoed Voice turn is not counted when the Pokémon cannot act', () => {
  const { ctx, powers } = context();
  battle.runTurn(ctx, move(), move('Tackle'));
  ctx.turn = 2;
  battle.fx(ctx.player).recharge = true;
  battle.runTurn(ctx, move(), move('Tackle'));
  ctx.turn = 3;
  battle.runTurn(ctx, move(), move('Tackle'));
  assert.deepEqual(powers.filter((power) => power !== 10), [40, 40]);
  assert.equal(powers.filter((power) => power === 10).length, 3);
});

test('turns advance automatically when battle callers omit explicit turn numbers', () => {
  const { ctx, powers } = context();
  delete ctx.turn;
  battle.runTurn(ctx, move(), move('Tackle'));
  battle.runTurn(ctx, move(), move('Tackle'));
  battle.runSwitchTurn(ctx, move('Tackle'));
  battle.runTurn(ctx, move(), move('Tackle'));
  assert.deepEqual(powers.filter((power) => power !== 10), [40, 80, 40]);
  assert.equal(powers.filter((power) => power === 10).length, 4);
});

test('World Boss player damage records failed executions and shares the chain across team Pokémon', () => {
  const field = battle.createField();
  const player = mon('Player');
  const boss = mon('Boss');
  const base = move();
  const math = Object.create(Math);
  math.random = () => 0.99;
  const ctx = vm.createContext({
    battleFx: battle, getWorldBossTeamMoves: () => [{ teamIndex: 0, pokemon: { ...player, team_slot: 1, atk_iv: 15 }, types: ['normal'], moves: [base] }],
    getHeldItemMoveType: (_name, type) => type, WORLD_BOSS_POOL: [], WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_DEFENSE_MULTIPLIER: 3,
    typeEffectiveness: () => 1, isPlateItem: () => false, getHeldItemDamageMultiplier: () => 1,
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(), worldBossDefenceDrops: new Map(),
    applyWorldBossDamage: (_user, _boss, damage) => ({ damage, defeated: false, boss: { name: 'Boss' } }),
    EMOJIS: {}, Math: math,
  });
  vm.runInContext(extract('function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), ctx);
  const abilityCtx = { field, turn: 1 };
  const run = () => ctx.runWorldBossMove('trainer', [player], { id: 1, name: 'Boss' }, 0, 0, 1, player, boss, abilityCtx);
  const first = run().damage;
  abilityCtx.turn = 2;
  const second = run().damage;
  assert.ok(second > first, JSON.stringify({ first, second, field }));
  abilityCtx.turn = 3;
  base.accuracy = 50;
  assert.equal(run().damage, 0);
  assert.equal(battle.effectivePower(base, null, field, 4), 160);
  abilityCtx.turn = 4;
  base.accuracy = 100;
  assert.ok(run().damage > second);
});

test('World Boss turns stay synchronized when returning to a previously used team Pokémon', () => {
  const shared = new Map();
  const template = { name: 'Boss', formId: 1, baseHp: 100, baseAtk: 50, baseDef: 50, baseSpd: 50 };
  const ctx = vm.createContext({
    WORLD_BOSS_POOL: [template], db: { prepare: () => ({ get: () => ({ types: '["normal"]' }) }) },
    createBattleField: battle.createField, combatStats: () => ({}), WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, battleFx: battle,
  });
  vm.runInContext(extract('function getWorldBossBattle(', '\nfunction worldBossCtx('), ctx);
  const state = (name) => ({ pokemon: { ...mon(name), id: name }, hp: 1000, types: ['normal'], moves: [], teamStates: shared });
  const first = state('First');
  const second = state('Second');
  const firstBattle = ctx.getWorldBossBattle(first, { name: 'Boss' });
  firstBattle.turn = 2;
  shared.sharedBoss.turn = 2;
  battle.recordMoveUse(move(), firstBattle.field, 2);
  const secondBattle = ctx.getWorldBossBattle(second, { name: 'Boss' });
  assert.equal(secondBattle.turn, 2);
  assert.equal(secondBattle.field, firstBattle.field);
  assert.equal(battle.effectivePower(move(), null, secondBattle.field, 3), 80);
  secondBattle.turn = 3;
  shared.sharedBoss.turn = 3;
  assert.equal(ctx.getWorldBossBattle(first, { name: 'Boss' }).turn, 3);
});
