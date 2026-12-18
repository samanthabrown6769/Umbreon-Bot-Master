const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const battle = require('../battle-effects');

const dbSource = fs.readFileSync(require.resolve('../db.js'), 'utf8');

function extract(start, end) {
  const from = dbSource.indexOf(start);
  const to = dbSource.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return dbSource.slice(from, to);
}

function pokemon(name, ability = null, speed = 50) {
  return { name, ability, hp: 100, max_hp: 100, atk: 50, def: 50, spd: speed, types: ['normal'], level: 50 };
}

function context(player, enemy = pokemon('Target')) {
  return {
    field: battle.createField(), log: [], player, enemy, turn: 1,
    calc: () => 10, typeEff: () => 1, party: { player: [player], enemy: [enemy] },
  };
}

const move = (name, type = 'normal', power = 0) => ({ name, type, power, category: power ? 'special' : 'status', accuracy: 100 });

test('primal weather is permanent while active, blocks opposing types, and ends on switch', () => {
  for (const [ability, weather, blocked, boosted] of [
    ['Desolate Land', 'sun', 'water', 'fire'],
    ['Primordial Sea', 'rain', 'fire', 'water'],
  ]) {
    const holder = pokemon('Primal', ability);
    const target = pokemon('Target');
    const ctx = context(holder, target);
    battle.onSwitchIn(ctx, holder, 'player', (text) => ctx.log.push(text));
    assert.equal(ctx.field.weather, weather);
    assert.equal(ctx.field.weatherTurns, 0);
    for (let turn = 1; turn <= 7; turn += 1) {
      ctx.turn = turn;
      battle.endOfTurn(ctx);
    }
    assert.equal(ctx.field.weather, weather);
    assert.equal(battle.fieldDamageMultiplier(blocked, holder, target, ctx.field), 0);
    assert.equal(battle.fieldDamageMultiplier(boosted, holder, target, ctx.field), 1.5);
    const log = [];
    battle.performMove(ctx, { mon: target, side: 'enemy' }, { mon: holder, side: 'player' },
      move('Blocked attack', blocked, 50), (text) => log.push(text));
    assert.equal(holder.hp, 100);
    assert.ok(log.some((line) => /failed in the harsh weather/.test(line)));
    battle.performMove(ctx, { mon: holder, side: 'player' }, { mon: target, side: 'enemy' },
      move(weather === 'sun' ? 'Rain Dance' : 'Sunny Day'), (text) => log.push(text));
    assert.equal(ctx.field.weather, weather);
    assert.equal(ctx.field.weatherTurns, 0);
    assert.equal(battle.applyMaxMoveFieldEffect(ctx, move(weather === 'sun' ? 'Max Geyser' : 'Max Flare'),
      (text) => log.push(text)), false);
    assert.equal(ctx.field.weather, weather);
    battle.onSwitchOut(ctx, holder, 'player');
    assert.equal(ctx.field.weather, null);
  }
});

test('Cloud Nine suppresses primal weather and another matching holder keeps it active', () => {
  const first = pokemon('First', 'Desolate Land');
  const second = pokemon('Second', 'Desolate Land');
  const ctx = context(first, second);
  battle.onSwitchIn(ctx, first, 'player', () => {});
  battle.onSwitchIn(ctx, second, 'enemy', () => {});
  battle.onSwitchOut(ctx, first, 'player');
  assert.equal(ctx.field.weather, 'sun');
  assert.equal(ctx.field.weatherSource, second);
  second.ability = 'Cloud Nine';
  battle.activateGainedAbility(ctx, { mon: second, side: 'enemy' }, { mon: first, side: 'player' }, () => {});
  assert.equal(ctx.field.weather, null);
  first.ability = 'Desolate Land';
  battle.onSwitchIn(ctx, first, 'player', () => {});
  second.ability = 'Cloud Nine';
  battle.onSwitchIn(ctx, second, 'enemy', () => {});
  assert.equal(battle.fieldDamageMultiplier('water', first, second, ctx.field), 1);
  second.hp = 0;
  battle.endOfTurn(ctx);
  assert.equal(battle.fieldDamageMultiplier('water', first, second, ctx.field), 0);
});

test('Disable cannot stack and expires after four target turns', () => {
  const player = pokemon('Player', null, 100);
  const target = pokemon('Target', null, 50);
  const ctx = context(player, target);
  const use = (attacker, defender, side, selected) => battle.runAction(ctx,
    { mon: attacker, side, move: selected }, { mon: defender, side: side === 'player' ? 'enemy' : 'player' });
  ctx.turn = 0;
  use(target, player, 'enemy', move('Tackle', 'normal', 40));
  ctx.turn = 1;
  const log = [];
  battle.applyStatusMove(ctx, { mon: player, side: 'player' }, { mon: target, side: 'enemy' },
    move('Disable'), (text) => log.push(text));
  assert.equal(battle.fx(target).disabledMoves.tackle, 4);
  use(target, player, 'enemy', move('Growl'));
  battle.applyStatusMove(ctx, { mon: player, side: 'player' }, { mon: target, side: 'enemy' },
    move('Disable'), (text) => log.push(text));
  assert.equal(log.filter((line) => line === 'But it failed!').length, 1);
  assert.deepEqual(Object.keys(battle.fx(target).disabledMoves), ['tackle']);
  for (let turn = 1; turn <= 3; turn += 1) {
    ctx.turn = turn;
    battle.endOfTurn(ctx);
    assert.equal(battle.fx(target).disabledMoves.tackle, 4 - turn);
  }
  ctx.turn = 4;
  battle.endOfTurn(ctx);
  assert.equal(battle.fx(target).disabledMoves.tackle, undefined);
  battle.applyStatusMove(ctx, { mon: player, side: 'player' }, { mon: target, side: 'enemy' },
    move('Disable'), (text) => log.push(text));
  assert.equal(battle.fx(target).disabledMoves.growl, 4);
});

