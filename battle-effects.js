// Battle engine for status moves and their effects (stat stages, statuses, weather, screens, hazards...).
// A "mon" is any battler object with { name, hp, max_hp, types, moves } plus stats either on mon.stats
// ({atk,def,spd}) or directly on the mon ({atk,def,spd}). Per-battle state lives on mon.fx.
const moveInfo = require('./data/move-info.json');
const movesData = require('./data/pokemon-moves.json');
const {
  ASSAULT_VEST_ITEM,
  FOCUS_BAND_ITEM,
  KINGS_ROCK_ITEM,
  LEFTOVERS_ITEM,
  CHOICE_ITEMS,
  CHOICE_ATTACK_ITEMS,
  CHOICE_SPECIAL_ATTACK_ITEMS,
  CHOICE_SPEED_ITEMS,
  getMultiHitCount,
  getHeldItemDamageMultiplier,
  getHeldItemMoveType,
} = require('./held-item-effects');
const AB = require('./ability-effects');

const slug = (name) => String(name || '').toLowerCase().replace(/\s*\((physical|special)\)\s*$/, '').replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const STAGE_KEYS = ['atk', 'def', 'spa', 'spdef', 'spe', 'acc', 'eva'];
const STAGE_NAMES = { atk: 'Attack', def: 'Defense', spa: 'Sp. Atk', spdef: 'Sp. Def', spe: 'Speed', acc: 'accuracy', eva: 'evasiveness' };
const STATUS_NAMES = { slp: 'fell asleep', par: 'was paralyzed', brn: 'was burned', psn: 'was poisoned', tox: 'was badly poisoned', frz: 'was frozen solid' };

const B = (boost, extra = {}) => ({ boost, ...extra });
const D = (drop, extra = {}) => ({ drop, ...extra });
const H = (heal, extra = {}) => ({ heal, ...extra });
const ST = (status, extra = {}) => ({ status, ...extra });
const ALL5 = { atk: 1, def: 1, spa: 1, spdef: 1, spe: 1 };

const EFFECTS = {
  // Self stat boosts
  'swords-dance': B({ atk: 2 }), growth: B({ atk: 1, spa: 1 }), amnesia: B({ spdef: 2 }), 'iron-defense': B({ def: 2 }),
  'shell-smash': B({ atk: 2, spa: 2, spe: 2, def: -1, spdef: -1 }), harden: B({ def: 1 }), withdraw: B({ def: 1 }),
  'quiver-dance': B({ spa: 1, spdef: 1, spe: 1 }), agility: B({ spe: 2 }), 'double-team': B({ eva: 1 }),
  coil: B({ atk: 1, def: 1, acc: 1 }), 'nasty-plot': B({ spa: 2 }), 'defense-curl': B({ def: 1 }), minimize: B({ eva: 2 }),
  'cosmic-power': B({ def: 1, spdef: 1 }), 'calm-mind': B({ spa: 1, spdef: 1 }), barrier: B({ def: 2 }),
  'acid-armor': B({ def: 2 }), 'rock-polish': B({ spe: 2 }), meditate: B({ atk: 1 }), 'dragon-dance': B({ atk: 1, spe: 1 }),
  'work-up': B({ atk: 1, spa: 1 }), sharpen: B({ atk: 1 }), 'cotton-guard': B({ def: 3 }), autotomize: B({ spe: 2 }),
  'hone-claws': B({ atk: 1, acc: 1 }), 'tail-glow': B({ spa: 3 }), 'defend-order': B({ def: 1, spdef: 1 }),
  'bulk-up': B({ atk: 1, def: 1 }), howl: B({ atk: 1 }), 'shift-gear': B({ spe: 2, atk: 1 }), 'gear-up': B({ atk: 1, spa: 1 }),
  'no-retreat': B({ ...ALL5 }), 'clangorous-soul': B({ ...ALL5 }, { cost: 1 / 3 }), geomancy: B({ spa: 2, spdef: 2, spe: 2 }, { charging: true }),
  stockpile: B({ def: 1, spdef: 1 }, { stockpile: true }), 'flower-shield': B({ def: 1 }), 'stuff-cheeks': B({ def: 2 }),
  'belly-drum': B({}, { cost: 0.5, maxAtk: true }), 'fillet-away': B({ atk: 2, spa: 2, spe: 2 }, { cost: 0.5 }),
  shelter: B({ def: 2 }), 'take-heart': B({ spa: 1, spdef: 1 }, { cure: true }), acupressure: { randomBoost: 2 },
  'tidy-up': B({ atk: 1, spe: 1 }, { clearHazards: true }), 'power-up-punch': undefined,
  'focus-energy': { flag: 'focus', text: 'is getting pumped!' }, 'laser-focus': { flag: 'laser', text: 'concentrated intensely!' },
  'lock-on': { flag: 'sureHit', text: 'took aim!', foe: true }, 'mind-reader': { flag: 'sureHit', text: 'took aim!', foe: true },
  'odor-sleuth': { flag: 'sureHit', text: 'took aim!', foe: true }, foresight: { flag: 'sureHit', text: 'took aim!', foe: true },
  'miracle-eye': { flag: 'miracleEye', onFoe: true, foe: true, sure: true, text: 'was identified!' }, charge: { flag: 'charge', text: 'began charging power!', boost: { spdef: 1 } },
  'magnet-rise': { timer: ['magnetRise', 5], text: 'levitated with electromagnetism!' },
  telekinesis: { timer: ['telekinesis', 3], text: 'was hurled into the air!', foe: true },
  'aqua-ring': { flag: 'aquaRing', text: 'surrounded itself with a veil of water!' }, ingrain: { flag: 'ingrain', text: 'planted its roots!' },
  // Foe stat drops
  growl: D({ atk: -1 }, { sound: true }), leer: D({ def: -1 }), 'tail-whip': D({ def: -1 }), screech: D({ def: -2 }, { sound: true }),
  'scary-face': D({ spe: -2 }), 'string-shot': D({ spe: -2 }), smokescreen: D({ acc: -1 }), 'sand-attack': D({ acc: -1 }),
  flash: D({ acc: -1 }), kinesis: D({ acc: -1 }), 'sweet-scent': D({ eva: -2 }), 'feather-dance': D({ atk: -2 }), charm: D({ atk: -2 }),
  'baby-doll-eyes': D({ atk: -1 }), 'fake-tears': D({ spdef: -2 }), 'metal-sound': D({ spdef: -2 }, { sound: true }),
  'cotton-spore': D({ spe: -2 }, { powder: true }), 'eerie-impulse': D({ spa: -2 }), captivate: D({ spa: -2 }, { oppositeGender: true }),
  'noble-roar': D({ atk: -1, spa: -1 }, { sound: true }), tickle: D({ atk: -1, def: -1 }),
  confide: D({ spa: -1 }, { sound: true, sure: true, bypassProtect: true }),
  'play-nice': D({ atk: -1 }), 'tearful-look': D({ atk: -1, spa: -1 }, { sure: true, bypassProtect: true }),
  'parting-shot': D({ atk: -1, spa: -1 }, { sound: true }),
  'tar-shot': D({ spe: -1 }, { tarShot: true }), 'spicy-extract': { foe: true, sure: true, stages: { atk: 2, def: -2 } },
  memento: D({ atk: -2, spa: -2 }, { selfFaint: true }), 'strength-sap': D({ atk: -1 }, { sapHeal: true }),
  'venom-drench': D({ atk: -1, spa: -1, spe: -1 }, { needsPoison: true }), 'toxic-thread': D({ spe: -1 }, { status: 'psn' }),
  octolock: { foe: true, onFoe: true, flag: 'octolock', text: 'is locked in an octopus grip!' },
  // Statuses
  'sleep-powder': ST('slp', { powder: true }), spore: ST('slp', { powder: true }), hypnosis: ST('slp'), sing: ST('slp', { sound: true }),
  'lovely-kiss': ST('slp'), 'grass-whistle': ST('slp', { sound: true }), 'dark-void': ST('slp'),
  'stun-spore': ST('par', { powder: true }), 'thunder-wave': ST('par', { groundImmune: true }), glare: ST('par'),
  'poison-powder': ST('psn', { powder: true }), 'poison-gas': ST('psn'), toxic: ST('tox'), 'will-o-wisp': ST('brn'),
  supersonic: { foe: true, confuse: true, sound: true }, 'confuse-ray': { foe: true, confuse: true }, 'teeter-dance': { foe: true, confuse: true },
  swagger: { foe: true, confuse: true, boostFoe: { atk: 2 } }, flatter: { foe: true, confuse: true, boostFoe: { spa: 1 } },
  'sweet-kiss': { foe: true, confuse: true }, yawn: { foe: true, yawn: true }, 'leech-seed': { foe: true, leech: true },
  attract: { foe: true, attract: true }, nightmare: { foe: true, nightmare: true }, torment: { foe: true, timer: ['torment', 99], text: 'was subjected to torment!' },
  taunt: { foe: true, timer: ['taunt', 3], text: 'fell for the taunt!' }, disable: { foe: true, disable: true },
  encore: { foe: true, encore: true }, 'heal-block': { foe: true, timer: ['healBlock', 5], text: 'was prevented from healing!' },
  embargo: { foe: true, timer: ['embargo', 5], text: 'can no longer use items!' }, imprison: { flag: 'imprison', text: 'sealed the moves it shares with the foe!' },
  'psycho-shift': { foe: true, psychoShift: true }, quash: { foe: true, flag: 'quashed', onFoe: true, text: 'was forced to move last!' },
  powder: { foe: true, flag: 'powdered', onFoe: true, text: 'was covered in powder!' }, electrify: { foe: true, flag: 'electrified', onFoe: true, text: 'was charged with electricity!' },
  'perish-song': { perish: true }, 'destiny-bond': { flag: 'destinyBond', text: 'is trying to take its foe down with it!' },
  curse: { curse: true }, 'mean-look': { foe: true, nothing: 'The foe can no longer flee... (no escape needed here)' },
  // Healing
  recover: H(0.5), roost: H(0.5), 'slack-off': H(0.5), 'soft-boiled': H(0.5), 'milk-drink': H(0.5), 'heal-order': H(0.5),
  'shore-up': H(0.5, { weather: 'sand' }), synthesis: H(0.5, { weather: 'sun' }), 'morning-sun': H(0.5, { weather: 'sun' }),
  moonlight: H(0.5, { weather: 'sun' }), 'life-dew': H(0.25), 'jungle-healing': H(0.25, { cure: true }),
  'lunar-blessing': H(0.25, { cure: true, boost: { eva: 0 } }), 'heal-pulse': { foe: true, healFoe: 0.5, sure: true },
  'floral-healing': { foe: true, healFoe: 0.5, sure: true }, rest: { rest: true }, wish: { wish: true }, 'pain-split': { foe: true, painSplit: true, sure: true },
  swallow: { swallow: true }, 'heal-bell': { cure: true, text: 'A bell chimed and its status was cured!' },
  aromatherapy: { cure: true, text: 'A soothing aroma cured its status!' }, refresh: { cure: true }, purify: { foe: true, purify: true, sure: true },
  'healing-wish': { healingWish: true }, 'lunar-dance': { healingWish: true }, 'revival-blessing': { revive: true },
  // Protection
  protect: { protect: 'protect' }, detect: { protect: 'protect' }, endure: { protect: 'endure' }, 'spiky-shield': { protect: 'spiky' },
  'kings-shield': { protect: 'kings' }, 'baneful-bunker': { protect: 'baneful' }, obstruct: { protect: 'obstruct' },
  'silk-trap': { protect: 'silk' }, 'burning-bulwark': { protect: 'burning' }, 'mat-block': { protect: 'protect', firstTurn: true },
  'quick-guard': { protect: 'quick' }, 'crafty-shield': { protect: 'crafty' }, 'wide-guard': { nothing: 'It had no effect in a single battle.' },
  'magic-coat': { flag: 'magicCoat', text: 'shrouded itself with a reflecting aura!' }, snatch: { flag: 'snatch', text: 'waits for a chance to snatch a move!' },
  // Field
  reflect: { side: 'reflect', turns: 5 }, 'light-screen': { side: 'lightScreen', turns: 5 }, 'aurora-veil': { side: 'veil', turns: 5, needs: 'hail' },
  safeguard: { side: 'safeguard', turns: 5 }, mist: { side: 'mist', turns: 5 }, tailwind: { side: 'tailwind', turns: 4 },
  'lucky-chant': { side: 'luckyChant', turns: 5 }, spikes: { hazard: 'spikes', max: 3 }, 'toxic-spikes': { hazard: 'tspikes', max: 2 },
  'stealth-rock': { hazard: 'rocks', max: 1 }, 'sticky-web': { hazard: 'web', max: 1 }, defog: { defog: true, foe: true, sure: true },
  'court-change': { courtChange: true }, 'rain-dance': { weather: 'rain' }, 'sunny-day': { weather: 'sun' },
  sandstorm: { weather: 'sand' }, hail: { weather: 'hail' }, snowscape: { weather: 'hail' },
  'grassy-terrain': { terrain: 'grassy' }, 'electric-terrain': { terrain: 'electric' }, 'psychic-terrain': { terrain: 'psychic' },
  'misty-terrain': { terrain: 'misty' }, 'trick-room': { room: 'trickRoom' }, 'wonder-room': { room: 'wonder' }, 'magic-room': { room: 'magic' },
  gravity: { room: 'gravity' }, 'water-sport': { room: 'waterSport' }, 'mud-sport': { room: 'mudSport' }, 'ion-deluge': { room: 'ionDeluge' },
  'fairy-lock': { nothing: 'Neither side can flee... (no escape needed here)' },
  haze: { haze: true }, substitute: { substitute: true }, nature: undefined, 'topsy-turvy': { foe: true, topsy: true, sure: true },
  'psych-up': { foe: true, psychUp: true, sure: true }, 'power-swap': { foe: true, swap: ['atk', 'spa'], sure: true },
  'guard-swap': { foe: true, swap: ['def', 'spdef'], sure: true }, 'speed-swap': { foe: true, swapStat: 'spe', sure: true },
  'heart-swap': { foe: true, swap: STAGE_KEYS, sure: true }, 'power-trick': { powerTrick: true }, 'guard-split': { foe: true, split: 'def', sure: true },
  'power-split': { foe: true, split: 'atk', sure: true }, transform: { foe: true, transform: true, sure: true }, mimic: { foe: true, mimic: true, sure: true },
  sketch: { foe: true, mimic: true, sure: true }, conversion: { typeSelf: 'first' }, 'conversion-2': { typeSelf: 'resist' }, camouflage: { typeSelf: 'normal' },
  'reflect-type': { foe: true, typeSelf: 'copy', sure: true }, soak: { foe: true, typeFoe: ['water'] }, 'magic-powder': { foe: true, typeFoe: ['psychic'], powder: true },
  'trick-or-treat': { foe: true, addTypeFoe: 'ghost' }, 'forests-curse': { foe: true, addTypeFoe: 'grass' },
  // Move-calling
  metronome: { call: 'random' }, copycat: { call: 'copycat' }, 'mirror-move': { call: 'mirror' }, 'me-first': { call: 'mirror' },
  'sleep-talk': { call: 'sleeptalk' }, 'nature-power': { call: 'tri-attack' }, assist: { call: 'random' },
  // Moves that do nothing meaningful in a one-on-one battle without items/abilities/allies/switching
  splash: { nothing: 'But nothing happened!' }, teleport: { nothing: 'But it failed!' }, 'baton-pass': { baton: true },
  whirlwind: { nothing: 'But it failed!' }, roar: { nothing: 'But it failed!' }, 'helping-hand': { nothing: 'But it failed!' },
  'ally-switch': { nothing: 'But it failed!' }, 'after-you': { nothing: 'But it failed!' }, instruct: { nothing: 'But it failed!' },
  'follow-me': { nothing: 'But it failed!' }, 'rage-powder': { nothing: 'But it failed!' }, spotlight: { nothing: 'But it failed!' },
  'shed-tail': { nothing: 'But it failed!' }, 'play-rough': undefined,
  'magnetic-flux': { nothing: 'But it failed!' }, 'aromatic-mist': { nothing: 'But it failed!' },
  'dragon-cheer': { flag: 'focus', text: 'is getting pumped!' }, coaching: { nothing: 'But it failed!' },
  'corrosive-gas': { nothing: 'But it had no effect here.' }, 'chilly-reception': { weather: 'hail' },
  'simple-beam': { foe: true, abilityTarget: 'Simple' }, 'worry-seed': { foe: true, abilityTarget: 'Insomnia' },
  entrainment: { foe: true, abilityTarget: 'copy' }, 'gastro-acid': { foe: true, abilityTarget: null },
  'role-play': { foe: true, abilityUser: 'copy', sure: true }, 'skill-swap': { foe: true, abilitySwap: true, sure: true },
};
for (const name of [ 'doodle', 'trick', 'switcheroo',
  'recycle', 'bestow', 'teatime', 'rototiller', 'decorate', 'grudge', 'spite', 'block', 'spider-web', 'topsy-turvy-x', 'psychic-noise-x']) {
  if (!EFFECTS[name]) EFFECTS[name] = { nothing: 'But it had no effect here.' };
}
EFFECTS['spider-web'] = { nothing: 'But it had no effect here.' };
for (const key of Object.keys(EFFECTS)) if (!EFFECTS[key]) delete EFFECTS[key];
for (const [key, eff] of Object.entries(EFFECTS)) {
  if (eff.drop || eff.status || eff.confuse) eff.foe = true;
}

