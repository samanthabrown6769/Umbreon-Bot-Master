const { isGoldenFormSupported, isMega, isGmax } = require('./pokemon-dex-numbers');
const { getPokedexRegion, isPokemonInPokedexRegion, isPaldeaEventOnlyEncounter } = require('./pokemon-regions');

const paldeaEvolutionSpecies = new Set(require('./data/pokemon-catalog.json')
  .filter((form) => form.is_default && form.evolution_stage > 0
    && isPokemonInPokedexRegion(form.species_id, getPokedexRegion('paldea')))
  .map((form) => form.species_id));

function normalizeDexName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getAvailableMegaFormIds({ forms, events = [], chambers = [], ownedFormIds = [], now = Date.now() }) {
  const megaForms = forms.filter((form) => !form.is_default && isMega(form));
  const bySlug = new Map(megaForms.map((form) => [form.slug, form]));
  const nextStart = Math.min(...events
    .map((event) => Date.parse(event.startsAt))
    .filter((start) => Number.isFinite(start) && start > now));
  const available = new Set(ownedFormIds.filter((id) => megaForms.some((form) => form.id === id)));
  for (const chamber of chambers) {
    const event = chamber.eventId && events.find((entry) => entry.id === chamber.eventId);
    if (chamber.eventId && !event) throw new Error(`Unknown Mega Chamber event: ${chamber.eventId}`);
    if (event && Date.parse(event.startsAt) > nextStart) continue;
    const form = chamber.megaSlug
      ? bySlug.get(chamber.megaSlug)
      : megaForms.find((entry) => entry.species_id === chamber.pokemonId && /-mega$/i.test(entry.slug));
    if (form) available.add(form.id);
  }
  for (const event of events) {
    if (Date.parse(event.startsAt) > nextStart) continue;
    for (const entry of event.pokemon || []) {
      for (const name of entry.matchNames || [entry.name]) {
        const key = normalizeDexName(name).replace(/^(golden|shiny)/, '');
        const form = megaForms.find((candidate) =>
          [candidate.name, candidate.slug].some((value) => normalizeDexName(value) === key)
        );
        if (form) available.add(form.id);
      }
    }
    for (const reward of Object.values(event.rewards || {})) {
      const form = bySlug.get(reward.pokemonSlug);
      if (form) available.add(form.id);
    }
  }
  return available;
}

function getDexReleaseAllowlist({
  forms,
  events = [],
  chambers = [],
  ownedMegaFormIds = [],
  promos = [],
  pastPromos = [],
  factionTeams = [],
  distributedGoldenForms = [],
  lotteryGoldenSpeciesIds = [],
  exploreGoldenSpeciesIds = [],
  releasedGoldenNames = [],
  now = Date.now(),
}) {
  const formsByName = new Map();
  for (const form of forms) {
    for (const name of [form.name, form.slug]) {
      formsByName.set(normalizeDexName(name), form);
    }
  }

  const availableMegaFormIds = getAvailableMegaFormIds({ forms, events, chambers, ownedFormIds: ownedMegaFormIds, now });
  const formIds = new Set(availableMegaFormIds);
  const battleFormIds = new Set(availableMegaFormIds);
  const checklistFormIds = new Set();
  const normalEventFormIds = new Set();
  const shinyEventFormIds = new Set();
  const normalChecklistFormIds = new Set();
  const shinyChecklistFormIds = new Set();
  const nextEventStart = Math.min(...events
    .map((event) => Date.parse(event.startsAt))
    .filter((start) => Number.isFinite(start) && start > now));
  for (const form of forms) {
    if (!form.is_default && isGmax(form)) battleFormIds.add(form.id);
    if (!form.is_default && /^gem$/i.test(form.rarity || '')) formIds.add(form.id);
    if (battleFormIds.has(form.id)
        || (!form.is_default && /^(silver|shadow)$/i.test(form.rarity || ''))) formIds.add(form.id);
  }
  const goldenFormIds = new Set();
  const goldenSpeciesIds = new Set();
  const addReleasedForm = (name, isGolden = false, isChecklist = false) => {
    const form = formsByName.get(normalizeDexName(name).replace(/^(golden|shiny)/, ''));
    if (!form || (isMega(form) && !availableMegaFormIds.has(form.id))) return;
    if (!form.is_default) {
      formIds.add(form.id);
      if (isChecklist) checklistFormIds.add(form.id);
    }
    if (isGolden) {
      goldenFormIds.add(form.id);
      if (form.is_default) goldenSpeciesIds.add(form.species_id);
    }
  };
  const addGoldenSpecies = (speciesId) => {
    if (Number.isSafeInteger(speciesId) && speciesId > 0) goldenSpeciesIds.add(speciesId);
  };

  for (const event of events) {
    const startsAt = Date.parse(event.startsAt);
    const future = Number.isFinite(startsAt) && startsAt > now;
    const checklistEligible = !future || startsAt === nextEventStart;
    for (const entry of event.pokemon || []) {
      const golden = Boolean(entry.golden || entry.isGolden || /^golden\s/i.test(entry.name || ''));
      if (!golden) {
        const shiny = Boolean(entry.shiny || entry.isShiny || /^shiny\s/i.test(entry.name || ''));
        for (const name of entry.matchNames || [entry.name]) {
          const form = formsByName.get(normalizeDexName(name).replace(/^(golden|shiny)/, ''));
          if (form) {
            (shiny ? shinyChecklistFormIds : normalChecklistFormIds).add(form.id);
            if (!form.is_default) (shiny ? shinyEventFormIds : normalEventFormIds).add(form.id);
          }
        }
      }
      if (!checklistEligible && !golden) continue;
      for (const name of entry.matchNames || [entry.name]) {
        addReleasedForm(name, golden, checklistEligible);
      }
    }
    for (const reward of Object.values(event.rewards || {})) {
      const golden = Boolean(reward.golden || reward.isGolden || /^golden$/i.test(reward.rarity || ''));
      if (!golden && !/^(silver|shadow)$/i.test(reward.rarity || '')) {
        const form = formsByName.get(normalizeDexName(reward.pokemonSlug || reward.displayName).replace(/^shiny/, ''));
        const shiny = Boolean(reward.shiny || reward.isShiny || /^shiny\s/i.test(reward.displayName || ''));
        if (form && !form.is_default) (shiny ? shinyEventFormIds : normalEventFormIds).add(form.id);
      }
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
  for (const speciesId of exploreGoldenSpeciesIds) addGoldenSpecies(speciesId);
  for (const form of distributedGoldenForms) {
    if (isMega(form) && !availableMegaFormIds.has(form.id)) continue;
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

  return {
    formIds, battleFormIds, checklistFormIds, normalEventFormIds, shinyEventFormIds,
    normalChecklistFormIds, shinyChecklistFormIds, goldenFormIds, goldenSpeciesIds,
  };
}

function isPaldeaDexVariantReleased(form, shiny, releases) {
  if (!shiny && /^(silver|shadow|gem)$/i.test(form.rarity || '')) return true;
  if (!shiny && form.is_default !== 0 && form.is_default !== false && paldeaEvolutionSpecies.has(form.species_id)) return true;
  return !isPaldeaEventOnlyEncounter(form, shiny)
    || (shiny ? releases.shinyChecklistFormIds : releases.normalChecklistFormIds).has(form.id);
}

module.exports = { getDexReleaseAllowlist, getAvailableMegaFormIds, isPaldeaDexVariantReleased };
