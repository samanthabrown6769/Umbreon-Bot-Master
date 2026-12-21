const EXPLORE_SECTORS = [
  { type: 'grass', name: 'Grass', emoji: '🌿', ground: '#61994d', path: '#c5a86a', tree: '#397b42' },
  { type: 'fire', name: 'Fire', emoji: '🔥', ground: '#a65a48', path: '#d2a16c', tree: '#825344' },
  { type: 'water', name: 'Water', emoji: '🌊', ground: '#4f9caa', path: '#e2c68a', tree: '#3b8876' },
  { type: 'electric', name: 'Electric', emoji: '⚡', ground: '#b8a04e', path: '#ead18a', tree: '#73934d' },
  { type: 'ice', name: 'Ice', emoji: '🧊', ground: '#9fcbd3', path: '#e6e3cd', tree: '#61999e' },
  { type: 'rock', name: 'Rock', emoji: '🪨', ground: '#a28a6a', path: '#dbc294', tree: '#657d52' },
  { type: 'ground', name: 'Ground', emoji: '🏜️', ground: '#bb8a57', path: '#e8c48b', tree: '#79834d' },
  { type: 'flying', name: 'Flying', emoji: '🪽', ground: '#7ba8b0', path: '#e0cda2', tree: '#518675' },
  { type: 'bug', name: 'Bug', emoji: '🐛', ground: '#79964c', path: '#c9b574', tree: '#3e7446' },
  { type: 'poison', name: 'Poison', emoji: '☠️', ground: '#8c699b', path: '#c4a5b2', tree: '#675584' },
  { type: 'ghost', name: 'Ghost', emoji: '👻', ground: '#66678e', path: '#aaa0bc', tree: '#4d557c' },
  { type: 'psychic', name: 'Psychic', emoji: '🔮', ground: '#bc7a99', path: '#e4b2bc', tree: '#86658c' },
  { type: 'normal', name: 'Normal', emoji: '⭐', ground: '#a6a078', path: '#e1cca1', tree: '#648256' },
  { type: 'fighting', name: 'Fighting', emoji: '🥊', ground: '#b47759', path: '#e5bb88', tree: '#6f8050' },
  { type: 'steel', name: 'Steel', emoji: '⚙️', ground: '#84949a', path: '#c6c5b2', tree: '#537b75' },
  { type: 'dragon', name: 'Dragon', emoji: '🐉', ground: '#7773a9', path: '#c3adcc', tree: '#4e6f81' },
  { type: 'dark', name: 'Dark', emoji: '🌑', ground: '#635e79', path: '#a79eae', tree: '#424f68' },
  { type: 'fairy', name: 'Fairy', emoji: '🧚', ground: '#c28eaa', path: '#eed0c3', tree: '#8c739c' },
];
const EXPLORE_WORLD = {
  tileSize: 32, sectorTiles: 50, columns: 6, rows: 3, sectorWidth: 1600, sectorHeight: 1600,
  width: 9600, height: 4800, obstacleCellSize: 160,
};

function getExploreSector(mapType, variant, x, y) {
  if (mapType !== 'world' || variant !== 0) return null;
  const column = Math.max(0, Math.min(EXPLORE_WORLD.columns - 1, Math.floor((x + 16) / EXPLORE_WORLD.sectorWidth)));
  const row = Math.max(0, Math.min(EXPLORE_WORLD.rows - 1, Math.floor((y + 16) / EXPLORE_WORLD.sectorHeight)));
  return EXPLORE_SECTORS[row * EXPLORE_WORLD.columns + column];
}

