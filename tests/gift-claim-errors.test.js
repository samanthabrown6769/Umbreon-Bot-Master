const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

function gift(id, senderId = '123456789012345678', name = `Gift ${id}`) {
  return { id, sender_id: senderId, pokemon_id: id, name, rarity: 'Common', is_shiny: 0, is_golden: 0 };
}

function setup(gifts) {
  const replies = [];
  const handlers = {};
  const message = {
    author: { id: 'recipient' },
    channel: { id: 'channel', guildId: 'guild' },
    mentions: { users: { first: () => null } },
    reply: async (payload) => {
      replies.push(payload);
      return {
        createMessageComponentCollector: () => ({ on: (name, fn) => { handlers[name] = fn; } }),
        edit: async () => {},
      };
    },
  };
  const ctx = vm.createContext({
    PREFIX: '.', ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
    makeEmbed: (title, description, color) => new EmbedBuilder().setTitle(title).setDescription(description).setColor(color),
    getRarityEmojis: () => '',
    getUserGifts: () => gifts,
    claimPokemonGifts: () => gifts.splice(0),
  });
  vm.runInContext(extract('async function sendPagedEmbeds(', '\nfunction summarizeWorldBossStats('), ctx);
  vm.runInContext(extract('function getGiftTarget(', '\nasync function handleTrade('), ctx);
  return { ctx, message, replies, handlers };
}

test('gift claim and list paginate large summaries without losing entries or pinging senders', async () => {
  const gifts = Array.from({ length: 450 }, (_, i) => gift(i + 1));
  const { ctx, message, replies, handlers } = setup(gifts);
  await ctx.handleGift(message, 'recipient', ['claim']);
  assert.equal(gifts.length, 0);
  assert.equal(replies.length, 1);
  assert.deepEqual(Array.from(replies[0].allowedMentions.parse), []);
  assert.ok(replies[0].embeds[0].data.description.length <= 3500);
  assert.match(replies[0].embeds[0].data.footer.text, /Page 1\/\d+/);
  assert.match(replies[0].embeds[0].data.description, /Gift 1/);
  assert.match(replies[0].embeds[0].data.description, /From <@123456789012345678>/);

  const seen = new Set();
  const collect = (description) => {
    for (const match of description.matchAll(/Gift (\d+)/g)) seen.add(Number(match[1]));
  };
  collect(replies[0].embeds[0].data.description);
  for (let page = 1; page < 10; page++) {
    const interaction = {
      user: { id: 'recipient' }, customId: 'page_next',
      update: async (payload) => {
        replies.push(payload);
        assert.deepEqual(Array.from(payload.allowedMentions.parse), []);
        assert.ok(payload.embeds[0].data.description.length <= 3500);
        collect(payload.embeds[0].data.description);
      },
    };
    await handlers.collect(interaction);
    if (replies.at(-1).components[0].components[1].data.disabled) break;
  }
  assert.equal(seen.size, 450);
  assert.equal(replies.length, 3);
  assert.match(replies[1].embeds[0].data.description, /From <@123456789012345678>: \(continued\)/);
  assert.match(replies.at(-1).embeds[0].data.footer.text, /Page 3\/3/);

  const listed = setup(Array.from({ length: 450 }, (_, i) => gift(i + 1)));
  await listed.ctx.handleGift(listed.message, 'recipient', ['list']);
  assert.match(listed.replies[0].embeds[0].data.title, /Gifts Waiting/);
  assert.equal(listed.replies[0].components.length, 1);
});

test('gift summaries honor sender filters and pass each form and channel to usable emoji lookup', async () => {
  const gifts = [gift(1, '111111111111111111'), gift(2, '222222222222222222')];
  const lookups = [];
  const { ctx, message, replies } = setup(gifts);
  ctx.getRarityEmojis = (...args) => { lookups.push(args); return '[rarity]'; };
  ctx.claimPokemonGifts = (recipient, sender) => {
    assert.equal(recipient, 'recipient');
    assert.equal(sender, '222222222222222222');
    return gifts.filter((entry) => entry.sender_id === sender);
  };
  await ctx.handleGift(message, 'recipient', ['claim', '222222222222222222']);
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0][4].pokemon_id, 2);
  assert.equal(lookups[0][5], message.channel);
  assert.equal(lookups[0][6].requireUsable, true);
  assert.match(replies[0].embeds[0].data.description, /Gift 2/);
  assert.doesNotMatch(replies[0].embeds[0].data.description, /Gift 1/);
  assert.deepEqual(Array.from(replies[0].allowedMentions.parse), []);
});

test('stale announcement channels warn only once until they recover', async () => {
  const warnings = [];
  const errors = [];
  let available = false;
  const ctx = vm.createContext({
    unavailableAnnouncementChannels: new Set(),
    client: { channels: { fetch: async () => {
      if (!available) throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      return { guildId: 'guild', isTextBased: () => true, permissionsFor: () => ({ has: () => true }) };
    } }, user: {} },
    PermissionsBitField: { Flags: { SendMessages: 1, EmbedLinks: 2 } },
    console: { warn: (message) => warnings.push(message), error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract('async function resolveAnnouncementChannels(', '\nasync function setupRareSpawnAnnouncementChannel('), ctx);
  const rows = [{ guild_id: 'guild', channel_id: 'channel' }];
  assert.equal((await ctx.resolveAnnouncementChannels(rows)).length, 0);
  assert.equal((await ctx.resolveAnnouncementChannels(rows)).length, 0);
  assert.equal(warnings.length, 1);
  available = true;
  assert.equal((await ctx.resolveAnnouncementChannels(rows)).length, 1);
  available = false;
  assert.equal((await ctx.resolveAnnouncementChannels(rows)).length, 0);
  assert.equal(warnings.length, 2);
  assert.deepEqual(errors, []);
});
