const path = require('node:path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { EXPLORE_MAPS: MAP_THEMES, EXPLORE_WORLD, EXPLORE_WORLD_OBSTACLES, wrapExploreCoordinate } = require('./exploreData');
const { CHEST_IMAGE_URL } = require('./exploreChests');

const MAP_WIDTH = 640;
const VIEW_HEIGHT = 480;
const MAP_ZOOM = 1.6;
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
  const x = posX + TRAINER_WIDTH / 2 - viewWidth / 2;
  const y = posY + TRAINER_HEIGHT / 2 - viewHeight / 2;
  if (mapType === 'world') return { x, y, width: viewWidth, height: viewHeight };
  return {
    x: Math.max(0, Math.min(width - viewWidth, x)),
    y: Math.max(0, Math.min(height - viewHeight, y)),
    width: viewWidth, height: viewHeight,
  };
}

function getExploreMovePosition(mapType, variant, x, y, dx, dy) {
  const { width, height } = getExploreMapSize(mapType, variant);
  if (mapType === 'world') {
    return { x: wrapExploreCoordinate(x + dx, width), y: wrapExploreCoordinate(y + dy, height) };
  }
  return {
    x: Math.max(0, Math.min(width - TRAINER_WIDTH, x + dx)),
    y: Math.max(0, Math.min(height - TRAINER_HEIGHT, y + dy)),
  };
}

function getVisibleExploreCoordinate(value, start, size) {
  return start + wrapExploreCoordinate(value - start, size);
}

