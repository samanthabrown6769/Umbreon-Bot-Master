const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extractAdminCommands() {
  const start = source.indexOf('    adminCommands: if (command ===');
  const end = source.indexOf("\n    if (command === 'worldboss' || command === 'wb')", start);
  assert.ok(start >= 0 && end > start, 'Could not extract admin commands');
  return source.slice(start, end);
}

class EmbedBuilder {
  setColor(value) { this.color = value; return this; }
  setTitle(value) { this.title = value; return this; }
  setDescription(value) { this.description = value; return this; }
  setFooter(value) { this.footer = value; return this; }
}

function createContext(args, options = {}) {
  const replies = [];
  const pages = [];
  const dms = [];
  const mentionedId = args.find((arg) => /^<@!?\d{15,25}>$/.test(arg))?.match(/\d{15,25}/)?.[0];
  const context = vm.createContext({
    command: 'admin',
    subtype: args[0]?.toLowerCase(),
    action: args[1]?.toLowerCase(),
    args,
    PREFIX: '.',
    userId: '1514082847609061541',
    isBotAdmin: () => options.admin !== false,
    message: {
      author: {
        id: '1514082847609061541',
        send: async (payload) => {
          if (!options.dm) assert.fail('Removed commands must not DM the admin');
          dms.push(payload);
          return options.dm(payload);
        },
      },
      mentions: { users: { first: () => mentionedId ? { id: mentionedId } : undefined } },
      reply: async (reply) => { replies.push(reply); },
    },
    client: { guilds: {
      cache: { values: () => (options.guilds || []).values() },
      fetch: (id) => options.fetchGuild ? options.fetchGuild(id) : assert.fail('Removed commands must not fetch guilds'),
    } },
    db: { prepare: () => assert.fail('Removed commands must not query users') },
    getUser: () => assert.fail('Removed commands must not register users'),
    getRaritySettings: () => assert.fail('Removed commands must not list rarity settings'),
    setRaritySettings: () => assert.fail('Removed commands must not change rarity settings'),
    setPokemonRarity: () => assert.fail('Removed commands must not change Pokémon rarity'),
    addCustomPokemon: () => assert.fail('Removed commands must not add Pokémon'),
    adminSetPokemonMove: () => assert.fail('Removed commands must not change moves'),
    grantGlobalUserReward: () => assert.fail('Removed commands must not grant a global reward'),
    blockGuildId: () => assert.fail('Removed commands must not block servers'),
    EmbedBuilder,
    sendPagedEmbeds: async (message, embeds, label, allowedMentions) => {
      pages.push(...embeds);
      if (options.dm) await message.reply({ embeds, label, allowedMentions });
    },
    console: { error: () => {} },
  });
  vm.runInContext(`async function run() { ${extractAdminCommands()} }`, context);
  return { context, replies, pages, dms };
}

test('removed admin commands reject requests without fetching or modifying data', async () => {
  for (const args of [
    ['users'],
    ['globalreward', 'confirm'],
    ['rarity', 'list'],
    ['rarity', 'set', 'Rare', '50', '25'],
    ['pokemon', 'rarity', '25', 'Rare'],
    ['pokemon', 'rarity', 'Pikachu', '--', 'Rare'],
    ['pokemon', 'add', 'Rare', '--', 'Pikachu'],
    ['set', 'rarity', 'Pikachu', 'r'],
    ['set', 'rarity', 'r'],
    ['Pikachu', 'tackle', 'learn'],
    ['25', 'tackle', 'remove'],
    ['bot', 'ban', '1562663315816194149'],
    ['server', 'transcript', '1562663315816194149', '2026-10-11'],
    ['1562663315816194149', 'search', 'message', 'word'],
    ['1562663315816194149', '1562663315816194150', 'messages'],
    ['1562663315816194149', '<@1562663315816194150>', 'messages'],
  ]) {
    const { context, replies, pages } = createContext(args);
    await context.run();

    assert.equal(replies.length, 1);
    assert.equal(replies[0], 'Invalid sub-command. Use `.admin help`.');
    assert.equal(pages.length, 0);
  }
});

