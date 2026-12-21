const path = require('node:path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { EXPLORE_MAPS: MAP_THEMES, EXPLORE_WORLD, EXPLORE_WORLD_OBSTACLES } = require('./exploreData');
const { CHEST_IMAGE_URL } = require('./exploreChests');

const MAP_WIDTH = 640;
const VIEW_HEIGHT = 480;
const MAP_ZOOM = 2;
const WATER_MAP_2_ZOOM = 1.5;
const TRAINER_WIDTH = 32;
const TRAINER_HEIGHT = 32;
const TRAINER_SPRITE_SIZE = 40;
const mapCache = new Map();
const backgroundCache = new Map();
const iconCache = new Map();
const worldObstacleGrid = new Map();
for (const obstacle of EXPLORE_WORLD_OBSTACLES) {
  const left = Math.floor(obstacle.x / EXPLORE_WORLD.obstacleCellSize);
  const top = Math.floor(obstacle.y / EXPLORE_WORLD.obstacleCellSize);
  const right = Math.floor((obstacle.x + obstacle.width - 1) / EXPLORE_WORLD.obstacleCellSize);
  const bottom = Math.floor((obstacle.y + obstacle.height - 1) / EXPLORE_WORLD.obstacleCellSize);
  for (let x = left; x <= right; x += 1) {
    for (let y = top; y <= bottom; y += 1) {
      const key = `${x},${y}`;
      if (!worldObstacleGrid.has(key)) worldObstacleGrid.set(key, []);
      worldObstacleGrid.get(key).push(obstacle);
    }
  }
}

function getWorldObstacles(left, top, right, bottom) {
  const found = new Set();
  const cell = EXPLORE_WORLD.obstacleCellSize;
  for (let x = Math.floor(left / cell); x <= Math.floor(right / cell); x += 1) {
    for (let y = Math.floor(top / cell); y <= Math.floor(bottom / cell); y += 1) {
      for (const obstacle of worldObstacleGrid.get(`${x},${y}`) || []) {
        if (obstacle.x < right && obstacle.x + obstacle.width > left
            && obstacle.y < bottom && obstacle.y + obstacle.height > top) found.add(obstacle);
      }
    }
  }
  return found;
}

function getExploreMap(mapType, variant) {
  if (!Object.hasOwn(MAP_THEMES, mapType)) throw new TypeError(`Unknown Explore map: ${mapType}`);
  const map = MAP_THEMES[mapType].images[variant];
  if (!Number.isInteger(variant) || !map) throw new RangeError(`Invalid Explore map variant: ${variant}`);
  return map;
}

function getExploreMapSize(mapType, variant) {
  const map = getExploreMap(mapType, variant);
  if (mapType === 'world') return { width: map.width, height: map.height };
  return { width: MAP_WIDTH, height: Math.round(MAP_WIDTH * map.height / map.width) };
}

function getExploreViewport(mapType, posX, posY, variant = 0) {
  const { width, height } = getExploreMapSize(mapType, variant);
  const zoom = mapType === 'water' && variant === 1 ? WATER_MAP_2_ZOOM : MAP_ZOOM;
  const viewWidth = MAP_WIDTH / zoom;
  const viewHeight = VIEW_HEIGHT / zoom;
  const x = Math.max(0, Math.min(width - viewWidth, posX + TRAINER_WIDTH / 2 - viewWidth / 2));
  const y = Math.max(0, Math.min(height - viewHeight, posY + TRAINER_HEIGHT / 2 - viewHeight / 2));
  return { x, y, width: viewWidth, height: viewHeight };
}

function getExploreMoveBlockReason(mapType, variant, x, y, nextX, nextY) {
  const map = getExploreMap(mapType, variant);
  if (mapType === 'world') {
    const left = Math.min(x, nextX);
    const top = Math.min(y, nextY);
    const right = Math.max(x, nextX) + TRAINER_WIDTH;
    const bottom = Math.max(y, nextY) + TRAINER_HEIGHT;
    const obstacles = [...getWorldObstacles(left, top, right, bottom)]
      .map((obstacle) => ({ area: [obstacle.x, obstacle.y, obstacle.x + obstacle.width, obstacle.y + obstacle.height], reason: obstacle.kind }));
    return getMoveBlockReason(obstacles, x, y, nextX, nextY);
  }
  const { width, height } = getExploreMapSize(mapType, variant);
  const areas = [
    ...(map.blockedAreas || []).map((area) => ({ area, reason: 'lava' })),
    ...(map.ladderAreas || []).map((area) => ({ area, reason: 'ladder' })),
  ].map(({ area, reason }) => ({
    area: [area[0] * width / map.width, area[1] * height / map.height, area[2] * width / map.width, area[3] * height / map.height],
    reason,
  }));
  return getMoveBlockReason(areas, x, y, nextX, nextY);
}

function getMoveBlockReason(areas, x, y, nextX, nextY) {
  let first = null;
  for (const { area: [left, top, right, bottom], reason } of areas) {
    const bounds = [
      [left - TRAINER_WIDTH, right, x, nextX - x],
      [top - TRAINER_HEIGHT, bottom, y, nextY - y],
    ];
    let enter = 0;
    let exit = 1;
    for (const [min, max, start, delta] of bounds) {
      if (delta === 0) {
        if (start <= min || start >= max) { exit = -1; break; }
      } else {
        const first = (min - start) / delta;
        const last = (max - start) / delta;
        enter = Math.max(enter, Math.min(first, last));
        exit = Math.min(exit, Math.max(first, last));
      }
    }
    if (enter < exit && (!first || enter < first.enter)) first = { enter, reason };
  }
  return first?.reason || null;
}

function isExploreMoveBlocked(mapType, variant, x, y, nextX, nextY) {
  return getExploreMoveBlockReason(mapType, variant, x, y, nextX, nextY) !== null;
}

async function loadMap(map) {
  if (!mapCache.has(map.file)) {
    if (typeof map.file !== 'string' || !map.file) throw new Error('No image is configured for this Explore map.');
    const pending = loadImage(path.join(__dirname, 'assets', 'explore', map.file)).then((image) => {
      if (image.width !== map.width || image.height !== map.height) {
        throw new Error(`Unexpected dimensions for Explore map ${map.file}.`);
      }
      return image;
    });
    mapCache.set(map.file, pending);
    pending.catch(() => mapCache.delete(map.file));
  }
  return mapCache.get(map.file);
}

async function loadBackground(map, width, height) {
  if (!backgroundCache.has(map.file)) {
    const pending = loadMap(map).then((image) => {
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, 0, 0, width, height);
      return canvas;
    });
    backgroundCache.set(map.file, pending);
    pending.catch(() => backgroundCache.delete(map.file));
  }
  return backgroundCache.get(map.file);
}

