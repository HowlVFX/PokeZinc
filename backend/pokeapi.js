'use strict';
// Talks to PokeAPI and turns its large responses into the small shapes the frontend needs.
// Only those small results are cached (a raw /pokemon response is ~300 KB, mostly move lists),
// so the cache stays a few MB even with every Pokemon loaded. Pokemon data almost never
// changes, so cached results never expire; restarting the container clears them.

const DEFAULT_BASE = 'https://pokeapi.co/api/v2';

const TYPES = [
  'normal', 'fighting', 'flying', 'poison', 'ground', 'rock', 'bug', 'ghost', 'steel',
  'fire', 'water', 'grass', 'electric', 'psychic', 'ice', 'dragon', 'dark', 'fairy',
];

// Hard-coded so the frontend can draw the tabs without waiting on PokeAPI.
const GENERATIONS = [
  { id: 1, region: 'Kanto', from: 1, to: 151 },
  { id: 2, region: 'Johto', from: 152, to: 251 },
  { id: 3, region: 'Hoenn', from: 252, to: 386 },
  { id: 4, region: 'Sinnoh', from: 387, to: 493 },
  { id: 5, region: 'Unova', from: 494, to: 649 },
  { id: 6, region: 'Kalos', from: 650, to: 721 },
  { id: 7, region: 'Alola', from: 722, to: 809 },
  { id: 8, region: 'Galar', from: 810, to: 905 },
  { id: 9, region: 'Paldea', from: 906, to: 1025 },
];
const MAX_ID = GENERATIONS[GENERATIONS.length - 1].to;

class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function idFromUrl(url) {
  const m = /\/(\d+)\/?$/.exec(url || '');
  return m ? Number(m[1]) : null;
}

function english(list, field) {
  const hit = (list || []).filter((x) => x.language && x.language.name === 'en');
  return hit.length ? hit[hit.length - 1][field] : null;
}

function cleanText(s) {
  return s ? s.replace(/[\f\n\r\u00ad]+/g, ' ').replace(/\s+/g, ' ').trim() : null;
}

// The evolution chain is a tree; flatten it into stages: [[base], [stage 1...], [stage 2...]].
function evolutionStages(chain) {
  const stages = [];
  let level = chain ? [chain] : [];
  while (level.length) {
    stages.push(level.map((n) => ({ id: idFromUrl(n.species.url), name: n.species.name }))
      .filter((n) => n.id && n.id <= MAX_ID));
    level = level.flatMap((n) => n.evolves_to || []);
  }
  return stages.filter((s) => s.length);
}

function createClient({ base = process.env.POKEAPI_BASE || DEFAULT_BASE, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const results = new Map(); // key -> Promise of a small, processed result
  const basePath = new URL(base).pathname.replace(/\/$/, '');

  async function getJson(path) {
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetchImpl(base + path, {
          headers: { accept: 'application/json', 'user-agent': 'pixeldex/1.0' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 404) throw new UpstreamError('Not found', 404);
        if (!res.ok) throw new UpstreamError(`PokeAPI answered ${res.status}`, 502);
        return await res.json();
      } catch (err) {
        lastError = err;
        if (err.status === 404) break; // no point retrying a missing page
      }
    }
    if (lastError instanceof UpstreamError) throw lastError;
    throw new UpstreamError(`PokeAPI unreachable: ${lastError && lastError.message}`, 502);
  }

  // Runs fn once per key; callers arriving while it runs share the same promise.
  // Failures are not cached, so the next request tries again.
  function remember(key, fn) {
    if (!results.has(key)) {
      const p = fn();
      results.set(key, p);
      p.catch(() => results.delete(key));
    }
    return results.get(key);
  }

  // id -> ['grass', 'poison'] for every Pokemon, from 18 /type calls.
  function typeMap() {
    return remember('types', async () => {
      const map = new Map();
      const lists = await Promise.all(TYPES.map((t) => getJson(`/type/${t}`)));
      lists.forEach((data, i) => {
        for (const entry of data.pokemon || []) {
          const id = idFromUrl(entry.pokemon.url);
          if (!id || id > MAX_ID) continue; // skip alternate forms (ids 10001+)
          if (!map.has(id)) map.set(id, []);
          map.get(id).push({ slot: entry.slot, name: TYPES[i] });
        }
      });
      for (const [id, list] of map) map.set(id, list.sort((a, b) => a.slot - b.slot).map((t) => t.name));
      return map;
    });
  }

  function generation(n) {
    return remember(`gen:${n}`, async () => {
      const [data, types] = await Promise.all([getJson(`/generation/${n}`), typeMap()]);
      return (data.pokemon_species || [])
        .map((s) => ({ id: idFromUrl(s.url), name: s.name }))
        .filter((s) => s.id && s.id <= MAX_ID)
        .sort((a, b) => a.id - b.id)
        .map((s) => ({ ...s, types: types.get(s.id) || [] }));
    });
  }

  function pokemon(id) {
    return remember(`mon:${id}`, async () => {
      const [mon, species] = await Promise.all([getJson(`/pokemon/${id}`), getJson(`/pokemon-species/${id}`)]);
      let evolution = [];
      const chainUrl = species.evolution_chain && species.evolution_chain.url;
      if (chainUrl) {
        const chainPath = new URL(chainUrl).pathname.replace(/^\/api\/v2/, '').replace(basePath, '');
        try {
          evolution = evolutionStages((await getJson(chainPath)).chain);
        } catch {
          evolution = []; // the card still works without it
        }
      }
      return {
        id,
        name: mon.name,
        displayName: english(species.names, 'name') || mon.name,
        genus: english(species.genera, 'genus'),
        flavor: cleanText(english(species.flavor_text_entries, 'flavor_text')),
        heightM: mon.height / 10,
        weightKg: mon.weight / 10,
        types: (mon.types || []).sort((a, b) => a.slot - b.slot).map((t) => t.type.name),
        stats: (mon.stats || []).map((s) => ({ name: s.stat.name, value: s.base_stat })),
        abilities: (mon.abilities || []).map((a) => ({ name: a.ability.name, hidden: a.is_hidden })),
        generation: idFromUrl(species.generation && species.generation.url),
        legendary: Boolean(species.is_legendary),
        mythical: Boolean(species.is_mythical),
        evolution,
      };
    });
  }

  return { generation, pokemon, typeMap, cachedCount: () => results.size };
}

module.exports = { createClient, GENERATIONS, MAX_ID, TYPES, evolutionStages, idFromUrl };
