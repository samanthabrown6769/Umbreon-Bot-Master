function normalizeDexName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getDexReleaseAllowlist({
  forms,
  events = [],
  promos = [],
  pastPromos = [],
  factionTeams = [],
  distributedGoldenForms = [],
}) {
  const formsByName = new Map();
  for (const form of forms) {
    for (const name of [form.name, form.slug]) {
      formsByName.set(normalizeDexName(name), form);
    }
  }

  const formIds = new Set();
  const goldenFormIds = new Set();
  const goldenSpeciesIds = new Set();
  const addReleasedForm = (name, isGolden = false) => {
    const form = formsByName.get(normalizeDexName(name).replace(/^(golden|shiny)/, ''));
    if (!form) return;
    if (!form.is_default) formIds.add(form.id);
    if (isGolden) {
      goldenFormIds.add(form.id);
      if (form.is_default) goldenSpeciesIds.add(form.species_id);
    }
  };
  const addGoldenSpecies = (speciesId) => {
    if (Number.isSafeInteger(speciesId) && speciesId > 0) goldenSpeciesIds.add(speciesId);
  };

  for (const event of events) {
    if (event.startsAt && Date.parse(event.startsAt) > Date.now()) continue;
    for (const entry of event.pokemon || []) {
      for (const name of entry.matchNames || [entry.name]) {
        addReleasedForm(name, Boolean(entry.golden || entry.isGolden));
      }
    }
    for (const reward of Object.values(event.rewards || {})) {
      if (reward.pokemonSlug) addReleasedForm(reward.pokemonSlug, Boolean(reward.golden || reward.isGolden));
      if (reward.golden || reward.isGolden) {
        const form = formsByName.get(normalizeDexName(reward.pokemonSlug || reward.displayName));
        if (form?.is_default) addGoldenSpecies(form.species_id);
      }
    }
  }

  for (const promo of promos) {
    addGoldenSpecies(promo.speciesId);
    addReleasedForm(promo.name, true);
  }
  for (const promo of pastPromos) {
    addReleasedForm(promo.name, true);
    const form = formsByName.get(normalizeDexName(promo.name).replace(/^golden/, ''));
    if (form?.is_default) addGoldenSpecies(form.species_id);
  }
  for (const team of factionTeams) addReleasedForm(team.goldenPokemon, true);
  for (const form of distributedGoldenForms) {
    if (form.is_default) addGoldenSpecies(form.species_id);
    else formIds.add(form.id);
    goldenFormIds.add(form.id);
  }

  return { formIds, goldenFormIds, goldenSpeciesIds };
}

module.exports = { getDexReleaseAllowlist };