async function loadTrainerIcon(url) {
  if (!url) throw new Error('No trainer icon is configured for Explore.');
  if (!iconCache.has(url)) {
    const pending = (async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`Trainer icon request failed with HTTP ${response.status}.`);
      return loadImage(Buffer.from(await response.arrayBuffer()));
    })();
    iconCache.set(url, pending);
    pending.catch(() => iconCache.delete(url));
    if (iconCache.size > 100) iconCache.delete(iconCache.keys().next().value);
  }
  return iconCache.get(url);
}

function drawWorldBackground(ctx, viewport) {
  const tile = EXPLORE_WORLD.tileSize;
  const sectorWidth = EXPLORE_WORLD.sectorWidth;
  const sectorHeight = EXPLORE_WORLD.sectorHeight;
  const left = Math.floor(viewport.x / tile) * tile;
  const top = Math.floor(viewport.y / tile) * tile;
  const right = Math.min(EXPLORE_WORLD.width, viewport.x + viewport.width);
  const bottom = Math.min(EXPLORE_WORLD.height, viewport.y + viewport.height);
  ctx.fillStyle = '#24384a';
  ctx.fillRect(viewport.x, viewport.y, viewport.width, viewport.height);
  for (let y = top; y < bottom; y += tile) {
    for (let x = left; x < right; x += tile) {
      if (x < 0 || y < 0) continue;
      const column = Math.floor(x / sectorWidth);
      const row = Math.floor(y / sectorHeight);
      const sector = MAP_THEMES.world.sectors[row * EXPLORE_WORLD.columns + column];
      const localX = x % sectorWidth;
      const localY = y % sectorHeight;
      const onPath = Math.abs(localX - sectorWidth / 2) < 32 || Math.abs(localY - sectorHeight / 2) < 32;
      ctx.fillStyle = onPath ? sector.path : sector.ground;
      ctx.fillRect(x, y, tile, tile);
      if (!onPath && (x / tile * 17 + y / tile * 13) % 7 === 0) {
        ctx.fillStyle = sector.tree;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(x + 8, y + 8, 3, 3);
        ctx.fillRect(x + 18, y + 20, 2, 2);
        ctx.globalAlpha = 1;
      }
    }
  }
  ctx.strokeStyle = '#263a45';
  ctx.lineWidth = 2;
  for (let x = Math.ceil(viewport.x / sectorWidth) * sectorWidth; x < right; x += sectorWidth) {
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
  }
  for (let y = Math.ceil(viewport.y / sectorHeight) * sectorHeight; y < bottom; y += sectorHeight) {
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
  }
  for (const obstacle of getWorldObstacles(left, top, right, bottom)) {
    const { x, y, width, height, kind } = obstacle;
    if (kind === 'water') {
      ctx.fillStyle = '#286b93';
      ctx.fillRect(x, y, width, height);
      ctx.fillStyle = '#70c9e0';
      ctx.fillRect(x + 4, y + 6, width - 8, 3);
      ctx.fillRect(x + 12, y + height - 9, width - 16, 3);
    } else if (kind === 'rock') {
      ctx.fillStyle = '#555b68';
      ctx.fillRect(x + 3, y + 7, width - 6, height - 7);
      ctx.fillStyle = '#a6a9ab';
      ctx.fillRect(x + 6, y + 3, width - 12, height - 13);
    } else {
      ctx.fillStyle = '#62482c';
      ctx.fillRect(x + width / 2 - 3, y + height - 8, 6, 8);
      ctx.fillStyle = '#244f38';
      ctx.fillRect(x + 2, y + 3, width - 4, height - 10);
      ctx.fillStyle = '#39824c';
      ctx.fillRect(x + 6, y + 1, width - 12, height - 14);
    }
  }
}

