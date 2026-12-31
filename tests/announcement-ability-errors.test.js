const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { getPokemonAbilityFormId } = require('../pokemon-ability-forms');

const source = fs.readFileSync(require.resolve('../index.js'), 'utf8');

function extract(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Could not extract ${start}`);
  return source.slice(from, to);
}

test('custom Pokémon ability forms resolve to their base Pokémon and preserve official form IDs', () => {
  const custom = require('../data/custom-pokemon-forms.json');
  for (const form of custom) {
    const resolved = getPokemonAbilityFormId(form.id);
    assert.ok(resolved < 20000, `${form.slug} should resolve to an API Pokémon, got ${resolved}`);
  }
  assert.equal(getPokemonAbilityFormId(20002), 493);
  assert.equal(getPokemonAbilityFormId(20021), 150);
  assert.equal(getPokemonAbilityFormId(20034), 201);
  assert.equal(getPokemonAbilityFormId(10157), 10157);
  assert.equal(getPokemonAbilityFormId(25), 25);
});

test('egg ability checks request Arceus once for custom forms and still find a team boost', async () => {
  const requests = [];
  const errors = [];
  const buddy = { id: 1162151, pokemon_id: 20002, form_id: 20002 };
  const team = [{ id: 1, pokemon_id: 20000, form_id: 20000 }, { id: 2, pokemon_id: 20003, form_id: 20003 }];
  const ctx = vm.createContext({
    getPokemonAbilityFormId,
    pokemonAbilitiesByFormId: new Map(),
    pokemonAbilityFetchesByFormId: new Map(),
    AbortSignal: { timeout: () => undefined },
    fetch: async (url) => {
      requests.push(url);
      const abilities = url.endsWith('/493')
        ? [{ ability: { name: 'multitype' }, is_hidden: false, slot: 1 }]
        : [{ ability: { name: 'flame-body' }, is_hidden: false, slot: 1 }];
      return { ok: true, json: async () => ({ abilities }) };
    },
    getUserBuddy: () => buddy,
    getUserTeam: () => team,
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract('async function fetchPokemonAbilities(', '\nfunction getOverworldEncounterMultiplier('), ctx);
  assert.equal(await ctx.resolveLeadOverworldAbility('trainer'), 'multitype');
  assert.equal(await ctx.hasEggBoostAbility('trainer'), true);
  assert.equal(await ctx.hasEggBoostAbility('trainer'), true);
  assert.deepEqual(requests, [
    'https://pokeapi.co/api/v2/pokemon/493',
    'https://pokeapi.co/api/v2/pokemon/649',
  ]);
  assert.deepEqual(errors, []);
});

test('unexpected PokéAPI ability failures remain visible and can be retried', async () => {
  let requests = 0;
  const ctx = vm.createContext({
    getPokemonAbilityFormId,
    pokemonAbilitiesByFormId: new Map(),
    pokemonAbilityFetchesByFormId: new Map(),
    AbortSignal: { timeout: () => undefined },
    fetch: async () => {
      requests += 1;
      return requests === 1
        ? { ok: false, status: 503 }
        : { ok: true, json: async () => ({ abilities: [{ ability: { name: 'multitype' }, is_hidden: false, slot: 1 }] }) };
    },
  });
  vm.runInContext(extract('async function fetchPokemonAbilities(', '\nfunction getLeadOverworldAbility('), ctx);
  await assert.rejects(ctx.fetchPokemonAbilities(20002), /PokéAPI returned 503 for Pokémon form 493/);
  assert.equal((await ctx.fetchPokemonAbilities(20002))[0].name, 'Multitype');
  assert.equal(requests, 2);
});

test('World Boss announcements skip unavailable guilds, fetch uncached guilds, and keep posting', async () => {
  const cached = { id: 'cached', channels: { fetch: async (id) => id } };
  const fetched = { id: 'fetched', channels: { fetch: async (id) => id } };
  const manual = { id: 'manual', channels: { fetch: async (id) => id } };
  const configurations = new Map([
    ['cached', 'cached-channel'], ['fetched', 'fetched-channel'],
    ['manual', 'manual-channel'], ['gone', 'gone-channel'],
    ['forbidden', 'forbidden-channel'], ['http-forbidden', 'http-channel'], ['null', 'null-channel'],
  ]);
  const errors = [];
  const posts = [];
  const fetches = [];
  const ctx = vm.createContext({
    WORLD_BOSS_GUILD_IDS: new Set(['cached', 'gone']),
    db: { prepare: () => ({ all: () => [...configurations.keys()].map((guild_id) => ({ guild_id })) }) },
    client: { guilds: {
      cache: new Map([['cached', cached]]),
      fetch: async (id) => {
        fetches.push(id);
        if (id === 'fetched') return fetched;
        if (id === 'gone') throw Object.assign(new Error('Unknown Guild'), { code: 10004 });
        if (id === 'forbidden') throw Object.assign(new Error('Missing Access'), { code: 50001 });
        if (id === 'http-forbidden') throw Object.assign(new Error('Forbidden'), { status: 403 });
        return null;
      },
    } },
    getWorldBossAnnouncementChannel: (id) => configurations.get(id),
    postWorldBossAnnouncementToChannel: async (guild, channel) => {
      posts.push([guild.id, channel]);
      return channel;
    },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract('async function announceWorldBossEverywhere(', '\nasync function updateWorldBossAnnouncement('), ctx);
  const result = await ctx.announceWorldBossEverywhere({ id: 2180 }, { guild: manual, guildId: 'manual', channel: 'fallback' });
  assert.deepEqual(Array.from(result), ['cached-channel', 'fetched-channel', 'manual-channel']);
  assert.deepEqual(posts, [['cached', 'cached-channel'], ['fetched', 'fetched-channel'], ['manual', 'manual-channel']]);
  assert.deepEqual(fetches, ['gone', 'fetched', 'forbidden', 'http-forbidden', 'null']);
  assert.deepEqual(errors, []);
  assert.equal(configurations.has('gone'), true);
});

test('unexpected World Boss guild and channel failures still log without stopping other announcements', async () => {
  const errors = [];
  const posts = [];
  const working = { id: 'working', channels: { fetch: async () => 'working-channel' } };
  const broken = { id: 'broken', channels: { fetch: async () => { throw new Error('channel failed'); } } };
  const ctx = vm.createContext({
    WORLD_BOSS_GUILD_IDS: new Set(['network', 'broken', 'working']),
    db: { prepare: () => ({ all: () => [] }) },
    client: { guilds: {
      cache: new Map([['broken', broken], ['working', working]]),
      fetch: async () => { throw new Error('network failed'); },
    } },
    getWorldBossAnnouncementChannel: () => 'channel',
    postWorldBossAnnouncementToChannel: async (_guild, channel) => { posts.push(channel); return channel; },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(extract('async function announceWorldBossEverywhere(', '\nasync function updateWorldBossAnnouncement('), ctx);
  assert.deepEqual(Array.from(await ctx.announceWorldBossEverywhere({ id: 2180 })), ['working-channel']);
  assert.deepEqual(posts, ['working-channel']);
  assert.equal(errors.length, 2);
  assert.match(errors[0][0], /guild network/);
  assert.match(errors[0][1].message, /network failed/);
  assert.match(errors[1][0], /guild broken/);
  assert.match(errors[1][1].message, /channel failed/);
});
