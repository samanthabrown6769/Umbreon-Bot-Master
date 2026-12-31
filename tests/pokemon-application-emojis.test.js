const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { Collection } = require('discord.js');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function emoji(name, id, application = false) {
  return { name, id, available: true, ...(application ? { application: {} } : {}),
    toString: () => `<:${name}:${id}>` };
}

function setup(application = new Collection(), guild = new Collection()) {
  const warnings = [];
  const ctx = vm.createContext({
    client: { user: {}, isReady: () => true, emojis: { cache: guild }, application: { emojis: { cache: application } } },
    PermissionsBitField: { Flags: { UseExternalEmojis: 'external' } },
    console: { warn: (message) => warnings.push(message) },
  });
  vm.runInContext(extract('const POKEMON_SPRITE_EMOJIS =', '\nfunction formatFactionFavorites('), ctx);
  return { ctx, application, guild, warnings };
}

test('Malamar’s configured application emoji is usable without a guild or external permissions', () => {
  const id = '1581368445407203488';
  const application = new Collection([[id, emoji('687', id)]]);
  const { ctx, warnings } = setup(application);
  const channel = { guildId: 'other', permissionsFor: () => ({ has: () => false }) };
  assert.equal(ctx.getCachedEmojiById(id), application.get(id));
  assert.equal(ctx.canUseCachedEmoji(application.get(id), channel), true);
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Malamar' }, channel, { requireUsable: true }),
    `<:687:${id}>`);
  assert.deepEqual(warnings, []);
});

test('application emoji name lookup is a fallback and exact configured IDs take precedence', () => {
  const id = '1580000000000000001';
  const application = new Collection([[id, emoji('1234', id, true)]]);
  const { ctx } = setup(application);
  const channel = { guildId: 'other', permissionsFor: () => ({ has: () => false }) };
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Unmapped', dex_number: 1234 }, channel, { requireUsable: true }),
    `<:1234:${id}>`);
  assert.equal(ctx.resolveFactionServerEmoji('<:custom:1580000000000000002>', channel),
    '<:custom:1580000000000000002>');
  application.set('1580000000000000002', emoji('custom', '1580000000000000002', true));
  assert.equal(ctx.resolveFactionServerEmoji('<:custom:1580000000000000002>', channel),
    '<:custom:1580000000000000002>');
  application.get(id).available = false;
  assert.equal(ctx.getPokemonSpriteEmoji({ name: 'Unmapped', dex_number: 1234 }, channel, { requireUsable: true }), '');
});

test('configured sprites do not warn before application emojis load; truly missing IDs warn once afterward', () => {
  const { ctx, warnings } = setup();
  const configured = '<:687:1581368445407203488>';
  assert.equal(ctx.resolveConfiguredPokemonEmoji(configured), configured);
  assert.deepEqual(warnings, []);
  vm.runInContext('applicationEmojiCacheReady = true', ctx);
  assert.equal(ctx.resolveConfiguredPokemonEmoji(configured), configured);
  assert.equal(ctx.resolveConfiguredPokemonEmoji(configured), configured);
  assert.equal(warnings.length, 1);
  assert.match(source, /client\.once\('clientReady', \(\) => \{[\s\S]*?void refreshWorldBossApplicationEmojis\(\)/);
});