test('admin and admin help omit removed commands but retain other admin commands', async () => {
  for (const args of [[], ['help']]) {
    const { context, replies, pages } = createContext(args);
    await context.run();

    assert.equal(replies.length, 0);
    assert.ok(pages.length > 0);
    const descriptions = pages.map((page) => page.description).join('\n');
    assert.doesNotMatch(descriptions, /admin (?:users|globalreward|rarity|set rarity|bot ban|server transcript|pokemon (?:rarity|add))/);
    assert.doesNotMatch(descriptions, /search message|<user ID\|@user> messages|<move name>|pokemon-database\//);
    assert.match(descriptions, /admin servers/);
    assert.match(descriptions, /admin server <server ID> info/);
    assert.match(descriptions, /admin server info <server ID>/);
    assert.match(descriptions, /admin clear messages/);
    assert.match(descriptions, /admin pokemon rename/);
    assert.match(descriptions, /admin pokemon sprite/);
    assert.match(descriptions, /admin market listings/);
  }
});

test('generic usage does not advertise removed commands', async () => {
  const { context, replies } = createContext(['unknown']);
  await context.run();
  assert.equal(replies.length, 1);
  assert.match(replies[0], /\*\*Usage:\*\*/);
  assert.doesNotMatch(replies[0], /admin (?:globalreward|rarity|set rarity|bot ban|server transcript|pokemon (?:rarity|add))/);
  assert.doesNotMatch(replies[0], /search message|<user ID\|@user> messages|<move> <learn\|remove>/);
});

test('admin servers lists cached guilds in sorted pages and sends them only by DM', async () => {
  const guilds = Array.from({ length: 12 }, (_, index) => ({
    id: String(100000000000000000n + BigInt(index)),
    name: `Server ${String(index).padStart(2, '0')}`,
    memberCount: index === 0 ? 0 : index * 10,
  })).reverse();
  const { context, replies, pages, dms } = createContext(['servers'], { guilds, dm: () => ({}) });
  await context.run();
  assert.equal(pages.length, 2);
  assert.match(pages[0].title, /Bot Servers \(12\)/);
  assert.match(pages[0].description, /Server 00[\s\S]*Members: 0/);
  assert.match(pages[1].description, /Server 10[\s\S]*Server 11/);
  assert.doesNotMatch(pages[0].description, /Server 10/);
  assert.equal(dms.length, 1);
  assert.deepEqual(Array.from(dms[0].allowedMentions.parse), []);
  assert.equal(replies[0], '✅ Sent the server list (12 servers) to your DMs.');
});

test('admin server info supports ID-first and legacy syntax and sends sorted member pages', async () => {
  const guildId = '1562663315816194149';
  const ownerId = '1562663315816194150';
  const members = Array.from({ length: 26 }, (_, index) => ({
    id: String(200000000000000000n + BigInt(index)),
    displayName: `Display ${String(index).padStart(2, '0')}`,
    user: { username: `user${String(index).padStart(2, '0')}`, bot: index === 0 },
  })).reverse();
  for (const args of [['server', guildId, 'info'], ['server', 'info', guildId]]) {
    const calls = [];
    const { context, replies, pages, dms } = createContext(args, {
      fetchGuild: async (id) => {
        calls.push(id);
        return { id, name: 'Example', ownerId, members: { fetch: async () => {
          calls.push('members');
          return new Map(members.map((member) => [member.id, member]));
        } } };
      },
      dm: () => ({}),
    });
    await context.run();
    assert.deepEqual(calls, [guildId, 'members']);
    assert.equal(pages.length, 2);
    assert.match(pages[0].title, /Example Members \(26\)/);
    assert.match(pages[0].description, /Server ID: `1562663315816194149` • Owner: `1562663315816194150`/);
    assert.match(pages[0].description, /Display 00.*@user00.*• bot/);
    assert.match(pages[1].description, /Display 25/);
    assert.doesNotMatch(pages[1].description, /Server ID/);
    assert.equal(dms.length, 1);
    assert.deepEqual(Array.from(dms[0].allowedMentions.parse), []);
    assert.equal(replies[0], '✅ Sent the member list for **Example** (26 members) to your DMs.');
  }
});

test('admin server commands validate input, handle empty results, and keep access restricted', async () => {
  for (const args of [['server'], ['server', 'info'], ['server', '123', 'info'], ['server', 'bad', 'info']]) {
    const { context, replies, dms } = createContext(args);
    await context.run();
    assert.match(replies[0], /admin server <server ID> info/);
    assert.equal(dms.length, 0);
  }
  const empty = createContext(['servers'], { guilds: [], dm: () => ({}) });
  await empty.context.run();
  assert.equal(empty.replies[0], 'The bot is not currently in any servers.');
  assert.equal(empty.dms.length, 0);

  const guildId = '1562663315816194149';
  const noMembers = createContext(['server', guildId, 'info'], {
    fetchGuild: async () => ({ name: 'Empty', members: { fetch: async () => new Map() } }),
    dm: () => ({}),
  });
  await noMembers.context.run();
  assert.match(noMembers.replies[0], /no members/);
  assert.equal(noMembers.dms.length, 0);

  for (const args of [['servers'], ['server', guildId, 'info']]) {
    const denied = createContext(args, { admin: false, dm: () => ({}) });
    await denied.context.run();
    assert.match(denied.replies[0], /do not have permission/);
    assert.equal(denied.dms.length, 0);
  }
  const alias = createContext(['server', guildId, 'info'], { dm: () => ({}) });
  alias.context.command = 'admingive';
  await alias.context.run();
  assert.match(alias.replies[0], /Invalid sub-command/);
  assert.equal(alias.dms.length, 0);
});

test('admin server commands report Discord and DM failures', async () => {
  const guildId = '1562663315816194149';
  const fetchFailure = createContext(['server', guildId, 'info'], {
    fetchGuild: async () => { throw new Error('Guild unavailable'); }, dm: () => ({}),
  });
  await fetchFailure.context.run();
  assert.match(fetchFailure.replies[0], /could not retrieve that server or its members/);
  const memberFailure = createContext(['server', guildId, 'info'], {
    fetchGuild: async () => ({ members: { fetch: async () => { throw new Error('Members unavailable'); } } }),
    dm: () => ({}),
  });
  await memberFailure.context.run();
  assert.match(memberFailure.replies[0], /could not retrieve that server or its members/);
  const listDmFailure = createContext(['servers'], {
    guilds: [{ id: guildId, name: 'Example', memberCount: 1 }],
    dm: () => { throw new Error('DM disabled'); },
  });
  await listDmFailure.context.run();
  assert.match(listDmFailure.replies[0], /could not DM you the server list/);
  const memberDmFailure = createContext(['server', guildId, 'info'], {
    fetchGuild: async () => ({ id: guildId, name: 'Example', members: { fetch: async () => new Map([
      [guildId, { id: guildId, displayName: 'User', user: { username: 'user' } }],
    ]) } }),
    dm: () => { throw new Error('DM disabled'); },
  });
  await memberDmFailure.context.run();
  assert.match(memberDmFailure.replies[0], /could not DM you the member list/);
});

test('the admingive alias cannot invoke removed Pokémon commands', async () => {
  for (const args of [
    ['pokemon', 'add', '<@1562663315816194150>', 'Pikachu'],
    ['pokemon', 'rarity', '<@1562663315816194150>', 'Rare'],
  ]) {
    const { context, replies } = createContext(args);
    context.command = 'admingive';
    await context.run();
    assert.equal(replies[0], 'Invalid sub-command. Use `.admin help`.');
  }
});
