const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.ok(startIndex >= 0 && endIndex > startIndex, `Could not extract ${start}`);
  return source.slice(startIndex, endIndex);
}

test('bot-message lookup paginates and returns at most 100 messages from this bot', async () => {
  const pages = [];
  const makePage = (pageName, count, botCount, timestampOffset) => new Map(
    Array.from({ length: count }, (_, index) => {
      const id = `${pageName}-${index}`;
      const message = {
        id,
        createdTimestamp: timestampOffset + index,
        author: { id: index < botCount ? 'bot' : 'another-bot' },
      };
      return [id, message];
    }),
  );
  const firstPage = makePage('new', 100, 25, 1000);
  const secondPage = makePage('old', 100, 100, 900);
  const channel = {
    messages: {
      fetch: async (options) => {
        pages.push(options);
        return pages.length === 1 ? firstPage : secondPage;
      },
    },
  };
  const context = vm.createContext({});
  vm.runInContext(
    extract('async function findBotMessagesInChannel(', '\nfunction getServerMessageSearchText('),
    context,
  );

  const found = await context.findBotMessagesInChannel(channel, 'bot', 100);

  assert.equal(found.length, 100);
  assert.ok(found.every((post) => post.author.id === 'bot'));
  assert.equal(pages.length, 2);
  assert.equal(pages[0].limit, 100);
  assert.equal(pages[1].before, 'new-0');
});

test('admin clear messages deletes the selected bot messages and reports the count', async () => {
  const deletedIds = [];
  const replies = [];
  let replyDeleted = false;
  let scheduledDeletion;
  const messages = ['one', 'two', 'three'].map((id) => ({
    id,
    delete: async () => deletedIds.push(id),
  }));
  const replyMessage = { delete: async () => { replyDeleted = true; } };
  const context = vm.createContext({
    command: 'admin',
    subtype: 'clear',
    action: 'messages',
    args: ['clear', 'messages'],
    PREFIX: '.',
    client: { user: { id: 'bot' } },
    message: {
      channel: { id: 'channel-id' },
      reply: async (reply) => {
        replies.push(reply);
        return replyMessage;
      },
    },
    findBotMessagesInChannel: async (channel, botUserId, limit) => {
      assert.equal(channel.id, 'channel-id');
      assert.equal(botUserId, 'bot');
      assert.equal(limit, 100);
      return messages;
    },
    setTimeout: (callback, delay) => { scheduledDeletion = { callback, delay }; },
    console: { error() {} },
  });
  vm.runInContext(
    `async function run() { ${extract(
      "      if (command === 'admin' && subtype === 'clear' && action === 'messages') {",
      "\n      if (command === 'admin' && subtype === 'bot' && action === 'ban') {",
    )} }`,
    context,
  );

  await context.run();

  assert.deepEqual(deletedIds, ['one', 'two', 'three']);
  assert.match(replies[0], /Deleted 3/);
  assert.equal(scheduledDeletion.delay, 1000);
  await scheduledDeletion.callback();
  assert.equal(replyDeleted, true);
});

test('admin bot ban persists the server ID and leaves when the bot is present', async () => {
  const blockedIds = [];
  const replies = [];
  let leftGuild;
  const guild = { id: '12345678901234567' };
  const context = vm.createContext({
    command: 'admin',
    subtype: 'bot',
    action: 'ban',
    args: ['bot', 'ban', guild.id],
    PREFIX: '.',
    blockGuildId: (id) => blockedIds.push(id),
    client: { guilds: { cache: new Map([[guild.id, guild]]) } },
    leaveIfBlockedGuild: async (value) => {
      leftGuild = value;
      return true;
    },
    message: { reply: async (reply) => replies.push(reply) },
    console: { error() {} },
  });
  vm.runInContext(
    `async function run() { ${extract(
      "      if (command === 'admin' && subtype === 'bot' && action === 'ban') {",
      "\n      if (command === 'admin' && action === 'update') {",
    )} }`,
    context,
  );

  await context.run();

  assert.deepEqual(blockedIds, [guild.id]);
  assert.equal(leftGuild, guild);
  assert.match(replies[0], /denylist/);
});

test('blocked server IDs load from and persist to bot settings', () => {
  const persistedKeys = ['blocked_guild:12345678901234567'];
  const context = vm.createContext({
    db: {
      prepare: (query) => query.includes('SELECT key')
        ? { all: (pattern) => {
          const prefix = pattern.slice(0, -1);
          return persistedKeys.filter((key) => key.startsWith(prefix)).map((key) => ({ key }));
        } }
        : { run: (key) => { if (!persistedKeys.includes(key)) persistedKeys.push(key); } },
    },
  });
  vm.runInContext(
    `${extract('const BLOCKED_GUILD_SETTING_PREFIX', '\nasync function findGuildAdder(')}\nglobalThis.testBlockedGuildIds = BLOCKED_GUILD_IDS;`,
    context,
  );

  assert.equal(context.testBlockedGuildIds.has('12345678901234567'), true);
  context.blockGuildId('23456789012345678');
  assert.equal(context.testBlockedGuildIds.has('23456789012345678'), true);
  assert.ok(persistedKeys.includes('blocked_guild:23456789012345678'));
  assert.throws(() => context.blockGuildId('not-a-server-id'), /Invalid server ID/);
});
