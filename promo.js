const fs = require('fs');
const path = require('path');
const { getGoldenSpriteUrl } = require('./golden-pokemon');

const PROMO_PATH = path.join(__dirname, 'promo.json');

function normalizePromo(config) {
  if (!Number.isSafeInteger(config?.speciesId) || config.speciesId <= 0) {
    console.error('promo.json: every promo needs a positive integer speciesId.');
    return null;
  }
  return {
    name: config.name || 'Golden Pokémon',
    speciesId: config.speciesId,
    costCoins: Number.isSafeInteger(config.costCoins) ? config.costCoins : 0,
    costItems: Number.isSafeInteger(config.costItems) ? config.costItems : 1,
    itemName: config.itemName || 'Promo Token',
    itemEmoji: config.itemEmoji || '✨',
    startsAt: config.startsAt,
    endsAt: config.endsAt,
    endsAtText: config.endsAtText || 'Limited time',
    endsAtFooter: config.endsAtFooter || config.endsAtText || '',
    promoName: config.promoName,
    emoji: config.emoji,
    drops: config.drops && typeof config.drops === 'object' ? config.drops : {},
    img: config.spriteUrl || getGoldenSpriteUrl(config.speciesId),
  };
}

function isPromoActive(promo, now = Date.now()) {
  const startsAt = promo?.startsAt ? Date.parse(promo.startsAt) : NaN;
  const endsAt = promo?.endsAt ? Date.parse(promo.endsAt) : NaN;
  return (Number.isNaN(startsAt) || startsAt <= now)
    && (Number.isNaN(endsAt) || endsAt > now);
}

// Reads promo.json on every call so promo changes apply without a restart.
function getConfiguredPromos() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(PROMO_PATH, 'utf8'));
  } catch (error) {
    console.error('Failed to read promo.json:', error.message);
    return [];
  }
  return Array.isArray(config.promos) ? config.promos : [config];
}

function getActiveEggHatchPromos(now = Date.now()) {
  return getConfiguredPromos().flatMap((promo) => {
    const hatch = promo?.eggHatch;
    if (!hatch || !Number.isSafeInteger(hatch.speciesId) || hatch.speciesId <= 0
        || typeof hatch.name !== 'string' || !hatch.name.trim()) return [];
    const startsAt = hatch.startsAt ?? promo.startsAt;
    const endsAt = hatch.endsAt ?? promo.endsAt;
    if (!isPromoActive({ startsAt, endsAt }, now)) return [];
    return [{
      name: hatch.name,
      speciesId: hatch.speciesId,
      promoName: hatch.promoName || promo.promoName || promo.name,
      emoji: hatch.emoji || promo.itemEmoji || '✨',
      startsAt,
      endsAt,
    }];
  });
}

function getActivePromos(now = Date.now()) {
  return getConfiguredPromos()
    .filter((promo) => isPromoActive(promo, now))
    .map(normalizePromo)
    .filter(Boolean);
}

function getDexPromos() {
  return getConfiguredPromos()
    .map(normalizePromo)
    .filter(Boolean);
}

// Past promos live in promo.json under "history", newest first:
// { name, promoName, start, end, egg?, emoji? }
function getPastPromos(now = Date.now()) {
  let history = [];
  try {
    const config = JSON.parse(fs.readFileSync(PROMO_PATH, 'utf8'));
    history = Array.isArray(config.history) ? config.history.filter((entry) => entry && entry.name) : [];
  } catch (error) {
    console.error('Failed to read promo.json history:', error.message);
  }
  const dateLabel = (value) => new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric',
  }).format(new Date(value));
  const endedPromos = getConfiguredPromos().filter((promo) => {
    const endsAt = Date.parse(promo?.endsAt);
    return Number.isFinite(endsAt) && endsAt <= now;
  }).sort((left, right) => Date.parse(left.endsAt) - Date.parse(right.endsAt));
  for (const promo of endedPromos) {
    if (!promo.name || history.some((entry) => entry.name === promo.name)) continue;
    const start = Date.parse(promo.startsAt);
    history = [{
      name: promo.name,
      promoName: promo.promoName || `${promo.name} Promo`,
      start: Number.isFinite(start) ? dateLabel(start) : undefined,
      end: dateLabel(Date.parse(promo.endsAt)),
      emoji: promo.emoji || promo.itemEmoji,
    }, ...history];
  }
  return history;
}

function getCurrentPromo() {
  return getActivePromos()[0] || null;
}

function getPromoItemNames() {
  return getActivePromos().map((promo) => promo.itemName);
}

function getConfiguredPromoItemNames() {
  return [
    ...getConfiguredPromos().map(normalizePromo).filter(Boolean).map((promo) => promo.itemName),
    ...getConfiguredPromoHistoryItems().map((promo) => promo.itemName),
  ];
}

function getConfiguredPromoHistoryItems() {
  try {
    const config = JSON.parse(fs.readFileSync(PROMO_PATH, 'utf8'));
    return Array.isArray(config.history) ? config.history.filter((entry) =>
      typeof entry?.itemName === 'string' && entry.itemName.trim()
    ).map((entry) => ({ itemName: entry.itemName, itemEmoji: entry.emoji || '✨' })) : [];
  } catch (error) {
    console.error('Failed to read promo.json history:', error.message);
    return [];
  }
}

function findConfiguredPromoByItemName(query) {
  if (typeof query !== 'string' || !query.trim()) return null;
  const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const needle = normalize(query);
  return getConfiguredPromos().map(normalizePromo).filter(Boolean).find((promo) => normalize(promo.itemName) === needle)
    || getConfiguredPromoHistoryItems().find((promo) => normalize(promo.itemName) === needle)
    || null;
}

function findPromoByItemName(query) {
  if (typeof query !== 'string' || !query.trim()) return null;
  const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const needle = normalize(query);
  return getActivePromos().find((promo) => normalize(promo.itemName) === needle) || null;
}

function rollPromoItemDrop(promo, source, multiplier = 1) {
  const drop = promo?.drops?.[source];
  if (!drop || drop.enabled === false) return false;
  const oneIn = Number(drop.oneIn);
  if (!Number.isSafeInteger(oneIn) || oneIn < 1) return false;
  return Math.random() < multiplier / oneIn;
}

module.exports = {
  findPromoByItemName,
  findConfiguredPromoByItemName,
  getActiveEggHatchPromos,
  getActivePromos,
  getConfiguredPromoItemNames,
  getCurrentPromo,
  getDexPromos,
  getPastPromos,
  getPromoItemNames,
  isPromoActive,
  rollPromoItemDrop,
};
