const { isGoldenFormSupported, isMega, isGmax } = require('./pokemon-dex-numbers');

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
  lotteryGoldenSpeciesIds = [],
  releasedGoldenNames = [],
}) {
  const formsByName = new Map();
  for (const form of forms) {
    for (const name of [form.name, form.slug]) {
      formsByName.set(normalizeDexName(name), form);
    }
  }

  const formIds = new Set();
  for (const form of forms) {
    if (!form.is_default && (isMega(form) || isGmax(form)
        || /^(silver|shadow)$/i.test(form.rarity || ''))) formIds.add(form.id);
  }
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
    const future = event.startsAt && Date.parse(event.startsAt) > Date.now();
    for (const entry of event.pokemon || []) {
      const golden = Boolean(entry.golden || entry.isGolden || /^golden\s/i.test(entry.name || ''));
      if (future && !golden) continue;
      for (const name of entry.matchNames || [entry.name]) {
        addReleasedForm(name, golden);
      }
    }
    for (const reward of Object.values(event.rewards || {})) {
      const golden = Boolean(reward.golden || reward.isGolden || /^golden$/i.test(reward.rarity || ''));
      if (future && !golden && !/^(silver|shadow)$/i.test(reward.rarity || '')) continue;
      if (reward.pokemonSlug) addReleasedForm(reward.pokemonSlug, golden);
      if (golden) {
        const form = formsByName.get(normalizeDexName(reward.pokemonSlug || reward.displayName));
        if (form?.is_default) addGoldenSpecies(form.species_id);
      }
    }
  }

  for (const promo of promos) {
    const form = formsByName.get(normalizeDexName(promo.name).replace(/^golden/, ''));
    if (!form || form.is_default) addGoldenSpecies(promo.speciesId);
    addReleasedForm(promo.name, true);
  }
  for (const promo of pastPromos) {
    addReleasedForm(promo.name, true);
    const form = formsByName.get(normalizeDexName(promo.name).replace(/^golden/, ''));
    if (form?.is_default) addGoldenSpecies(form.species_id);
  }
  for (const team of factionTeams) addReleasedForm(team.goldenPokemon, true);
  for (const name of releasedGoldenNames) addReleasedForm(name, true);
  for (const speciesId of lotteryGoldenSpeciesIds) addGoldenSpecies(speciesId);
  for (const form of distributedGoldenForms) {
    if (form.is_default) addGoldenSpecies(form.species_id);
    else formIds.add(form.id);
    goldenFormIds.add(form.id);
  }

  const releasedChains = new Set(forms
    .filter((form) => form.is_default && goldenSpeciesIds.has(form.species_id))
    .map((form) => form.evolution_chain_id)
    .filter((chainId) => Number.isSafeInteger(chainId)));
  const releasedRegionalChains = new Set(forms
    .filter((form) => !form.is_default && goldenFormIds.has(form.id))
    .map((form) => {
      const region = form.slug.match(/-(alola|galar|hisui|paldea)$/)?.[1];
      return region && Number.isSafeInteger(form.evolution_chain_id)
        ? `${form.evolution_chain_id}:${region}` : null;
    })
    .filter(Boolean));
  for (const form of forms) {
    if (form.is_default && releasedChains.has(form.evolution_chain_id)) {
      goldenSpeciesIds.add(form.species_id);
    } else if (!form.is_default) {
      const region = form.slug.match(/-(alola|galar|hisui|paldea)$/)?.[1];
      if (region && releasedRegionalChains.has(`${form.evolution_chain_id}:${region}`)
          && isGoldenFormSupported(form.species_id, form.slug, false)) {
        goldenFormIds.add(form.id);
      }
    }
  }

  return { formIds, goldenFormIds, goldenSpeciesIds };
}

module.exports = { getDexReleaseAllowlist };
