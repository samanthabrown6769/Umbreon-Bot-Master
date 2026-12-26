const EXPLORE_SECTORS = [
  { type: 'grass', name: 'Grass', emoji: '🌿', ground: '#61994d', path: '#c5a86a', tree: '#397b42' },
  { type: 'fire', name: 'Fire', emoji: '🔥', ground: '#a65a48', path: '#d2a16c', tree: '#825344' },
  { type: 'water', name: 'Water', emoji: '🌊', ground: '#6a9f72', path: '#e2c68a', tree: '#3b8876' },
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

function wrapExploreCoordinate(value, size) {
  return ((value % size) + size) % size;
}

function getExploreSector(mapType, variant, x, y) {
  if (mapType !== 'world' || variant !== 0) return null;
  const column = Math.floor(Math.min(EXPLORE_WORLD.width - 1,
    wrapExploreCoordinate(x, EXPLORE_WORLD.width) + EXPLORE_WORLD.tileSize / 2) / EXPLORE_WORLD.sectorWidth);
  const row = Math.floor(Math.min(EXPLORE_WORLD.height - 1,
    wrapExploreCoordinate(y, EXPLORE_WORLD.height) + EXPLORE_WORLD.tileSize / 2) / EXPLORE_WORLD.sectorHeight);
  return EXPLORE_SECTORS[row * EXPLORE_WORLD.columns + column];
}

function getExploreSectorStart(type) {
  const index = EXPLORE_SECTORS.findIndex((sector) => sector.type === type);
  if (index === -1) throw new TypeError(`Unknown Explore sector: ${type}`);
  // Keep movement aligned with obstacle tiles so adjacent tiles stay walkable.
  const tile = EXPLORE_WORLD.tileSize;
  return {
    x: (index % EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorWidth + Math.floor(EXPLORE_WORLD.sectorWidth / 2 / tile) * tile,
    y: Math.floor(index / EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorHeight + Math.floor(EXPLORE_WORLD.sectorHeight / 2 / tile) * tile,
  };
}

function getNextExploreSector(previousType, random = Math.random) {
  const available = EXPLORE_SECTORS.filter((sector) => sector.type !== previousType);
  return available[Math.min(available.length - 1, Math.max(0, Math.floor(random() * available.length)))];
}

function getExploreSectorNeighbors(type) {
  const index = EXPLORE_SECTORS.findIndex((sector) => sector.type === type);
  if (index === -1) return { up: null, down: null, left: null, right: null };
  const column = index % EXPLORE_WORLD.columns;
  const row = Math.floor(index / EXPLORE_WORLD.columns);
  return {
    up: EXPLORE_SECTORS[wrapExploreCoordinate(row - 1, EXPLORE_WORLD.rows) * EXPLORE_WORLD.columns + column],
    down: EXPLORE_SECTORS[wrapExploreCoordinate(row + 1, EXPLORE_WORLD.rows) * EXPLORE_WORLD.columns + column],
    left: EXPLORE_SECTORS[row * EXPLORE_WORLD.columns + wrapExploreCoordinate(column - 1, EXPLORE_WORLD.columns)],
    right: EXPLORE_SECTORS[row * EXPLORE_WORLD.columns + wrapExploreCoordinate(column + 1, EXPLORE_WORLD.columns)],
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
      [32, 160, 32, 32, 'tree'], [64, 160, 32, 32, 'rock'], [224, 128, 64, 64, 'water']],
    [[32, 64, 32, 32, 'tree'], [64, 96, 32, 32, 'rock'], [224, 64, 64, 64, 'water'],
      [32, 128, 64, 64, 'water'], [224, 160, 32, 32, 'tree'], [256, 160, 32, 32, 'rock']],
    [[32, 64, 64, 64, 'water'], [224, 64, 32, 32, 'tree'], [256, 96, 32, 32, 'rock'],
      [32, 160, 32, 32, 'rock'], [64, 160, 32, 32, 'tree'], [224, 128, 64, 64, 'water']],
  ];
  const extraOffsets = [[96, 32], [128, 64], [160, 32], [192, 96], [96, 128], [128, 160],
    [160, 128], [192, 160], [128, 96], [160, 160], [96, 96], [192, 128]];
  const quadrantWidth = EXPLORE_WORLD.sectorWidth / 2;
  const quadrantHeight = EXPLORE_WORLD.sectorHeight / 2;
  const layoutWidth = 320;
  const layoutHeight = 240;
  const layoutColumns = Math.floor(quadrantWidth / layoutWidth);
  const layoutRows = Math.floor(quadrantHeight / layoutHeight);
  for (const [index, sector] of EXPLORE_SECTORS.entries()) {
    const originX = (index % EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorWidth;
    const originY = Math.floor(index / EXPLORE_WORLD.columns) * EXPLORE_WORLD.sectorHeight;
    const addObstacle = (x, y, width, height, kind) => {
      if (obstacles.some((obstacle) => obstacle.sector === sector.type
          && obstacle.x < x + width && obstacle.x + obstacle.width > x
          && obstacle.y < y + height && obstacle.y + obstacle.height > y)) return;
      obstacles.push({ x, y, width, height, kind, sector: sector.type });
    };
    for (let clusterY = 0; clusterY < 2; clusterY += 1) {
      for (let clusterX = 0; clusterX < 2; clusterX += 1) {
        for (let blockY = 0; blockY < layoutRows; blockY += 1) {
          for (let blockX = 0; blockX < layoutColumns; blockX += 1) {
            const pattern = index + clusterX + clusterY + blockX + blockY;
            const layout = layouts[pattern % layouts.length];
            const extraStart = pattern % extraOffsets.length;
            const extras = Array.from({ length: 6 }, (_, offset) => {
              const [x, y] = extraOffsets[(extraStart + offset) % extraOffsets.length];
              return [x, y, 32, 32, offset % 2 ? 'rock' : 'tree'];
            });
            for (const [localX, localY, width, height, kind] of [...layout, ...extras]) {
              if (kind === 'water') {
                const smallPond = clusterX === 0 && clusterY === 0 && blockX === 0 && blockY === 0 && localX === 32;
                const themedPond = ['water', 'ice'].includes(sector.type) && clusterX === 1 && clusterY === 1
                  && blockX === 0 && blockY === 0 && localX === 224;
                if (!smallPond && !themedPond) continue;
              }
              const obstacleWidth = kind === 'water' && !(clusterX === 1 && clusterY === 1) ? 32 : width;
              const obstacleHeight = kind === 'water' && !(clusterX === 1 && clusterY === 1) ? 32 : height;
              const localQuadrantX = blockX * layoutWidth + localX;
              const localQuadrantY = blockY * layoutHeight + localY;
              const x = clusterX ? quadrantWidth - localQuadrantX - obstacleWidth : localQuadrantX;
              const y = clusterY ? quadrantHeight - localQuadrantY - obstacleHeight : localQuadrantY;
              addObstacle(originX + clusterX * quadrantWidth + x, originY + clusterY * quadrantHeight + y,
                obstacleWidth, obstacleHeight, kind);
            }
          }
        }
      }
    }
    if (sector.type === 'rock' || sector.type === 'ground' || sector.type === 'steel') {
      addObstacle(originX + 256, originY + 128, 32, 64, 'rock');
    }
  }
  return obstacles;
}

const EXPLORE_WORLD_OBSTACLES = getExploreWorldObstacles();

const EXPLORE_MAPS = {
  world: {
    name: 'World Map', emoji: '🗺️', sectors: EXPLORE_SECTORS,
    images: [{ width: EXPLORE_WORLD.width, height: EXPLORE_WORLD.height, trainerSpriteSize: 24 }],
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

const EXPLORE_TYPE_SHINIES = {
  electric: [179, 403, 871],
  ice: [220, 613, 875],
  rock: [299, 524, 874],
  ground: [27, 328, 111],
  flying: [333, 627, 845],
  bug: [127, 193, 872],
  poison: [23, 109, 451],
  ghost: [355, 353, 781],
  psychic: [63, 325, 856],
  normal: [133, 216, 263],
  fighting: [66, 619, 852],
  steel: [81, 878, 884],
  dragon: [147, 371, 704],
  dark: [215, 198, 228],
  fairy: [209, 669, 742],
};

// Later-generation Legendaries added to matching sectors; the original generation 1–4 pool is unchanged.
const EXPLORE_LEGENDARIES = {
  electric: [642, 785, 894],
  ice: [896],
  rock: [639],
  ground: [645, 718],
  flying: [641, 642, 645, 717, 905],
  poison: [890],
  ghost: [897],
  psychic: [786, 789, 790, 800, 898],
  normal: [773],
  fighting: [638, 639, 640, 889, 891, 892],
  steel: [638],
  dragon: [718, 890, 895],
  dark: [717, 892],
  fairy: [716, 785, 786, 787, 788, 888, 905],
};

// Dex numbers that can also spawn as Golden on each map type.
const EXPLORE_GOLDENS = { grass: 252, fire: 725, water: 393, dark: 261 };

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
  const limit = user.has_patreon && perks.exploreSteps > 0 ? perks.exploreSteps : 0;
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
  wrapExploreCoordinate,
  getExploreSector,
  getExploreSectorStart,
  getNextExploreSector,
  getExploreSectorNeighbors,
  getExplorePoolType,
  EXPLORE_MAPS,
  EXPLORE_EXCLUSIVES,
  EXPLORE_TYPE_SHINIES,
  EXPLORE_LEGENDARIES,
  EXPLORE_GOLDENS,
  EXPLORE_EXCLUSIVE_SPECIES_IDS,
  EXPLORE_EXCLUSIVE_SHINY_IDS,
  selectExploreMap,
  getExploreStepStatus,
  getExploreCatchRate,
};