const SOUND_MOVES = new Set(Object.entries(EFFECTS).filter(([, e]) => e.sound).map(([k]) => k));
// Moves that force the user to skip its next turn after hitting.
const RECHARGE_MOVES = new Set([
  'hyper-beam', 'giga-impact', 'blast-burn', 'hydro-cannon', 'frenzy-plant', 'rock-wrecker',
  'roar-of-time', 'prismatic-laser', 'meteor-assault', 'eternabeam',
]);
const FLINCH_CHANCES = {
  'air-slash': 30, astonish: 30, bite: 30, 'bone-club': 10, 'dark-pulse': 20, 'double-iron-bash': 30,
  'dragon-rush': 20, extrasensory: 10, 'fake-out': 100, 'fiery-wrath': 20, 'fire-fang': 10,
  'floaty-fall': 30, headbutt: 30, 'heart-stamp': 30, 'hyper-fang': 10, 'ice-fang': 10,
  'icicle-crash': 30, 'iron-head': 30, 'mountain-gale': 30, 'needle-arm': 30, 'rock-slide': 30,
  'rolling-kick': 30, 'sky-attack': 30, snore: 30, steamroller: 30, stomp: 30, 'thunder-fang': 10,
  'triple-arrows': 50, twister: 20, 'upper-hand': 100, waterfall: 20, 'zen-headbutt': 20, 'zing-zap': 30,
};

const stageMult = (s) => (s >= 0 ? (2 + s) / 2 : 2 / (2 - s));
const accMult = (s) => (s >= 0 ? (3 + s) / 3 : 3 / (3 - s));

function fx(m) {
  if (!m.fx) {
    m.fx = {
      stages: { atk: 0, def: 0, spa: 0, spdef: 0, spe: 0, acc: 0, eva: 0 },
      status: null, sleep: 0, tox: 0, confuse: 0, flinch: false, lastMove: null, protectStreak: 0, stockpile: 0, sub: 0,
    };
  }
  return m.fx;
}

function hitSubstitute(mon, damage) {
  const f = fx(mon);
  if (!(f.sub > 0) || !(damage > 0)) return null;
  const absorbed = Math.min(f.sub, damage);
  f.sub -= absorbed;
  return { absorbed, broken: f.sub === 0 };
}

function createField() {
  const side = () => ({ reflect: 0, lightScreen: 0, veil: 0, safeguard: 0, mist: 0, tailwind: 0, luckyChant: 0, spikes: 0, tspikes: 0, rocks: 0, web: 0, wish: null, healingWish: false });
  return {
    weather: null, weatherTurns: 0, weatherSource: null, terrain: null, terrainTurns: 0, trickRoom: 0, gravity: 0, wonder: 0, magic: 0,
    waterSport: 0, mudSport: 0, ionDeluge: false, scatteredCoins: 0, coinBonus: false, echoedVoice: null,
    sides: { player: side(), enemy: side() },
  };
}

const baseStat = (m, key) => (m.stats ? m.stats[key] : m[key]);
function setBaseStat(m, key, value) { if (m.stats) m.stats[key] = value; else m[key] = value; }
const other = (side) => (side === 'player' ? 'enemy' : 'player');
const isGrounded = (m, field) => {
  const f = fx(m);
  if (field.gravity > 0) return true;
  return !m.types.includes('flying') && !(f.magnetRise > 0) && !(f.telekinesis > 0);
};

function effectiveSpeed(m, field, side) {
  const f = fx(m);
  let speed = (baseStat(m, 'spd') || 1) * stageMult(f.stages.spe);
  if (CHOICE_SPEED_ITEMS.has(m.held_item)) speed *= 1.5;
  if (f.status === 'par' && !AB.has(m, 'quick-feet')) speed *= 0.5;
  if (field.sides[side].tailwind > 0) speed *= 2;
  return speed * AB.speedMultiplier(m, field);
}

// Stat multiplier for outgoing damage calculations: stage-adjusted attack and defense for a move.
// Sp. Atk / Sp. Def EVs add what they would to a dedicated special stat (this game stores only Atk and Def).
const evBonus = (m, key) => {
  const bonus = Math.floor(Math.floor((m[key] || 0) / 4) * (m.level || 0) / 100);
  const ivKey = key === 'ev_spa' ? 'spa_iv' : key === 'ev_spdef' ? 'spdef_iv' : null;
  return ivKey && m[ivKey] === 31 ? Math.floor(bonus * 11 / 10) : bonus;
};

function damageStats(attacker, defender, move, field) {
  const af = fx(attacker); const df = fx(defender);
  const physical = move.category !== 'special';
  let defKey = physical ? 'def' : 'spdef';
  if (field.wonder > 0) defKey = physical ? 'spdef' : 'def';
  let atk = (baseStat(attacker, 'atk') + (physical ? 0 : evBonus(attacker, 'ev_spa'))) * stageMult(af.stages[physical ? 'atk' : 'spa']);
  if (physical && CHOICE_ATTACK_ITEMS.has(attacker.held_item)) atk *= 1.5;
  if (!physical && CHOICE_SPECIAL_ATTACK_ITEMS.has(attacker.held_item)) atk *= 1.5;
  if (af.status === 'brn' && physical && !AB.has(attacker, 'guts')) atk *= 0.5;
  const def = (baseStat(defender, 'def') + (defKey === 'spdef' ? evBonus(defender, 'ev_spdef') : 0))
    * stageMult(df.stages[defKey])
    * (defender.held_item === ASSAULT_VEST_ITEM && defKey === 'spdef' ? 1.5 : 1);
  return { atk: Math.max(1, atk), def: Math.max(1, def), physical };
}

const getPriority = (move) => moveInfo[slug(move.name)]?.priority ?? 0;

function battleTurn(field, turn) {
  return Number.isInteger(turn) ? turn : field?.turn || 0;
}

function echoedVoicePower(field, turn) {
  const state = field?.echoedVoice;
  const current = battleTurn(field, turn);
  if (!state || (state.turn !== current && state.turn !== current - 1)) return 40;
  return state.turn === current ? state.power : Math.min(200, state.power + 40);
}

// Record execution before accuracy, protection or immunity can stop the damage.
function recordMoveUse(move, field, turn) {
  if (slug(move.name) !== 'echoed-voice' || !field) return;
  const current = battleTurn(field, turn);
  field.echoedVoice = { turn: current, power: echoedVoicePower(field, current) };
}

function effectivePower(move, stages, field, turn) {
  if (slug(move.name) === 'echoed-voice') return echoedVoicePower(field, turn);
  // Stored Power / Power Trip: 20 base power plus 20 for every positive stat stage the user has.
  if (!['stored-power', 'power-trip'].includes(slug(move.name))) return move.power;
  const boosts = Object.values(stages || {}).reduce((sum, stage) => sum + Math.max(0, stage), 0);
  return 20 + 20 * boosts;
}

function fieldMovePowerMultiplier(move, defender, field) {
  const key = slug(move.name);
  const weather = AB.activeWeather(field);
  let multiplier = 1;
  if (['solar-beam', 'solar-blade'].includes(key) && weather && weather !== 'sun') multiplier *= 0.5;
  if (field.terrain === 'electric' && key === 'rising-voltage' && isGrounded(defender, field)) multiplier *= 2;
  if (field.terrain === 'grassy' && ['earthquake', 'bulldoze', 'magnitude'].includes(key)
      && isGrounded(defender, field)) multiplier *= 0.5;
  return multiplier;
}

function fieldDamageMultiplier(type, attacker, defender, field) {
  let multiplier = 1;
  if (AB.weatherBlocksMove(field, type)) return 0;
  const weather = AB.activeWeather(field);
  if (weather === 'rain') multiplier *= type === 'water' ? 1.5 : type === 'fire' ? 0.5 : 1;
  if (weather === 'sun') multiplier *= type === 'fire' ? 1.5 : type === 'water' ? 0.5 : 1;
  if (isGrounded(attacker, field)) {
    if (field.terrain === 'grassy' && type === 'grass') multiplier *= 1.3;
    if (field.terrain === 'electric' && type === 'electric') multiplier *= 1.3;
    if (field.terrain === 'psychic' && type === 'psychic') multiplier *= 1.3;
  }
  if (field.terrain === 'misty' && type === 'dragon' && isGrounded(defender, field)) multiplier *= 0.5;
  return multiplier;
}

function fieldMoveAccuracy(move, field) {
  const weather = AB.activeWeather(field);
  const key = slug(move.name);
  if (['thunder', 'hurricane'].includes(key)) {
    if (weather === 'rain') return 100;
    if (weather === 'sun') return 50;
  }
  if (key === 'blizzard' && weather === 'hail') return 100;
  return move.accuracy;
}

function stageText(delta, label, name) {
  const size = Math.abs(delta);
  if (delta > 0) return `${name}'s ${label} ${size >= 3 ? 'rose drastically' : size === 2 ? 'rose sharply' : 'rose'}!`;
  return `${name}'s ${label} ${size >= 3 ? 'severely fell' : size === 2 ? 'harshly fell' : 'fell'}!`;
}