async function renderExploreMap(mapType, posX, posY, trainerUrl, variant = 0, chest = null) {
  const map = getExploreMap(mapType, variant);
  const { width, height } = getExploreMapSize(mapType, variant);
  const zoom = mapType === 'water' && variant === 1 ? WATER_MAP_2_ZOOM : MAP_ZOOM;
  const viewport = getExploreViewport(mapType, posX, posY, variant);
  const [background, trainer, chestIcon] = await Promise.all([
    mapType === 'world' ? null : loadBackground(map, width, height),
    loadTrainerIcon(trainerUrl), chest ? loadTrainerIcon(CHEST_IMAGE_URL) : null,
  ]);
  const canvas = createCanvas(MAP_WIDTH, VIEW_HEIGHT);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.scale(zoom, zoom);
  ctx.translate(-viewport.x, -viewport.y);
  if (mapType === 'world') drawWorldBackground(ctx, viewport);
  else ctx.drawImage(background, 0, 0);
  const spriteSize = map.trainerSpriteSize ?? TRAINER_SPRITE_SIZE;
  if (chestIcon) {
    const chestSize = spriteSize * 0.9;
    const chestScale = Math.min(chestSize / chestIcon.width, chestSize / chestIcon.height);
    const chestWidth = chestIcon.width * chestScale;
    const chestHeight = chestIcon.height * chestScale;
    const chestX = Math.max(0, Math.min(width - chestWidth, chest.x + (TRAINER_WIDTH - chestWidth) / 2));
    const chestY = Math.max(0, Math.min(height - chestHeight, chest.y + TRAINER_HEIGHT - chestHeight));
    ctx.drawImage(chestIcon, chestX, chestY, chestWidth, chestHeight);
  }
  const scale = Math.min(spriteSize / trainer.width, spriteSize / trainer.height);
  const trainerWidth = trainer.width * scale;
  const trainerHeight = trainer.height * scale;
  const trainerX = Math.max(0, Math.min(width - trainerWidth, posX + (TRAINER_WIDTH - trainerWidth) / 2));
  const trainerY = Math.max(0, Math.min(height - trainerHeight, posY + TRAINER_HEIGHT - trainerHeight));
  ctx.drawImage(trainer, trainerX, trainerY, trainerWidth, trainerHeight);
  return canvas.encode('png');
}

module.exports = {
  MAP_THEMES, TRAINER_WIDTH, TRAINER_HEIGHT, getExploreMapSize,
  getExploreViewport, getExploreMoveBlockReason, isExploreMoveBlocked, renderExploreMap,
};
