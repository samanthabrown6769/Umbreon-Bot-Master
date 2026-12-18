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
}

function createContext(args) {
  const replies = [];
  const pages = [];
  const mentionedId = args.find((arg) => /^<@!?\d{15,25}>$/.test(arg))?.match(/\d{15,25}/)?.[0];
  const context = vm.createContext({
    command: 'admin',
    subtype: args[0]?.toLowerCase(),
    action: args[1]?.toLowerCase(),
    args,
    PREFIX: '.',
    isBotAdmin: () => true,
    message: {
      author: { send: () => assert.fail('Removed commands must not DM the admin') },
      mentions: { users: { first: () => mentionedId ? { id: mentionedId } : undefined } },
      reply: async (reply) => { replies.push(reply); },
    },
    client: { guilds: { fetch: () => assert.fail('Removed commands must not fetch guilds') } },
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
    sendPagedEmbeds: async (_message, embeds) => { pages.push(...embeds); },
  });
  vm.runInContext(`async function run() { ${extractAdminCommands()} }`, context);
  return { context, replies, pages };
}

test('removed admin commands reject requests without fetching or modifying data', async () => {
  for (const args of [
    ['servers'],
    ['users'],
    ['server', 'info', '1562663315816194149'],
    ['server', 'info'],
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
    assert.doesNotMatch(descriptions, /admin (?:servers|users|server info|globalreward|rarity|set rarity|bot ban|server transcript|pokemon (?:rarity|add))/);
    assert.doesNotMatch(descriptions, /search message|<user ID\|@user> messages|<move name>|pokemon-database\//);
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
