const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const battle = require('../battle-effects');
const movesData = require('../data/pokemon-moves.json');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

const form = { id: 674, species_id: 674, slug: 'pancham', name: 'Pancham' };

function setup(learnset = []) {
  const ctx = vm.createContext({
    getPokemonMove: (name) => movesData.moves[name] || null,
    getSpeciesLearnset: () => learnset,
    buildEnemyMoves: battle.buildEnemyMoves,
  });
  vm.runInContext(extract('const NPC_SPECIAL_BATTLES =', '\nconst EV_STAT_LABELS'), ctx);
  vm.runInContext(extract('function getLeagueOpponentMoves(', '\nasync function runLeagueChallenge('), ctx);
  return ctx;
}

test('Serena’s Pancham keeps its fixed legal moves across battles and never selects Max Darkness', () => {
  const ctx = setup(movesData.learnsets['674']);
  const serena = vm.runInContext('NPC_SPECIAL_BATTLES', ctx).find((entry) => entry.npcId === 173);
  const entry = serena.team.find((pokemon) => pokemon.form_id === 674);
  const expected = ['Body Slam', 'Sky Uppercut', 'Crunch', 'Leer'];
  for (const roll of [0, 0.2, 0.5, 0.9]) {
    ctx.buildEnemyMoves = (moves) => battle.buildEnemyMoves(moves, 4, () => roll);
    const moves = ctx.getLeagueOpponentMoves(serena, entry, form);
    assert.deepEqual(Array.from(moves, (move) => move.name), expected);
    assert.ok(moves.every((move) => movesData.learnsets['674'].includes(
      move.name.toLowerCase().replace(/ /g, '-')
    )));
  }
  assert.match(source, /const moves = getLeagueOpponentMoves\(challenge, entry, form\)/);
});

test('ordinary NPCs cannot use Max or G-Max moves even if listed, while Gmax and Eternamax can', () => {
  const ctx = setup();
  const learnset = ['max-darkness-special', 'max-darkness', 'g-max-snooze', 'crunch', 'leer'];
  ctx.buildEnemyMoves = (moves) => moves;
  ctx.getSpeciesLearnset = () => learnset;
  assert.deepEqual(Array.from(ctx.getLeagueOpponentMoves({}, {}, form), (move) => move.name), ['Crunch', 'Leer']);
  const gmax = { id: 10225, species_id: 861, slug: 'grimmsnarl-gmax', name: 'Grimmsnarl Gmax' };
  assert.deepEqual(Array.from(ctx.getLeagueOpponentMoves({}, {}, gmax), (move) => move.name),
    ['Max Darkness (Special)', 'Max Darkness (Physical)', 'G-Max Snooze', 'Crunch', 'Leer']);
  const eternamax = { id: 10190, species_id: 890, slug: 'eternatus-eternamax', name: 'Eternatus Eternamax' };
  assert.equal(ctx.getLeagueOpponentMoves({}, {}, eternamax).length, 5);
  assert.deepEqual(Array.from(ctx.getLeagueOpponentMoves({}, { fixedMoves: ['max-darkness-special', 'crunch'] }, form),
    (move) => move.name), ['Crunch']);
  assert.deepEqual(Array.from(ctx.getLeagueOpponentMoves({ fixedMoves: ['leer'] }, {}, form),
    (move) => move.name), ['Leer']);
});