test('Disable used after the target acted still blocks its next four turns', () => {
  const player = pokemon('Player', null, 50);
  const target = pokemon('Target', null, 100);
  const ctx = context(player, target);
  battle.runTurn(ctx, move('Disable'), move('Tackle', 'normal', 40));
  assert.equal(battle.fx(target).disabledMoves.tackle, 4);
  for (let turn = 2; turn <= 4; turn += 1) {
    ctx.turn = turn;
    battle.runTurn(ctx, move('Growl'), move('Tackle', 'normal', 40));
    assert.equal(battle.fx(target).disabledMoves.tackle, 5 - turn);
  }
  ctx.turn = 5;
  battle.runTurn(ctx, move('Growl'), move('Tackle', 'normal', 40));
  assert.equal(battle.fx(target).disabledMoves.tackle, undefined);
});

test('saved, defending and World Boss teams retain another copy after a trade', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE catches (id INTEGER PRIMARY KEY, user_id TEXT, pokemon_id INTEGER, is_shiny INTEGER,
        is_golden INTEGER, name TEXT, in_team INTEGER DEFAULT 0, team_slot INTEGER);
      CREATE TABLE pokemon_forms (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, species_id INTEGER, types TEXT);
      CREATE TABLE saved_teams (id INTEGER PRIMARY KEY, user_id TEXT, team_name TEXT, is_defending INTEGER, pokemon_ids TEXT);
      CREATE TABLE world_boss_registrations (boss_id INTEGER, user_id TEXT, team_pokemon_ids TEXT);
      INSERT INTO pokemon_forms VALUES (100, 'Mega Mewtwo Y', 'mewtwo-mega-y', 150, '["psychic"]'),
        (101, 'Other', 'other', 101, '["normal"]');
      INSERT INTO catches VALUES (1, 'trainer', 100, 0, 0, 'Mega Mewtwo Y', 0, NULL),
        (2, 'trainer', 100, 0, 0, 'Mega Mewtwo Y', 0, NULL),
        (3, 'trainer', 100, 1, 0, 'Shiny Mega Mewtwo Y', 0, NULL),
        (4, 'trainer', 101, 0, 0, 'Other', 0, NULL);
      INSERT INTO saved_teams VALUES (1, 'trainer', 'favorite', 0, '[1,4]'),
        (2, 'trainer', '__defending__', 1, '[1,4]'),
        (3, 'trainer', '__last_world_boss__:boss', 2, '[1,4]'),
        (4, 'trainer', 'single', 0, '[1]');
      INSERT INTO world_boss_registrations VALUES (7, 'trainer', '[1,4]'), (8, 'trainer', '[1]');
      UPDATE catches SET user_id = 'recipient' WHERE id = 1;
    `);
    const ctx = vm.createContext({ db, assertUserId: () => {} });
    vm.runInContext(extract('function resolveTeamPokemonIds(', '\nfunction recordPokemonSeen('), ctx);
    vm.runInContext(extract('function getWorldBossPlayerTeam(', '\nfunction isWorldBossPlayerRegistered('), ctx);
    assert.deepEqual(Array.from(ctx.getDefendingTeam('trainer'), (mon) => mon.id), [2, 4]);
    assert.deepEqual(Array.from(ctx.getLastWorldBossTeam('trainer', 'Boss'), (mon) => mon.id), [2, 4]);
    assert.deepEqual(Array.from(ctx.getSavedTeams('trainer'), (team) => JSON.parse(team.pokemon_ids)), [[2, 4], [2, 4], [2, 4], [2]]);
    const team = ctx.getWorldBossPlayerTeam('trainer', 7);
    assert.deepEqual(Array.from(team, (mon) => [mon.id, mon.team_slot, mon.form_name]), [[2, 1, 'Mega Mewtwo Y'], [4, 2, 'Other']]);
    assert.deepEqual(Array.from(ctx.getWorldBossPlayerTeam('trainer', 8), (mon) => mon.id), [2]);
    assert.equal(db.prepare('SELECT team_pokemon_ids FROM world_boss_registrations WHERE boss_id = 7').get().team_pokemon_ids, '[2,4]');
    db.prepare('DELETE FROM catches WHERE id = 1').run();
    assert.deepEqual(Array.from(ctx.getLastWorldBossTeam('trainer', 'Boss'), (mon) => mon.id), [2, 4]);
    assert.deepEqual(Array.from(ctx.equipSavedTeam('trainer', 'favorite').team, (mon) => mon.id), [2, 4]);
    assert.deepEqual(db.prepare('SELECT id, team_slot FROM catches WHERE in_team = 1 ORDER BY team_slot').all(), [
      { id: 2, team_slot: 1 }, { id: 4, team_slot: 2 },
    ]);
  } finally { db.close(); }
});