function changeStage(ctx, mon, side, key, delta, L, fromFoe = false, bypassSubstitute = false) {
  const f = fx(mon);
  if (fromFoe && delta < 0) {
    if (ctx.field.sides[side].mist > 0) { L(`${mon.name} is protected by Mist!`); return false; }
    if (f.sub > 0 && !bypassSubstitute) return false;
    if (AB.blocksStatDrop(mon, key)) { L(`${mon.name}'s **${mon.ability}** prevents its ${STAGE_NAMES[key]} from being lowered!`); return false; }
  }
  delta = AB.adjustStageDelta(mon, delta);
  if (key === 'eva' && delta > 0 && f.miracleEye) {
    L(`${mon.name}'s evasion cannot rise while Miracle Eye is active!`);
    return false;
  }
  const next = Math.max(-6, Math.min(6, f.stages[key] + delta));
  if (next === f.stages[key]) {
    L(`${mon.name}'s ${STAGE_NAMES[key]} won't go any ${delta > 0 ? 'higher' : 'lower'}!`);
    return false;
  }
  const applied = next - f.stages[key];
  f.stages[key] = next;
  L(stageText(applied, STAGE_NAMES[key], mon.name));
  if (fromFoe && applied < 0) AB.onStatDropped(AH, ctx, mon, side, L);
  return true;
}

function healMon(mon, amount, L) {
  const f = fx(mon);
  if (f.healBlock > 0) { L(`${mon.name} can't heal while Heal Block is active!`); return false; }
  const before = mon.hp;
  mon.hp = Math.min(mon.max_hp, mon.hp + Math.max(1, Math.floor(amount)));
  if (mon.hp === before) { L(`${mon.name}'s HP is already full!`); return false; }
  L(`${mon.name} restored **${mon.hp - before}** HP.`);
  return true;
}

function inflictStatus(ctx, mon, side, status, L, { quiet = false, sourceSide = null } = {}) {
  const f = fx(mon);
  const fail = (text) => { if (!quiet) L(text); return false; };
  if (f.status) return fail(`${mon.name} is already ${f.status === 'slp' ? 'asleep' : 'afflicted'}!`);
  if (ctx.worldBoss && side === 'enemy') return fail(`It doesn't affect ${mon.name}...`);
  if (f.sub > 0 && sourceSide && sourceSide !== side) return fail('But it failed!');
  if (ctx.field.sides[side].safeguard > 0 && sourceSide && sourceSide !== side) return fail(`${mon.name} is protected by Safeguard!`);
  const sourceMon = sourceSide ? (sourceSide === 'player' ? ctx.player : ctx.enemy) : null;
  const abilityBlock = AB.statusBlocked(ctx, mon, status, sourceMon);
  if (abilityBlock) return fail(abilityBlock);
  const grounded = isGrounded(mon, ctx.field);
  if (ctx.field.terrain === 'misty' && grounded) return fail(`${mon.name} is protected by the Misty Terrain!`);
  if (status === 'slp' && ctx.field.terrain === 'electric' && grounded) return fail(`${mon.name} is protected by the Electric Terrain!`);
  if (status === 'par' && mon.types.includes('electric')) return fail(`It doesn't affect ${mon.name}...`);
  if (status === 'brn' && mon.types.includes('fire')) return fail(`It doesn't affect ${mon.name}...`);
  if ((status === 'psn' || status === 'tox') && (mon.types.includes('poison') || mon.types.includes('steel'))
      && !AB.has(sourceMon, 'corrosion')) return fail(`It doesn't affect ${mon.name}...`);
  if (status === 'frz' && (mon.types.includes('ice') || ctx.field.weather === 'sun')) return fail(`It doesn't affect ${mon.name}...`);
  f.status = status;
  f.sleep = status === 'slp' ? 1 + Math.floor(Math.random() * 3) : 0;
  f.tox = status === 'tox' ? 1 : 0;
  L(`${mon.name} ${STATUS_NAMES[status]}!`);
  AB.onStatusInflicted(AH, ctx, mon, status, side, sourceMon, sourceSide);
  return true;
}

function cureStatus(mon) {
  const f = fx(mon);
  const had = f.status;
  f.status = null; f.sleep = 0; f.tox = 0; f.nightmare = false;
  return had;
}

// Build an enemy move list: up to 3 damaging moves plus one random supported status move when available.
function buildEnemyMoves(learnset, limit = 4, random = Math.random) {
  const damaging = learnset.filter((m) => m.power > 0);
  const status = learnset.filter((m) => !m.power && EFFECTS[slug(m.name)] && !EFFECTS[slug(m.name)].nothing && !EFFECTS[slug(m.name)].baton);
  const pool = damaging.length ? damaging : learnset;
  if (!status.length || pool.length === 0) return pool.slice(0, limit);
  const picks = pool.slice(0, limit - 1);
  picks.push(status[Math.floor(random() * status.length)]);
  return picks;
}

function isUseful(move, user, target, field, side) {
  if (move.power > 0) return true;
  const eff = EFFECTS[slug(move.name)];
  if (!eff) return false;
  if (eff.nothing || eff.baton || eff.call === 'sleeptalk') return false;
  const uf = fx(user); const tf = fx(target);
  if (eff.heal || eff.rest || eff.swallow) return user.hp < user.max_hp * 0.7;
  if (eff.boost) return Object.entries(eff.boost).some(([k, v]) => v > 0 && uf.stages[k] < 4);
  if (eff.drop) return Object.entries(eff.drop).some(([k, v]) => tf.stages[k] > -4);
  if (eff.status) return !tf.status;
  if (eff.confuse) return !(tf.confuse > 0);
  if (eff.side) return !(field.sides[side][eff.side] > 0);
  if (eff.hazard) return field.sides[other(side)][eff.hazard] < (eff.max || 1);
  if (eff.weather) return !field.weatherSource && field.weather !== eff.weather;
  if (eff.terrain) return field.terrain !== eff.terrain;
  if (eff.protect) return uf.protectStreak === 0 && Math.random() < 0.4;
  if (eff.substitute) return !(uf.sub > 0) && user.hp > user.max_hp * 0.5;
  if (eff.leech) return !tf.leech;
  return true;
}

function chooseEnemyMove(enemy, player, field) {
  if (fx(enemy).chargingMove) return fx(enemy).chargingMove;
  const moves = enemy.moves || [];
  const damaging = moves.filter((m) => m.power > 0);
  const status = moves.filter((m) => !m.power && isUseful(m, enemy, player, field, 'enemy'));
  if (status.length && (!damaging.length || Math.random() < 0.35)) return status[Math.floor(Math.random() * status.length)];
  const pool = damaging.length ? damaging : moves;
  return pool[Math.floor(Math.random() * pool.length)];
}

function onSwitchIn(ctx, mon, side, L) {
  if (side === 'player' && mon.held_item === 'Luck Incense') ctx.field.coinBonus = true;
  fx(mon).choiceMove = null;
  fx(mon).choiceMoveSlug = null;
  fx(mon).miracleEye = false;
  const s = ctx.field.sides[side];
  if (s.healingWish) {
    s.healingWish = false;
    mon.hp = mon.max_hp; cureStatus(mon);
    L(`${mon.name} was healed by the healing wish!`);
  }
  const grounded = isGrounded(mon, ctx.field);
  if (s.rocks && !AB.ignoresIndirect(mon)) {
    const mult = ctx.typeEff ? ctx.typeEff('rock', mon.types) : 1;
    const dmg = Math.max(1, Math.floor(mon.max_hp * mult / 8));
    mon.hp = Math.max(1, mon.hp - dmg); L(`Pointed stones dug into ${mon.name} for **${dmg}** damage!`);
  }
  if (s.spikes && grounded && !AB.ignoresIndirect(mon)) {
    const dmg = Math.max(1, Math.floor(mon.max_hp * [0, 1 / 8, 1 / 6, 1 / 4][s.spikes]));
    mon.hp = Math.max(1, mon.hp - dmg); L(`${mon.name} was hurt by the spikes for **${dmg}** damage!`);
  }
  if (s.tspikes && grounded) {
    if (mon.types.includes('poison')) { s.tspikes = 0; L(`${mon.name} absorbed the poison spikes!`); }
    else inflictStatus(ctx, mon, side, s.tspikes >= 2 ? 'tox' : 'psn', L);
  }
  if (s.web && grounded) changeStage(ctx, mon, side, 'spe', -1, L);
  const foe = side === 'player' ? ctx.enemy : ctx.player;
  activateGainedAbility(ctx, { mon, side }, { mon: foe, side: other(side) }, L);
}

function activateGainedAbility(ctx, A, B, L) {
  fx(A.mon).onField = true;
  AB.clearWeatherSource(ctx, null, L);
  cureAbilityConditions(A.mon, L);
  AB.entry(AH, ctx, A, B, L);
}

function cureAbilityConditions(mon, L) {
  const f = fx(mon);
  if (AB.has(mon, 'insomnia', 'vital-spirit') && f.status === 'slp') {
    cureStatus(mon);
    L(`${mon.name}'s **${mon.ability}** woke it up!`);
  }
  if (AB.has(mon, 'own-tempo') && f.confuse > 0) {
    f.confuse = 0;
    L(`${mon.name}'s **Own Tempo** cured its confusion!`);
  }
}

function onSwitchOut(ctx, mon, side) {
  const f = fx(mon);
  const foe = side === 'player' ? ctx.enemy : ctx.player;
  AB.clearWeatherSource(ctx, mon, (text) => ctx.log?.push(`↳ ${text}`), true);
  f.onField = false;
  if (foe && fx(foe).octolock?.source === mon) fx(foe).octolock = null;
  if (Object.prototype.hasOwnProperty.call(f, 'originalAbility')) {
    mon.ability = f.originalAbility;
    delete f.originalAbility;
  }
  f.chargingMove = null;
  f.octolock = null;
  f.disabledMoves = {};
  f.disableAppliedTurn = null;
  f.miracleEye = false;
  f.tarShot = false;
  f.focus = 0;
  f.confuse = 0;
  f.sub = 0;
  for (const key of STAGE_KEYS) f.stages[key] = 0;
}

function isOctolocked(mon, foe) {
  return Boolean(mon && foe && foe.hp > 0 && fx(mon).octolock?.source === foe
    && !mon.types.includes('ghost'));
}

function moveAccuracyMultiplier(attacker, defender, move, field) {
  const af = fx(attacker); const df = fx(defender);
  const evasion = df.miracleEye ? Math.min(0, df.stages.eva) : df.stages.eva;
  return accMult(Math.max(-6, Math.min(6, af.stages.acc - evasion)))
    * AB.accuracyMultiplier(attacker, defender, move, field);
}

