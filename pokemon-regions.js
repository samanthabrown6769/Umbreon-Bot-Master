const POKEDEX_REGIONS = Object.freeze({
  kanto: Object.freeze({ name: 'Kanto', firstSpeciesId: 1, lastSpeciesId: 151 }),
  johto: Object.freeze({ name: 'Johto', firstSpeciesId: 152, lastSpeciesId: 251 }),
  hoenn: Object.freeze({ name: 'Hoenn', firstSpeciesId: 252, lastSpeciesId: 386 }),
  sinnoh: Object.freeze({ name: 'Sinnoh', firstSpeciesId: 387, lastSpeciesId: 493 }),
  unova: Object.freeze({ name: 'Unova', firstSpeciesId: 494, lastSpeciesId: 649 }),
  kalos: Object.freeze({ name: 'Kalos', firstSpeciesId: 650, lastSpeciesId: 721 }),
  alola: Object.freeze({ name: 'Alola', firstSpeciesId: 722, lastSpeciesId: 809 }),
  galar: Object.freeze({ name: 'Galar', firstSpeciesId: 810, lastSpeciesId: 898 }),
  hisui: Object.freeze({ name: 'Hisui', firstSpeciesId: 899, lastSpeciesId: 905 }),
  paldea: Object.freeze({ name: 'Paldea', firstSpeciesId: 906, lastSpeciesId: 1025 }),
});

const PALDEA_LEGENDARY_SPECIES = Object.freeze([
  'Wo Chien', 'Chien Pao', 'Ting Lu', 'Chi Yu', 'Koraidon', 'Miraidon', 'Walking Wake', 'Iron Leaves',
  'Okidogi', 'Munkidori', 'Fezandipiti', 'Ogerpon', 'Gouging Fire', 'Raging Bolt', 'Iron Boulder',
  'Iron Crown', 'Terapagos', 'Pecharunt',
]);
const paldeaLegendaryNames = new Set(PALDEA_LEGENDARY_SPECIES.map((name) =>
  name.toLowerCase().replace(/[^a-z0-9]/g, '')
));

function getPokedexRegion(name) {
  return typeof name === 'string'
    ? POKEDEX_REGIONS[name.trim().toLowerCase()] || null
    : null;
}

function isPokemonInPokedexRegion(speciesId, region) {
  return Number.isSafeInteger(speciesId)
    && Boolean(region)
    && speciesId >= region.firstSpeciesId
    && speciesId <= region.lastSpeciesId;
}

function isPaldeaEventOnlyEncounter(pokemon, isShiny = false) {
  const speciesId = pokemon.speciesId ?? pokemon.species_id;
  const slug = pokemon.slug || pokemon.form_slug || '';
  const isPaldea = isPokemonInPokedexRegion(speciesId, POKEDEX_REGIONS.paldea)
    || /(?:^|-)paldea(?:-|$)/i.test(slug);
  if (!isPaldea) return false;
  const speciesName = pokemon.speciesName || pokemon.species_name || pokemon.name || '';
  return isShiny || /^(legendary|super rare)$/i.test(pokemon.rarity || '')
    || paldeaLegendaryNames.has(speciesName.toLowerCase().replace(/[^a-z0-9]/g, ''))
    || Boolean(pokemon.isLegendary || pokemon.is_legendary || pokemon.isMythical || pokemon.is_mythical);
}

module.exports = { getPokedexRegion, isPokemonInPokedexRegion, isPaldeaEventOnlyEncounter, PALDEA_LEGENDARY_SPECIES };
