const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const battle = require('../battle-effects');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8').replace(/\r\n/g, '\n');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function mon(name, ability = null) {
  return { name, ability, hp: 1000, max_hp: 1000, atk: 50, def: 50, spd: 50, types: ['normal'], level: 50 };
}

const move = { name: 'Test attack', type: 'fire', category: 'special', power: 100, accuracy: 100 };

test('Neuroforce boosts only super-effective damage, including 4x, and reports it', () => {
  const player = mon('Ultra Necrozma', 'Neuroforce');
  const target = mon('Target', 'Battle Armor');
  let effectiveness = 1;
  const log = [];
  const ctx = {
    field: battle.createField(), player, enemy: target, log, turn: 1,
    typeEff: () => effectiveness, calc: () => 100 * effectiveness,
  };
  const hit = (value) => {
    effectiveness = value;
    target.hp = 1000;
    log.length = 0;
    battle.performMove(ctx, { mon: player, side: 'player' }, { mon: target, side: 'enemy' }, move, (line) => log.push(line));
    return 1000 - target.hp;
  };
  assert.equal(hit(1), 100);
  assert.doesNotMatch(log.join(' '), /Neuroforce/);
  assert.equal(hit(0.5), 50);
  assert.doesNotMatch(log.join(' '), /Neuroforce/);
  assert.equal(hit(2), 250);
  assert.match(log.join(' '), /Neuroforce.*boosted the hit/);
  assert.equal(hit(4), 500);
  assert.equal(hit(0), 0);
  player.ability = null;
  assert.equal(hit(2), 200);
  assert.doesNotMatch(log.join(' '), /Neuroforce/);
});

test('Ultra Necrozma has Neuroforce without needing PokéAPI', async () => {
  const ctx = vm.createContext({
    fetch: () => assert.fail('Ultra Necrozma should not require a network request'),
    getPokemonAbilityFormId: require('../pokemon-ability-forms').getPokemonAbilityFormId,
  });
  vm.runInContext(extract('async function fetchPokemonAbilities(', '\nfunction getLeadOverworldAbility('), ctx);
  assert.deepEqual(Array.from(await ctx.fetchPokemonAbilities(10157), (entry) => ({ ...entry })),
    [{ name: 'Neuroforce', hidden: false, slot: 1 }]);
});

test('World Boss applies Neuroforce and updates the battle mon when its saved ability changes', () => {
  const math = Object.create(Math);
  math.random = () => 0.99;
  const player = { ...mon('Ultra Necrozma'), id: 1, team_slot: 1 };
  const boss = { ...mon('Boss'), id: 42, name: 'Boss' };
  const field = battle.createField();
  const abilityCtx = { field, turn: 1 };
  let effectiveness = 2;
  const ctx = vm.createContext({
    Math: math, battleFx: battle, WORLD_BOSS_POOL: [], WORLD_BOSS_PLAYER_DAMAGE_MULTIPLIER: 1, WORLD_BOSS_DEFENSE_MULTIPLIER: 3,
    getWorldBossTeamMoves: () => [{ teamIndex: 0, pokemon: player, types: ['normal'], moves: [move] }],
    getHeldItemMoveType: (_name, type) => type, typeEffectiveness: () => effectiveness,
    getHeldItemDamageMultiplier: () => 1, isPlateItem: () => false, EMOJIS: {},
    CHOICE_ATTACK_ITEMS: new Set(), CHOICE_SPECIAL_ATTACK_ITEMS: new Set(), worldBossDefenceDrops: new Map(),
    applyWorldBossDamage: (_id, _boss, damage) => ({ damage, defeated: false, boss }),
  });
  vm.runInContext(extract('function runWorldBossMove(', '\nfunction runWorldBossCounterattack('), ctx);
  const run = () => ctx.runWorldBossMove('trainer', [player], boss, 0, 0, 1, player, boss, abilityCtx);
  const baseline = run().damage;
  player.ability = 'Neuroforce';
  const boosted = run();
  assert.equal(boosted.damage, Math.floor(baseline * 1.25));
  assert.match(boosted.battleLog[0], /Neuroforce.*boosted the hit/);
  effectiveness = 1;
  assert.doesNotMatch(run().battleLog[0], /Neuroforce/);
  effectiveness = 0.5;
  assert.doesNotMatch(run().battleLog[0], /Neuroforce/);
});

