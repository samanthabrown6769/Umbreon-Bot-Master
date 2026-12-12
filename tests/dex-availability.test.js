const test = require('node:test');
const assert = require('node:assert/strict');
const { getDexReleaseAllowlist } = require('../dex-availability');

const forms = [
  { id: 1, species_id: 25, name: 'Pikachu', slug: 'pikachu', is_default: 1 },
  { id: 2, species_id: 25, name: 'Pikachu Cosplay', slug: 'pikachu-cosplay', is_default: 0 },
  { id: 3, species_id: 26, name: 'Raichu', slug: 'raichu', is_default: 1 },
];

test('only releases Golden entries from promos, checklists, faction shops, or distribution', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    promos: [{ speciesId: 25, name: 'Golden Pikachu' }],
    pastPromos: [{ name: 'Golden Raichu' }],
    factionTeams: [{ goldenPokemon: 'Pikachu' }],
    distributedGoldenForms: [{ id: 3, species_id: 26 }],
  });

  assert.deepEqual([...releases.goldenSpeciesIds].sort(), [25, 26]);
  assert.deepEqual([...releases.goldenFormIds].sort(), [1, 3]);
});

test('only checklist or reward forms are released into the dex', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    events: [{
      pokemon: [{ name: 'Pikachu Cosplay', matchNames: ['Pikachu Cosplay'] }],
      rewards: { full: { pokemonSlug: 'pikachu-cosplay' } },
    }],
  });

  assert.deepEqual([...releases.formIds], [2]);
});

test('future event checklists do not release forms early', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    events: [{
      startsAt: '2999-01-01T00:00:00.000Z',
      pokemon: [{ name: 'Pikachu Cosplay', matchNames: ['Pikachu Cosplay'] }],
    }],
  });

  assert.deepEqual([...releases.formIds], []);
});

test('a Golden alternate form does not release its base species Golden entry', () => {
  const releases = getDexReleaseAllowlist({
    forms,
    events: [{
      rewards: { full: { pokemonSlug: 'pikachu-cosplay', golden: true } },
    }],
  });

  assert.deepEqual([...releases.goldenSpeciesIds], []);
  assert.deepEqual([...releases.goldenFormIds], [2]);
});
