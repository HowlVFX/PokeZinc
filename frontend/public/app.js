'use strict';
// Pokedex frontend. Plain JavaScript, no build step: nothing to update or break later.
// Data comes from our own API (/api/*, proxied by nginx to the backend VM).
// Sprite images load straight from the PokeAPI/sprites repository on GitHub.

const SPRITES = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';
const ANIMATED_MAX = 649; // animated Black/White sprites exist for #1 to #649
const TYPES = ['normal', 'fire', 'water', 'electric', 'grass', 'ice', 'fighting', 'poison', 'ground',
  'flying', 'psychic', 'bug', 'rock', 'ghost', 'dragon', 'dark', 'steel', 'fairy'];
const STAT_LABEL = { hp: 'HP', attack: 'ATK', defense: 'DEF', 'special-attack': 'SP.ATK', 'special-defense': 'SP.DEF', speed: 'SPD' };
const SPECIAL_NAMES = {
  'nidoran-f': 'Nidoran♀', 'nidoran-m': 'Nidoran♂', 'mr-mime': 'Mr. Mime', 'mime-jr': 'Mime Jr.',
  'mr-rime': 'Mr. Rime', 'ho-oh': 'Ho-Oh', 'porygon-z': 'Porygon-Z', farfetchd: "Farfetch'd",
  sirfetchd: "Sirfetch'd", 'type-null': 'Type: Null', 'jangmo-o': 'Jangmo-o', 'hakamo-o': 'Hakamo-o',
  'kommo-o': 'Kommo-o', flabebe: 'Flabébé',
};

const state = {
  gens: [],
  gen: 1,           // 1..9, or 0 for "all"
  list: [],
  query: '',
  type: '',
  shiny: false,
  animate: false,
  openId: null,
  featured: null,   // today's pick, chosen by the backend
};

const $ = (id) => document.getElementById(id);

// Small DOM builder; text always goes in as textContent, never as HTML.
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : String(c));
  return el;
}

const pretty = (slug) => SPECIAL_NAMES[slug] || slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const num = (id) => '#' + String(id).padStart(4, '0');
const roman = (n) => ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][n] || String(n);