test('World Boss refreshes a saved ability without overwriting a temporary ability swap', () => {
  const template = { name: 'Boss', formId: 1, baseHp: 100, baseAtk: 50, baseDef: 50, baseSpd: 50 };
  const ctx = vm.createContext({
    WORLD_BOSS_POOL: [template], db: { prepare: () => ({ get: () => ({ types: '["normal"]' }) }) },
    createBattleField: battle.createField, combatStats: () => ({}), WORLD_BOSS_DUMMY_HP: 1600, WORLD_BOSS_DEFENSE_MULTIPLIER: 3, battleFx: battle,
  });
  vm.runInContext(extract('function getWorldBossBattle(', '\nfunction worldBossCtx('), ctx);
  const state = { pokemon: { ...mon('Ultra Necrozma'), id: 1 }, hp: 1000, types: ['normal'], moves: [] };
  const bs = ctx.getWorldBossBattle(state, { name: 'Boss' });
  assert.equal(bs.mon.ability, null);
  state.pokemon.ability = 'Neuroforce';
  assert.equal(ctx.getWorldBossBattle(state, { name: 'Boss' }).mon.ability, 'Neuroforce');
  battle.fx(bs.mon).originalAbility = 'Neuroforce';
  bs.mon.ability = 'Temporary';
  state.pokemon.ability = 'Different';
  assert.equal(ctx.getWorldBossBattle(state, { name: 'Boss' }).mon.ability, 'Temporary');
});

test('rarity emojis and embed colors use the requested Discord values everywhere', () => {
  const ctx = vm.createContext({});
  vm.runInContext(`${extract('const EMOJIS = {', '\n};\nconst EXP_CANDY_EMOJIS')}\n};\n` +
    `${extract('const RARITY_EMOJIS =', '\nfunction getVariantAdjustedBaseStats(')}\n` +
    `${extract('function getDisplayRarity(', '\n// Embed colour for egg hatches')}\n` +
    `${extract('function getEggHatchColor(', '\nfunction getEggHatchRarityEmoji(')}\n` +
    'globalThis.values = { EMOJIS, RARITY_EMOJIS, RARITY_COLORS };', ctx);
  for (const [rarity, key, id, color] of [
    ['Common', 'common', '1584258092701319250', 0x365380],
    ['Uncommon', 'uncommon', '1584258067464331467', 0x8fcfe9],
    ['Rare', 'rare', '1584258076293341338', 0xf29934],
    ['Super Rare', 'super rare', '1584258070412918835', 0x269c37],
    ['Legendary', 'legendary', '1584258079627944049', 0xe53d77],
    ['Shiny', 'shiny', '1584258073248399547', 0xb3a8eb],
    ['Golden', 'golden', '1584258089463316590', 0xd28f1c],
  ]) {
    assert.equal(ctx.values.RARITY_EMOJIS[key], `<:${key.replace(' ', '')}:${id}>`);
    assert.equal(ctx.values.RARITY_COLORS[key], color);
    assert.equal(ctx.getRarityColor(rarity), color);
    assert.equal(ctx.getEggHatchColor([{ rarity, name: 'Pokémon' }]), color);
  }
  assert.equal(ctx.values.EMOJIS.superRare, ctx.values.RARITY_EMOJIS['super rare']);
  assert.equal(ctx.values.EMOJIS.golden, ctx.values.RARITY_EMOJIS.golden);
  assert.equal(require('../events/halloween-2026').emojis.shinyCategory, ctx.values.EMOJIS.shiny);
});
