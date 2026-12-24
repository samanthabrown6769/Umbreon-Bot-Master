const catalog = require('./data/pokemon-catalog.json');
const chains = require('./data/pokemon-evolution-chains.json');

const defaultForms = catalog.filter((form) => form.is_default);
const defaultById = new Map(defaultForms.map((form) => [form.species_id, form]));
const defaultByName = new Map(defaultForms.flatMap((form) =>
  [form.name, form.species_name].filter(Boolean).map((name) => [name.toLowerCase(), form])
));

function getExclusiveEvolutionSpecies({ regularNames = [], shinyNames = [], shinyIds = [] } = {}) {
  const roots = (names, ids) => new Set([
    ...names.map((name) => defaultByName.get(String(name).toLowerCase())?.species_id),
    ...ids,
  ].filter((id) => defaultById.has(id)));
  const descendants = (rootIds) => {
    const result = new Set();
    for (const rootId of rootIds) {
      const root = defaultById.get(rootId);
      const chain = chains[rootId];
      if (!Number.isSafeInteger(chain) || !Number.isInteger(root.evolution_stage)) continue;
      for (const form of defaultForms) {
        if (form.species_id !== rootId && chains[form.species_id] === chain
            && form.evolution_stage > root.evolution_stage) result.add(form.species_id);
      }
    }
    return result;
  };
  const names = (ids) => [...ids].sort((left, right) => left - right).map((id) => defaultById.get(id).species_name);
  return {
    regular: names(descendants(roots(regularNames, []))),
    shiny: names(descendants(roots(shinyNames, shinyIds))),
  };
}

module.exports = { getExclusiveEvolutionSpecies };