function remember(key, value) {
  try { localStorage.setItem('pokedex:' + key, JSON.stringify(value)); } catch { /* private mode */ }
}
function recall(key, fallback) {
  try { const v = localStorage.getItem('pokedex:' + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}

async function api(path) {
  const res = await fetch('/api' + path, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    const err = new Error(res.status === 429 ? 'Slow down a little, too many requests' : `API answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// ---------- sprites ----------
// Ordered list of URLs to try; the <img> moves to the next one if a file is missing.
function spriteUrls(id, { big = false } = {}) {
  const shiny = state.shiny ? 'shiny/' : '';
  const urls = [];
  if ((state.animate || big) && id <= ANIMATED_MAX) urls.push(`${SPRITES}/versions/generation-v/black-white/animated/${shiny}${id}.gif`);
  urls.push(`${SPRITES}/${shiny}${id}.png`);
  if (shiny) urls.push(`${SPRITES}/${id}.png`);
  return urls;
}

function sprite(id, name, opts = {}) {
  const urls = spriteUrls(id, opts);
  const img = h('img', { class: 'sprite', alt: name, loading: opts.eager ? 'eager' : 'lazy', decoding: 'async', src: urls[0] });
  let i = 0;
  img.addEventListener('error', () => {
    i += 1;
    if (i < urls.length) img.src = urls[i];
    else { img.classList.add('missing'); img.removeAttribute('src'); }
  });
  return img;
}

const typeChip = (t) => h('span', { class: `type t-${t}` }, t);

// ---------- API status pill ----------
async function checkStatus() {
  const pill = $('status');
  const label = pill.querySelector('.label');
  try {
    const s = await api('/health');
    pill.className = 'status is-up';
    label.textContent = `API · ${s.server}${s.platform ? ' · ' + s.platform : ''}`;
    pill.title = `Backend has been up ${Math.round(s.uptimeSeconds / 60)} min`;
  } catch {
    pill.className = 'status is-down';
    label.textContent = 'API asleep';
  }
}

// ---------- generations ----------
function renderGens() {
  const nav = $('gens');
  nav.replaceChildren(
    ...state.gens.map((g) => h('button', {
      class: 'gen', type: 'button', 'aria-current': String(g.id === state.gen), onclick: () => selectGen(g.id),
    }, `Gen ${roman(g.id)}`, h('small', {}, g.region))),
    h('button', { class: 'gen', type: 'button', 'aria-current': String(state.gen === 0), onclick: () => selectGen(0) },
      'All', h('small', {}, '1025')),
  );
}

async function selectGen(n) {
  state.gen = n;
  remember('gen', n);
  renderGens();
  await loadList();
}

async function loadList() {
  showSkeleton();
  try {
    const ids = state.gen === 0 ? state.gens.map((g) => g.id) : [state.gen];
    const lists = await Promise.all(ids.map((id) => api(`/generations/${id}`)));
    state.list = lists.flat();
    renderGrid();
  } catch (err) {
    showMessage(`The API on the backend VM isn't answering.\n(${err.message})`, loadList);
    checkStatus();
  }
}

// ---------- grid ----------
function filtered() {
  const q = state.query.trim().toLowerCase().replace(/^#/, '');
  return state.list.filter((p) => {
    if (state.type && !p.types.includes(state.type)) return false;
    if (!q) return true;
    if (/^\d+$/.test(q)) return String(p.id).startsWith(String(Number(q)));
    return p.name.includes(q.replace(/\s+/g, '-')) || pretty(p.name).toLowerCase().includes(q);
  });
}

function card(p) {
  return h('button', {
    class: `card t-${p.types[0] || 'normal'}`, type: 'button', 'data-id': p.id,
    'aria-label': `${pretty(p.name)}, ${num(p.id)}`,
  },
  h('span', { class: 'num' }, num(p.id)),
  h('span', { class: 'sprite-box' }, sprite(p.id, pretty(p.name))),
  h('span', { class: 'name' }, pretty(p.name)),
  h('span', { class: 'types' }, p.types.map(typeChip)));
}

function renderGrid() {
  $('message').hidden = true;
  const list = filtered();
  $('count').textContent = `${list.length} pokémon` + (state.query || state.type ? ` (of ${state.list.length})` : '');
  $('grid').replaceChildren(...list.map(card));
  if (!list.length) showMessage('No matches. Try another name, number or type.');
}

function showSkeleton() {
  $('message').hidden = true;
  $('count').textContent = 'loading…';
  $('grid').replaceChildren(...Array.from({ length: 12 }, () => h('div', { class: 'card skeleton', 'aria-hidden': 'true' },
    h('span', { class: 'num' }, '#····'), h('span', { class: 'sprite-box' }), h('span', { class: 'name' }))));
}

function showMessage(text, retry) {
  if (retry) { $('grid').replaceChildren(); $('count').textContent = ''; }
  const box = $('message');
  box.replaceChildren(...text.split('\n').flatMap((line, i) => (i ? [h('br'), line] : [line])),
    retry ? h('div', {}, h('button', { class: 'btn', type: 'button', onclick: retry }, '↻ try again')) : null);
  box.hidden = false;
}

// ---------- today's pick (chosen by the backend) ----------
async function loadFeatured() {
  try {
    state.featured = await api('/featured');
    renderFeatured();
  } catch {
    $('featured').hidden = true; // optional extra: the page works without it
  }
}

function renderFeatured() {
  const f = state.featured;
  if (!f) return;
  const flavor = f.flavor && f.flavor.length > 150 ? f.flavor.slice(0, 147).trimEnd() + '…' : f.flavor;
  const box = $('featured');
  box.className = `featured t-${f.types[0] || 'normal'}`;
  box.replaceChildren(
    h('span', { class: 'sprite-box' }, sprite(f.id, f.displayName, { big: true, eager: true })),
    h('div', { class: 'featured-text' },
      h('p', { class: 'featured-label' }, h('span', { class: 'icon', 'aria-hidden': 'true' }, '★'), `today's pick · ${f.date}`),
      h('h2', { class: 'featured-name' }, f.displayName, ' ', h('span', { class: 'featured-num' }, num(f.id))),
      f.genus ? h('p', { class: 'featured-genus' }, f.genus) : null,
      h('div', { class: 'types' }, f.types.map(typeChip)),
      flavor ? h('p', { class: 'featured-flavor' }, flavor) : null,
      h('p', { class: 'featured-by' }, `picked by the API on ${f.pickedBy}`)),
    h('button', { class: 'btn featured-open', type: 'button', onclick: () => openDetail(f.id) }, 'open', h('span', { class: 'icon icon-after', 'aria-hidden': 'true' }, '▸')),
  );
  box.hidden = false;
}

// ---------- detail ----------
async function openDetail(id) {
  id = Number(id);
  if (!id) return;
  state.openId = id;
  if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  const dlg = $('detail');
  const body = $('detail-body');
  body.replaceChildren(h('p', { class: 'd-num' }, `${num(id)} · loading…`));
  if (!dlg.open) dlg.showModal();
  try {
    const p = await api(`/pokemon/${id}`);
    if (state.openId === id) body.replaceChildren(...detailView(p));
  } catch (err) {
    if (state.openId === id) {
      body.replaceChildren(topBar(id), h('p', { class: 'message' }, `Couldn't load this one. (${err.message})`),
        h('button', { class: 'btn', type: 'button', onclick: () => openDetail(id) }, '↻ try again'));
    }
  }
}

function topBar(id) {
  return h('div', { class: 'd-top' },
    h('span', { class: 'd-num' }, num(id)),
    h('div', { class: 'd-nav' },
      h('button', { class: 'btn', type: 'button', disabled: id <= 1, onclick: () => openDetail(id - 1), 'aria-label': 'Previous' }, '◀'),
      h('button', { class: 'btn', type: 'button', disabled: id >= 1025, onclick: () => openDetail(id + 1), 'aria-label': 'Next' }, '▶'),
      h('button', { class: 'btn', type: 'button', onclick: closeDetail, 'aria-label': 'Close' }, '✕')));
}

function detailView(p) {
  const stats = p.stats.map((s) => {
    const fill = h('i');
    fill.style.setProperty('--w', `${Math.min(100, (s.value / 200) * 100)}%`);
    fill.style.setProperty('--bar', s.value >= 100 ? 'var(--mint)' : s.value >= 60 ? 'var(--sun)' : 'var(--pink)');
    return h('div', { class: 'stat' },
      h('span', {}, STAT_LABEL[s.name] || s.name), h('span', {}, s.value), h('div', { class: 'bar' }, fill));
  });
  const total = p.stats.reduce((sum, s) => sum + s.value, 0);

  const evo = p.evolution.length > 1 ? [
    h('h3', {}, 'Evolution'),
    h('div', { class: 'evo' }, p.evolution.flatMap((stage, i) => [
      i ? h('span', { class: 'evo-arrow', 'aria-hidden': 'true' }, '▸') : null,
      h('div', { class: 'evo-stage' }, stage.map((m) => h('button', {
        class: 'evo-mon', type: 'button', 'aria-current': String(m.id === p.id), onclick: () => openDetail(m.id),
      }, sprite(m.id, pretty(m.name), { eager: true }), h('span', {}, pretty(m.name))))),
    ])),
  ] : [];

  return [
    topBar(p.id),
    h('div', { class: 'd-hero' },
      h('div', { class: `sprite-box t-${p.types[0]}` }, sprite(p.id, p.displayName, { big: true, eager: true })),
      h('div', {},
        h('h2', { class: 'd-name', id: 'd-name' }, p.displayName,
          p.legendary ? h('span', { class: 'badge' }, 'legendary') : null,
          p.mythical ? h('span', { class: 'badge' }, 'mythical') : null),
        p.genus ? h('p', { class: 'd-genus' }, p.genus) : null,
        h('div', { class: 'types' }, p.types.map(typeChip)),
        h('div', { class: 'd-facts' },
          h('div', { class: 'fact' }, h('b', {}, 'HEIGHT'), `${p.heightM} m`),
          h('div', { class: 'fact' }, h('b', {}, 'WEIGHT'), `${p.weightKg} kg`),
          h('div', { class: 'fact' }, h('b', {}, 'GEN'), roman(p.generation))))),
    p.flavor ? h('p', { class: 'd-flavor' }, p.flavor) : null,
    h('h3', {}, `Base stats · ${total}`),
    ...stats,
    h('h3', {}, 'Abilities'),
    h('div', { class: 'abilities' }, p.abilities.map((a) => h('span', {
      class: 'ability' + (a.hidden ? ' hidden' : ''), title: a.hidden ? 'hidden ability' : null,
    }, pretty(a.name) + (a.hidden ? ' (hidden)' : '')))),
    ...evo,
  ];
}

function closeDetail() {
  $('detail').close();
}

// ---------- wiring ----------
function setToggle(btn, key) {
  btn.setAttribute('aria-pressed', String(state[key]));
  btn.addEventListener('click', () => {
    state[key] = !state[key];
    remember(key, state[key]);
    btn.setAttribute('aria-pressed', String(state[key]));
    renderGrid();
    renderFeatured();
    if ($('detail').open && state.openId) openDetail(state.openId);
  });
}

async function start() {
  state.shiny = recall('shiny', false);
  state.animate = recall('animate', false);
  setToggle($('shiny'), 'shiny');
  setToggle($('animate'), 'animate');

  $('type').append(...TYPES.map((t) => h('option', { value: t }, t)));
  $('type').addEventListener('change', (e) => { state.type = e.target.value; renderGrid(); });
  let timer;
  $('search').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.query = e.target.value; renderGrid(); }, 120);
  });
  $('grid').addEventListener('click', (e) => {
    const c = e.target.closest('.card[data-id]');
    if (c) openDetail(c.dataset.id);
  });

  const dlg = $('detail');
  dlg.addEventListener('close', () => {
    state.openId = null;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDetail(); }); // click outside the box
  document.addEventListener('keydown', (e) => {
    if (!dlg.open || !state.openId || e.target.closest('input, select')) return;
    if (e.key === 'ArrowRight' && state.openId < 1025) openDetail(state.openId + 1);
    if (e.key === 'ArrowLeft' && state.openId > 1) openDetail(state.openId - 1);
  });
  window.addEventListener('hashchange', () => { const id = Number(location.hash.slice(1)); if (id) openDetail(id); });

  checkStatus();
  setInterval(checkStatus, 60000);
  loadFeatured();

  try {
    state.gens = await api('/generations');
  } catch {
    // Backend down: still draw the tabs so the page looks right, loadList shows the retry box.
    state.gens = ['Kanto', 'Johto', 'Hoenn', 'Sinnoh', 'Unova', 'Kalos', 'Alola', 'Galar', 'Paldea'].map((region, i) => ({ id: i + 1, region }));
  }
  const saved = recall('gen', 1);
  state.gen = saved === 0 || state.gens.some((g) => g.id === saved) ? saved : 1;
  renderGens();
  await loadList();

  const deepLink = Number(location.hash.slice(1));
  if (deepLink >= 1 && deepLink <= 1025) openDetail(deepLink);
}

start();