function applyFlinchEffect(attacker, defender, move, hitCount, L) {
  if (defender.hp <= 0 || AB.blocksSecondaryEffects(attacker, defender)) return;
  const nativeChance = FLINCH_CHANCES[slug(move.name)];
  const hasStench = AB.has(attacker, 'stench');
  const hasItem = [KINGS_ROCK_ITEM, 'Razor Fang'].includes(attacker.held_item);
  if (!nativeChance && (!hasStench && !hasItem
      || /flinch/i.test(moveInfo[slug(move.name)]?.description || ''))) return;
  const chance = nativeChance
    ? Math.min(1, nativeChance / 100 * (AB.has(attacker, 'serene-grace') ? 2 : 1))
    : 0.1;
  for (let hit = 0; hit < hitCount; hit += 1) {
    if (Math.random() < chance) {
      fx(defender).flinch = true;
      L(nativeChance ? `${defender.name} may flinch!`
        : `${defender.name} may flinch from ${hasStench ? `${attacker.name}'s Stench` : attacker.held_item}!`);
      break;
    }
  }
}

function typeEffOf(ctx, type, types) { return ctx.typeEff ? ctx.typeEff(type, types) : 1; }

function tarShotMultiplier(type, target) {
  return type === 'fire' && target && fx(target).tarShot ? 2 : 1;
}

function miracleEyeTypes(type, types, target) {
  return type === 'psychic' && target && fx(target).miracleEye
    ? types.filter((entry) => entry !== 'dark') : types;
}

function useProtect(ctx, A, eff, L) {
  const f = fx(A.mon);
  const chance = f.protectStreak > 0 ? Math.pow(1 / 3, f.protectStreak) : 1;
  if (Math.random() >= chance) { f.protectStreak = 0; L('But it failed!'); return; }
  f.protect = eff.protect;
  f.protectStreak += 1;
  L(`${A.mon.name} ${eff.protect === 'endure' ? 'braced itself!' : 'protected itself!'}`);
}

function chooseCalledMove(ctx, A, B, kind) {
  const f = fx(A.mon);
  if (kind === 'copycat' || kind === 'mirror') return fx(B.mon).lastMove;
  if (kind === 'sleeptalk') {
    if (f.status !== 'slp') return null;
    const options = (A.mon.moves || []).filter((m) => slug(m.name) !== 'sleep-talk');
    return options.length ? options[Math.floor(Math.random() * options.length)] : null;
  }
  if (kind === 'tri-attack') return movesData.moves['tri-attack'] || null;
  const banned = new Set(['metronome', 'copycat', 'mirror-move', 'assist', 'me-first', 'sleep-talk', 'transform', 'mimic', 'sketch', 'nature-power', 'struggle']);
  const keys = Object.keys(movesData.moves).filter((k) => !banned.has(k) && (movesData.moves[k].power > 0 || EFFECTS[k]));
  return movesData.moves[keys[Math.floor(Math.random() * keys.length)]];
}

function applyContactEffect(ctx, A, B, kind, L) {
  const m = A.mon;
  if (kind === 'spiky') { m.hp -= Math.max(1, Math.floor(m.max_hp / 8)); L(`${m.name} was hurt by the spiky shield!`); }
  else if (kind === 'kings') changeStage(ctx, m, A.side, 'atk', -1, L);
  else if (kind === 'baneful') inflictStatus(ctx, m, A.side, 'psn', L, { sourceSide: B.side });
  else if (kind === 'obstruct') changeStage(ctx, m, A.side, 'def', -2, L);
  else if (kind === 'silk') changeStage(ctx, m, A.side, 'spe', -1, L);
  else if (kind === 'burning') inflictStatus(ctx, m, A.side, 'brn', L, { sourceSide: B.side });
}

function applyDamageMove(ctx, A, B, move, L, depth = 0) {
  const m = A.mon; const t = B.mon; const f = fx(m); const tf = fx(t);
  let type = getHeldItemMoveType(move.name, move.type, m.held_item, m.name);
  if (f.electrified) { type = 'electric'; f.electrified = false; } else if (ctx.field.ionDeluge && type === 'normal') type = 'electric';
  const typeAdjust = AB.adjustMoveType(m, move, type);
  type = typeAdjust.type;
  if (AB.weatherBlocksMove(ctx.field, type)) {
    L(`${m.name} used **${move.name}**, but it failed in the harsh weather!`);
    return;
  }
  if (f.powdered && type === 'fire') {
    m.hp -= Math.max(1, Math.floor(m.max_hp / 4)); f.powdered = false;
    L(`${m.name} used **${move.name}**, but the powder exploded!`);
    return;
  }
  if (tf.protect && tf.protect !== 'endure') {
    const blocks = tf.protect === 'quick' ? getPriority(move) > 0 : tf.protect !== 'crafty';
    if (blocks) {
      L(`${m.name} used **${move.name}**, but ${t.name} protected itself!`);
      if (move.category !== 'special') applyContactEffect(ctx, A, B, tf.protect, L);
      return;
    }
  }
  const accuracy = fieldMoveAccuracy(move, ctx.field);
  if (!f.sureHit && accuracy && !AB.alwaysHits(m, t)) {
    let chance = accuracy * moveAccuracyMultiplier(m, t, move, ctx.field);
    if (m.held_item === 'Zoom Lens'
        && effectiveSpeed(m, ctx.field, A.side) < effectiveSpeed(t, ctx.field, B.side)) {
      chance *= 1.2;
    }
    chance = Math.min(100, chance);
    if (Math.random() * 100 >= chance) { L(`${m.name} used **${move.name}**, but missed.`); return; }
  }
  f.sureHit = false;
  let defTypes = AB.adjustDefenderTypes(m, type, [...t.types]);
  defTypes = miracleEyeTypes(type, defTypes, t);
  if (ctx.field.gravity > 0 && type === 'ground') defTypes = defTypes.filter((x) => x !== 'flying');
  const levitating = (tf.magnetRise > 0 || tf.telekinesis > 0) && ctx.field.gravity <= 0;
  const tarShot = tarShotMultiplier(type, t);
  const eff = (type === 'ground' && levitating) ? 0 : typeEffOf(ctx, type, defTypes) * tarShot;
  if (AB.absorb(AH, ctx, A, B, move, type, eff, L)) return;
  if (slug(move.name) === 'spectral-thief' && eff > 0) {
    const stolen = Object.entries(tf.stages)
      .filter(([, stage]) => stage > 0);
    if (stolen.length) {
      for (const [key, stage] of stolen) {
        changeStage(ctx, m, A.side, key, stage, L);
        tf.stages[key] = 0;
      }
      L(`${m.name} stole ${t.name}'s positive stat changes!`);
    }
  }
  const { atk, def, physical } = damageStats(m, t, move, ctx.field);
  let calcMove = { ...move, type };
  calcMove.power = effectivePower(move, f.stages, ctx.field, ctx.turn) * fieldMovePowerMultiplier(move, t, ctx.field);
  let dmg = eff === 0 ? 0 : ctx.calc(calcMove, atk, def, defTypes);
  if (dmg > 0) dmg *= tarShot;
  const rolledHits = getMultiHitCount(move.name, m.held_item);
  const hitCount = ctx.worldBoss ? 1 : m.held_item === 'Loaded Dice' ? rolledHits : AB.multiHitCount(m, rolledHits);
  if (dmg > 0) dmg *= hitCount;
  const heldItemMultiplier = getHeldItemDamageMultiplier(
    m.held_item, type, eff, move.category, Boolean(ctx.worldBoss)
  );
  let crit = false;
  if (dmg > 0) {
    let mult = heldItemMultiplier * fieldDamageMultiplier(type, m, t, ctx.field);
    if (f.charge && type === 'electric') mult *= 2;
    if (ctx.field.waterSport > 0 && type === 'fire') mult *= 0.33;
    if (ctx.field.mudSport > 0 && type === 'electric') mult *= 0.33;
    const chance = AB.critChance(m, t, 0.0625, f.focus || 0);
    crit = chance > 0 && (f.laser || Math.random() < chance);
    if (crit) {
      mult *= 1.5;
      // Each Aux Guard / Aux Powerguard stack cuts one critical hit's damage by 75%.
      if (tf.critGuard > 0) { tf.critGuard -= 1; mult *= 0.25; }
    }
    const ts = ctx.field.sides[B.side];
    if (!crit && (ts.veil > 0 || (physical ? ts.reflect : ts.lightScreen) > 0)) mult *= 0.5;
    mult *= AB.damageMultiplier(ctx, A, B, move, { type, eff, physical, crit, typeBoost: typeAdjust.boost });
    if (m.chamberDamageMult) mult *= m.chamberDamageMult;
    dmg = Math.max(1, Math.floor(dmg * mult));
  }
  f.charge = false; f.laser = false;
  if (RECHARGE_MOVES.has(slug(move.name))) f.recharge = true;
  if (tf.frz !== undefined) tf.frz = undefined;
  if (dmg > 0 && tf.status === 'frz' && type === 'fire') { tf.status = null; L(`${t.name} thawed out!`); }
  const substitute = hitSubstitute(t, dmg);
  if (substitute) {
    L(`${m.name} used **${move.name}** — the substitute took **${substitute.absorbed}** damage${substitute.broken ? ' and faded!' : '.'}`);
    applyMaxMoveFieldEffect(ctx, move, L);
    if (m.held_item === 'Life Orb' && m.hp > 0 && !AB.ignoresIndirect(m)) {
      const recoil = Math.max(1, Math.floor(m.max_hp / 10));
      m.hp -= recoil;
      L(`${m.name} lost **${recoil}** HP to its Life Orb recoil.`);
    }
    return;
  }
  if (dmg > 0 && !ctx.worldBoss && ['pay-day', 'make-it-rain'].includes(slug(move.name))) {
    ctx.field.scatteredCoins += 5 * m.level;
    L('Coins were scattered everywhere!');
  }
  const targetHpBefore = t.hp;
  t.hp -= dmg;
  if (dmg > 0) tf.lastHit = { dmg: Math.min(dmg, targetHpBefore), physical };
  let survivedText = '';
  if (t.hp <= 0 && tf.protect === 'endure') { t.hp = 1; survivedText = ` ${t.name} endured the hit!`; }
  else if (t.hp <= 0 && AB.survivesLethal(m, t, targetHpBefore)) {
    t.hp = 1;
    survivedText = ` ${t.name} endured the hit with its **${t.ability}**!`;
  } else if (t.hp <= 0 && t.held_item === 'Focus Sash'
      && targetHpBefore === t.max_hp && !tf.focusSashUsed) {
    tf.focusSashUsed = true;
    t.hp = 1;
    survivedText = ` ${t.name} hung on with its Focus Sash!`;
  } else if (t.hp <= 0 && t.held_item === FOCUS_BAND_ITEM && Math.random() < 0.1) {
    t.hp = 1;
    survivedText = ` ${t.name} hung on with its Focus Band!`;
  }
  if (dmg > 0) applyFlinchEffect(m, t, move, hitCount, L);
  if (dmg > 0 && m.held_item === 'Life Orb' && m.hp > 0 && !AB.ignoresIndirect(m)) {
    const recoil = Math.max(1, Math.floor(m.max_hp / 10));
    m.hp -= recoil;
    survivedText += ` ${m.name} lost **${recoil}** HP to its Life Orb recoil.`;
  }
  for (const mon of [m, t]) {
    const monFx = fx(mon);
    if (mon.hp > 0 && mon.held_item === 'Sitrus Berry' && !monFx.sitrusBerryUsed
        && mon.hp <= mon.max_hp / 2) {
      monFx.sitrusBerryUsed = true;
      healMon(mon, mon.max_hp / 4, L);
    }
  }
  L(`${m.name} used **${move.name}**${hitCount > 1 ? ` ${hitCount} times` : ''} for **${dmg}** damage` +
    `${eff > 1 ? ' — super effective!' : eff === 0 ? ' — no effect.' : eff < 1 ? ' — not very effective.' : ''}` +
    `${heldItemMultiplier > 1 ? ` ${m.held_item} boosted the move!` : ''}` +
    `${dmg > 0 && eff > 1 && AB.has(m, 'neuroforce') ? ` ✨ **${m.name}'s Neuroforce** boosted the hit!` : ''}` +
    `${crit && dmg > 0 ? ' A critical hit!' : ''}${survivedText}`);
  if (t.hp <= 0 && tf.destinyBond) { m.hp = 0; L(`${m.name} was taken down with ${t.name}!`); }
  applyDamageSecondaryEffects(ctx, A, B, t, move, dmg, L);
  AB.afterHit(AH, ctx, A, B, move, dmg, { type, crit }, L);
  const drainFraction = DRAIN_MOVES[slug(move.name)];
  if (drainFraction && dmg > 0 && m.hp > 0) {
    const damageDealt = Math.max(0, targetHpBefore - Math.max(0, t.hp));
    if (damageDealt > 0) healMon(m, Math.max(1, Math.floor(damageDealt * drainFraction)), L);
  }
}

// Fraction of damage dealt that the user heals.
const DRAIN_MOVES = { 'drain-punch': 0.5, 'draining-kiss': 0.75, 'oblivion-wing': 0.75 };

// Stat drops that damaging moves inflict on the target: [chance %, stages].
const DAMAGE_STAT_DROPS = {
  'acid-spray': [100, { spdef: -2 }], 'seed-flare': [40, { spdef: -2 }], 'energy-ball': [10, { spdef: -1 }],
  'focus-blast': [10, { spdef: -1 }], 'earth-power': [10, { spdef: -1 }], 'shadow-ball': [20, { spdef: -1 }],
  'flash-cannon': [10, { spdef: -1 }], 'bug-buzz': [10, { spdef: -1 }], 'psychic': [10, { spdef: -1 }],
  'acid': [10, { spdef: -1 }], 'crunch': [20, { def: -1 }], 'iron-tail': [30, { def: -1 }],
  'rock-smash': [50, { def: -1 }], 'liquidation': [20, { def: -1 }], 'crush-claw': [50, { def: -1 }],
  'razor-shell': [50, { def: -1 }], 'lunge': [100, { atk: -1 }], 'trop-kick': [100, { atk: -1 }],
  'spirit-break': [100, { spa: -1 }], 'moonblast': [30, { spa: -1 }], 'mystical-fire': [100, { spa: -1 }],
  'snarl': [100, { spa: -1 }], 'struggle-bug': [100, { spa: -1 }],
  'icy-wind': [100, { spe: -1 }], 'electroweb': [100, { spe: -1 }], 'bulldoze': [100, { spe: -1 }],
  'low-sweep': [100, { spe: -1 }], 'rock-tomb': [100, { spe: -1 }], 'mud-shot': [100, { spe: -1 }],
  'constrict': [10, { spe: -1 }], 'bubble-beam': [10, { spe: -1 }], 'bubble': [10, { spe: -1 }],
  'mud-slap': [100, { acc: -1 }], 'octazooka': [50, { acc: -1 }], 'mud-bomb': [30, { acc: -1 }],
  'mirror-shot': [30, { acc: -1 }], 'muddy-water': [30, { acc: -1 }], 'night-daze': [40, { acc: -1 }],
  'lumina-crash': [100, { spdef: -2 }], 'fire-lash': [100, { def: -1 }], 'thunderous-kick': [100, { def: -1 }],
  'skitter-smack': [100, { spa: -1 }], 'apple-acid': [100, { spdef: -1 }], 'grav-apple': [100, { def: -1 }],
  'triple-arrows': [50, { def: -1 }],
  'bitter-malice': [100, { atk: -1 }], glaciate: [100, { spe: -1 }], pounce: [100, { spe: -1 }],
  'breaking-swipe': [100, { atk: -1 }], 'chilling-water': [100, { atk: -1 }], 'drum-beating': [100, { spe: -1 }],
  'play-rough': [10, { atk: -1 }], 'aurora-beam': [10, { atk: -1 }], 'mist-ball': [50, { spa: -1 }],
  'luster-purge': [50, { spdef: -1 }], 'shadow-bone': [20, { def: -1 }], 'leaf-tornado': [50, { acc: -1 }],
  'max-strike': [100, { spe: -1 }], 'max-wyrmwind': [100, { atk: -1 }], 'max-phantasm': [100, { def: -1 }],
  'max-darkness': [100, { spdef: -1 }], 'max-flutterby': [100, { spa: -1 }],
};

// Stat changes the user gets after a damaging move hits: [chance %, stages].
const DAMAGE_SELF_BOOSTS = {
  'max-ooze': [100, { spa: 1 }], 'max-knuckle': [100, { atk: 1 }], 'max-steelspike': [100, { def: 1 }],
  'max-quake': [100, { spdef: 1 }], 'max-airstream': [100, { spe: 1 }],
  'power-up-punch': [100, { atk: 1 }], 'flame-charge': [100, { spe: 1 }], 'trailblaze': [100, { spe: 1 }],
  'aqua-step': [100, { spe: 1 }], 'rapid-spin': [100, { spe: 1 }], 'esper-wing': [100, { spe: 1 }],
  'mystical-power': [100, { spa: 1 }], 'torch-song': [100, { spa: 1 }], 'charge-beam': [70, { spa: 1 }],
  'fiery-dance': [50, { spa: 1 }], 'metal-claw': [10, { atk: 1 }], 'steel-wing': [10, { def: 1 }],
  'diamond-storm': [50, { def: 2 }], 'scale-shot': [100, { spe: 1, def: -1 }],
  'ancient-power': [10, { atk: 1, def: 1, spa: 1, spdef: 1, spe: 1 }],
  'silver-wind': [10, { atk: 1, def: 1, spa: 1, spdef: 1, spe: 1 }],
  'ominous-wind': [10, { atk: 1, def: 1, spa: 1, spdef: 1, spe: 1 }],
  'aura-wheel': [100, { spe: 1 }], 'psyshield-bash': [100, { def: 1 }],
  'close-combat': [100, { def: -1, spdef: -1 }], superpower: [100, { atk: -1, def: -1 }],
  'draco-meteor': [100, { spa: -2 }], overheat: [100, { spa: -2 }], 'leaf-storm': [100, { spa: -2 }],
  'psycho-boost': [100, { spa: -2 }], 'fleur-cannon': [100, { spa: -2 }], 'make-it-rain': [100, { spa: -1 }],
  'v-create': [100, { def: -1, spdef: -1, spe: -1 }], 'hammer-arm': [100, { spe: -1 }],
  'ice-hammer': [100, { spe: -1 }], 'dragon-ascent': [100, { def: -1, spdef: -1 }],
  'clanging-scales': [100, { def: -1 }], 'hyperspace-fury': [100, { def: -1 }],
  'armor-cannon': [100, { def: -1, spdef: -1 }], 'headlong-rush': [100, { def: -1, spdef: -1 }],
  'spin-out': [100, { spe: -2 }],
};

const MAX_MOVE_FIELD_EFFECTS = Object.freeze({
  'max-flare': { field: 'weather', value: 'sun', message: 'The sunlight turned harsh!' },
  'max-geyser': { field: 'weather', value: 'rain', message: 'It started to rain!' },
  'max-lightning': { field: 'terrain', value: 'electric', message: 'An electric current ran across the battlefield!' },
  'max-overgrowth': { field: 'terrain', value: 'grass', message: 'Grass grew to cover the battlefield!' },
  'max-rockfall': { field: 'weather', value: 'sand', message: 'A sandstorm kicked up!' },
  'max-hailstorm': { field: 'weather', value: 'hail', message: 'It started to hail!' },
  'max-mindstorm': { field: 'terrain', value: 'psychic', message: 'The battlefield got weird!' },
  'max-starfall': { field: 'terrain', value: 'misty', message: 'Mist swirled around the battlefield!' },
});

function applyMaxMoveFieldEffect(ctx, move, L = () => {}) {
  const effect = MAX_MOVE_FIELD_EFFECTS[slug(move.name)];
  if (!effect || !ctx?.field) return false;
  if (effect.field === 'weather') {
    if (!AB.setWeather(ctx, { held_item: null }, effect.value, L)) {
      L('But it failed!');
      return false;
    }
    return true;
  }
  ctx.field[effect.field] = effect.value;
  ctx.field[`${effect.field}Turns`] = 5;
  L(effect.message);
  return true;
}

function applyDamageSecondaryEffects(ctx, A, B, t, move, dmg, L) {
  if (dmg > 0) applyMaxMoveFieldEffect(ctx, move, L);
  const selfBoost = DAMAGE_SELF_BOOSTS[slug(move.name)];
  if (selfBoost && dmg > 0 && Math.random() * 100 < selfBoost[0]) {
    for (const [key, delta] of Object.entries(selfBoost[1])) changeStage(ctx, A.mon, A.side, key, delta, L);
  }
  const drop = DAMAGE_STAT_DROPS[slug(move.name)];
  if (!drop || dmg <= 0 || t.hp <= 0 || fx(t).sub > 0 || AB.blocksSecondaryEffects(A.mon, t)) return;
  if (Math.random() * 100 >= drop[0]) return;
  for (const [key, delta] of Object.entries(drop[1])) changeStage(ctx, t, B.side, key, delta, L, true);
}

const UNCHANGEABLE_ABILITIES = new Set([
  'wonder-guard', 'multitype', 'stance-change', 'schooling', 'comatose', 'shields-down', 'disguise', 'rks-system',
  'battle-bond', 'power-construct', 'zen-mode', 'ice-face', 'gulp-missile', 'as-one-glastrier', 'as-one-spectrier',
  'zero-to-hero', 'commander', 'hunger-switch', 'terashift', 'tera-shift', 'illusion', 'neutralizing-gas',
  'protosynthesis', 'quark-drive', 'orichalcum-pulse', 'hadron-engine', 'tera-shell', 'teraform-zero', 'poison-puppeteer',
]);

function applyStatusMove(ctx, A, B, move, L, depth = 0) {
  const m = A.mon; const t = B.mon; const f = fx(m); const tf = fx(t);
  const key = slug(move.name);
  const eff = EFFECTS[key];
  if (!eff) { L(`${m.name} used **${move.name}**. But nothing happened!`); return; }
  const foeTarget = Boolean(eff.foe);
  if (foeTarget && tf.magicCoat && depth === 0 && !eff.healFoe && !eff.abilitySwap && key !== 'octolock') {
    tf.magicCoat = false;
    L(`${m.name} used **${move.name}**, but ${t.name} bounced it back!`);
    applyStatusMove(ctx, B, A, move, L, 1);
    return;
  }
  if (tf.snatch && !foeTarget && (eff.boost || eff.heal)) {
    tf.snatch = false;
    L(`${t.name} snatched ${m.name}'s **${move.name}**!`);
    applyStatusMove(ctx, B, A, move, L, 1);
    return;
  }
  L(`${m.name} used **${move.name}**.`);
  if (AB.weatherBlocksMove(ctx.field, AB.adjustMoveType(m, move, move.type).type)) {
    L('But it failed in the harsh weather!');
    return;
  }
  const targetsWorldBoss = foeTarget || eff.perish || (eff.curse && m.types.includes('ghost'));
  const lowersBossStats = Object.values(eff.drop || {}).some((delta) => delta < 0);
  if (ctx.worldBoss && B.side === 'enemy' && targetsWorldBoss && key !== 'simple-beam'
      && !eff.abilityUser && !(eff.abilitySwap && t.ability) && !lowersBossStats
      && key !== 'entrainment' && key !== 'soak' && eff.flag !== 'octolock' && eff.flag !== 'miracleEye') {
    L(`It doesn't affect ${t.name}...`);
    return;
  }
  if (foeTarget) {
    if (tf.protect && tf.protect !== 'endure' && tf.protect !== 'quick'
        && (!eff.bypassProtect || tf.protect === 'crafty')) { L(`${t.name} protected itself!`); return; }
    if (tf.sub > 0 && !SOUND_MOVES.has(key) && ((!eff.sure && !eff.flag) || key === 'octolock')) { L('But it failed!'); return; }
    if (key === 'octolock' && t.types.includes('ghost')) { L(`It doesn't affect ${t.name}...`); return; }
    if (eff.powder && t.types.includes('grass')) { L(`It doesn't affect ${t.name}...`); return; }
    if (eff.groundImmune && t.types.includes('ground')) { L(`It doesn't affect ${t.name}...`); return; }
    if (eff.sound && AB.has(t, 'soundproof')) { L(`${t.name}'s **${t.ability}** prevents sound-based moves!`); return; }
    if (!eff.sure && !f.sureHit && !(key === 'toxic' && m.types.includes('poison'))
        && move.accuracy && move.accuracy < 101) {
      const chance = move.accuracy * moveAccuracyMultiplier(m, t, move, ctx.field);
      if (Math.random() * 100 >= chance) { L('But it missed!'); return; }
    }
    f.sureHit = false;
    if (ctx.field.terrain === 'psychic' && isGrounded(t, ctx.field) && getPriority(move) > 0) { L(`${t.name} is protected by the Psychic Terrain!`); return; }
  }
  if (eff.nothing) { L(eff.nothing); return; }
  if (eff.abilityTarget !== undefined || eff.abilityUser || eff.abilitySwap) {
    const locked = (mon) => UNCHANGEABLE_ABILITIES.has(AB.abilitySlug(mon.ability));
    const copying = eff.abilityTarget === 'copy' || eff.abilityUser === 'copy';
    const bossCanReceiveAbility = ctx.worldBoss && B.side === 'enemy'
      && typeof eff.abilityTarget === 'string' && (!copying || key === 'entrainment');
    if (ctx.worldBoss && B.side === 'enemy' && eff.abilityUser && !t.ability) {
      L('Role Play failed: this World Boss has no ability to copy.');
      return;
    }
    if ((!t.ability && !bossCanReceiveAbility) || locked(t) || ((eff.abilityUser || eff.abilitySwap || copying) && (!m.ability || locked(m)))
        || (eff.abilityTarget === 'copy' && AB.abilitySlug(m.ability) === AB.abilitySlug(t.ability))
        || (typeof eff.abilityTarget === 'string' && eff.abilityTarget !== 'copy'
          && AB.abilitySlug(t.ability) === AB.abilitySlug(eff.abilityTarget))) {
      L(ctx.worldBoss && eff.abilitySwap && !t.ability
        ? 'Skill Swap failed: this World Boss has no ability to swap.'
        : 'But it failed!');
      return;
    }
    if ((eff.abilitySwap || eff.abilityUser) && !Object.prototype.hasOwnProperty.call(f, 'originalAbility')) f.originalAbility = m.ability;
    if ((eff.abilitySwap || eff.abilityTarget !== undefined) && !Object.prototype.hasOwnProperty.call(tf, 'originalAbility')) tf.originalAbility = t.ability;
    if (eff.abilitySwap) {
      [m.ability, t.ability] = [t.ability, m.ability];
      L(`${m.name} swapped abilities with ${t.name}!`);
    } else if (eff.abilityUser) {
      m.ability = t.ability;
      L(`${m.name} copied ${t.name}'s **${t.ability}**!`);
    } else if (eff.abilityTarget === 'copy') {
      t.ability = m.ability;
      L(`${t.name}'s ability became **${t.ability}**!`);
    } else if (eff.abilityTarget === null) {
      L(`${t.name}'s **${t.ability}** was suppressed!`);
      t.ability = null;
    } else {
      t.ability = eff.abilityTarget;
      L(`${t.name}'s ability became **${t.ability}**!`);
    }
    AB.clearWeatherSource(ctx, m, L);
    AB.clearWeatherSource(ctx, t, L);
    if (eff.abilitySwap || eff.abilityUser) activateGainedAbility(ctx, A, B, L);
    if (eff.abilitySwap || eff.abilityTarget !== undefined) activateGainedAbility(ctx, B, A, L);
    return;
  }
  if (eff.baton) {
    const allies = (ctx.party?.[A.side] || []).filter((ally) => ally !== m && ally.hp > 0);
    if (!allies.length) { L('But it failed!'); return; }
    f.batonPass = true;
    L(`${m.name} is ready to pass its stat changes!`);
    return;
  }
  if (eff.needs === 'hail' && ctx.field.weather !== 'hail') { L('But it failed!'); return; }
  if (eff.firstTurn && f.protectStreak > 0) { L('But it failed!'); return; }
  if (eff.charging) {
    if (f.chargingMove) {
      f.chargingMove = null;
    } else if (m.held_item === 'Power Herb' && !f.powerHerbUsed) {
      f.powerHerbUsed = true;
      L(`${m.name} used its Power Herb to finish charging!`);
    } else {
      f.chargingMove = move;
      L(`${m.name} is charging power!`);
      return;
    }
  }
  if (eff.cost) {
    const cost = Math.floor(m.max_hp * eff.cost);
    if (m.hp <= cost || (eff.maxAtk && f.stages.atk >= 6)) { L('But it failed!'); return; }
    m.hp -= cost;
    L(`${m.name} cut its own HP!`);
  }
  if (eff.call) {
    const called = chooseCalledMove(ctx, A, B, eff.call);
    if (!called || depth > 1) { L('But it failed!'); return; }
    L(`It called **${called.name}**!`);
    performMove(ctx, A, B, called, L, depth + 1);
    return;
  }
  if (eff.protect) { useProtect(ctx, A, eff, L); return; }
  if (eff.maxAtk) { changeStage(ctx, m, A.side, 'atk', 12, L); }
  if (eff.stages) {
    for (const [k, v] of Object.entries(eff.stages)) changeStage(ctx, t, B.side, k, v, L, v < 0);
  }
  if (eff.boost) {
    if (eff.weather === undefined && key === 'growth' && ctx.field.weather === 'sun') {
      for (const k of Object.keys(eff.boost)) changeStage(ctx, m, A.side, k, 2, L);
    } else {
      for (const [k, v] of Object.entries(eff.boost)) { if (v) changeStage(ctx, m, A.side, k, v, L); }
    }
  }
  if (eff.randomBoost) {
    const keys = STAGE_KEYS.filter((k) => f.stages[k] < 6);
    if (keys.length) changeStage(ctx, m, A.side, keys[Math.floor(Math.random() * keys.length)], eff.randomBoost, L);
    else L('But it failed!');
  }
  if (eff.boostFoe) for (const [k, v] of Object.entries(eff.boostFoe)) changeStage(ctx, t, B.side, k, v, L);
  if (eff.drop) {
    const userGender = eff.oppositeGender ? battleGender(m) : null;
    const targetGender = eff.oppositeGender ? battleGender(t) : null;
    if (eff.needsPoison && !(tf.status === 'psn' || tf.status === 'tox')) { L('But it failed!'); }
    else if (eff.oppositeGender && (userGender === 'genderless' || targetGender === 'genderless' || userGender === targetGender)) {
      L('But it failed!');
    } else {
      const before = t.hp;
      const attackBefore = baseStat(t, 'atk') * stageMult(tf.stages.atk);
      for (const [k, v] of Object.entries(eff.drop)) {
        changeStage(ctx, t, B.side, k, v, L, true, Boolean(eff.sure || eff.sound));
      }
      if (eff.sapHeal) healMon(m, attackBefore, L);
      void before;
    }
  }
  if (eff.tarShot && !tf.tarShot) {
    tf.tarShot = true;
    L(`${t.name} became weaker to Fire-type moves!`);
  }
  if (eff.status) inflictStatus(ctx, t, B.side, eff.status, L, { sourceSide: A.side });
  if (eff.confuse) {
    if (tf.confuse > 0) L(`${t.name} is already confused!`);
    else if (AB.blocksConfusion(m, t)) L(`${t.name}'s **${t.ability}** prevents confusion!`);
    else if (ctx.field.sides[B.side].safeguard > 0) L(`${t.name} is protected by Safeguard!`);
    else if (ctx.field.terrain === 'misty' && isGrounded(t, ctx.field)) L(`${t.name} is protected by the Misty Terrain!`);
    else { tf.confuse = 2 + Math.floor(Math.random() * 4); L(`${t.name} became confused!`); }
  }
  if (eff.leech) {
    if (t.types.includes('grass') || tf.leech) L(tf.leech ? 'But it failed!' : `It doesn't affect ${t.name}...`);
    else { tf.leech = A.side; L(`${t.name} was seeded!`); }
  }
  if (eff.attract) {
    const gA = battleGender(m);
    const gT = battleGender(t);
    if (tf.attract || gA === 'genderless' || gT === 'genderless' || gA === gT || AB.blocksAttract(m, t)) L('But it failed!');
    else { tf.attract = m; L(`${t.name} fell in love!`); }
  }
  if (eff.nightmare) { if (tf.status === 'slp' && !tf.nightmare) { tf.nightmare = true; L(`${t.name} is locked in a nightmare!`); } else L('But it failed!'); }
  if (eff.yawn) {
    const abilityBlock = AB.statusBlocked(ctx, t, 'slp', m);
    if (tf.status || tf.yawn) L('But it failed!');
    else if (abilityBlock) L(abilityBlock);
    else { tf.yawn = 2; L(`${t.name} grew drowsy!`); }
  }
  if (eff.disable) {
    if (!tf.lastMove || Object.values(tf.disabledMoves || {}).some((turns) => turns > 0)) {
      L('But it failed!');
    } else {
      const key = slug(tf.lastMove.name);
      tf.disabledMoves = { [key]: 4 };
      tf.disableAppliedTurn = tf.lastMoveTurn === ctx.turn ? ctx.turn : null;
      L(`${t.name}'s **${tf.lastMove.name}** was disabled!`);
    }
  }
  if (eff.encore) { if (tf.lastMove) { tf.encore = 3; L(`${t.name} must keep using **${tf.lastMove.name}**!`); } else L('But it failed!'); }
  if (eff.psychoShift) {
    if (f.status && !tf.status && inflictStatus(ctx, t, B.side, f.status, () => {}, { sourceSide: A.side })) { L(`${t.name} received ${m.name}'s status!`); cureStatus(m); }
    else L('But it failed!');
  }
  if (eff.timer) {
    const target = eff.foe ? tf : f;
    const owner = eff.foe ? t : m;
    if (target[eff.timer[0]] > 0) L('But it failed!');
    else { target[eff.timer[0]] = eff.timer[1]; L(`${owner.name} ${eff.text}`); }
  } else if (eff.flag) {
    const target = eff.onFoe ? tf : f;
    const owner = eff.onFoe ? t : m;
    if (eff.flag === 'miracleEye' && target.miracleEye) { L('But it failed!'); return; }
    if (eff.flag === 'octolock' && target.octolock) {
      L(`${t.name} is already locked in an octopus grip!`);
      return;
    }
    if (eff.flag === 'focus') {
      if ((target.focus || 0) >= 4) { L(`${owner.name}'s critical-hit stage can't go higher!`); return; }
      target.focus = Math.min(4, (target.focus || 0) + 2);
      L(`${owner.name}'s critical-hit stage rose to +${target.focus}!`);
      return;
    }
    target[eff.flag] = eff.flag === 'octolock' ? { source: m } : true;
    if (eff.flag === 'miracleEye') target.stages.eva = 0;
    L(`${owner.name} ${eff.text}`);
    if (eff.boost) { /* charge also boosts Sp. Def below */ }
  }
  if (eff.curse) {
    if (m.types.includes('ghost')) {
      if (tf.cursed) L('But it failed!');
      else { m.hp -= Math.floor(m.max_hp / 2); tf.cursed = true; L(`${m.name} cut its HP and cursed ${t.name}!`); }
    } else {
      changeStage(ctx, m, A.side, 'atk', 1, L); changeStage(ctx, m, A.side, 'def', 1, L); changeStage(ctx, m, A.side, 'spe', -1, L);
    }
  }
  if (eff.perish) {
    if (f.perish || tf.perish) L('But it failed!');
    else { f.perish = 4; tf.perish = 4; L('Both Pokémon will faint in three turns!'); }
  }
  if (eff.selfFaint) { m.hp = 0; }
  if (eff.stockpile) f.stockpile = Math.min(3, (f.stockpile || 0) + 1);
  if (eff.heal) {
    let frac = eff.heal;
    const w = ctx.field.weather;
    if (eff.weather === 'sun') frac = w === 'sun' ? 2 / 3 : (w ? 0.25 : 0.5);
    if (eff.weather === 'sand' && w === 'sand') frac = 2 / 3;
    healMon(m, m.max_hp * frac, L);
  }
  if (eff.healFoe) healMon(t, t.max_hp * eff.healFoe, L);
  if (eff.cure) { const had = cureStatus(m); if (had) L(`${m.name}'s status was cured!`); else if (!eff.boost && !eff.heal) L('But it failed!'); }
  if (eff.purify) {
    if (tf.status) { cureStatus(t); L(`${t.name}'s status was cured!`); healMon(m, m.max_hp / 2, L); } else L('But it failed!');
  }
  if (eff.rest) {
    if (f.status === 'slp' || m.hp >= m.max_hp) L('But it failed!');
    else if (AB.statusBlocked(ctx, m, 'slp', null)) L(AB.statusBlocked(ctx, m, 'slp', null));
    else { m.hp = m.max_hp; cureStatus(m); f.status = 'slp'; f.sleep = 2; L(`${m.name} slept and became healthy!`); }
  }
  if (eff.swallow) {
    const frac = [0, 0.25, 0.5, 1][f.stockpile || 0];
    if (!frac) L('But it failed!');
    else {
      healMon(m, m.max_hp * frac, L);
      f.stages.def -= Math.min(f.stockpile, f.stages.def + 6); f.stages.spdef -= Math.min(f.stockpile, f.stages.spdef + 6);
      f.stockpile = 0;
    }
  }
  if (eff.wish) { const s = ctx.field.sides[A.side]; if (s.wish) L('But it failed!'); else { s.wish = { turns: 2, amount: Math.floor(m.max_hp / 2) }; L(`${m.name} made a wish!`); } }
  if (eff.painSplit) { const avg = Math.floor((m.hp + t.hp) / 2); m.hp = Math.min(m.max_hp, avg); t.hp = Math.min(t.max_hp, avg); L('The battlers shared their pain!'); }
  if (eff.healingWish) { ctx.field.sides[A.side].healingWish = true; m.hp = 0; L(`${m.name} fainted to heal its ally!`); }
  if (eff.revive) {
    const party = ctx.party?.[A.side] || [];
    const fainted = party.find((p) => p.hp <= 0);
    if (fainted) { fainted.hp = Math.max(1, Math.floor(fainted.max_hp / 2)); L(`${fainted.name} was revived!`); } else L('But it failed!');
  }
  if (eff.side) {
    const s = ctx.field.sides[A.side];
    if (s[eff.side] > 0) L('But it failed!');
    else { s[eff.side] = eff.turns; L(`${m.name} set up a ${eff.side.replace(/([A-Z])/g, ' $1').toLowerCase()} for ${eff.turns} turns!`); }
  }
  if (eff.hazard) {
    const s = ctx.field.sides[B.side];
    if (s[eff.hazard] >= eff.max) L('But it failed!');
    else { s[eff.hazard] += 1; L(`Hazards were scattered around ${t.name}'s side!`); }
  }
  if (eff.clearHazards || eff.defog) {
    const sides = eff.defog ? [A.side, B.side] : [A.side, B.side];
    for (const sd of sides) for (const h of ['spikes', 'tspikes', 'rocks', 'web']) ctx.field.sides[sd][h] = 0;
    L('The hazards were cleared away!');
    if (eff.defog) { for (const k of ['reflect', 'lightScreen', 'veil', 'safeguard', 'mist']) ctx.field.sides[B.side][k] = 0; changeStage(ctx, t, B.side, 'eva', -1, L, true); }
  }
  if (eff.courtChange) {
    const { sides } = ctx.field;
    const swap = ['reflect', 'lightScreen', 'veil', 'safeguard', 'mist', 'tailwind', 'luckyChant', 'spikes', 'tspikes', 'rocks', 'web'];
    for (const k of swap) { const tmp = sides.player[k]; sides.player[k] = sides.enemy[k]; sides.enemy[k] = tmp; }
    L('The battle effects swapped sides!');
  }
  if (eff.weather) {
    if (!AB.setWeather(ctx, m, eff.weather, L)) L('But it failed!');
  }
  if (eff.terrain) {
    if (ctx.field.terrain === eff.terrain) L('But it failed!');
    else { ctx.field.terrain = eff.terrain; ctx.field.terrainTurns = 5; L(`The battlefield became ${eff.terrain === 'psychic' ? 'weird' : eff.terrain}!`); }
  }
  if (eff.room) {
    const field = ctx.field;
    if (eff.room === 'ionDeluge') { field.ionDeluge = true; L('A deluge of ions showers the battlefield!'); }
    else if (eff.room === 'trickRoom' && field.trickRoom > 0) { field.trickRoom = 0; L('The twisted dimensions returned to normal!'); }
    else if (field[eff.room] > 0) L('But it failed!');
    else { field[eff.room] = eff.room === 'waterSport' || eff.room === 'mudSport' ? 5 : 5; L(`The ${eff.room.replace(/([A-Z])/g, ' $1').toLowerCase()} effect began!`); }
  }
  if (eff.haze) {
    for (const mon of [m, t]) for (const k of STAGE_KEYS) fx(mon).stages[k] = 0;
    L('All stat changes were eliminated!');
  }
  if (eff.substitute) {
    const cost = Math.floor(m.max_hp / 4);
    if (f.sub > 0 || m.hp <= cost) L('But it failed!');
    else { m.hp -= cost; f.sub = cost; L(`${m.name} put in a substitute!`); }
  }
  const setStage = (state, key, value) => {
    if (key !== 'eva' || !state.miracleEye || value <= state.stages[key]) state.stages[key] = value;
  };
  if (eff.topsy) { for (const k of STAGE_KEYS) setStage(tf, k, -tf.stages[k]); L(`${t.name}'s stat changes were reversed!`); }
  if (eff.psychUp) { for (const k of STAGE_KEYS) setStage(f, k, tf.stages[k]); L(`${m.name} copied ${t.name}'s stat changes!`); }
  if (eff.swap) { for (const k of eff.swap) { const a = f.stages[k]; const b = tf.stages[k]; setStage(f, k, b); setStage(tf, k, a); } L('The battlers swapped stat changes!'); }
  if (eff.swapStat) { const a = baseStat(m, 'spd'); setBaseStat(m, 'spd', baseStat(t, 'spd')); setBaseStat(t, 'spd', a); L('The battlers swapped Speed!'); }
  if (eff.powerTrick) { const a = baseStat(m, 'atk'); setBaseStat(m, 'atk', baseStat(m, 'def')); setBaseStat(m, 'def', a); L(`${m.name} switched its Attack and Defense!`); }
  if (eff.split) {
    const avg = Math.floor((baseStat(m, eff.split) + baseStat(t, eff.split)) / 2);
    setBaseStat(m, eff.split, avg); setBaseStat(t, eff.split, avg);
    L(`The battlers shared their ${eff.split === 'atk' ? 'power' : 'guard'}!`);
  }
  if (eff.transform) {
    f.original = f.original || { types: [...m.types], moves: m.moves, atk: baseStat(m, 'atk'), def: baseStat(m, 'def'), spd: baseStat(m, 'spd') };
    m.types = [...t.types]; m.moves = (t.moves || []).map((x) => ({ ...x }));
    setBaseStat(m, 'atk', baseStat(t, 'atk')); setBaseStat(m, 'def', baseStat(t, 'def')); setBaseStat(m, 'spd', baseStat(t, 'spd'));
    L(`${m.name} transformed into ${t.name}!`);
  }
  if (eff.mimic) {
    if (tf.lastMove && m.moves?.length) {
      const idx = m.moves.findIndex((x) => slug(x.name) === key);
      m.moves = m.moves.map((x, i) => (i === (idx < 0 ? 0 : idx) ? { ...tf.lastMove } : x));
      L(`${m.name} learned **${tf.lastMove.name}**!`);
      if (key === 'sketch') {
        m.sketchedMove = slug(tf.lastMove.name);
        if (typeof ctx.onSketch === 'function') ctx.onSketch(m, m.sketchedMove);
      }
    } else L('But it failed!');
  }
  if (eff.typeSelf) {
    if (eff.typeSelf === 'normal') m.types = ['normal'];
    else if (eff.typeSelf === 'copy') m.types = [...t.types];
    else if (eff.typeSelf === 'first') { const first = (m.moves || []).find((x) => slug(x.name) !== key); if (first) m.types = [first.type]; }
    else if (eff.typeSelf === 'resist') {
      const last = tf.lastMove;
      const options = last ? Object.keys(ctx.typeChart || {}).filter((ty) => typeEffOf(ctx, last.type, [ty]) < 1) : [];
      if (options.length) m.types = [options[Math.floor(Math.random() * options.length)]];
    }
    L(`${m.name}'s type changed to ${m.types.join('/')}!`);
  }
  if (eff.typeFoe) { t.types = [...eff.typeFoe]; L(`${t.name} became ${t.types.join('/')} type!`); }
  if (eff.addTypeFoe) { if (t.types.includes(eff.addTypeFoe)) L('But it failed!'); else { t.types = [...t.types, eff.addTypeFoe]; L(`${t.name} gained the ${eff.addTypeFoe} type!`); } }
  if (eff.flag === 'charge' || key === 'charge') { /* Sp. Def boost handled via boost block */ }
}

const SELF_KO_MOVES = new Set(['explosion', 'self-destruct', 'misty-explosion']);
const DELAYED_MOVES = new Set(['future-sight', 'doom-desire']);
const COUNTER_MOVES = { counter: { physical: true, mult: 2 }, 'mirror-coat': { physical: false, mult: 2 }, 'metal-burst': { physical: null, mult: 1.5 } };

function useCounterMove(ctx, A, B, move, L) {
  const m = A.mon; const t = B.mon;
  const rule = COUNTER_MOVES[slug(move.name)];
  const hit = fx(m).lastHit;
  if (!hit || (rule.physical !== null && hit.physical !== rule.physical)) {
    L(`${m.name} used **${move.name}**, but it failed!`);
    return;
  }
  const dmg = Math.max(1, Math.floor(hit.dmg * rule.mult));
  const substitute = hitSubstitute(t, dmg);
  if (substitute) {
    L(`${m.name} used **${move.name}** — the substitute took **${substitute.absorbed}** damage${substitute.broken ? ' and faded!' : '.'}`);
    return;
  }
  t.hp -= dmg;
  fx(t).lastHit = { dmg, physical: rule.physical !== false };
  L(`${m.name} used **${move.name}** and returned **${dmg}** damage!`);
}

function useDelayedMove(ctx, A, B, move, L) {
  const slot = ctx.field.sides[B.side];
  if (slot.futureAttack) { L(`${A.mon.name} used **${move.name}**, but it failed!`); return; }
  slot.futureAttack = { turns: 3, attacker: A.mon, target: B.mon, move: { ...move }, name: move.name };
  L(DELAYED_MOVES.has(slug(move.name)) && slug(move.name) === 'doom-desire'
    ? `${A.mon.name} chose Doom Desire as its destiny!`
    : `${A.mon.name} foresaw an attack!`);
}

function resolveDelayedAttacks(ctx, L) {
  for (const side of ['player', 'enemy']) {
    const slot = ctx.field.sides[side];
    const pending = slot.futureAttack;
    if (!pending) continue;
    const target = side === 'player' ? ctx.player : ctx.enemy;
    if (slug(pending.name) === 'future-sight' && pending.target.hp <= 0) {
      slot.futureAttack = null;
      continue;
    }
    pending.turns -= 1;
    if (pending.turns > 0) continue;
    slot.futureAttack = null;
    if (!target || target.hp <= 0) continue;
    const { attacker, move } = pending;
    const type = String(move.type || '').toLowerCase();
    const eff = typeEffOf(ctx, type, [...target.types]);
    const { atk, def } = damageStats(attacker, target, move, ctx.field);
    const dmg = eff === 0 ? 0 : Math.max(1, ctx.calc({ ...move, type }, atk, def, [...target.types]));
    const substitute = hitSubstitute(target, dmg);
    if (substitute) {
      L(`${target.name}'s substitute took **${substitute.absorbed}** damage from **${pending.name}**${substitute.broken ? ' and faded!' : '.'}`);
      continue;
    }
    target.hp -= dmg;
    L(`${target.name} took the **${pending.name}** attack for **${dmg}** damage${eff > 1 ? ' — super effective!' : eff === 0 ? ' — no effect.' : eff < 1 ? ' — not very effective.' : ''}`);
  }
}

function performMove(ctx, A, B, move, L, depth = 0) {
  const key = slug(move.name);
  recordMoveUse(move, ctx.field, ctx.turn);
  if (COUNTER_MOVES[key]) { useCounterMove(ctx, A, B, move, L); return; }
  if (DELAYED_MOVES.has(key)) { useDelayedMove(ctx, A, B, move, L); return; }
  if (move.power > 0 && move.category !== 'status') applyDamageMove(ctx, A, B, move, L, depth);
  else applyStatusMove(ctx, A, B, move, L, depth);
  if (SELF_KO_MOVES.has(key) && A.mon.hp > 0) {
    A.mon.hp = 0;
    L(`${A.mon.name} fainted from the explosion!`);
  }
}

const BATON_PASSED_FLAGS = ['aquaRing', 'ingrain', 'focus', 'sub', 'magnetRise', 'telekinesis',
  'healBlock', 'embargo', 'perish', 'cursed', 'confuse', 'leech', 'octolock'];

// Captures what Baton Pass hands over (stat stages plus lingering effects like Aqua Ring) and clears it from the user.
function takeBatonState(mon) {
  const f = fx(mon);
  const state = { stages: { ...f.stages }, flags: {} };
  for (const key of BATON_PASSED_FLAGS) {
    if (f[key]) state.flags[key] = f[key];
  }
  f.batonPass = false;
  for (const key of Object.keys(f.stages)) f.stages[key] = 0;
  for (const key of Object.keys(state.flags)) f[key] = typeof f[key] === 'number' ? 0 : false;
  return state;
}

function giveBatonState(mon, state) {
  const f = fx(mon);
  Object.assign(f.stages, state.stages);
  Object.assign(f, state.flags);
}

// Returns false if the actor is prevented from acting; logs the reason.
function canAct(ctx, A, B, move, L, geomancyRelease = false) {
  const m = A.mon; const f = fx(m); const bf = fx(B.mon);
  cureAbilityConditions(m, L);
  const slugName = slug(move.name);
  if (f.flinch) {
    f.flinch = false;
    if (AB.onFlinch(AH, ctx, m, A.side, L)) {
      if (geomancyRelease) L(`${m.name}'s Geomancy charge continued through the flinch!`);
      else { L(`${m.name} flinched and couldn't move!`); return false; }
    }
  }
  if (AB.truantLoafs(m, L)) return false;
  if (f.recharge) { f.recharge = false; L(`${m.name} must recharge!`); return false; }
  if (m.held_item === ASSAULT_VEST_ITEM && !move.power) {
    L(`${m.name} can't use status moves while holding an Assault Vest!`);
    return false;
  }
  if (f.status === 'slp') {
    f.sleep -= 1;
    if (f.sleep <= 0) { f.status = null; f.nightmare = false; L(`${m.name} woke up!`); }
    else if (slugName !== 'sleep-talk') {
      L(geomancyRelease
        ? `${m.name} is fast asleep, but Geomancy's charge continued!`
        : `${m.name} is fast asleep.`);
      if (!geomancyRelease) return false;
    }
  }
  if (f.status === 'frz') {
    if (Math.random() < 0.2) { f.status = null; L(`${m.name} thawed out!`); }
    else {
      L(geomancyRelease
        ? `${m.name} is frozen solid, but Geomancy's charge continued!`
        : `${m.name} is frozen solid!`);
      if (!geomancyRelease) return false;
    }
  }
  if (f.status === 'par' && Math.random() < 0.25) {
    L(geomancyRelease
      ? `${m.name} is fully paralyzed, but Geomancy's charge continued!`
      : `${m.name} is fully paralyzed and can't move!`);
    if (!geomancyRelease) return false;
  }
  if (f.confuse > 0) {
    f.confuse -= 1;
    if (f.confuse <= 0) L(`${m.name} snapped out of its confusion!`);
    else {
      L(`${m.name} is confused!`);
      if (Math.random() < 1 / 3) {
        const hit = ctx.calc({ power: 40, type: '???' }, baseStat(m, 'atk') * stageMult(f.stages.atk), baseStat(m, 'def') * stageMult(f.stages.def), []);
        m.hp -= hit; L(`It hurt itself in its confusion for **${hit}** damage!`);
        if (!geomancyRelease) return false;
      }
    }
  }
  // Infatuation ends when the Pokémon that caused it has fainted, and it only blocks damaging moves.
  if (f.attract && f.attract.hp <= 0) f.attract = false;
  if (f.attract && move.power && Math.random() < 0.5) { L(`${m.name} is immobilized by love!`); return false; }
  if (f.taunt > 0 && !move.power) { L(`${m.name} can't use **${move.name}** after the taunt!`); return false; }
  if (f.torment && f.lastMove && slug(f.lastMove.name) === slugName) { L(`${m.name} can't use the same move twice in a row (Torment)!`); return false; }
  if (f.disabledMoves?.[slugName] > 0) { L(`${m.name}'s **${move.name}** is disabled!`); return false; }
  if (bf.imprison && (B.mon.moves || []).some((x) => slug(x.name) === slugName)) { L(`${m.name} can't use the sealed move **${move.name}**!`); return false; }
  return true;
}

function runAction(ctx, A, B, prefix = '') {
  let first = true;
  const L = (text) => { ctx.log.push(`${first ? prefix : '↳ '}${text}`); first = false; };
  const f = fx(A.mon);
  let move = f.chargingMove || A.move;
  if (!CHOICE_ITEMS.has(A.mon.held_item)) {
    f.choiceMove = null;
    f.choiceMoveSlug = null;
  }
  if (CHOICE_ITEMS.has(A.mon.held_item) && f.choiceMove && slug(move.name) !== f.choiceMoveSlug) {
    move = f.choiceMove;
  }
  if (!f.chargingMove && f.encore > 0 && f.lastMove) { move = f.lastMove; }
  const geomancyRelease = Boolean(f.chargingMove && slug(move.name) === 'geomancy');
  if (!canAct(ctx, A, B, move, L, geomancyRelease)) { f.chargingMove = null; f.lastMove = move; f.protectStreak = 0; return false; }
  const isProtectLike = EFFECTS[slug(move.name)]?.protect;
  if (!isProtectLike) f.protectStreak = 0;
  f.lastMove = move;
  f.lastMoveTurn = ctx.turn;
  if (CHOICE_ITEMS.has(A.mon.held_item) && !f.choiceMove) {
    f.choiceMove = move;
    f.choiceMoveSlug = slug(move.name);
  }
  performMove(ctx, A, B, move, L);
  return true;
}

function endOfTurn(ctx) {
  const L = (text) => ctx.log.push(`↳ ${text}`);
  const { field } = ctx;
  AB.clearWeatherSource(ctx, null, L);
  AB.updateWeatherSuppression(ctx);
  const mons = [{ mon: ctx.player, side: 'player' }, { mon: ctx.enemy, side: 'enemy' }];
  resolveDelayedAttacks(ctx, L);
  for (const { mon, side } of mons) {
    if (!mon || mon.hp <= 0) continue;
    const f = fx(mon);
    cureAbilityConditions(mon, L);
    f.protect = false;
    const weather = AB.activeWeather(field);
    if (weather === 'sand' && !mon.types.some((x) => ['rock', 'ground', 'steel'].includes(x)) && !AB.ignoresWeatherDamage(mon, 'sand')) {
      const d = Math.max(1, Math.floor(mon.max_hp / 16)); mon.hp -= d; L(`${mon.name} is buffeted by the sandstorm for **${d}** damage.`);
    }
    if (weather === 'hail' && !mon.types.includes('ice') && !AB.ignoresWeatherDamage(mon, 'hail')) {
      const d = Math.max(1, Math.floor(mon.max_hp / 16)); mon.hp -= d; L(`${mon.name} is pelted by hail for **${d}** damage.`);
    }
    if (mon.hp > 0 && field.terrain === 'grassy' && isGrounded(mon, field) && mon.hp < mon.max_hp) healMon(mon, mon.max_hp / 16, L);
    if (mon.hp > 0 && mon.held_item === LEFTOVERS_ITEM && mon.hp < mon.max_hp) {
      healMon(mon, mon.max_hp / 16, L);
    }
    const magicGuard = AB.ignoresIndirect(mon);
    const poisonHeal = AB.has(mon, 'poison-heal') && (f.status === 'psn' || f.status === 'tox');
    if (poisonHeal && mon.hp > 0 && mon.hp < mon.max_hp) { L(`✨ **${mon.name}'s ${mon.ability}**`); healMon(mon, mon.max_hp / 8, L); }
    if (mon.hp > 0 && f.status === 'brn' && !magicGuard) { const d = Math.max(1, Math.floor(mon.max_hp / (AB.has(mon, 'heatproof') ? 32 : 16))); mon.hp -= d; L(`${mon.name} was hurt by its burn for **${d}** damage.`); }
    if (mon.hp > 0 && f.status === 'psn' && !magicGuard && !poisonHeal) { const d = Math.max(1, Math.floor(mon.max_hp / 8)); mon.hp -= d; L(`${mon.name} was hurt by poison for **${d}** damage.`); }
    if (mon.hp > 0 && f.status === 'tox' && !poisonHeal) { f.tox += 1; if (!magicGuard) { const d = Math.max(1, Math.floor(mon.max_hp * Math.min(15, f.tox - 1) / 16)); mon.hp -= d; L(`${mon.name} was badly poisoned for **${d}** damage.`); } }
    if (mon.hp > 0 && f.leech && !magicGuard) {
      const d = Math.max(1, Math.floor(mon.max_hp / 8)); mon.hp -= d;
      const sapper = f.leech === 'player' ? ctx.player : ctx.enemy;
      L(`Leech Seed sapped **${d}** HP from ${mon.name}.`);
      if (sapper && sapper.hp > 0 && fx(sapper).healBlock <= 0) sapper.hp = Math.min(sapper.max_hp, sapper.hp + d);
    }
    if (mon.hp > 0 && f.cursed && !magicGuard) { const d = Math.max(1, Math.floor(mon.max_hp / 4)); mon.hp -= d; L(`${mon.name} is afflicted by the curse for **${d}** damage.`); }
    if (mon.hp > 0 && f.nightmare && f.status === 'slp' && !magicGuard) { const d = Math.max(1, Math.floor(mon.max_hp / 4)); mon.hp -= d; L(`${mon.name} is locked in a nightmare for **${d}** damage.`); }
    if (f.octolock) {
      const foe = side === 'player' ? ctx.enemy : ctx.player;
      if (f.octolock.source !== foe || foe?.hp <= 0) f.octolock = null;
      else if (mon.hp > 0) {
        changeStage(ctx, mon, side, 'def', -1, L, true);
        changeStage(ctx, mon, side, 'spdef', -1, L, true);
      }
    }
    for (const healingFlag of ['aquaRing', 'ingrain']) {
      if (mon.hp > 0 && f[healingFlag] && mon.hp < mon.max_hp) healMon(mon, mon.max_hp / 16, L);
    }
    if (mon.hp > 0 && f.yawn) { f.yawn -= 1; if (f.yawn <= 0) { f.yawn = 0; inflictStatus(ctx, mon, side, 'slp', L); } }
    AB.endTurn(AH, ctx, mon, side, side === 'player' ? ctx.enemy : ctx.player, L);
    if (mon.hp > 0 && f.perish) {
      f.perish -= 1;
      if (f.perish <= 0) { mon.hp = 0; f.perish = 0; L(`${mon.name}'s perish count ran out!`); }
      else L(`${mon.name}'s perish count fell to ${f.perish}!`);
    }
    for (const timer of ['taunt', 'healBlock', 'embargo', 'magnetRise', 'telekinesis', 'encore']) {
      if (f[timer] > 0 && f[timer] < 99) { f[timer] -= 1; if (f[timer] === 0 && timer === 'taunt') L(`${mon.name}'s taunt wore off!`); }
    }
    for (const key of Object.keys(f.disabledMoves || {})) {
      if (f.disableAppliedTurn !== null && f.disableAppliedTurn !== undefined && f.disableAppliedTurn === ctx.turn) {
        f.disableAppliedTurn = null;
        continue;
      }
      f.disabledMoves[key] -= 1;
      if (f.disabledMoves[key] <= 0) delete f.disabledMoves[key];
    }
    f.magicCoat = false; f.snatch = false; f.quashed = false; f.powdered = false; f.electrified = false;
    f.flinch = false;
    const s = field.sides[side];
    for (const k of ['reflect', 'lightScreen', 'veil', 'safeguard', 'mist', 'tailwind', 'luckyChant']) {
      if (s[k] > 0) { s[k] -= 1; if (s[k] === 0) L(`${side === 'player' ? 'Your' : "The foe's"} ${k.replace(/([A-Z])/g, ' $1').toLowerCase()} wore off.`); }
    }
    if (s.wish) {
      s.wish.turns -= 1;
      if (s.wish.turns <= 0) { const amount = s.wish.amount; s.wish = null; if (mon.hp > 0) { L(`${mon.name}'s wish came true!`); healMon(mon, amount, L); } }
    }
  }
  for (const k of ['trickRoom', 'gravity', 'wonder', 'magic', 'waterSport', 'mudSport']) {
    if (field[k] > 0) { field[k] -= 1; if (field[k] === 0) L(`The ${k.replace(/([A-Z])/g, ' $1').toLowerCase()} effect ended.`); }
  }
  field.ionDeluge = false;
  if (field.weatherTurns > 0) { field.weatherTurns -= 1; if (field.weatherTurns === 0 && field.weather) { L('The weather returned to normal.'); field.weather = null; } }
  if (field.terrainTurns > 0) { field.terrainTurns -= 1; if (field.terrainTurns === 0 && field.terrain) { L('The terrain returned to normal.'); field.terrain = null; } }
}

// ctx: { field, log, calc, typeEff, party:{player:[],enemy:[]}, player, enemy, turn }
function runTurn(ctx, playerMove, enemyMove) {
  if (!Number.isInteger(ctx.turn)) ctx.field.turn = (ctx.field.turn || 0) + 1;
  const P = { mon: ctx.player, side: 'player', move: playerMove };
  const E = { mon: ctx.enemy, side: 'enemy', move: enemyMove };
  let playerActed = false;
  fx(P.mon).lastHit = null; fx(E.mon).lastHit = null;
  const quashed = (a) => fx(a.mon).quashed;
  AB.updateWeatherSuppression(ctx);
  P.quickClawFirst = P.mon.held_item === 'Quick Claw' && Math.random() < 0.2;
  E.quickClawFirst = E.mon.held_item === 'Quick Claw' && Math.random() < 0.2;
  const order = [P, E].sort((a, b) => {
    if (quashed(a) !== quashed(b)) return quashed(a) ? 1 : -1;
    const pa = AB.priorityFor(a.mon, a.move, getPriority(a.move)); const pb = AB.priorityFor(b.mon, b.move, getPriority(b.move));
    if (pa !== pb) return pb - pa;
    if (a.quickClawFirst !== b.quickClawFirst) return a.quickClawFirst ? -1 : 1;
    const sa = effectiveSpeed(a.mon, ctx.field, a.side); const sb = effectiveSpeed(b.mon, ctx.field, b.side);
    if (sa === sb) return Math.random() < 0.5 ? -1 : 1;
    return ctx.field.trickRoom > 0 ? sa - sb : sb - sa;
  });
  for (let index = 0; index < order.length; index += 1) {
    const actor = order[index];
    const foe = actor === P ? E : P;
    if (actor.mon.hp <= 0 || foe.mon.hp <= 0) continue;
    if (runAction(ctx, actor, foe) && actor === P) playerActed = true;
    if (actor === P && fx(P.mon).batonPass) {
      ctx.field.pendingBatonTurn = { enemyMove: index === 0 ? E.move : null };
      return playerActed;
    }
  }
  endOfTurn(ctx);
  return playerActed;
}

function resumeBatonTurn(ctx) {
  const pending = ctx.field.pendingBatonTurn;
  if (!pending) return;
  ctx.field.pendingBatonTurn = null;
  if (pending.enemyMove && ctx.enemy.hp > 0 && ctx.player.hp > 0) {
    runAction(ctx, { mon: ctx.enemy, side: 'enemy', move: pending.enemyMove }, { mon: ctx.player, side: 'player' });
  }
  endOfTurn(ctx);
}

function runSwitchTurn(ctx, enemyMove) {
  if (!Number.isInteger(ctx.turn)) ctx.field.turn = (ctx.field.turn || 0) + 1;
  const player = { mon: ctx.player, side: 'player', move: null };
  const enemy = { mon: ctx.enemy, side: 'enemy', move: enemyMove };
  if (enemy.mon.hp > 0 && player.mon.hp > 0) {
    runAction(ctx, enemy, player);
  }
  endOfTurn(ctx);
}

const GENDERLESS_NAME_RE = /^(magnemite|magneton|magnezone|voltorb|electrode|staryu|starmie|porygon|ditto|beldum|metang|metagross|bronzor|bronzong|golett|golurk|klink|klang|klinklang|rotom|solrock|lunatone|baltoy|claydol|shedinja|cryogonal|carbink|minior|falinks|dhelmise|mewtwo|mew|articuno|zapdos|moltres|raikou|entei|suicune|lugia|ho-oh|celebi|regi\w*|kyogre|groudon|rayquaza|jirachi|deoxys|dialga|palkia|giratina|arceus|genesect|zygarde|necrozma|zacian|zamazenta|eternatus|miraidon|koraidon)\b/;

const genderlessCache = new Map();
function isLegendaryName(name) {
  const key = String(name || '').toLowerCase();
  if (!genderlessCache.has(key)) {
    let result = false;
    try {
      const { db } = require('./db');
      result = Boolean(db.prepare(
        'SELECT 1 FROM pokemon_forms WHERE (lower(name) = ? OR lower(species_name) = ?) AND (is_legendary = 1 OR is_mythical = 1) LIMIT 1'
      ).get(key, key));
    } catch { result = false; }
    genderlessCache.set(key, result);
  }
  return genderlessCache.get(key);
}

// No stored gender: legendaries/mythicals and fixed-genderless species are genderless; others get a stable pseudo-gender.
function battleGender(mon) {
  const set = String(mon?.gender || '').toLowerCase();
  if (['male', 'female', 'genderless'].includes(set)) return set;
  const name = String(mon?.name || '').toLowerCase().replace(/\s+/g, '-');
  if (GENDERLESS_NAME_RE.test(name) || isLegendaryName(mon?.name)) return 'genderless';
  let h = 0;
  for (const c of `${name}|${mon?.id ?? mon?.catch_id ?? ''}`) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 2 ? 'male' : 'female';
}

// Helper bag handed to ability hooks (ability-effects.js has no direct dependency on this file).
const AH = { changeStage, inflictStatus, healMon, cureStatus, fx };

// Ability hooks for the World Boss flow, which runs its own damage formula.
const abilities = {
  has: AB.has,
  weatherBlocksMove: AB.weatherBlocksMove,
  entry: (ctx, A, B, L) => AB.entry(AH, ctx, A, B, L),
  absorb: (ctx, A, B, move, type, eff, L) => AB.absorb(AH, ctx, A, B, move, type, eff, L),
  afterHit: (ctx, A, B, move, dmg, info, L) => AB.afterHit(AH, ctx, A, B, move, dmg, info, L),
  damageMultiplier: AB.damageMultiplier,
  adjustStageDelta: AB.adjustStageDelta,
  adjustMoveType: AB.adjustMoveType,
  adjustDefenderTypes: AB.adjustDefenderTypes,
  survivesLethal: AB.survivesLethal,
  ignoresIndirect: AB.ignoresIndirect,
  critChance: AB.critChance,
  keyOf: AB.keyOf,
};

module.exports = {
  abilities,
  battleGender,
  EFFECTS, slug, fx, createField, runTurn, runSwitchTurn, resumeBatonTurn, runAction, endOfTurn, onSwitchIn, onSwitchOut, activateGainedAbility, isOctolocked, chooseEnemyMove, buildEnemyMoves, isUseful,
  applyStatusMove, canAct, performMove, recordMoveUse, applyMaxMoveFieldEffect, effectivePower, fieldMovePowerMultiplier, fieldMoveAccuracy, fieldDamageMultiplier,
  stageMult, damageStats, evBonus, miracleEyeTypes, tarShotMultiplier, moveAccuracyMultiplier, applyFlinchEffect, healMon, hitSubstitute, STAGE_KEYS, STAGE_NAMES,
  DAMAGE_STAT_DROPS, DAMAGE_SELF_BOOSTS, DRAIN_MOVES, RECHARGE_MOVES, takeBatonState, giveBatonState, cureStatus,
  summarize(mon) {
    const f = fx(mon);
    const parts = [];
    if (f.status) {
      const status = { slp: 'SLP', par: 'PAR', brn: 'BRN', psn: 'PSN', tox: 'TOX', frz: 'FRZ' }[f.status];
      if (status) parts.push(status);
    }
    if (f.confuse > 0) parts.push('CNF');
    if (f.leech) parts.push('SEEDED');
    if (f.sub > 0) parts.push('SUB');
    if (f.miracleEye) parts.push('IDENTIFIED');
    if (f.tarShot) parts.push('TAR SHOT');
    if (f.focus) parts.push(`CRIT +${f.focus}`);
    const stages = STAGE_KEYS.filter((k) => f.stages[k]).map((k) => `${STAGE_NAMES[k]} ${f.stages[k] > 0 ? '+' : ''}${f.stages[k]}`);
    return [...parts, ...stages].join(' · ');
  },
};
