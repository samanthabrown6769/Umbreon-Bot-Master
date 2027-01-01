const BATTLE_COIN_RANGES = Object.freeze({
  gym: Object.freeze([1000, 2500]),
  eliteFour: Object.freeze([2500, 4000]),
  champion: Object.freeze([4000, 5000]),
  faction: Object.freeze([5000, 6000]),
  megaChamber: Object.freeze([5000, 6000]),
  npc: Object.freeze([7000, 10000]),
});

function getBattleCoinRange(challenge) {
  if (challenge.chamberIcon) return null;
  if (challenge.factionNpc) return BATTLE_COIN_RANGES.faction;
  if (challenge.special || challenge.evStat || challenge.expBattle) return BATTLE_COIN_RANGES.npc;
  const name = String(challenge.name || '').toLowerCase();
  if (name.includes('champion cup') || name.includes('elite four')) return BATTLE_COIN_RANGES.eliteFour;
  if (name.includes('champion')) return BATTLE_COIN_RANGES.champion;
  if (name.includes('gym')) return BATTLE_COIN_RANGES.gym;
  return BATTLE_COIN_RANGES.npc;
}

function rollBattleCoins(range, luckMultiplier = 1, random = Math.random) {
  if (!range) return 0;
  const [min, max] = range;
  return (min + Math.floor(random() * (max - min + 1))) * luckMultiplier;
}

function formatBattleCoinRange(range) {
  return range ? `${range[0].toLocaleString()}–${range[1].toLocaleString()}` : '0';
}

module.exports = { BATTLE_COIN_RANGES, getBattleCoinRange, rollBattleCoins, formatBattleCoinRange };
