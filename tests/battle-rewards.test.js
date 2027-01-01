const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BATTLE_COIN_RANGES, getBattleCoinRange, rollBattleCoins, formatBattleCoinRange,
} = require('../battle-rewards');

test('all battle types select the requested coin ranges', () => {
  const kanto = require('../data/kanto-league.json').challenges;
  const regions = require('../data/regional-npc-battles');
  for (const challenge of [...kanto, ...regions]) {
    const name = challenge.name.toLowerCase();
    const range = name.includes('champion cup') || name.includes('elite four')
      ? BATTLE_COIN_RANGES.eliteFour
      : name.includes('champion') ? BATTLE_COIN_RANGES.champion : BATTLE_COIN_RANGES.gym;
    assert.equal(getBattleCoinRange(challenge), range, challenge.name);
  }
  assert.equal(getBattleCoinRange({ special: true, factionNpc: true }), BATTLE_COIN_RANGES.faction);
  for (const challenge of [
    { special: true, npcId: 171 }, { special: true, volo: true },
    { special: true, invited: true, challengerTier: 'basic' },
    { special: true, invited: true, challengerTier: 'boss' },
    { special: true, invited: true, challengerTier: 'master' },
    { evStat: 'atk' }, { expBattle: true }, { name: 'Other NPC' },
  ]) assert.equal(getBattleCoinRange(challenge), BATTLE_COIN_RANGES.npc);
  assert.equal(getBattleCoinRange({ special: true, chamberIcon: true }), null);
});

test('battle coin rolls include both endpoints and apply only the specified Luck multiplier', () => {
  const expected = {
    gym: [1000, 2500], eliteFour: [2500, 4000], champion: [4000, 5000],
    faction: [5000, 6000], megaChamber: [5000, 6000], npc: [7000, 10000],
  };
  for (const [key, [min, max]] of Object.entries(expected)) {
    const range = BATTLE_COIN_RANGES[key];
    assert.deepEqual(range, [min, max]);
    assert.equal(rollBattleCoins(range, 1, () => 0), min);
    assert.equal(rollBattleCoins(range, 1, () => 0.999999), max);
    assert.equal(rollBattleCoins(range, 2, () => 0), min * 2);
    assert.equal(rollBattleCoins(range, 2, () => 0.999999), max * 2);
  }
  assert.equal(rollBattleCoins(null), 0);
  assert.equal(formatBattleCoinRange(BATTLE_COIN_RANGES.gym), '1,000–2,500');
});
