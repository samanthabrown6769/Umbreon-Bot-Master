const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { EmbedBuilder } = require('discord.js');
const battle = require('../battle-effects');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Could not extract ${start}`);
  return source.slice(first, last);
}

function setup() {
  const active = new Map();
  const users = new Set();
  const logs = [];
  const edits = [];
  const failures = [];
  const wins = [];
  const collector = new EventEmitter();
  collector.resetTimer = () => {};
  collector.stop = (reason) => {
    collector.reason = reason;
    collector.emit('end', [], reason);
  };
  const message = {
    id: 'battle',
    createMessageComponentCollector: () => collector,
    edit: async (payload) => { edits.push(payload); return message; },
  };
  const math = Object.create(Math);
  math.random = () => 0.5;
  const team = () => [1, 2, 3].map((id) => ({
    id, pokemon_id: id, name: `Player ${id}`, max_hp: 100, level: 50,
    moves: '[]', fx: { status: null, sleep: 0, tox: 0, confuse: 0 },
  }));
  let turn = (ctx) => {
    ctx.player.fx.status = 'psn';
    ctx.player.fx.confuse = 3;
    ctx.enemy.hp = 0;
  };
  const ctx = vm.createContext({
    Math: math, EmbedBuilder, activeMegaChamberBattles: active, activeUserBattles: users,
    console: { error: (...args) => logs.push(args) },
    db: { prepare: (sql) => ({ get: (id) => ({
      id: sql.includes('slug =') ? 11 : id, species_id: 1, name: `Form ${id}`, slug: `form-${id}`,
      base_hp: 50, base_atk: 50, base_def: 50, base_spd: 50, types: '["normal"]',
    }) }) },
    getUserTeam: team, getEquippedBattleMoves: () => [{ name: 'Tackle', type: 'normal' }],
    getBattleTypes: () => ['normal'], combatStats: () => ({ hp: 100, attack: 50, defense: 50, speed: 50 }),
    CHAMBER_STAT_MULTIPLIERS: {}, CHAMBER_MASTERS: [{ name: 'Master', emoji: '<:master:1>' }],
    CHAMBER_TRAINERS: [{ name: 'Trainer', emoji: '<:trainer:2>' }],
    GAUNTLET_POKEMON_IDS: [1], getSpeciesLearnset: () => ['tackle'],
    getPokemonMove: () => ({ name: 'Tackle', type: 'normal' }),
    buildEnemyMoves: (moves) => moves, getPokemonShowdownSprite: () => 'https://example.com/pokemon.png',
    attachBattleAbilities: async () => {}, createBattleField: battle.createField,
    getChamberIcon: () => '', getSelectableMoves: (mon) => mon?.moves || [],
    makeMegaChamberButtons: () => ({}), makeBattleSwitchButtons: () => null, makeBattleForfeitRow: () => ({}),
    battleStatusSuffix: () => '', describeBattleField: () => '', onSwitchIn: () => {},
    battleFx: battle, isBatonPending: () => false, battleSwitchBlocked: () => false, chooseEnemyMove: () => ({}),
    makeBattleCtx: (field, log, player, enemy, turn) => ({ field, log, player, enemy, turn }),
    runTurn: (context) => turn(context), runSwitchTurn: () => {},
    applyGuaranteedPveBattleWin: () => {}, getChamberIconIndex: () => 0,
    recordBattleIconTrainerWin: (_id, index) => wins.push(index),
    completeMegaChamber: () => ({ stone: 'Gardevoirite', coins: 27750, remainingSacrifices: 63 }),
    getChamberRequirement: () => 7, incrementUser: () => {}, recordBattleIconBattle: () => {},
    CHAMBER_ICON_DROP_CHANCE: 0, unlockBattleIcon: () => false, advanceQuestProgress: () => [],
    announceQuestCompletions: () => {}, trackClanActivity: () => {}, rollActivityPromoDrops: () => {},
    collectScatteredBattleCoins: () => '', stoneLabel: (name) => `:gardevoirite: **${name}**`,
    MEGA_STONE_EMOJIS: { Gardevoirite: ':gardevoirite:' }, EMOJIS: { pokecoin: ':pokecoin:' },
    isTransientDiscordInteractionError: (error) => error.status >= 500 || error.code === 10062,
    replyToInteractionFailure: async (_interaction, text) => failures.push(text),
    activeBattleMessage: () => 'active',
    ComponentType: { Button: 2 }, ButtonBuilder: class {
      setCustomId(id) { this.id = id; return this; }
      setLabel(label) { this.label = label; return this; }
      setStyle(style) { this.style = style; return this; }
    },
    ActionRowBuilder: class { addComponents(...buttons) { this.buttons = buttons; return this; } },
    ButtonStyle: { Success: 1, Danger: 2 },
  });
  vm.runInContext(extract('function reserveUserBattle(', '\nfunction activeBattleMessage('), ctx);
  vm.runInContext(extract('function formatMegaChamberSacrifices(', '\nfunction makeMegaChamberButtons('), ctx);
  vm.runInContext(extract('async function runMegaChamberGauntlet(', '\nfunction combatStats('), ctx);
  const start = (config = { key: 'test', name: 'Test' }) => ctx.runMegaChamberGauntlet({ channel: {}, reply: async () => message }, 'trainer', config);
  const click = (customId = 'chamber:move:0', { defer, edit } = {}) => {
    const interaction = {
      customId, user: { id: 'trainer' }, deferred: false,
      deferUpdate: async () => { interaction.deferred = true; if (defer) await defer(); },
      editReply: async (payload) => { if (edit) await edit(); edits.push(payload); },
      update: async (payload) => { edits.push(payload); },
      reply: async (payload) => { failures.push(payload.content); },
    };
    return interaction;
  };
  return { ctx, active, users, logs, edits, failures, wins, collector, start, click, setTurn: (next) => { turn = next; } };
}

test('Mega Chamber transitions between battles without losing the battle lock or party status cleanup', async () => {
  const state = setup();
  await state.start();
  assert.equal(state.users.has('trainer'), true);
  for (let i = 0; i < 3; i += 1) {
    const interaction = state.click();
    await state.active.get('battle')(interaction);
    assert.equal(interaction.deferred, true);
  }
  assert.equal(state.wins.length, 1);
  assert.equal(state.users.has('trainer'), true);
  assert.equal(state.active.has('battle'), true);
  assert.deepEqual(state.edits.at(-1).components[0].buttons.map((button) => button.id), ['chamber:continue', 'chamber:stop']);
  state.setTurn((ctx) => {
    assert.equal(ctx.player.fx.status, null);
    assert.equal(ctx.player.fx.confuse, 0);
    ctx.enemy.hp = 0;
  });
  const continued = state.click('chamber:continue');
  await state.active.get('battle')(continued);
  assert.equal(continued.deferred, true);
  assert.match(state.edits.at(-1).embeds[0].toJSON().description, /Battle 2\/3/);
  assert.equal(state.users.has('trainer'), true);
  await state.active.get('battle')(state.click());
});

test('Mega Chamber victory shows the requested reward and remaining run summary', async () => {
  const state = setup();
  await state.start({ key: 'gardevoir', name: 'Mega Gardevoir' });
  for (let battle = 0; battle < 3; battle += 1) {
    for (let opponent = 0; opponent < 3; opponent += 1) {
      await state.active.get('battle')(state.click());
    }
    if (battle < 2) await state.active.get('battle')(state.click('chamber:continue'));
  }
  const embed = state.edits.at(-1).embeds[0].toJSON();
  assert.equal(embed.title, 'Mega Chamber Gauntlet: Mega Gardevoir');
  assert.equal(embed.description,
    '🎉 Victory!\n' +
    'Earned **1x :gardevoirite: Gardevoirite** and **:pokecoin: 27,750 PokéCoins.**\n' +
    '63/7 sacrifices — **9 runs ready** remain.');
  assert.equal(embed.footer.text, 'Mega Chamber cleared!');
  assert.equal(state.edits.at(-1).components.length, 0);
  assert.equal(state.active.has('battle'), false);
  assert.equal(state.users.has('trainer'), false);
});

test('Mega Chamber processing errors release the user and transient Discord errors keep the battle retryable', async () => {
  const state = setup();
  await state.start();
  state.setTurn(() => { throw new Error('battle failure'); });
  await state.active.get('battle')(state.click());
  assert.equal(state.users.has('trainer'), false);
  assert.equal(state.active.has('battle'), false);
  assert.match(state.failures[0], /start again/);
  assert.equal(state.edits.at(-1).components.length, 0);
  assert.equal(state.collector.reason, 'error');

  const transient = setup();
  await transient.start();
  let fail = true;
  const interaction = transient.click('chamber:move:0', { edit: () => {
    if (fail) { fail = false; throw Object.assign(new Error('Discord unavailable'), { status: 503 }); }
  } });
  await transient.active.get('battle')(interaction);
  assert.equal(transient.users.has('trainer'), true);
  assert.equal(transient.active.has('battle'), true);
  assert.equal(transient.collector.reason, undefined);
  assert.ok(transient.edits.length >= 1);
  await transient.active.get('battle')(transient.click());
  assert.equal(transient.active.has('battle'), true);
});

test('Mega Chamber ignores overlapping moves without consuming a second turn', async () => {
  const state = setup();
  await state.start();
  let resolve;
  const first = state.click('chamber:move:0', { defer: () => new Promise((done) => { resolve = done; }) });
  const pending = state.active.get('battle')(first);
  await state.active.get('battle')(state.click());
  assert.match(state.failures[0], /still processing/);
  assert.equal(state.edits.length, 0);
  resolve();
  await pending;
  assert.equal(state.edits.length, 1);
  assert.equal(state.users.has('trainer'), true);
});

test('invalid Mega Chamber moves remain retryable without deferring the interaction', async () => {
  const state = setup();
  await state.start();
  const invalid = state.click('chamber:move:9');
  await state.active.get('battle')(invalid);
  assert.equal(invalid.deferred, false);
  assert.match(state.failures[0], /no longer available/);
  assert.equal(state.active.has('battle'), true);
  assert.equal(state.users.has('trainer'), true);
  await state.active.get('battle')(state.click());
  assert.equal(state.edits.length, 1);
});