function getExploreMoveBlockReason(mapType, variant, x, y, nextX, nextY) {
  const map = getExploreMap(mapType, variant);
  if (mapType === 'world') {
    if (nextX < 0 || nextX >= EXPLORE_WORLD.width || Math.abs(nextX - x) > EXPLORE_WORLD.width / 2
        || nextY < 0 || nextY >= EXPLORE_WORLD.height || Math.abs(nextY - y) > EXPLORE_WORLD.height / 2) {
      const targetX = wrapExploreCoordinate(nextX, EXPLORE_WORLD.width);
      const targetY = wrapExploreCoordinate(nextY, EXPLORE_WORLD.height);
      const obstacles = [...getWorldObstacles(targetX, targetY, targetX + TRAINER_WIDTH, targetY + TRAINER_HEIGHT)]
        .map((obstacle) => ({ area: [obstacle.x, obstacle.y, obstacle.x + obstacle.width, obstacle.y + obstacle.height], reason: obstacle.kind }));
      return getMoveBlockReason(obstacles, targetX, targetY, targetX, targetY);
    }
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
  if (nextX !== x && nextY !== y) {
    const obstacle = areas.find(({ area: [left, top, right, bottom] }) =>
      nextX < right && nextX + TRAINER_WIDTH > left && nextY < bottom && nextY + TRAINER_HEIGHT > top);
    return obstacle?.reason || null;
  }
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
  if (url.startsWith('https://cdn.discordapp.com/emojis/')) {
    const imageUrl = new URL(url);
    if (!imageUrl.searchParams.has('size')) imageUrl.searchParams.set('size', '256');
    url = imageUrl.toString();
  }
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

function mixColor(color, other, amount) {
  const channels = (value) => [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16));
  const a = channels(color);
  const b = channels(other);
  return `#${a.map((value, index) => Math.round(value + (b[index] - value) * amount).toString(16).padStart(2, '0')).join('')}`;
}

function terrainNoise(x, y, salt = 0) {
  let value = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(salt + 1, 144269);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return (value ^ (value >>> 16)) >>> 0;
}

function fillPolygon(ctx, color, points) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function drawGrass(ctx, x, y, sector, variant) {
  const dark = mixColor(sector.tree, '#284b3d', 0.3);
  const light = mixColor(sector.tree, '#c4e98b', 0.32);
  ctx.fillStyle = dark;
  ctx.fillRect(x + 3, y + 5, 1, 3);
  ctx.fillRect(x + 8, y + 4, 1, 4);
  ctx.fillStyle = light;
  ctx.fillRect(x + 1, y + 3, 1, 3);
  ctx.fillRect(x + 2, y + 5, 1, 2);
  ctx.fillRect(x + 4, y + 2, 1, 4);
  ctx.fillRect(x + 6, y + 3, 1, 3);
  ctx.fillRect(x + 7, y + 5, 1, 2);
  if (variant) ctx.fillRect(x + 10, y + 2, 1, 3);
}

function drawFlower(ctx, x, y, sector, variant) {
  const flowers = {
    grass: ['#fff0a8', '#f8a7b7', '#eee6ff'],
    fairy: ['#f8a7d1', '#fff0a8', '#eee6ff'],
    water: ['#e4f4ff', '#a9e8ed', '#fff0a8'],
    psychic: ['#f6afd6', '#eee6ff', '#fff0a8'],
  };
  const colors = flowers[sector.type] || ['#fff0a8', '#f7c2d1', '#e8e5ff'];
  ctx.fillStyle = mixColor(sector.tree, '#233d35', 0.35);
  ctx.fillRect(x + 2, y + 3, 1, 4);
  ctx.fillRect(x + 3, y + 5, 2, 1);
  ctx.fillStyle = mixColor(sector.tree, '#a8d782', 0.4);
  ctx.fillRect(x, y + 5, 2, 1);
  ctx.fillStyle = colors[variant % colors.length];
  ctx.fillRect(x + 1, y, 2, 1);
  ctx.fillRect(x, y + 1, 4, 1);
  ctx.fillRect(x + 1, y + 2, 2, 1);
  ctx.fillStyle = '#ffe18a';
  ctx.fillRect(x + 1, y + 1, 1, 1);
}

function drawTerrain(ctx, x, y, sector, occupied) {
  const onPath = isWorldPath(x, y);
  const noise = terrainNoise(x / EXPLORE_WORLD.tileSize, y / EXPLORE_WORLD.tileSize);
  if (onPath) {
    if (noise % 5 === 0) {
      ctx.fillStyle = mixColor(sector.path, '#fff3ce', 0.4);
      ctx.fillRect(x + 8 + noise % 9, y + 7 + (noise >>> 4) % 13, 3, 1);
      ctx.fillStyle = mixColor(sector.path, '#876b57', 0.2);
      ctx.fillRect(x + 18, y + 22, 2, 1);
    }
    return;
  }
  if (occupied) return;
  const grassSectors = !['fire', 'rock', 'steel', 'ice'].includes(sector.type);
  if (noise % 11 === 0 && grassSectors) {
    drawFlower(ctx, x + 10 + (noise >>> 4) % 8, y + 8 + (noise >>> 8) % 8, sector,
      x / EXPLORE_WORLD.tileSize + y / EXPLORE_WORLD.tileSize);
  } else if (noise % 3 === 0 && grassSectors) {
    drawGrass(ctx, x + 7 + (noise >>> 4) % 8, y + 8 + (noise >>> 8) % 9, sector, noise % 3);
  } else if (noise % 9 === 0) {
    ctx.fillStyle = mixColor(sector.ground, '#fff0c8', 0.2);
    ctx.fillRect(x + 8 + (noise >>> 4) % 9, y + 10 + (noise >>> 8) % 9, 2, 1);
  }
}

function isWorldPath(x, y) {
  const tile = EXPLORE_WORLD.tileSize;
  return Math.abs(x % EXPLORE_WORLD.sectorWidth + tile / 2 - EXPLORE_WORLD.sectorWidth / 2) <= tile
    || Math.abs(y % EXPLORE_WORLD.sectorHeight + tile / 2 - EXPLORE_WORLD.sectorHeight / 2) <= tile;
}

function drawObstacleShadow(ctx, x, y, width) {
  ctx.fillStyle = '#263e3d';
  ctx.globalAlpha = 0.22;
  ctx.beginPath();
  ctx.ellipse(x + width / 2, y, width * 0.43, 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawRock(ctx, x, y, width, height, sector) {
  const dark = mixColor('#697b89', sector.ground, 0.1);
  const base = mixColor('#97a4a8', sector.ground, 0.12);
  const light = mixColor('#dce5de', sector.ground, 0.08);
  drawObstacleShadow(ctx, x, y + height - 3, width);
  if (width >= 32 && height >= 64) {
    drawRock(ctx, x, y, width, 32, sector);
    drawRock(ctx, x, y + 32, width, 32, sector);
    return;
  }
  fillPolygon(ctx, '#52616d', [[x + 7, y + 6], [x + 21, y + 6], [x + 27, y + 11],
    [x + 29, y + 22], [x + 25, y + 28], [x + 7, y + 28], [x + 3, y + 23], [x + 3, y + 14]]);
  fillPolygon(ctx, dark, [[x + 7, y + 8], [x + 21, y + 8], [x + 26, y + 13],
    [x + 28, y + 22], [x + 24, y + 26], [x + 7, y + 26], [x + 4, y + 22], [x + 4, y + 15]]);
  fillPolygon(ctx, base, [[x + 8, y + 8], [x + 20, y + 8], [x + 23, y + 12],
    [x + 19, y + 18], [x + 8, y + 21], [x + 5, y + 18], [x + 5, y + 14]]);
  fillPolygon(ctx, light, [[x + 8, y + 8], [x + 20, y + 8], [x + 22, y + 11],
    [x + 17, y + 11], [x + 13, y + 14], [x + 8, y + 14], [x + 6, y + 17], [x + 6, y + 13]]);
  ctx.fillStyle = '#ecede0';
  ctx.fillRect(x + 9, y + 9, 8, 1);
  ctx.fillStyle = '#5d727e';
  ctx.fillRect(x + 17, y + 19, 2, 3);
  ctx.fillRect(x + 19, y + 17, 2, 2);
}

function drawTree(ctx, x, y, width, sector) {
  const shade = mixColor(sector.tree, '#233b3a', 0.4);
  const base = mixColor(sector.tree, '#6ca66a', 0.1);
  const light = mixColor(sector.tree, '#c4e88d', 0.38);
  const highlight = mixColor(light, '#f2f5b3', 0.25);
  drawObstacleShadow(ctx, x, y + 29, width);
  ctx.fillStyle = '#684d3b';
  ctx.fillRect(x + 13, y + 20, 6, 10);
  ctx.fillStyle = '#bc9162';
  ctx.fillRect(x + 14, y + 21, 2, 7);
  ctx.fillStyle = shade;
  ctx.fillRect(x + 8, y + 3, 16, 23);
  ctx.fillRect(x + 3, y + 9, 26, 13);
  ctx.fillRect(x + 6, y + 6, 20, 19);
  ctx.fillStyle = base;
  ctx.fillRect(x + 8, y + 4, 15, 19);
  ctx.fillRect(x + 4, y + 10, 23, 9);
  ctx.fillRect(x + 6, y + 7, 19, 15);
  ctx.fillStyle = light;
  ctx.fillRect(x + 9, y + 5, 12, 8);
  ctx.fillRect(x + 6, y + 10, 11, 6);
  ctx.fillRect(x + 8, y + 7, 15, 8);
  ctx.fillStyle = highlight;
  ctx.fillRect(x + 10, y + 6, 7, 2);
  ctx.fillRect(x + 8, y + 9, 3, 3);
  ctx.fillStyle = shade;
  ctx.fillRect(x + 21, y + 17, 3, 3);
  ctx.fillRect(x + 11, y + 22, 8, 2);
}

function drawWater(ctx, x, y, width, height) {
  ctx.fillStyle = '#337e9b';
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = '#69bfd1';
  ctx.fillRect(x + 2, y + 2, width - 4, height - 4);
  ctx.fillStyle = '#4fa8c0';
  ctx.fillRect(x + 3, y + 4, width - 6, height - 7);
  ctx.fillStyle = '#a6e4e5';
  for (let row = 0; row < height / 16; row += 1) {
    const offset = row % 2 ? 11 : 5;
    ctx.fillRect(x + offset, y + 7 + row * 16, Math.min(12, width - offset - 4), 1);
    ctx.fillRect(x + offset + 3, y + 8 + row * 16, 5, 1);
  }
}

function drawWorldBackground(ctx, viewport) {
  const tile = EXPLORE_WORLD.tileSize;
  const sectorWidth = EXPLORE_WORLD.sectorWidth;
  const sectorHeight = EXPLORE_WORLD.sectorHeight;
  const left = Math.floor(viewport.x / tile) * tile;
  const top = Math.floor(viewport.y / tile) * tile;
  const right = Math.min(EXPLORE_WORLD.width, viewport.x + viewport.width);
  const bottom = Math.min(EXPLORE_WORLD.height, viewport.y + viewport.height);
  const obstacles = getWorldObstacles(left - 4, top - 4, right + 4, bottom + 4);
  const occupied = new Set();
  for (const obstacle of obstacles) {
    for (let y = Math.floor(obstacle.y / tile); y < (obstacle.y + obstacle.height) / tile; y += 1) {
      for (let x = Math.floor(obstacle.x / tile); x < (obstacle.x + obstacle.width) / tile; x += 1) occupied.add(`${x},${y}`);
    }
  }
  for (let row = Math.floor(top / sectorHeight); row <= Math.floor((bottom - 1) / sectorHeight); row += 1) {
    for (let column = Math.floor(left / sectorWidth); column <= Math.floor((right - 1) / sectorWidth); column += 1) {
      const sector = MAP_THEMES.world.sectors[row * EXPLORE_WORLD.columns + column];
      const originX = column * sectorWidth;
      const originY = row * sectorHeight;
      ctx.fillStyle = sector.ground;
      ctx.fillRect(originX, originY, sectorWidth, sectorHeight);
      ctx.fillStyle = mixColor(sector.path, sector.ground, 0.3);
      ctx.fillRect(originX, originY + sectorHeight / 2 - 36, sectorWidth, 72);
      ctx.fillRect(originX + sectorWidth / 2 - 36, originY, 72, sectorHeight);
      ctx.fillStyle = sector.path;
      ctx.fillRect(originX, originY + sectorHeight / 2 - 32, sectorWidth, 64);
      ctx.fillRect(originX + sectorWidth / 2 - 32, originY, 64, sectorHeight);
    }
  }
  for (let y = top; y < bottom; y += tile) {
    for (let x = left; x < right; x += tile) {
      if (x < 0 || y < 0) continue;
      const column = Math.floor(x / sectorWidth);
      const row = Math.floor(y / sectorHeight);
      const sector = MAP_THEMES.world.sectors[row * EXPLORE_WORLD.columns + column];
      drawTerrain(ctx, x, y, sector, occupied.has(`${x / tile},${y / tile}`));
    }
  }
  ctx.strokeStyle = '#263a45';
  ctx.globalAlpha = 0.18;
  ctx.lineWidth = 1;
  for (let x = Math.ceil(viewport.x / sectorWidth) * sectorWidth; x < right; x += sectorWidth) {
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
  }
  for (let y = Math.ceil(viewport.y / sectorHeight) * sectorHeight; y < bottom; y += sectorHeight) {
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  for (const obstacle of obstacles) {
    const { x, y, width, height, kind } = obstacle;
    const sector = MAP_THEMES.world.sectors.find((entry) => entry.type === obstacle.sector);
    if (kind === 'water') drawWater(ctx, x, y, width, height);
    else if (kind === 'rock') drawRock(ctx, x, y, width, height, sector);
    else drawTree(ctx, x, y, width, sector);
  }
}

function drawWrappedWorldBackground(ctx, viewport) {
  const { width, height } = EXPLORE_WORLD;
  for (const offsetX of [-width, 0, width]) {
    for (const offsetY of [-height, 0, height]) {
      const left = Math.max(0, viewport.x - offsetX);
      const top = Math.max(0, viewport.y - offsetY);
      const right = Math.min(width, viewport.x + viewport.width - offsetX);
      const bottom = Math.min(height, viewport.y + viewport.height - offsetY);
      if (left >= right || top >= bottom) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(viewport.x, viewport.y, viewport.width, viewport.height);
      ctx.clip();
      ctx.translate(offsetX, offsetY);
      drawWorldBackground(ctx, { x: left, y: top, width: right - left, height: bottom - top });
      ctx.restore();
    }
  }
}

function sharpenTrainerIcon(image, width, height) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  const source = new Uint8ClampedArray(pixels.data);
  const sharpen = (value, neighbors) => Math.max(0, Math.min(255, value * (1 + 0.6) - neighbors * 0.6 / 4));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      if (!source[index + 3]) continue;
      const neighbors = [
        y > 0 ? index - width * 4 : index, y < height - 1 ? index + width * 4 : index,
        x > 0 ? index - 4 : index, x < width - 1 ? index + 4 : index,
      ];
      for (let channel = 0; channel < 3; channel += 1) {
        const values = neighbors.map((neighbor) => source[neighbor + 3] ? source[neighbor + channel] : source[index + channel]);
        pixels.data[index + channel] = sharpen(source[index + channel], values.reduce((total, value) => total + value, 0));
      }
      pixels.data[index + 3] = sharpen(source[index + 3],
        neighbors.reduce((total, neighbor) => total + source[neighbor + 3], 0));
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

function drawExploreSprite(ctx, image, x, y, width, height, zoom, viewport, shadow = false, sharpen = false) {
  const left = Math.round((x - viewport.x) * zoom);
  const top = Math.round((y - viewport.y) * zoom);
  const renderedWidth = Math.max(1, Math.round(width * zoom));
  const renderedHeight = Math.max(1, Math.round(height * zoom));
  if (shadow) {
    ctx.save();
    ctx.fillStyle = '#263e3d';
    ctx.globalAlpha = 0.26;
    ctx.beginPath();
    ctx.ellipse(left + renderedWidth / 2, top + renderedHeight - 2, renderedWidth * 0.34, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  if (sharpen) ctx.drawImage(sharpenTrainerIcon(image, renderedWidth, renderedHeight), left, top);
  else ctx.drawImage(image, left, top, renderedWidth, renderedHeight);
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
  if (mapType === 'world') drawWrappedWorldBackground(ctx, viewport);
  else ctx.drawImage(background, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  const spriteSize = map.trainerSpriteSize ?? TRAINER_SPRITE_SIZE;
  if (chestIcon) {
    const chestSize = spriteSize + 4;
    const chestScale = Math.min(chestSize / chestIcon.width, chestSize / chestIcon.height);
    const chestWidth = chestIcon.width * chestScale;
    const chestHeight = chestIcon.height * chestScale;
    const chestX = mapType === 'world'
      ? getVisibleExploreCoordinate(chest.x, viewport.x, width) + (TRAINER_WIDTH - chestWidth) / 2
      : Math.max(0, Math.min(width - chestWidth, chest.x + (TRAINER_WIDTH - chestWidth) / 2));
    const chestY = mapType === 'world'
      ? getVisibleExploreCoordinate(chest.y, viewport.y, height) + TRAINER_HEIGHT - chestHeight
      : Math.max(0, Math.min(height - chestHeight, chest.y + TRAINER_HEIGHT - chestHeight));
    drawExploreSprite(ctx, chestIcon, chestX, chestY, chestWidth, chestHeight, zoom, viewport);
  }
  const scale = Math.min(spriteSize / trainer.width, spriteSize / trainer.height);
  const trainerWidth = trainer.width * scale;
  const trainerHeight = trainer.height * scale;
  const trainerX = Math.max(0, Math.min(width - trainerWidth, posX + (TRAINER_WIDTH - trainerWidth) / 2));
  const trainerY = Math.max(0, Math.min(height - trainerHeight, posY + TRAINER_HEIGHT - trainerHeight));
  drawExploreSprite(ctx, trainer, trainerX, trainerY, trainerWidth, trainerHeight, zoom, viewport, true, true);
  return canvas.encode('png');
}

module.exports = {
  MAP_THEMES, TRAINER_WIDTH, TRAINER_HEIGHT, getExploreMapSize,
  getExploreViewport, getExploreMovePosition, getExploreMoveBlockReason, isExploreMoveBlocked, renderExploreMap,
};