function getExploreSectorStart(type) {
  const index = EXPLORE_SECTORS.findIndex((sector) => sector.type === type);
  if (index === -1) throw new TypeError(`Unknown Explore sector: ${type}`);
  return {
    x: (index % EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorWidth + EXPLORE_WORLD.sectorWidth / 2,
    y: Math.floor(index / EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorHeight + EXPLORE_WORLD.sectorHeight / 2,
  };
}

function getExplorePoolType(mapType) {
  if (mapType === 'world') return 'grass';
  if (EXPLORE_SECTORS.some((sector) => sector.type === mapType)) return mapType;
  throw new TypeError(`Unknown Explore map: ${mapType}`);
}

function getExploreWorldObstacles() {
  const obstacles = [];
  const layouts = [
    [[32, 64, 64, 64, 'water'], [224, 64, 32, 32, 'rock'], [256, 96, 32, 32, 'tree'],
      [32, 288, 32, 32, 'tree'], [64, 320, 32, 32, 'rock'], [224, 256, 64, 64, 'water']],
    [[32, 64, 32, 32, 'tree'], [64, 96, 32, 32, 'rock'], [224, 64, 64, 64, 'water'],
      [32, 256, 64, 64, 'water'], [224, 288, 32, 32, 'tree'], [256, 320, 32, 32, 'rock']],
    [[32, 64, 64, 64, 'water'], [224, 64, 32, 32, 'tree'], [256, 96, 32, 32, 'rock'],
      [32, 288, 32, 32, 'rock'], [64, 320, 32, 32, 'tree'], [224, 256, 64, 64, 'water']],
  ];
  const clusterOffsets = [0, 384, 896, 1216];
  for (const [index, sector] of EXPLORE_SECTORS.entries()) {
    const originX = (index % EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorWidth;
    const originY = Math.floor(index / EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorHeight;
    for (const [clusterY, offsetY] of clusterOffsets.entries()) {
      for (const [clusterX, offsetX] of clusterOffsets.entries()) {
        if ((clusterX || clusterY) && (clusterX + clusterY + index) % 3 === 0) continue;
        const layout = layouts[(index + clusterX + clusterY) % layouts.length];
        for (const [x, y, width, height, kind] of layout) {
          obstacles.push({ x: originX + offsetX + x, y: originY + offsetY + y, width, height, kind, sector: sector.type });
        }
      }
    }
    if (sector.type === 'water' || sector.type === 'ice') {
      obstacles.push({ x: originX + 32, y: originY + 160, width: 32, height: 64, kind: 'water', sector: sector.type });
    }
    if (sector.type === 'rock' || sector.type === 'ground' || sector.type === 'steel') {
      obstacles.push({ x: originX + 256, y: originY + 160, width: 32, height: 64, kind: 'rock', sector: sector.type });
    }
  }
  return obstacles;
}

const EXPLORE_WORLD_OBSTACLES = getExploreWorldObstacles();

const EXPLORE_MAPS = {
  world: {
    name: 'World Map', emoji: '🗺️', sectors: EXPLORE_SECTORS,
    images: [{ width: EXPLORE_WORLD.width, height: EXPLORE_WORLD.height, startSector: 'grass', trainerSpriteSize: 24 }],
  },
};

// [dex number, rarity, can be shiny]
const U = 'Uncommon';
const R = 'Rare';
const S = 'Super Rare';
const EXPLORE_EXCLUSIVES = {
  grass: [
    [1, U, true], [2, R, false], [3, S, false],
    [152, U, true], [153, R, false], [154, S, false],
    [252, U, true], [253, R, false], [254, S, false],
    [387, U, true], [388, R, false], [389, S, false],
    [495, U, true], [496, R, false], [497, S, false],
    [650, U, true], [651, R, false], [652, S, false],
    [722, U, true], [723, R, false], [724, S, false],
    [810, U, false], [811, R, false], [812, S, false],
  ],
  fire: [
    [4, U, true], [5, R, false], [6, S, false],
    [155, U, true], [156, R, false], [157, S, false],
    [255, U, true], [256, R, false], [257, S, false],
    [390, U, true], [391, R, false], [392, S, false],
    [498, U, true], [499, R, false], [500, S, false],
    [653, U, true], [654, R, false], [655, S, false],
    [725, U, true], [726, R, false], [727, S, false],
    [813, U, false], [814, R, false], [815, S, false],
  ],
  water: [
    [7, U, true], [8, R, false], [9, S, false],
    [158, U, true], [159, R, false], [160, S, false],
    [258, U, true], [259, R, false], [260, S, false],
    [393, U, true], [394, R, false], [395, S, false],
    [501, U, false], [502, R, true], [503, S, false],
    [656, U, true], [657, R, false], [658, S, false],
    [728, U, true], [729, R, false], [730, S, false],
    [816, U, false], [817, R, false], [818, S, false],
    [902, S, false],
  ],
};

// Dex numbers that can also spawn as Golden on each map type.
const EXPLORE_GOLDENS = { grass: 252, fire: 725, water: 393 };

function selectExploreMap(args) {
  const input = args.map((arg) => arg.toLowerCase());
  if (input.length === 0) return { mapKey: 'world', backgroundIndex: 0 };
  if (['world', 'map', 'all'].includes(input[0])) {
    if (input.length === 1) return { mapKey: 'world', backgroundIndex: 0 };
    if (input.length === 2 && EXPLORE_SECTORS.some((sector) => sector.type === input[1])) {
      return { mapKey: 'world', backgroundIndex: 0, sectorType: input[1] };
    }
    return null;
  }
  return null;
}

function getExploreStepStatus(user, perks, now, getDailyResetDay, getNextDailyReset) {
  const limit = user.has_patreon && perks.exploreSteps !== 0 ? Infinity : 0;
  const expired = !user.last_explore_reset
    || getDailyResetDay(user.last_explore_reset) !== getDailyResetDay(now);
  return {
    limit,
    used: expired ? 0 : user.explore_steps_today,
    resetAt: getNextDailyReset(now),
  };
}

// Catch rates (%) per ball before clan/Patreon bonuses: [pb, gb, ub, prb, mb]
const EXPLORE_CATCH_RATES = {
  Common: { pb: 75, gb: 90, ub: 100, prb: 100, mb: 100 },
  Uncommon: { pb: 65, gb: 80, ub: 95, prb: 100, mb: 100 },
  Rare: { pb: 42, gb: 57, ub: 72, prb: 87, mb: 100 },
  'Super Rare': { pb: 25, gb: 40, ub: 55, prb: 70, mb: 100 },
  Top: { pb: 20, gb: 35, ub: 50, prb: 65, mb: 100 },
};

function getExploreCatchRate(ballKey, displayRarity) {
  const row = EXPLORE_CATCH_RATES[displayRarity] || EXPLORE_CATCH_RATES.Top;
  return row[ballKey];
}

const EXPLORE_EXCLUSIVE_SPECIES_IDS = Object.freeze(
  [...new Set(Object.values(EXPLORE_EXCLUSIVES).flat().map(([id]) => id))]
);
const EXPLORE_EXCLUSIVE_SHINY_IDS = new Set(
  Object.values(EXPLORE_EXCLUSIVES).flat().filter(([, , shiny]) => shiny).map(([id]) => id)
);

module.exports = {
  EXPLORE_SECTORS,
  EXPLORE_WORLD,
  EXPLORE_WORLD_OBSTACLES,
  getExploreSector,
  getExploreSectorStart,
  getExplorePoolType,
  EXPLORE_MAPS,
  EXPLORE_EXCLUSIVES,
  EXPLORE_GOLDENS,
  EXPLORE_EXCLUSIVE_SPECIES_IDS,
  EXPLORE_EXCLUSIVE_SHINY_IDS,
  selectExploreMap,
  getExploreStepStatus,
  getExploreCatchRate,
};
