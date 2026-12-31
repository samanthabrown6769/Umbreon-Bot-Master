const catalog = require('./data/pokemon-catalog.json');
const customForms = require('./data/custom-pokemon-forms.json');

const formIdsBySlug = new Map(catalog.map((form) => [form.slug, form.id]));
const baseSlugsByFormId = new Map(customForms.map((form) => [form.id, form.species_slug]));

function getPokemonAbilityFormId(formId) {
  if (!Number.isSafeInteger(formId) || formId <= 0) return formId;
  const seen = new Set();
  let currentId = formId;
  while (baseSlugsByFormId.has(currentId)) {
    if (seen.has(currentId)) throw new Error(`Circular Pokémon ability form mapping for ${formId}.`);
    seen.add(currentId);
    const baseSlug = baseSlugsByFormId.get(currentId);
    const baseId = formIdsBySlug.get(baseSlug);
    if (!Number.isSafeInteger(baseId) || baseId <= 0) {
      throw new Error(`Missing base Pokémon "${baseSlug}" for ability form ${currentId}.`);
    }
    currentId = baseId;
  }
  return currentId;
}

module.exports = { getPokemonAbilityFormId };
