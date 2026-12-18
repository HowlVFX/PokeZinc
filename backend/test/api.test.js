'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createClient, evolutionStages } = require('../pokeapi');
const { createServer, dailyId } = require('../server');

// A tiny fake PokeAPI that counts how often each path is requested.
function fakePokeApi() {
  const hits = {};
  const pages = {
    '/api/v2/generation/1/': { pokemon_species: [
      { name: 'ivysaur', url: 'https://pokeapi.co/api/v2/pokemon-species/2/' },
      { name: 'bulbasaur', url: 'https://pokeapi.co/api/v2/pokemon-species/1/' },
    ] },
    '/api/v2/pokemon/1/': {
      name: 'bulbasaur', height: 7, weight: 69,
      types: [{ slot: 2, type: { name: 'poison' } }, { slot: 1, type: { name: 'grass' } }],
      stats: [{ stat: { name: 'hp' }, base_stat: 45 }],
      abilities: [{ ability: { name: 'overgrow' }, is_hidden: false }, { ability: { name: 'chlorophyll' }, is_hidden: true }],
      moves: new Array(100).fill({ move: { name: 'tackle' } }),
    },
    '/api/v2/pokemon-species/1/': {
      names: [{ language: { name: 'ja' }, name: 'X' }, { language: { name: 'en' }, name: 'Bulbasaur' }],
      genera: [{ language: { name: 'en' }, genus: 'Seed Pokémon' }],
      flavor_text_entries: [{ language: { name: 'en' }, flavor_text: 'A strange seed\fwas planted\non its back.' }],
      generation: { url: 'https://pokeapi.co/api/v2/generation/1/' },
      evolution_chain: { url: 'https://pokeapi.co/api/v2/evolution-chain/1/' },
      is_legendary: false, is_mythical: false,
    },
    '/api/v2/evolution-chain/1/': { chain: {
      species: { name: 'bulbasaur', url: 'https://pokeapi.co/api/v2/pokemon-species/1/' },
      evolves_to: [{ species: { name: 'ivysaur', url: 'https://pokeapi.co/api/v2/pokemon-species/2/' }, evolves_to: [] }],
    } },
  };
  const server = http.createServer((req, res) => {
    const path = req.url.endsWith('/') ? req.url : req.url + '/';
    hits[path] = (hits[path] || 0) + 1;
    let body = pages[path];
    const t = /^\/api\/v2\/type\/([a-z]+)\/$/.exec(path);
    if (t) {
      body = { pokemon: [] };
      if (t[1] === 'grass') body.pokemon.push({ slot: 1, pokemon: { url: 'https://pokeapi.co/api/v2/pokemon/1/' } }, { slot: 1, pokemon: { url: 'https://pokeapi.co/api/v2/pokemon/2/' } });
      if (t[1] === 'poison') body.pokemon.push({ slot: 2, pokemon: { url: 'https://pokeapi.co/api/v2/pokemon/1/' } }, { slot: 2, pokemon: { url: 'https://pokeapi.co/api/v2/pokemon/10033/' } });
    }
    if (!body) { res.writeHead(404); return res.end('Not Found'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, hits, base: `http://127.0.0.1:${server.address().port}/api/v2` })));
}

async function withApp(fn, options) {
  const fake = await fakePokeApi();
  const app = createServer(createClient({ base: fake.base, timeoutMs: 2000 }), options);
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.address().port}`;
  try {
    await fn(url, fake);
  } finally {
    app.close();
    fake.server.close();
  }
}

test('generation list is sorted and carries types in slot order', () => withApp(async (url) => {
  const res = await fetch(`${url}/api/generations/1`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), [
    { id: 1, name: 'bulbasaur', types: ['grass', 'poison'] },
    { id: 2, name: 'ivysaur', types: ['grass'] },
  ]);
}));

test('pokemon detail is trimmed to what the UI needs and cached', () => withApp(async (url, fake) => {
  const first = await (await fetch(`${url}/api/pokemon/1`)).json();
  assert.equal(first.displayName, 'Bulbasaur');
  assert.equal(first.genus, 'Seed Pokémon');
  assert.equal(first.flavor, 'A strange seed was planted on its back.');
  assert.deepEqual(first.types, ['grass', 'poison']);
  assert.equal(first.heightM, 0.7);
  assert.equal(first.weightKg, 6.9);
  assert.deepEqual(first.evolution, [[{ id: 1, name: 'bulbasaur' }], [{ id: 2, name: 'ivysaur' }]]);
  assert.equal(first.moves, undefined);
  await fetch(`${url}/api/pokemon/1`);
  assert.equal(fake.hits['/api/v2/pokemon/1/'], 1, 'second request is served from cache');
}));

test('bad input is rejected before reaching PokeAPI', () => withApp(async (url, fake) => {
  for (const p of ['/api/pokemon/0', '/api/pokemon/1026', '/api/pokemon/abc', '/api/generations/10', '/api/nope']) {
    assert.equal((await fetch(url + p)).status, 404, p);
  }
  assert.equal((await fetch(`${url}/api/pokemon/1`, { method: 'POST' })).status, 405);
  assert.equal(Object.keys(fake.hits).length, 0);
}));

test('missing upstream page is a 404, and failures are not cached', () => withApp(async (url, fake) => {
  assert.equal((await fetch(`${url}/api/pokemon/5`)).status, 404);
  assert.equal((await fetch(`${url}/api/pokemon/5`)).status, 404);
  assert.equal(fake.hits['/api/v2/pokemon/5/'], 2);
}));

test('unreachable PokeAPI gives a friendly 502, health still answers', async () => {
  const app = createServer(createClient({ base: 'http://127.0.0.1:9/api/v2', timeoutMs: 500 }));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.address().port}`;
  try {
    const res = await fetch(`${url}/api/generations/1`);
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /not answering/);
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal((await fetch(`${url}/`)).status, 200);
  } finally {
    app.close();
  }
});

test('branching evolutions become one stage with several members', () => {
  const chain = { species: { name: 'eevee', url: '/pokemon-species/133/' }, evolves_to: [
    { species: { name: 'vaporeon', url: '/pokemon-species/134/' }, evolves_to: [] },
    { species: { name: 'jolteon', url: '/pokemon-species/135/' }, evolves_to: [] },
  ] };
  assert.deepEqual(evolutionStages(chain).map((s) => s.map((p) => p.id)), [[133], [134, 135]]);
});

test("today's pick: the backend picks one Pokemon per day and says which server picked it", () => withApp(async (url) => {
  const res = await fetch(`${url}/api/featured`);
  assert.equal(res.status, 200);
  const f = await res.json();
  assert.equal(f.date, '2026-12-18');
  assert.equal(f.id, 1);
  assert.equal(f.displayName, 'Bulbasaur');
  assert.deepEqual(f.types, ['grass', 'poison']);
  assert.ok(f.pickedBy, 'names the server');
  // cached until midnight UTC (18:00 -> 6 hours left)
  assert.equal(res.headers.get('cache-control'), 'public, max-age=21600');
}, { featuredId: () => 1, now: () => new Date('2026-12-18T18:00:00Z') }));

test("today's pick: same date gives the same Pokemon, and the pick varies from day to day", () => {
  assert.equal(dailyId('2026-12-18'), dailyId('2026-12-18'));
  const picks = new Set();
  for (let d = 1; d <= 31; d++) {
    const id = dailyId(`2026-12-${String(d).padStart(2, '0')}`);
    assert.ok(id >= 1 && id <= 1025, `in range: ${id}`);
    picks.add(id);
  }
  assert.ok(picks.size >= 25, `varied enough: ${picks.size} different in a month`);
});
