import { searchMaps, searchBrawlers, initials } from './search.js';
import { API_BASE } from './config.js';
import { modeName, modeColor, isSoloMode } from './modes.js';
import { curate, costsFrom, normalizeTag, readiness, withRealBuffies, tierOf } from './curate.js';
import { upgradeChains, makePlan, saveUpFor } from './advisor.js';

const $ = (s) => document.querySelector(s);
const q = $('#q');
const results = $('#results');
const hint = $('#hint');
const mapView = $('#mapView');
const searchView = $('#searchView');

let DATA = { brawlers: {}, maps: [] };
let ROT = { events: [] };
let MAPS = []; // stats maps + live maps without stats yet
let mapsById = new Map();
let sel = 0;
let shown = [];
let modeFilter = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
let rankedOnly = store.get('rankedOnly') === '1';
// Order on map pages. Rows: [brawlerId, score %, win %, pick %, games, ban %].
const ORDERS = {
  curated: { label: 'Curated pick', col: 1, head: 'Also good for you', big: 'score' },
  score: { label: 'Score', col: 1, head: 'Also strong', big: 'score' },
  banned: { label: 'Most banned', col: 5, head: 'Also banned a lot', big: 'banned' },
  win: { label: 'Win rate', col: 2, head: 'Also strong', big: 'win', more: true },
  picked: { label: 'Most picked', col: 3, head: 'Also popular', big: 'picked', more: true },
};
// The player's own brawlers (from the Worker), saved on this device.
let PLAYER = null;
// PLAYER with buffies only on brawlers that have them in the game (see withRealBuffies)
let meCache = null;
const me = () => { if (meCache?.p !== PLAYER || meCache?.d !== DATA) meCache = { p: PLAYER, d: DATA, v: withRealBuffies(PLAYER, DATA.buffies) }; return meCache.v; };
try { PLAYER = JSON.parse(store.get('player') || 'null'); } catch {}
let order = ORDERS[store.get('order')] ? store.get('order') : PLAYER ? 'curated' : 'score';
// Map page view: single brawlers or best duos/trios.
let view = store.get('view') === 'combos' ? 'combos' : 'brawlers';
let fullOnly = store.get('fullOnly') === '1'; // Curated pick: fully built brawlers only
const rowsOf = (m) => m.rows || [];

// ---------- time ----------
function left(ms) {
  if (ms <= 0) return 'ended';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m left`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m left`;
  return `${Math.floor(h / 24)}d ${h % 24}h left`;
}
function ago(iso) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}
const liveEvent = (id) => ROT.events.find((e) => String(e.id) === String(id) && Date.parse(e.end) > Date.now());

// ---------- load ----------
async function getJSON(url, timeoutMs = 0) {
  try {
    const r = await fetch(url, { cache: 'no-cache', ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ---------- live rotation (Worker), falling back to the static file ----------
let STATIC_ROT = { events: [] };
function decorate(e) {
  // Add names, colours and art the Worker doesn't send, from the static file or stats data.
  const known = STATIC_ROT.events.find((x) => String(x.id) === String(e.id)) || DATA.maps.find((m) => String(m.id) === String(e.id));
  return {
    ...e,
    mode: known?.mode || modeName(e.modeId),
    modeColor: known?.modeColor || modeColor(e.modeId),
    solo: isSoloMode(e.modeId),
    img: known?.img || (e.id ? `https://cdn.brawlify.com/maps/regular/${e.id}.png` : null),
  };
}
async function refreshRotation() {
  if (!API_BASE) return false;
  const live = await getJSON(`${API_BASE}/rotation`, 6000);
  if (!live?.events?.length) return false;
  ROT = { fetchedAt: live.fetchedAt, live: true, events: live.events.map(decorate) };
  addRotationMaps();
  markLive();
  renderFoot();
  if (mapView.hidden) renderLive();
  return true;
}
function addRotationMaps() {
  for (const e of ROT.events) {
    if (e.id == null || mapsById.has(String(e.id))) continue;
    const m = { id: String(e.id), name: e.map, mode: e.mode, modeId: e.modeId, modeColor: e.modeColor, img: e.img, solo: !!e.solo, ranked: false, rows: [] };
    m.ini = initials(m.name);
    MAPS.push(m);
    mapsById.set(m.id, m);
  }
}

async function load() {
  const [d, r] = await Promise.all([getJSON('data/data.json'), getJSON('data/rotation.json')]);
  if (d) DATA = d;
  if (r) { ROT = r; STATIC_ROT = r; }
  if (!d && !r) {
    hint.textContent = 'No data yet. The data job has not run (see README).';
    return;
  }
  MAPS = DATA.maps.map((m) => ({ ...m, id: String(m.id) }));
  const have = new Set(MAPS.map((m) => m.id));
  mapsById = new Map(MAPS.map((m) => [m.id, m]));
  for (const m of MAPS) m.ini = initials(m.name);
  addRotationMaps();
  markLive();
  renderChips();
  renderFoot();
  trackNav();
  route();
  if (searchView.hidden === false && matchMedia('(pointer: fine)').matches) q.focus();
  setInterval(tick, 30000);
  renderAcct();
  refreshRotation(); // live timers; static file stays if the Worker is unreachable
  setInterval(refreshRotation, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRotation(); });
  if (PLAYER && Date.now() - Date.parse(PLAYER.fetchedAt || 0) > 15 * 60000) loadPlayer(PLAYER.tag, true);
}

function markLive() { for (const m of MAPS) m.active = !!liveEvent(m.id); }
function tick() {
  markLive();
  if (!mapView.hidden) {
    const el = $('#liveTag');
    const m = mapsById.get(currentId());
    if (el && m) { const e = liveEvent(m.id); el.textContent = e ? `Live · ${left(Date.parse(e.end) - Date.now())}` : 'Rotated out'; }
  } else renderLive();
}

function renderFoot() {
  const parts = [];
  if (DATA.generatedAt) parts.push(`<span title="${(DATA.battles?.legendary ?? 0).toLocaleString()} Legendary+ Ranked games, plus ${(DATA.battles?.trophy ?? 0).toLocaleString()} high-trophy games for special-event maps">Updated ${esc(new Date(DATA.generatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))} · ${(DATA.battles?.ranked ?? 0).toLocaleString()} Ranked games, last ${DATA.window?.days === 1 ? 'day' : `${DATA.window?.days ?? '?'} days`}</span>`);
  if (ROT.fetchedAt) parts.push(ROT.live ? 'timers live' : `timers checked ${ago(ROT.fetchedAt)}`);
  $('#foot').innerHTML = `${parts.join(' · ')} · <a href="#method">How we rank</a><br>Images from <a href="https://brawlify.com" rel="noopener">Brawlify</a>. Not affiliated with, endorsed or sponsored by Supercell.`;
}

// ---------- avatars ----------
const abbr = (n) => { const w = String(n).replace(/[^A-Za-z0-9& ]/g, ' ').split(/\s+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w[1][0] : String(n).replace(/[^A-Za-z0-9]/g, '').slice(0, 2)).toUpperCase(); };
// pop: tapping the picture opens the brawler card (a pointer shortcut; keyboard and screen
// reader users get the same card from the name button next to it).
function av(id, cls = '', pop = false) {
  const b = DATA.brawlers[id] || { n: '?' };
  const img = b.img ? `<img src="${esc(b.img)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<span class="av ${cls}${pop ? ' pop' : ''}" title="${esc(b.n)}"${pop ? ` data-bpop="${esc(id)}"` : ''}>${esc(abbr(b.n))}${img}</span>`;
}

// ---------- home ----------
const RANKED_MODES = ['gemGrab', 'brawlBall', 'heist', 'bounty', 'knockout', 'hotZone'];
const SPECIAL = 'special';
const isSpecial = (m) => !RANKED_MODES.includes(m.modeId);
function pool() {
  return MAPS.filter((m) => (!rankedOnly || m.ranked) && (!modeFilter || (modeFilter === SPECIAL ? isSpecial(m) : m.mode === modeFilter)));
}

function renderChips() {
  const modes = [...new Map(MAPS.filter((m) => !isSpecial(m)).map((m) => [m.mode, m.modeColor])).entries()].sort((a, b) => a[0].localeCompare(b[0]));
  $('#chips').innerHTML = `<button class="chip" data-f="ranked" aria-pressed="${rankedOnly}">Ranked only</button>` +
    modes.map(([k, c]) => `<button class="chip" data-mode="${esc(k)}" aria-pressed="${modeFilter === k}" style="--mc:${esc(c)}"><span class="d"></span>${esc(k)}</button>`).join('') +
    (MAPS.some(isSpecial) ? `<button class="chip" data-mode="${SPECIAL}" aria-pressed="${modeFilter === SPECIAL}" style="--mc:var(--dim)"><span class="d"></span>Special events</button>` : '');
}

function renderLive() {
  const now = Date.now();
  const evs = ROT.events.slice().sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
  $('#liveWrap').hidden = !evs.length || !!q.value.trim();
  const stale = ROT.fetchedAt && now - Date.parse(ROT.fetchedAt) > 3 * 3600e3;
  $('#liveNote').textContent = stale ? `last checked ${ago(ROT.fetchedAt)}` : 'time left in rotation';
  $('#live').innerHTML = evs.map((e) => {
    const ms = Date.parse(e.end) - now;
    return `<a class="lcard ${ms <= 0 ? 'ended' : ''}" href="#m-${encodeURIComponent(e.id)}" style="--mc:${esc(e.modeColor)}">
      ${e.img ? `<img class="thumb" src="${esc(e.img)}" alt="">` : '<span class="thumb"></span>'}
      <span class="lt"><span class="lm">${esc(e.mode)}</span><span class="ln">${esc(e.map)}</span>
      <span class="lx">${ms <= 0 ? 'Next map soon' : left(ms)}</span></span></a>`;
  }).join('');
}

// Without a search, show Ranked and live maps; the rest (off-rotation special maps) sit behind
// "Other maps" so the list stays short. Search always covers every map.
let showOthers = false;
function renderResults() {
  const text = q.value.trim();
  const all = text ? searchMaps(text, pool()) : defaultList();
  const main = text || showOthers || modeFilter ? all : all.filter((m) => m.ranked || m.active);
  const hiddenCount = all.length - main.length;
  // brawlers whose name matches come first: "be" -> Belle, then Belle's Rock
  const brs = text && !modeFilter ? searchBrawlers(text, Object.entries(DATA.brawlers).map(([id, b]) => ({ id, name: b.n }))).map((b) => ({ brawler: b.id })) : [];
  shown = [...brs, ...main];
  sel = Math.min(sel, Math.max(0, shown.length - 1));
  $('#listHead').innerHTML = text ? 'Matches <small>↑↓ to move · Enter to open</small>' : `${showOthers || modeFilter ? 'All maps' : 'Ranked and live maps'} <small>${shown.length}</small>`;
  results.innerHTML = shown.map((m, i) => m.brawler ? brawlerOption(m.brawler, i) : `
    <li role="option" data-id="${esc(m.id)}" class="${i === sel ? 'sel' : ''}" aria-selected="${i === sel}">
      <span class="dot" style="--mc:${esc(m.modeColor || '#888')}"></span>
      <span class="name"><span class="nt">${highlight(m.name)}</span><small class="mline">${esc(m.mode)}</small></span>
      <span class="meta">
        <span class="minis">${rowsOf(m).slice(0, 3).map((p) => av(p[0])).join('')}</span>
        ${m.ranked ? '<b class="tag">Ranked</b>' : ''}${m.active ? '<b class="tag live">Live</b>' : ''}
        <span class="mname">${esc(m.mode)}</span><span class="enter">↵</span>
      </span>
    </li>`).join('');
  hint.textContent = text && !shown.length ? 'No map or brawler matches. For maps, try the first letter of each word.' : '';
  $('#liveWrap').hidden = !ROT.events.length || !!text;
  const more = $('#moreMaps');
  more.hidden = !!text || !!modeFilter || (!hiddenCount && !showOthers);
  more.textContent = showOthers ? 'Show fewer maps' : `Other maps (${hiddenCount})`;
  more.setAttribute('aria-expanded', String(showOthers));
}

function brawlerOption(id, i) {
  const b = DATA.brawlers[id], st = brawlerStats(id);
  return `<li role="option" data-b="${esc(id)}" class="bopt${i === sel ? ' sel' : ''}" aria-selected="${i === sel}">
      ${av(id, 'sq')}
      <span class="name"><span class="nt">${esc(b.n)}</span><small class="mline">Brawler</small></span>
      <span class="meta">${cls(id)}${st.best ? `<span class="bbest">Best: ${esc(st.best.m.name)}</span>` : ''}<span class="enter">↵</span></span>
    </li>`;
}

function defaultList() {
  return pool().slice().sort((a, b) => (b.ranked - a.ranked) || (b.active - a.active) || a.mode.localeCompare(b.mode) || a.name.localeCompare(b.name));
}

const highlight = (name) => esc(name).replace(/(^|[\s-])([A-Za-z0-9])/g, '$1<u>$2</u>');

function moveSel(d) {
  if (!shown.length) return;
  sel = (sel + d + shown.length) % shown.length;
  [...results.children].forEach((li, i) => { li.classList.toggle('sel', i === sel); li.setAttribute('aria-selected', i === sel); });
  results.children[sel]?.scrollIntoView({ block: 'nearest' });
}

// ---------- map view ----------
// Class line under each brawler, coloured per class, to find them fast in the draft screen.
const CLASS_KEY = { 'Damage Dealer': 'dmg', Tank: 'tank', Marksman: 'mark', Artillery: 'art', Controller: 'ctrl', Support: 'sup', Assassin: 'asn' };
const cls = (id) => {
  const c = DATA.brawlers[id]?.c;
  return c ? `<span class="cls cls-${CLASS_KEY[c] || 'other'}">${esc(c)}</span>` : '';
};
// Best build: icons with a tooltip (hover, or tap on a phone). From what Legendary+ players chose:
// the gadget / star power they bought first when they owned only one, and the two gears they own.
// Order matches the game: gadget, star power, gears.
// own (optional): the linked player's copy of this brawler. Then each icon also shows whether they
// have it: full colour = have it, grey with a red dot = don't have it yet.
// named: one line per piece with its name next to the icon (top 5 cards), so it can be read at a
// glance during the draft; otherwise a compact row of icons.
function build(id, small = false, own = null, named = false) {
  const b = DATA.brawlers[id]?.b;
  if (!b) return '';
  const I = DATA.items || {};
  const ids = (xs) => (xs || []).map((x) => x?.id ?? x);
  const why = (x, what) => x[3]
    ? `${Math.round(x[1])}% of ${x[2]} Legendary+ players ${what}`
    : `close call: ${Math.round(x[1])}% vs ${Math.round(x[4])}% of ${x[2]} Legendary+ players`;
  const icon = (itemId, { kind = '', close = false, tip, has = null }) => {
    const it = I[itemId];
    if (!it?.img) return '';
    const state = has === null ? '' : has ? ' have' : ' missing';
    return `<span class="bi${kind ? ` ${kind}` : ''}${close ? ' close' : ''}${state}" tabindex="0" role="img" aria-label="${esc(tip)}" data-tip="${esc(tip)}"><img src="${esc(it.img)}" alt="" loading="lazy"></span>`;
  };
  let closeNote = '';
  const ownedNote = (has, otherIds, label, topId, clear) => {
    if (has === null) return '';
    closeNote = clear ? '' : ' (either is fine)';
    if (otherIds.includes(topId)) return ' · You have it';
    if (!otherIds.length) return ` · You don't have a ${label} yet`;
    const other = otherIds.map((x) => I[x]?.n).filter(Boolean);
    return other.length ? ` · You have ${other.join(', ')} instead${closeNote}` : ` · You have the other ${label} instead${closeNote}`;
  };
  const rows = []; // { icons, name, missing }
  // A close call (skilled players split) is fine whichever one you own: no red dot then.
  if (b.gad) {
    const mine = own ? ids(own.gadgets) : null;
    const has = own ? mine.includes(b.gad[0]) || (!b.gad[3] && mine.length > 0) : null;
    rows.push({ icons: icon(b.gad[0], { kind: 'gad', close: !b.gad[3], has, tip: `Gadget: ${I[b.gad[0]]?.n} · ${why(b.gad, 'chose it first')}${ownedNote(has, mine || [], 'gadget', b.gad[0], b.gad[3])}` }), name: I[b.gad[0]]?.n, missing: has === false });
  }
  if (b.sp) {
    const mine = own ? ids(own.starPowers) : null;
    const has = own ? mine.includes(b.sp[0]) || (!b.sp[3] && mine.length > 0) : null;
    rows.push({ icons: icon(b.sp[0], { kind: 'sp', close: !b.sp[3], has, tip: `Star power: ${I[b.sp[0]]?.n} · ${why(b.sp, 'chose it first')}${ownedNote(has, mine || [], 'star power', b.sp[0], b.sp[3])}` }), name: I[b.sp[0]]?.n, missing: has === false });
  }
  if (b.gear) {
    const names = b.gear[0].map((g) => I[g]?.n).filter(Boolean).join(' + ');
    const mine = own ? ids(own.gears) : null;
    const anyPairOk = own && !b.gear[3] && mine.length >= 2; // close call: any two gears are fine
    const icons = b.gear[0].map((g) => {
      const has = own ? mine.includes(g) || anyPairOk : null;
      return icon(g, { close: !b.gear[3], has, tip: `Gears: ${names} · ${why(b.gear, 'run this pair')}${has === null ? '' : mine.includes(g) ? ` · You have ${I[g]?.n}` : anyPairOk ? ' · Your other gears are fine too' : ` · You don't have ${I[g]?.n} yet`}` });
    }).join('');
    rows.push({ icons, name: names, gear: true, missing: own ? !anyPairOk && b.gear[0].some((g) => !mine.includes(g)) : false });
  }
  if (!rows.some((r) => r.icons)) return '';
  if (named) {
    // gadget and star power get their names; gears are recognisable from their icons
    // named === 'all' (brawler card): gears get their names too
    return `<span class="build named">${rows.filter((r) => r.icons).map((r) => r.gear && named !== 'all'
      ? `<span class="bn-row gears">${r.icons}</span>`
      : `<span class="bn-row${r.missing ? ' miss-row' : ''}">${r.icons}<span class="bn-name">${esc(r.name || '')}</span></span>`).join('')}</span>`;
  }
  return `<span class="build${small ? ' sm' : ''}">${rows.map((r) => r.icons).join('')}</span>`;
}
const notRanked = (id) => (DATA.notInRanked || []).includes(Number(id));
const pct = (x) => `${x.toFixed(1)}%`;
const n = (x) => Number(x).toLocaleString();

// One short line under the map name: how many games, from whom, how recent.
function basisText(m) {
  const d = DATA.window?.days ?? 14;
  const days = d === 1 ? 'last day' : `last ${d} days`;
  const who = { masters: 'Legendary+ Ranked', legendary: 'Legendary+ Ranked', ranked: 'top-player Ranked', mixed: 'top-player' }[m.basis] || `${n(DATA.minTrophies ?? 750)}+ trophy`;
  return `<b>${n(m.sample)}</b> ${who} games · ${days}`;
}

function renderMap(m) {
  const e = liveEvent(m.id);
  const rows = rowsOf(m);
  const head = `
    ${backLink()}
    <div class="maphead" style="--mc:${esc(m.modeColor || '#888')}">
      ${m.img ? `<img class="mapimg" src="${esc(m.img)}" alt="">` : ''}
      <div>
        <p class="mode">${esc(m.mode)} ${m.ranked ? '<b class="tag">Ranked</b>' : ''}${e ? `<b class="tag live" id="liveTag">Live · ${left(Date.parse(e.end) - Date.now())}</b>` : ''}</p>
        <h1>${esc(m.name)}</h1>
        ${rows.length ? `<p class="sub">${basisText(m)}</p>` : ''}
      </div>
    </div>`;
  if (!rows.length) {
    mapView.innerHTML = head + (m.solo
      ? `<p class="empty">Picks are only worked out for team modes. ${esc(m.mode)} isn't covered yet.</p>`
      : `<p class="empty">Not enough high-skill games on this map yet. Picks appear once top players have played it ${n(15)}+ times.</p>`);
    return;
  }
  const hasCombos = !!(m.combos?.duos?.length || m.combos?.trios?.length);
  const viewBar = hasCombos ? `<div class="seg viewseg" role="group" aria-label="View">
      <button data-view="brawlers" aria-pressed="${view !== 'combos'}">Brawlers</button>
      <button data-view="combos" aria-pressed="${view === 'combos'}">Combos</button></div>` : '';
  const bindView = () => mapView.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { view = b.dataset.view; store.set('view', view); renderMap(m); }));
  if (hasCombos && view === 'combos') {
    mapView.innerHTML = head + viewBar + renderCombos(m);
    bindView();
    return;
  }
  const hasBans = rows.some((r) => r[5] > 0);
  const ord = order === 'banned' && !hasBans ? 'score' : order; // trophy-game maps have no bans
  const o = ORDERS[ord];
  const B = DATA.brawlers;
  // items: { r: row, c?: curated info }. Curated pick: the player's own brawlers, top 10.
  let items;
  if (ord === 'curated') {
    const builds = Object.fromEntries(Object.entries(B).map(([id, b]) => [id, b.b]));
    // "Fully built only": just the brawlers with nothing missing (power 11, top gadget / star power,
    // both gears, hypercharge, all buffies where the brawler has them)
    items = PLAYER ? curate(rows, me(), builds, costsFrom(DATA.costs)).filter((c) => !fullOnly || !c.missing.length).slice(0, 10).map((c) => ({ r: c.row, c })) : [];
  } else {
    items = [...rows].sort((x, y) => y[o.col] - x[o.col] || y[1] - x[1]).slice(0, 20).map((r) => ({ r }));
  }
  const val = (it) => (it.c ? it.c.curated : it.r[o.col]);
  const top = items.slice(0, 5);
  const rest = items.slice(5);
  const vals = items.map(val);
  const hi = Math.max(...vals), lo = Math.min(...vals);
  const bar = (v) => 12 + (88 * (v - lo)) / Math.max(0.1, hi - lo);
  const big = (it) => pct(val(it));
  const bigLabel = ord === 'curated' ? 'for you' : o.big;
  // Score and Curated pick show a tier (S-D) instead of a squashed "56.4%"; the numbers are in the tooltip.
  const tiered = ord === 'score' || ord === 'curated';
  const edge = (v) => `${v >= 50 ? '+' : '−'}${Math.abs(v - 50).toFixed(1)}`;
  // The tier opens the brawler card (the evidence), like the name and picture do
  const tierBadge = (it, small = false) => {
    const t = tierOf(val(it));
    return `<button type="button" class="tier t-${t}${small ? ' sm' : ''}" data-bpop="${esc(it.r[0])}" aria-label="Tier ${t}: see why">${t}</button>`;
  };
  // Evidence under every tier: the win rate and how many games it rests on (orange when few)
  const kfmt = (g) => (g >= 1000 ? `${(g / 1000).toFixed(g >= 10000 ? 0 : 1)}k` : String(g));
  const evidence = (it) => `<span class="tev${it.r[4] < 200 ? ' few' : ''}">${Math.round(it.r[2])}% win · ${kfmt(it.r[4])} games</span>`;
  // Curated: when the build is what holds it back, say what it would be fully built
  const tierNote = (it) => {
    if (!it.c?.missing.length) return '';
    const full = tierOf(it.r[1]), now = tierOf(it.c.curated);
    return full !== now ? `<span class="tnote">${full} fully built</span>` : '';
  };
  const tierTip = (it) => it.c
    ? `${edge(it.r[1])} points vs an average brawler on this map${it.c.penalty ? `, ${edge(50 - it.c.penalty)} for what's missing = ${edge(it.c.curated)}` : ''}`
    : `${edge(it.r[1])} points vs an average brawler on this map (score ${pct(it.r[1])})`;
  // One short line of stats; picked % is in the order "Most picked" and the tooltip, bans show as
  // a chip only when they matter (20%+), unless sorting by bans.
  // Under the big number: win % only when the big number isn't already a win estimate, and a
  // "Few games" flag when the sample is small. Everything else is in the tooltip.
  const sub = (r) => [
    ord === 'picked' || ord === 'banned' ? `${pct(r[2])} win` : null,
    r[4] < 200 && !tiered ? '<span class="few" title="Fewer than 200 games: treat as a rough guide">Few games</span>' : null,
  ].filter(Boolean);
  const banChip = (r) => (hasBans && ord !== 'banned' && r[5] >= 20 ? `<span class="banchip" title="Banned in ${pct(r[5])} of games here">Banned ${Math.round(r[5])}%</span>` : '');
  const statTip = (r) => `${pct(r[2])} win · ${pct(r[3])} picked${hasBans ? ` · ${pct(r[5])} banned` : ''} · ${n(r[4])} games`;
  // Chips only for what the icons can't show (power, hypercharge, buffies, nothing at all), plus the cost.
  const iconShown = /star power|gadget|gear/i;
  const missing = (it, small) => (it.c?.missing.length
    ? `<span class="miss${small ? ' sm' : ''}" title="${esc(it.c.penalty ? `−${it.c.penalty.toFixed(1)} points for what's missing` : '')}">${it.c.missing.filter((t) => !iconShown.test(t) || /^No (star power|gadget)$/.test(t) && !DATA.brawlers[it.r[0]]?.b).map((t) => `<span>${esc(t)}</span>`).join('')}${it.c.penalty ? `` : ''}</span>`
    : it.c ? `<span class="miss ok${small ? ' sm' : ''}"><span>Fully built</span></span>` : '');
  const main = Object.entries(ORDERS).filter(([k, v]) => !v.more && (k !== 'banned' || hasBans));
  const more = Object.entries(ORDERS).filter(([, v]) => v.more);
  let body;
  if (ord === 'curated' && !PLAYER) {
    body = `<div class="prompt"><p><b>Curated pick</b> shows your best 5 brawlers for this map: the strongest ones here that you've built up.</p>
      <button class="btn" id="linkHere">Add your player tag</button></div>`;
  } else if (ord === 'curated' && !items.length) {
    body = fullOnly
      ? `<p class="empty">None of your fully built brawlers rank on this map. Turn off "Fully built only" to see the rest.</p>`
      : `<p class="empty">None of your power 9+ brawlers are among the picks for this map yet.</p>`;
  } else {
    body = `
    <ol class="top5">${top.map((it, i) => `
      <li>
        <span class="rank">${i + 1}</span>
        ${av(it.r[0], 'sq', true)}
        <button class="bn bname" type="button" data-bpop="${esc(it.r[0])}">${esc(B[it.r[0]]?.n)}</button>
        ${cls(it.r[0])}
        ${build(it.r[0], false, it.c?.own, true)}
        ${notRanked(it.r[0]) ? '<span class="nr">Not in Ranked</span>' : ''}
        ${tiered
          ? `<span class="tierwrap" title="${esc(`${tierTip(it)} · ${statTip(it.r)}`)}">${tierBadge(it)}${evidence(it)}${tierNote(it)}</span>`
          : `<span class="wrbig ${ord === 'win' && val(it) >= 55 ? 'hi' : ''}" title="${esc(statTip(it.r))}">${big(it)}<small> ${bigLabel}</small></span>`}
        ${missing(it)}
        ${sub(it.r).length ? `<span class="ur" title="${esc(statTip(it.r))}">${sub(it.r).join(' · ')}</span>` : ''}
        ${banChip(it.r)}
      </li>`).join('')}</ol>
    <details class="legend"><summary>How is this ranked?</summary><p>${legend(m, hasBans)} <a href="#method">More on how we rank</a></p></details>
    ${rest.length ? `<h2>${o.head} <small>ranks 6–${items.length}</small></h2>
    <ul class="rest">${rest.map((it, i) => `
      <li>
        <span class="rk">${i + 6}</span>
        ${av(it.r[0], 'sq', true)}
        <span class="rn"><b><button class="bname" type="button" data-bpop="${esc(it.r[0])}">${esc(B[it.r[0]]?.n)}</button> ${cls(it.r[0])}${notRanked(it.r[0]) ? ' <span class="nr">Not in Ranked</span>' : ''}</b>${build(it.r[0], true, it.c?.own)}${missing(it, true)}<span title="${esc(statTip(it.r))}">${sub(it.r).join(' · ')}${banChip(it.r)}</span></span>
        ${tiered ? '<span class="barwrap empty" aria-hidden="true"></span>' : `<span class="barwrap"><span class="bar" style="width:${bar(val(it)).toFixed(0)}%"></span></span>`}
        <span class="wr" title="${esc(tiered ? tierTip(it) : statTip(it.r))}">${tiered ? `${tierBadge(it, true)}${evidence(it)}` : big(it)}</span>
      </li>`).join('')}</ul>` : ''}`;
  }
  mapView.innerHTML = head + `
    ${viewBar}
    ${m.low ? '<p class="warn">Few games on this map so far. Treat these picks as a rough guide.</p>' : ''}
    <div class="orderbar">
      <div class="seg small" role="group" aria-label="Sort by">
        ${main.map(([k, v]) => `<button data-order="${k}" aria-pressed="${ord === k}">${v.label}</button>`).join('')}
      </div>
      <label class="more ${o.more ? 'on' : ''}"><span class="sr">More ways to sort</span>
        <select id="moreOrder" aria-label="More ways to sort">
          <option value="" ${o.more ? '' : 'selected'}>More…</option>
          ${more.map(([k, v]) => `<option value="${k}" ${ord === k ? 'selected' : ''}>${v.label}</option>`).join('')}
        </select>
      </label>
    </div>
    ${ord === 'curated' && PLAYER ? `<div class="forbar"><p class="for">For <b>${esc(PLAYER.name)}</b> · <a href="#" id="changeAcct">change</a></p>
      <button type="button" class="switch" id="fullOnly" role="switch" aria-checked="${fullOnly}"><span class="knob" aria-hidden="true"></span>Fully built only</button></div>` : ''}
    ${body}`;
  const setOrder = (k) => { order = k; store.set('order', order); renderMap(m); };
  mapView.querySelectorAll('[data-order]').forEach((b) => b.addEventListener('click', () => setOrder(b.dataset.order)));
  $('#moreOrder').addEventListener('change', (e) => { if (e.target.value) setOrder(e.target.value); });
  $('#linkHere')?.addEventListener('click', openAcct);
  $('#changeAcct')?.addEventListener('click', (e) => { e.preventDefault(); openAcct(e); });
  $('#fullOnly')?.addEventListener('click', () => { fullOnly = !fullOnly; store.set('fullOnly', fullOnly ? '1' : '0'); renderMap(m); $('#fullOnly')?.focus(); });
  bindView();
}

// Best build, one row per piece (brawler page): icon, what it is, why, and whether you have it.
function buildRows(id, own) {
  const b = DATA.brawlers[id]?.b, I = DATA.items || {};
  if (!b) return '';
  const ids = (xs) => (xs || []).map((x) => x?.id ?? x);
  const icon = (itemId, kind) => (I[itemId]?.img ? `<img class="${kind}" src="${esc(I[itemId].img)}" alt="" loading="lazy">` : '');
  const mine = (state, text) => (own ? `<span class="bd-own ${state}">${text}</span>` : '');
  const one = (x, kind, label) => {
    if (!x) return '';
    const have = own ? ids(own[kind === 'sp' ? 'starPowers' : 'gadgets']) : [];
    const owned = !own ? '' : have.includes(x[0]) ? mine('yes', 'You have it') : have.length ? mine('alt', 'You have the other one') : mine('no', 'Not unlocked yet');
    return `<li><span class="bd-ic">${icon(x[0], kind)}</span>
      <span class="bd-t"><small>${label}</small><b>${esc(I[x[0]]?.n || label)}</b><span>${x[3] ? `${Math.round(x[1])}% of top players buy it first` : 'Close call: either one is fine'}</span></span>${owned}</li>`;
  };
  let gears = '';
  if (b.gear) {
    const pair = b.gear[0], have = own ? ids(own.gears) : [];
    const n = pair.filter((g) => have.includes(g)).length;
    const okOther = !b.gear[3] && have.length >= 2; // close call: any two gears are fine
    gears = `<li><span class="bd-ic pair">${pair.map((g) => icon(g, 'gear')).join('')}</span>
      <span class="bd-t"><small>Gears</small><b>${pair.map((g) => esc(I[g]?.n || 'Gear')).join(' + ')}</b><span>${b.gear[3] ? 'The pair most top players run' : 'A common pair; others work too'}</span></span>${own ? (n === 2 ? mine('yes', 'You have both') : okOther ? mine('yes', 'Your gears are fine') : n === 1 ? mine('alt', 'You have 1 of 2') : mine('no', 'Not unlocked yet')) : ''}</li>`;
  }
  return `<ul class="bd">${one(b.gad, 'gad', 'Gadget')}${one(b.sp, 'sp', 'Star power')}${gears}</ul>`;
}

// ---------- brawler page (#b-<id>): best maps, modes, build and teammates ----------
let bstatsCache = null;
function brawlerStats(id) {
  if (bstatsCache?.at !== DATA.generatedAt) bstatsCache = { at: DATA.generatedAt, by: {} };
  if (bstatsCache.by[id]) return bstatsCache.by[id];
  id = Number(id);
  const maps = [];
  let g = 0, w = 0, pick = 0, ban = 0, nr = 0;
  for (const m of MAPS) {
    const rows = rowsOf(m);
    const i = rows.findIndex((r) => Number(r[0]) === id);
    if (i < 0) continue;
    const r = rows[i];
    maps.push({ m, rank: i + 1, of: rows.length, row: r });
    if (m.ranked) { g += r[4]; w += r[2] * r[4]; pick += r[3]; ban += r[5] || 0; nr++; }
  }
  maps.sort((a, b) => a.rank / a.of - b.rank / b.of || b.row[1] - a.row[1]);
  const modes = {};
  for (const x of maps) if (x.m.ranked) { const k = (modes[x.m.mode] ||= { mode: x.m.mode, color: x.m.modeColor, g: 0, w: 0 }); k.g += x.row[4]; k.w += x.row[2] * x.row[4]; }
  const partners = {};
  for (const m of MAPS) for (const [ids, win, games, syn] of m.combos?.duos || []) {
    if (!ids.map(Number).includes(id)) continue;
    const o = ids.map(Number).find((x) => x !== id);
    const p = (partners[o] ||= { id: o, g: 0, w: 0, syn: 0 });
    p.g += games; p.w += win * games; p.syn += syn * games;
  }
  const out = {
    maps, best: maps.find((x) => x.m.ranked) || maps[0],
    win: g ? w / g : null, pick: nr ? pick / nr : null, ban: nr ? ban / nr : null, games: g,
    modes: Object.values(modes).map((k) => ({ ...k, win: k.w / k.g })).sort((a, b) => b.win - a.win),
    partners: Object.values(partners).map((p) => ({ id: p.id, games: p.g, win: p.w / p.g, syn: p.syn / p.g })).sort((a, b) => b.win - a.win).slice(0, 4),
  };
  bstatsCache.by[id] = out;
  return out;
}
// "Yours: power 10 · missing ..." for the linked player (empty without a tag).
function yoursLine(id) {
  if (!PLAYER) return '';
  const b = DATA.brawlers[id], own = me()?.brawlers.find((x) => Number(x.id) === Number(id));
  if (!own) return `<p class="bp-you">You don't have ${esc(b.n)} yet.</p>`;
  const r = readiness(own, b.b, costsFrom(DATA.costs));
  // star power / gadget / gears already show as owned or not in the build (icons or rows)
  r.missing = r.missing.filter((t) => !/star power|gadget|gear/i.test(t) || !b.b);
  return `<p class="bp-you"><span class="dotok"></span>Yours: power ${own.power}${r.missing.length ? ` · <span class="miss sm">${r.missing.map((t) => `<span>${esc(t)}</span>`).join('')}</span> <a href="#upgrades">Upgrade</a>` : ' · <span class="miss ok sm"><span>Fully built</span></span>'}</p>`;
}
const statTiles = (st) => {
  const tile = (v, label) => `<div class="bp-tile"><b class="num">${v == null ? '–' : pct(v)}</b><span>${label}</span></div>`;
  return `<div class="bp-tiles" title="Legendary+ Ranked games, last ${DATA.window?.days ?? 14} days">${tile(st.win, 'Win')}${tile(st.pick, 'Picked')}${tile(st.ban, 'Banned')}</div>`;
};

// ---------- How we rank (#method): the method in one place, with today's numbers ----------
function renderMethod() {
  const bt = DATA.battles || {}, days = DATA.window?.days ?? 14;
  const c = DATA.costs, measured = c && c.n >= 20000;
  const K = DATA.model?.ranked?.score?.K ?? 150;
  const sides = Object.values(DATA.maps || {}).filter((m) => m.ranked && m.topSideWin).map((m) => m.topSideWin).sort((a, b) => a - b);
  const topSide = sides.length ? sides[sides.length >> 1] : 52;
  const tierRows = [['S', '+5.5 or more', '0 to 4 per map, some have none'], ['A', '+3.5', ''], ['B', '+1.5', ''], ['C', 'about average', ''], ['D', 'below average', '']];
  mapView.innerHTML = `
    ${backLink()}
    <h1 class="upd-h1">How we rank</h1>
    <p class="up-lede">Plain rules, real games, no guesses. Updated ${esc(new Date(DATA.generatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}.</p>
    <section class="mth">
      <h2>The games</h2>
      <p>${n(bt.legendary ?? 0)} Ranked games from the last ${days} days in which <b>every player was Legendary or higher</b>, read from the official Brawl Stars API. Low ranks and friendly games are left out. Special-event maps without Ranked use games where every brawler had ${n(DATA.minTrophies ?? 750)}+ trophies (${n(bt.trophy ?? 0)} games). Refreshed every 3 hours.</p>
      <h2>What a point means</h2>
      <p>A point is one percent of win rate. <b>+6 points</b> on a map means good players win about <b>56 games in 100</b> with that brawler there, where an average brawler wins 50.</p>
      <h2>Tiers</h2>
      <p>The same cut-offs on every map:</p>
      <div class="mth-tiers">${tierRows.map(([t, v, note]) => `<div><span class="tier sm t-${t}">${t}</span><b>${v}</b>${note ? `<small>${note}</small>` : ''}</div>`).join('')}</div>
      <h2>How the points are worked out</h2>
      <p><b>1. Fix for skill.</b> The players we sample are strong: their side wins about ${pct(topSide)} of games. So a brawler is compared with how often its side usually wins on that map, not with 50%.</p>
      <p><b>2. Fix for luck.</b> 20 wins in 30 games isn't proof of a 67% brawler. Each result is blended with a starting guess worth ${n(K)} games: with 100 games the guess has most of the say, with 1,000 the brawler's own results lead. The guess uses how the brawler does <b>on every other map</b>, plus a slight lean toward brawlers good players pick and ban here. All of it is refitted from the games on every update. This is <a href="https://arxiv.org/abs/0803.3697" rel="noopener">empirical Bayes</a>, the standard way to compare rates with very different sample sizes.</p>
      <p>Under 200 games gets a <span class="few">Few games</span> flag: the score can still be 3 points or more off.</p>
      <h2>Does it work?</h2>
      <p>We test it on days it hasn't seen: rank brawlers using only the 14 days before, then check the next day's games. Nov 18 to Dec 6, 24 Ranked maps, 1.76 million games:</p>
      <table class="mth-t"><thead><tr><th scope="col">Ranking by</th><th scope="col">Misses true win rate by</th><th scope="col">Top 5 won</th></tr></thead><tbody>
        <tr><th scope="row">Our points</th><td class="num"><b>2.0 points</b></td><td class="num">55.0%</td></tr>
        <tr><th scope="row">Raw win rate</th><td class="num">2.5 points</td><td class="num">55.8%</td></tr>
        <tr><th scope="row">Most picked</th><td class="num">–</td><td class="num">51.3%</td></tr>
      </tbody></table>
      <p>Our points are the most accurate of every method we tried. Raw win rate picks a slightly better top 5 on Ranked maps (it doesn't pull standout brawlers toward average) but misjudges the points themselves more, so we keep the accurate points. On event maps ours wins both. "Top 5 won" is the skill-adjusted win rate of each map's top 5 the next day. The <a href="https://github.com/BlakeHan01/brawl-picks/blob/main/docs/METHOD.md#5-evidence-that-it-works-held-out-test-reviewed" rel="noopener">full test and its review</a> are public.</p>
      <h2>What it can't see</h2>
      <p>Each player's own skill (someone great with one brawler picks it more), matchups and teammates are averaged over, not modelled. <a href="https://github.com/BlakeHan01/brawl-picks/blob/main/docs/METHOD.md" rel="noopener">Full method and formulas</a>.</p>
      <h2>Curated pick</h2>
      <p>Your brawlers at power 9+, ordered by tier with your build: each missing piece (power, star power, gadget, gears, hypercharge, Buffies) costs points. Inside a tier, brawlers with nothing missing come first. ${measured ? `Costs are measured from ${n(c.n)} Ranked games, comparing each player's games with and without the piece.` : 'Costs are careful estimates until enough Ranked games are measured, then the measured values take over by themselves.'}</p>
      <h2>Best builds</h2>
      <p>The game doesn't share what players equip. But a Legendary+ player who owns only one of a brawler's gadgets or star powers chose it first, and owning exactly two gears means those are the pair. Counted over thousands of profiles; a <b>close call</b> means skilled players are split and either is fine.</p>
      <h2>After a balance change</h2>
      <p>A brawler changed in the last 14 days only counts games played after the change, and is left out of the picks until it has 3 days of fresh games. See <a href="#updates">Balance changes</a>.</p>
      <h2>Sources</h2>
      <p>Games: the official Brawl Stars API. Balance changes: Supercell's release notes and <a href="https://liquipedia.net/brawlstars/" rel="noopener">Liquipedia</a>. Images: <a href="https://brawlify.com" rel="noopener">Brawlify</a>. Brawl Picks is not affiliated with Supercell.</p>
    </section>`;
}

// ---------- balance changes (last 14 days, from Supercell's release notes and Liquipedia) ----------
const shortDate = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const plusDays = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
// One word for a change: what a player wants to know first
function verdict(u) {
  if (u.kind === 'new') return ['new', 'New'];
  if (u.reworks) return ['rework', 'Reworked'];
  if (u.buffs && u.nerfs) return ['mixed', 'Mixed'];
  if (u.buffs) return ['buff', 'Buffed'];
  if (u.nerfs) return ['nerf', 'Nerfed'];
  return ['mixed', 'Changed'];
}
// How the change affects our picks for that brawler
function resetNote(id) {
  const r = DATA.resets?.[id];
  if (!r) return '';
  return r.hidden
    ? `Left out of picks until it has 3 days of games since the change (from ${shortDate(plusDays(r.after, 4))})`
    : `Picks use games since ${shortDate(plusDays(r.after, 1))} only`;
}
let updTab = 'major';
function renderUpdates() {
  const U = DATA.updates || [];
  const major = U.filter((u) => u.kind !== 'minor'), minor = U.filter((u) => u.kind === 'minor');
  if (updTab === 'major' && !major.length && minor.length) updTab = 'minor';
  const list = updTab === 'major' ? major : minor;
  const byDate = {};
  for (const u of list) (byDate[u.date] ||= []).push(u);
  const mark = { buff: '▲', nerf: '▼', neutral: '•', rework: '↻', added: '+' };
  mapView.innerHTML = `
    ${backLink()}
    <h1 class="upd-h1">Balance changes</h1>
    <p class="up-lede">Last 14 days. Picks for a changed brawler only count games played after the change.</p>
    ${U.length ? `<div class="seg" role="tablist" aria-label="Size of change">
      <button role="tab" id="updTabMajor" aria-selected="${updTab === 'major'}" aria-controls="updList" data-tab="major">Major <small>${major.length}</small></button>
      <button role="tab" id="updTabMinor" aria-selected="${updTab === 'minor'}" aria-controls="updList" data-tab="minor">Minor <small>${minor.length}</small></button></div>` : ''}
    <div id="updList" role="tabpanel" aria-labelledby="${updTab === 'major' ? 'updTabMajor' : 'updTabMinor'}">
    ${!U.length ? '<p class="empty">No balance changes in the last 14 days.</p>'
      : !list.length ? `<p class="empty">No ${updTab} changes in the last 14 days.</p>`
      : Object.entries(byDate).map(([d, us]) => `<h2>${esc(shortDate(d))} <small>${us.length} brawler${us.length > 1 ? 's' : ''}</small></h2>
        <ol class="upd-list">${us.map((u) => {
          const b = DATA.brawlers[u.id] || { n: '?' }, [vk, vt] = verdict(u);
          return `<li class="upd">
            ${av(u.id, 'sq upd-av', true)}
            <div class="upd-main">
              <div class="upd-head"><h3><button class="bname" type="button" data-bpop="${esc(u.id)}">${esc(b.n)}</button></h3><span class="vchip ${vk}">${vt}</span></div>
              ${u.reason ? `<p class="upd-why">${esc(u.reason)}</p>` : ''}
              <ul class="upd-lines">${u.lines.map((l) => `<li class="${esc(l.type)}"><span class="mk" aria-hidden="true">${mark[l.type] || '•'}</span><span class="sr">${esc(l.type)}: </span>${esc(l.text)}</li>`).join('')}</ul>
              ${resetNote(u.id) ? `<p class="upd-reset">${esc(resetNote(u.id))}</p>` : ''}
            </div></li>`;
        }).join('')}</ol>`).join('')}
    </div>
    <p class="upd-src">From <a href="https://supercell.com/brawlstars/en/blog/" rel="noopener">Supercell's release notes</a>${U.some((u) => u.source === 'liquipedia') ? ' and <a href="https://liquipedia.net/brawlstars/" rel="noopener">Liquipedia</a> (CC BY-SA)' : ''}.</p>`;
  mapView.querySelectorAll('[data-tab]').forEach((t) => t.addEventListener('click', () => { updTab = t.dataset.tab; renderUpdates(); $(`[data-tab="${updTab}"]`)?.focus(); }));
  mapView.querySelector('[role="tablist"]')?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    updTab = updTab === 'major' ? 'minor' : 'major'; renderUpdates(); $(`[data-tab="${updTab}"]`)?.focus();
  });
}
// Brawler page / card: "Nerfed Nov 11 · picks use games since Nov 12", linking to the details
function changedNote(id) {
  const u = (DATA.updates || []).find((x) => String(x.id) === String(id));
  if (!u) return '';
  const [vk, vt] = verdict(u);
  return `<a class="changed ${vk}" href="#updates"><span class="vchip ${vk}">${vt} ${esc(shortDate(u.date))}</span><span>${esc(resetNote(id))}</span></a>`;
}
// Home: one line when something changed recently
function renderUpdBanner() {
  const U = DATA.updates || [], el = $('#updBanner');
  if (!U.length) { el.hidden = true; return; }
  const last = U[0].date, n = new Set(U.filter((u) => u.date === last).map((u) => u.id)).size;
  el.innerHTML = `<span class="ub-ic" aria-hidden="true">⚖</span><span><b>Balance changes ${esc(shortDate(last))}</b> · ${n} brawler${n > 1 ? 's' : ''}${U.length > n ? ` (${U.length} in the last 14 days)` : ''}</span><span class="ub-go" aria-hidden="true">›</span>`;
  el.hidden = false;
}

// ---------- brawler card: tap a brawler's name anywhere for a quick look (modal dialog) ----------
let popOpener = null, popId = null;
// "On Hard Rock Mine": the evidence behind the tier, in words a player can check.
function hereBlock(m, i, own) {
  const r = rowsOf(m)[i], t = tierOf(r[1]);
  const edge = r[1] - 50;
  let mine = '';
  if (own && own.power >= 9) {
    const c = curate([r], me(), Object.fromEntries(Object.entries(DATA.brawlers).map(([k, v]) => [k, v.b])), costsFrom(DATA.costs))[0];
    if (c && tierOf(c.curated) !== t) mine = `<p class="bp-here-mine">With your build: <span class="tier sm t-${tierOf(c.curated)}">${tierOf(c.curated)}</span></p>`;
  }
  return `<div class="bp-here">
    <span class="tier t-${t}" aria-label="Tier ${t}">${t}</span>
    <div><p class="bp-here-h">On ${esc(m.name)}: #${i + 1} of ${rowsOf(m).length}</p>
    <p class="bp-here-ev">Good players win ${Math.abs(edge).toFixed(1)} points ${edge >= 0 ? 'more' : 'less'} often with it than with an average brawler here · ${n(r[4])} games · ${pct(r[2])} win${r[5] ? ` · banned ${Math.round(r[5])}%` : ''}${r[4] < 200 ? ' · <b>few games: a rough guide</b>' : ''}</p>${mine}</div>
  </div>`;
}

function openPop(id, e) {
  const b = DATA.brawlers[id];
  if (!b) return;
  hideTip();
  popOpener = e?.target?.closest?.('[data-bpop]') || (document.activeElement !== document.body ? document.activeElement : null);
  popId = String(id);
  const st = brawlerStats(id), own = me()?.brawlers.find((x) => Number(x.id) === Number(id));
  // Opened from a map: the card answers "why this pick here?" with this map's evidence. Elsewhere it
  // gives the brawler's Ranked overview. (Full page has both.)
  const here = mapView.hidden ? null : mapsById.get(currentId());
  const hi = here ? rowsOf(here).findIndex((r) => String(r[0]) === String(id)) : -1;
  const top = st.maps.filter((x) => x.m.ranked && x.m !== here).slice(0, 3);
  $('#bpopIn').innerHTML = `
    <div class="bpop-head">
      ${av(id, 'sq bp-av')}
      <div><h2 id="bpopTitle">${esc(b.n)}</h2><p class="bp-cls">${cls(id)}${notRanked(id) ? '<span class="nr">Not in Ranked</span>' : ''}</p></div>
      <button class="bpop-x" type="button" aria-label="Close">✕</button>
    </div>
    ${changedNote(id)}
    ${hi >= 0 ? hereBlock(here, hi, own) : here ? `<p class="bp-here none">Not among the top ${rowsOf(here).length} picks on ${esc(here.name)}.</p>` : statTiles(st)}
    ${b.b ? `<div class="bp-build">${build(id, false, own || null, 'all')}</div>` : ''}
    ${yoursLine(id)}
    ${top.length ? `<h3 class="bpop-h">${here ? 'Also strong on' : 'Best Ranked maps'}</h3><ol class="bp-maps sm">${top.map((x) => `<li><a href="#m-${esc(x.m.id)}" data-frompop>
        <span class="dot" style="--mc:${esc(x.m.modeColor || '#888')}"></span>
        <span class="name"><span class="nt">${esc(x.m.name)}</span><small class="mline">${esc(x.m.mode)}</small></span>
        <span class="bp-rk num" title="${pct(x.row[2])} win">#${x.rank}<small> of ${x.of}</small></span><span class="tier sm t-${tierOf(x.row[1])}" aria-label="Tier ${tierOf(x.row[1])}">${tierOf(x.row[1])}</span></a></li>`).join('')}</ol>` : ''}
    <a class="btn bpop-more" href="#b-${esc(id)}">Full page →</a>`;
  $('#bpop').hidden = false;
  $('#bpopIn .bpop-x').focus();
  // the phone's Back gesture should close the card, not leave the page (Baymard)
  if (history.state?.bpop !== popId) history.pushState({ bpop: popId }, '');
}
function hidePop(restoreFocus = false, fromHistory = false) {
  const d = $('#bpop');
  if (d.hidden) return;
  d.hidden = true;
  // closed with X / Escape / tap outside: drop the history entry the card added
  if (!fromHistory && history.state?.bpop) history.back();
  popId = null;
  if (restoreFocus && popOpener?.isConnected) popOpener.focus();
  popOpener = null;
}
document.addEventListener('click', (e) => {
  const t = e.target.closest?.('[data-bpop]');
  if (t) { e.preventDefault(); openPop(t.dataset.bpop, e); return; }
  if (e.target.closest?.('.bpop-x')) { hidePop(true); return; }
  // tapping a map in the card: remember the card so "back" reopens it
  if (e.target.closest?.('[data-frompop]') && nav.length && popId) { nav[nav.length - 1].pop = popId; saveNav(); }
  // tap outside the panel closes a dialog
  if (e.target.id === 'bpop') hidePop(true);
  if (e.target.id === 'acctBox') closeAcct();
});

let bShowAll = false;
function renderBrawler(id) {
  const b = DATA.brawlers[id], st = brawlerStats(id);
  const own = me()?.brawlers.find((x) => Number(x.id) === Number(id));
  const list = bShowAll ? st.maps : st.maps.slice(0, 8);
  const you = yoursLine(id);
  mapView.innerHTML = `
    ${backLink()}
    <div class="bp-head">
      ${av(id, 'sq bp-av')}
      <div><h1>${esc(b.n)}</h1><p class="bp-cls">${cls(id)}${notRanked(id) ? '<span class="nr">Not in Ranked</span>' : ''}</p></div>
    </div>
    ${changedNote(id)}
    ${statTiles(st)}
    ${st.games ? `<p class="bp-basis">From ${n(st.games)} Legendary+ Ranked games on ${st.maps.filter((x) => x.m.ranked).length} maps, last ${DATA.window?.days ?? 14} days · <a href="#method">How we rank</a></p>` : ''}
    ${b.b ? `<h2>Best build</h2>${buildRows(id, own || null)}` : ''}
    ${you}
    ${st.modes.length ? `<h2>Best modes</h2><ul class="bp-modes">${st.modes.map((k) => `<li style="--mc:${esc(k.color || '#888')}"><span class="d"></span>${esc(k.mode)} <b class="num">${pct(k.win)}</b></li>`).join('')}</ul>` : ''}
    ${st.maps.length ? `<h2>Best maps <small>rank among all brawlers</small></h2>
    <ol class="bp-maps">${list.map((x) => `<li><a href="#m-${esc(x.m.id)}">
        <span class="dot" style="--mc:${esc(x.m.modeColor || '#888')}"></span>
        <span class="name"><span class="nt">${esc(x.m.name)}</span><small class="mline">${esc(x.m.mode)}${x.m.ranked ? '<span class="nt2"> · Ranked</span>' : ''}${x.m.active ? '<span class="nt2"> · Live</span>' : ''}</small></span>
        ${x.m.ranked ? '<b class="tag">Ranked</b>' : ''}${x.m.active ? '<b class="tag live">Live</b>' : ''}
        <span class="bp-rk num" title="${pct(x.row[2])} win · ${n(x.row[4])} games">#${x.rank}<small> of ${x.of}</small></span><span class="tier sm t-${tierOf(x.row[1])}" aria-label="Tier ${tierOf(x.row[1])}">${tierOf(x.row[1])}</span></a></li>`).join('')}</ol>
    ${st.maps.length > 8 ? `<button class="morebtn" id="bMore" type="button" aria-expanded="${bShowAll}">${bShowAll ? 'Show fewer maps' : `All ${st.maps.length} maps`}</button>` : ''}` : '<p class="empty">Not enough high-skill games with this brawler yet.</p>'}
    ${st.partners.length ? `<h2>Best with</h2><ul class="bp-mates">${st.partners.map((p) => `<li><a href="#b-${p.id}">${av(p.id, 'sq')}<span class="bn">${esc(DATA.brawlers[p.id]?.n)}</span><span class="num">${pct(p.win)}</span>${p.syn >= 0.5 ? `<small class="up">+${p.syn.toFixed(1)}</small>` : ''}</a></li>`).join('')}</ul>` : ''}`;
  $('#bMore')?.addEventListener('click', () => { bShowAll = !bShowAll; renderBrawler(id); });
}

// Best duos and trios: [[ids], win %, games, synergy points].
// "Great together" etc. from how much better the combo does than its brawlers apart.
const together = (syn, games) => (games < 60 ? '<span class="few">Few games</span>' : syn >= 3 ? '<i class="up">Great together</i>' : syn >= 1.5 ? '<i class="up">Good together</i>' : '');
function renderCombos(m) {
  const B = DATA.brawlers;
  const mine = (ids) => PLAYER && ids.every((id) => PLAYER.brawlers.some((b) => b.id === id && b.power === 11));
  const block = (title, list) => !list?.length ? '' : `
    <h2>${title} <small>Top ${list.length}</small></h2>
    <ol class="combos">${list.map(([ids, win, games, syn], i) => `
      <li>
        <span class="rk">${i + 1}</span>
        <span class="cav">${ids.map((id) => av(id, 'sq', true)).join('')}</span>
        <span class="cn"><b>${ids.map((id) => `<button class="bname" type="button" data-bpop="${esc(id)}">${esc(B[id]?.n)}</button>`).join(' + ')}</b>
          <span title="${n(games)} games · ${syn > 0 ? '+' : ''}${(syn || 0).toFixed(1)} points better together than apart">${together(syn, games)}${mine(ids) ? `${together(syn, games) ? ' · ' : ''}<i class="up">You have these</i>` : ''}</span></span>
        <span class="wr ${win >= 55 ? 'hi' : ''}">${pct(win)}</span>
      </li>`).join('')}</ol>`;
  return `
    ${block('Best duos', m.combos.duos)}
    ${block('Best trios', m.combos.trios)}
    <details class="legend"><summary>How are combos ranked?</summary><p><b>Combos</b> are brawlers on the same team in ${m.basis === 'masters' || m.basis === 'legendary' || m.basis === 'ranked' ? 'Legendary+ Ranked' : 'high-trophy'} games on this map, last ${DATA.window?.days ?? 14} days. <b>Win %</b> is adjusted for skill and pulled toward 50% when there are few games, like single brawlers. <b>Together</b> is how much better (or worse) the combo did than its brawlers' own results add up to: a plus means they work well together.</p></details>`;
}

const TIER_TEXT = '<b>Tiers</b> say how much more often good players win with a brawler here than with an average one: <b>S</b> +5.5 points or more (0 to 4 per map, some have none), <b>A</b> +3.5, <b>B</b> +1.5, <b>C</b> about average, <b>D</b> below.';
function legend(m, hasBans) {
  const ordNow = order === 'banned' && !hasBans ? 'score' : order;
  if (ordNow === 'curated') {
    const c = DATA.costs?.pieces;
    const measured = c && DATA.costs.n >= 20000;
    const fmt = (k, label) => (c?.[k]?.penalty ? `${label} −${c[k].penalty}` : null);
    const list = measured ? [fmt('powerLevel', 'each power level below 11'), fmt('noHypercharge', 'no hypercharge'), fmt('buffieMissing', 'each missing buffie'), fmt('noStarPower', 'no star power'), fmt('otherStarPower', 'other star power'), fmt('noGadget', 'no gadget'), fmt('otherGadget', 'other gadget'), fmt('gearMissing', 'each missing gear')].filter(Boolean) : [];
    return `<b>Curated pick</b> ranks the brawlers you own (power 9+) by how strong they are on this map with your build: what each missing piece costs comes off. ${TIER_TEXT} Inside a tier, brawlers with nothing missing come first. When your build lowers the tier, the card says what it would be fully built. Build icons in full colour are ones you have; grey ones with a red dot you don't have yet. ${measured
      ? `The costs are measured from ${DATA.costs.n.toLocaleString()} Ranked games of ${DATA.costs.players.toLocaleString()} Legendary+ players, comparing each player's games with and without the piece${list.length ? `: ${list.join(', ')} points` : ''}. Pieces that made no clear difference cost nothing.`
      : 'Until enough games are measured, the costs are estimates.'}`;
  }
  const skill = `Results are adjusted for skill: the players whose battle logs we read won ${m.topSideWin != null ? `${m.topSideWin.toFixed(0)}%` : 'most'} of these games, so each brawler is compared with how often its side usually won (50% = average).`;
  if (ordNow === 'banned') return `<b>Most banned</b> orders brawlers by how often good players ban them on this map: the ones they least want to face, and the ones you're least likely to get. ${skill}`;
  if (ordNow === 'score') return `${TIER_TEXT} <b>Score</b> is our best guess at each brawler's win rate here. It starts from how often good players pick${hasBans ? ' or ban' : ''} it on this map and moves toward its actual results as games add up, with weights fitted from the data. ${skill}`;
  if (ordNow === 'win') return `<b>Win rate</b> uses results only: few games are pulled toward 50% so luck can't put a brawler on top. ${skill}`;
  return `<b>Most picked</b> orders brawlers by how often these players chose them here. Popular brawlers are safe meta picks, but they don't always win the most. ${skill}`;
}

// ---------- upgrades: what to spend coins and power points on (see advisor.js) ----------
const upView = $('#upView');
const PRESETS = [['A little', 3000, 1000], ['A few weeks', 12000, 4000], ['A big stash', 30000, 12000]];
const parseAmount = (s) => Math.min(9999999, Math.max(0, parseInt(String(s).replace(/[^0-9]/g, ''), 10) || 0));
let WALLET = (() => { try { const w = JSON.parse(store.get('wallet') || 'null'); return w && Number.isFinite(w.c) ? w : null; } catch { return null; } })();
let upCache = null; // chains for the current player + data
function upChains() {
  const key = `${PLAYER?.tag}|${PLAYER?.fetchedAt}|${DATA.generatedAt}|${(DATA.buffies || []).length}`;
  if (upCache?.key !== key) {
    const maps = MAPS.filter((m) => m.ranked && rowsOf(m).length);
    const builds = Object.fromEntries(Object.entries(DATA.brawlers).map(([id, b]) => [id, b.b || {}]));
    const names = Object.fromEntries(Object.entries(DATA.items || {}).map(([id, it]) => [id, it.n]));
    upCache = { key, maps, ...upgradeChains(me(), maps, builds, costsFrom(DATA.costs), names) };
  }
  return upCache;
}
const KIND = { gadget: 'Gadget', starPower: 'Star power', gear: 'Gear' };
function upSteps(chain, from, to) {
  const out = [];
  let pw = null; // merge back-to-back power steps: "Power 8 → 11"
  const flush = () => { if (pw) { out.push(`<li class="up-step pw">Power <b>${pw[0]} → ${pw[1]}</b></li>`); pw = null; } };
  let bf = null; // merge buffie steps: "2 Buffies · ~5 pulls"
  const flushB = () => {
    if (!bf) return;
    const p = Math.round(bf.pulls);
    out.push(`<li class="up-step" title="Claw Machine: every pull gives a random Buffie you don't have yet, from the 3 brawlers in that machine. About ${p} pull${p > 1 ? 's' : ''} on average (2,000 power points and 1,000 coins each); the other Buffies you get power up those brawlers.">${bf.n} Buffie${bf.n > 1 ? 's' : ''} <span class="k">· ~${p} pull${p > 1 ? 's' : ''}</span></li>`);
    bf = null;
  };
  for (const st of chain.slice(from, to + 1)) {
    if (st.kind === 'power') { flushB(); const [, a, b] = st.label.match(/(\d+)\D+(\d+)/); pw = pw ? [pw[0], b] : [a, b]; continue; }
    flush();
    const it = st.item != null && DATA.items?.[st.item];
    const icon = it?.img ? `<img src="${esc(it.img)}" alt="" loading="lazy">` : '';
    // buffies come from the Claw Machine: random, so back-to-back buffie steps merge into one chip
    if (st.kind === 'buffie') { bf = bf ? { n: bf.n + 1, pulls: bf.pulls + st.pulls } : { n: 1, pulls: st.pulls }; continue; }
    flushB();
    out.push(`<li class="up-step">${icon}${KIND[st.kind] ? `<span class="k">${KIND[st.kind]}</span> ${esc(st.label === KIND[st.kind] ? '' : st.label)}` : esc(st.label)}</li>`);
  }
  flush(); flushB();
  return `<ul class="up-steps" aria-label="What to buy">${out.join('')}</ul>`;
}
// Plain-language reason, from where the brawler lands in your top 3 after the package.
function upWhy(id, chain, from, to, maps) {
  const own = PLAYER.brawlers.find((b) => Number(b.id) === Number(id));
  const top = chain[to].top;
  const byMode = {};
  for (const [mi] of top) { const m = maps[mi]; const r = rowsOf(m).find((x) => Number(x[0]) === Number(id)); (byMode[m.mode] ||= []).push(r ? r[2] : 50); }
  const modes = Object.entries(byMode).sort((a, b) => b[1].length - a[1].length).slice(0, 2)
    .map(([mode]) => `<b>${esc(mode)}</b>`);
  const out = [];
  if (own && own.power < 9 && from === 0) out.push(`Gets it to power 9, so Curated pick can use it.`);
  if (top.length) out.push(`A top pick for you on <b>${top.length}</b> Ranked map${top.length > 1 ? 's' : ''}, best in ${modes.join(' and ')}.`);
  let big = null;
  for (let k = from; k <= to; k++) if (!big || chain[k].gain > big.gain) big = chain[k];

  return out.join(' ');
}
// Plain-word size of an upgrade's effect (the exact points are in the tooltip).
const boost = (g) => (g >= 0.5 ? 'Big boost' : g >= 0.2 ? 'Good boost' : 'Small boost');
const upOpen = new Set(); // brawler ids whose map list is open (kept when coming back)
document.addEventListener('toggle', (e) => { const d = e.target; if (d.matches?.('details.up-maps[data-id]')) d.open ? upOpen.add(d.dataset.id) : upOpen.delete(d.dataset.id); }, true);
function upCard(p, rank, maxGain, U) {
  const chain = U.chains[p.id], b = DATA.brawlers[p.id] || { n: '?' };
  const own = PLAYER.brawlers.find((x) => Number(x.id) === Number(p.id));
  const top = [...chain[p.to].top].sort((x, y) => x[1] - y[1]);
  return `<li class="up-card">
    ${rank ? `<span class="up-rank" aria-hidden="true">${rank}</span>` : ''}
    ${av(p.id, 'sq up-av', true)}
    <div class="up-main">
      <div class="up-head">
        <h3 class="up-name"><button class="bname" type="button" data-bpop="${esc(p.id)}">${esc(b.n)}</button> <span class="up-now">${cls(p.id)} power ${own?.power ?? '?'} now</span></h3>
        <p class="up-cost">${p.pp ? `<span class="pp">${n(p.pp)}<span class="sr"> power points</span></span>` : ''}<span class="coin">${n(p.coins)}<span class="sr"> coins</span></span></p>
      </div>
      ${upSteps(chain, p.from, p.to)}
      <p class="up-why">${upWhy(p.id, chain, p.from, p.to, U.maps)}</p>
      <div class="up-impact"><span class="up-bar" aria-hidden="true"><i style="width:${Math.max(4, (100 * p.gain) / maxGain).toFixed(0)}%"></i></span><span class="up-gain" title="+${p.gain.toFixed(2)} points to your average top-3 pick on Ranked maps">${boost(p.gain)}</span></div>
      ${top.length ? `<details class="up-maps" data-id="${esc(p.id)}"${upOpen.has(String(p.id)) ? ' open' : ''}><summary>Where it helps</summary><ul>${top.map(([mi, r]) => { const m = U.maps[mi]; return `<li><a href="#m-${esc(m.id)}"><span class="dot" style="background:${esc(m.modeColor || '#888')}"></span><span class="mn">${esc(m.name)}</span><span class="r">${r === 1 ? 'Your best' : `Your #${r}`}</span></a></li>`; }).join('')}</ul></details>` : ''}
    </div>
  </li>`;
}
function renderUpgrades() {
  const body = $('#upBody');
  if (!PLAYER) {
    body.innerHTML = `<div class="prompt"><p>Add your player tag and we'll look at the brawlers you own and how built up they are. Nothing is shared: it's saved on this device only.</p><button class="btn" id="upLinkTag" type="button">Add your player tag</button></div>`;
    $('#upLinkTag').addEventListener('click', openAcct);
    return;
  }
  const U = upChains();
  if (!U.maps.length) { body.innerHTML = '<p class="empty">No Ranked map data yet. Check back after the next stats update.</p>'; return; }
  body.innerHTML = `
    <form class="up-wallet" id="upWallet" novalidate>
      <div class="up-fields">
        <div class="up-field"><label for="upPP"><span class="pp"></span>Power points</label><input id="upPP" inputmode="numeric" autocomplete="off" placeholder="0" aria-describedby="upHint"></div>
        <div class="up-field"><label for="upCoins"><span class="coin"></span>Coins</label><input id="upCoins" inputmode="numeric" autocomplete="off" placeholder="0" aria-describedby="upHint"></div>
      </div>
      <p class="up-hint" id="upHint">Shown at the top of the game's home screen.</p>
      <div class="up-presets" role="group" aria-label="Example amounts">${PRESETS.map(([l, c, p]) => `<button type="button" class="chip" data-c="${c}" data-p="${p}">${l}</button>`).join('')}</div>
    </form>
    <section class="up-summary" id="upSummary" aria-live="polite" aria-atomic="true"></section>
    <div id="upPlan"></div>
    <details class="legend"><summary>How are these picked?</summary>
      <p>For each current Ranked map, your Curated pick takes your brawlers at power 9 or higher and subtracts points for what's missing from their build. An upgrade is worth how much it raises your <b>top 3 picks</b>, averaged over all ${U.maps.length} Ranked maps, so a brawler that's strong on many maps and nearly finished comes first. Upgrades are grouped per brawler, because power 10 → 11 only pays off after the earlier steps.</p>
      <p>The plan takes the best value per coin that fits what you have, then the next, until nothing fits. A power point counts as half a coin when comparing value. ${(DATA.costs?.n ?? 0) >= 20000 ? 'The points each missing piece costs are measured from Ranked games.' : 'The points each missing piece costs are estimates until enough Ranked games are measured.'}</p>
      <p>Prices: power 1 → 11 costs 3,740 power points and 7,765 coins in total; gadget 1,000 coins; star power 2,000; gear 1,000; hypercharge 5,000; buffie: a Claw Machine pull (2,000 power points and 1,000 coins) gives a random Buffie you don't have yet from the machine's 3 brawlers, so we count the average number of pulls it takes (e.g. 2.5 per Buffie when all 9 are left). Only some brawlers have Buffies.</p>
    </details>`;
  const ci = $('#upCoins'), pi = $('#upPP');
  if (WALLET) { ci.value = n(WALLET.c); pi.value = n(WALLET.p); }
  let t = null;
  const update = (now = false) => {
    WALLET = ci.value === '' && pi.value === '' ? null : { c: parseAmount(ci.value), p: parseAmount(pi.value) };
    store.set('wallet', WALLET ? JSON.stringify(WALLET) : '');
    clearTimeout(t);
    if (now) upPlan(U); else t = setTimeout(() => upPlan(U), 250); // don't announce every keystroke
  };
  for (const el of [ci, pi]) {
    el.addEventListener('input', () => update());
    el.addEventListener('blur', () => { if (el.value !== '') el.value = n(parseAmount(el.value)); });
  }
  $('#upWallet').addEventListener('submit', (e) => { e.preventDefault(); update(true); });
  body.querySelectorAll('.up-presets .chip').forEach((b) => b.addEventListener('click', () => { ci.value = n(+b.dataset.c); pi.value = n(+b.dataset.p); update(true); }));
  upPlan(U);
}
function upPlan(U) {
  const sum = $('#upSummary'), out = $('#upPlan');
  document.querySelectorAll('.up-presets .chip').forEach((b) => b.setAttribute('aria-pressed', String(!!WALLET && +b.dataset.c === WALLET.c && +b.dataset.p === WALLET.p)));
  if (!Object.keys(U.chains).length) {
    sum.innerHTML = '<p class="up-big">Nothing left to upgrade</p><p>Every brawler of yours that matters on the current Ranked maps is fully built.</p>';
    out.innerHTML = '';
    return;
  }
  if (!WALLET) {
    // no amounts yet: show the best-value upgrades on the account
    const best = makePlan(U.chains, Infinity, Infinity, 5);
    const maxG = Math.max(0.01, ...best.list.map((x) => x.gain));
    sum.innerHTML = `<p>Add what you've saved, or tap an example, to get a plan that fits.</p>`;
    out.innerHTML = `<h2>Best value on your account <small>top 5</small></h2><ol class="up-list">${best.list.map((p, i) => upCard(p, i + 1, maxG, U)).join('')}</ol>`;
    return;
  }
  const plan = makePlan(U.chains, WALLET.c, WALLET.p);
  const gain = plan.list.reduce((s, x) => s + x.gain, 0);
  // other brawlers only: the plan's own brawlers already have a card
  const inPlan = new Set(plan.list.map((x) => x.id));
  const later = saveUpFor(Object.fromEntries(Object.entries(U.chains).filter(([id]) => !inPlan.has(id))), plan);
  const maxG = Math.max(0.01, ...plan.list.map((x) => x.gain), ...later.map((x) => x.gain));
  const spentC = WALLET.c - plan.coinsLeft, spentP = WALLET.p - plan.ppLeft;
  sum.innerHTML = plan.list.length
    ? `<p class="up-big" title="Your average top-3 pick on Ranked maps: ${U.strength.toFixed(1)} → ${(U.strength + gain).toFixed(1)}">${plan.list.length} upgrade${plan.list.length > 1 ? 's' : ''} for you <span class="up-up">${boost(gain)}</span></p>
       <div class="up-meter" aria-hidden="true"><i style="width:${WALLET.c ? ((100 * spentC) / WALLET.c).toFixed(0) : 0}%"></i></div>
       <p class="up-spent">Uses ${n(spentP)} / ${n(WALLET.p)} power points · ${n(spentC)} / ${n(WALLET.c)} coins</p>`
    : `<p class="up-big">Nothing fits yet</p><p>Here's what to save up for.</p>`;
  out.innerHTML = `${plan.list.length ? `<h2>Your plan <small>best value first</small></h2><ol class="up-list">${plan.list.map((p, i) => upCard(p, i + 1, maxG, U)).join('')}</ol>` : ''}
    ${later.length ? `<h2>Worth saving up for</h2><ul class="up-list later">${later.map((p) => upCard(p, 0, maxG, U)).join('')}</ul>` : ''}`;
}

// ---------- account (player tag -> Worker -> the player's brawlers) ----------
function renderAcct() {
  const b = $('#acctBtn');
  b.hidden = !API_BASE;
  b.innerHTML = PLAYER ? `<span class="dotok"></span><span class="an">${esc(PLAYER.name)}</span>` : 'Add player tag';
  b.title = PLAYER ? `Linked: ${PLAYER.tag}` : 'Add your player tag for Curated pick';
}
// Modal dialog per the WAI-ARIA dialog pattern: focus moves in, Tab stays inside,
// Escape closes, and focus goes back to what opened it.
let acctOpener = null;
function openAcct(e) {
  hideTip();
  // Safari doesn't focus a tapped button, so take the opener from the click
  acctOpener = e?.currentTarget instanceof HTMLElement ? e.currentTarget : document.activeElement;
  const d = $('#acctBox');
  $('#tagIn').value = PLAYER?.tag || '';
  acctMsg('');
  $('#acctRemove').hidden = !PLAYER;
  d.hidden = false;
  $('#tagIn').focus();
}
function closeAcct() {
  $('#acctBox').hidden = true;
  // the opener may have been re-rendered away; fall back to the header button
  const back = acctOpener?.isConnected && !acctOpener.closest('[hidden]') ? acctOpener : $('#acctBtn');
  acctOpener = null;
  back?.focus();
}
// invalid: the message is about what was typed (marks the input for screen readers)
function acctMsg(text, invalid = false) {
  $('#acctMsg').textContent = text;
  const i = $('#tagIn');
  if (invalid) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
}
async function loadPlayer(raw, quiet = false) {
  const tag = normalizeTag(raw);
  if (!tag) { acctMsg('That doesn\'t look like a player tag. It\'s under your name in your in-game profile, like #2PP0Y8LQ.', true); return false; }
  if (!quiet) acctMsg('Looking up your brawlers…');
  let r, body;
  try {
    r = await fetch(`${API_BASE}/player/${encodeURIComponent('#' + tag)}`, { signal: AbortSignal.timeout(10000) });
    body = await r.json().catch(() => ({}));
  } catch { r = null; }
  if (!r || !r.ok) {
    if (quiet) return false;
    acctMsg(r?.status === 404 ? `No player found for #${tag}. Check the tag in your in-game profile.`
      : r?.status === 503 ? 'The game API is busy. Try again in a minute.'
      : 'Player lookup is unavailable right now. Try again later.', r?.status === 404);
    return false;
  }
  PLAYER = body;
  store.set('player', JSON.stringify(PLAYER));
  if (!quiet) { order = 'curated'; store.set('order', order); closeAcct(); }
  renderAcct();
  route();
  return true;
}
$('#acctBtn').addEventListener('click', openAcct);
$('#acctForm').addEventListener('submit', (e) => { e.preventDefault(); loadPlayer($('#tagIn').value); });
$('#acctCancel').addEventListener('click', closeAcct);
$('#acctRemove').addEventListener('click', () => {
  PLAYER = null;
  store.set('player', '');
  if (order === 'curated') { order = 'score'; store.set('order', order); }
  closeAcct(); renderAcct(); route();
});
// Which modal dialog is open, if any (account box first: it can open over the brawler card).
const openModal = () => (!$('#acctBox').hidden ? $('#acctBox') : !$('#bpop').hidden ? $('#bpop') : null);
document.addEventListener('keydown', (e) => {
  const d = openModal();
  if (!d) return;
  if (e.key === 'Escape') { e.preventDefault(); d.id === 'acctBox' ? closeAcct() : hidePop(true); return; }
  if (e.key !== 'Tab') return;
  const f = [...d.querySelectorAll('input, button, a[href], [tabindex="0"]')].filter((x) => !x.hidden && !x.disabled && x.offsetParent !== null);
  const first = f[0], last = f[f.length - 1];
  if (!d.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

// ---------- build tooltips (hover, focus, or tap), kept inside the screen ----------
const tipEl = Object.assign(document.createElement('div'), { className: 'tip', hidden: true });
tipEl.setAttribute('role', 'tooltip');
document.querySelector('main').append(tipEl); // inside a landmark (fixed position, so placement is unaffected)
let tipFor = null;
let tipAt = 0;
function showTip(el) {
  tipFor = el;
  tipAt = Date.now();
  tipEl.textContent = el.dataset.tip;
  tipEl.hidden = false;
  const r = el.getBoundingClientRect();
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const x = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  const y = r.top - h - 6 >= 8 ? r.top - h - 6 : r.bottom + 6;
  tipEl.style.left = `${x}px`;
  tipEl.style.top = `${y}px`;
}
const hideTip = () => { tipEl.hidden = true; tipFor = null; };
// Hover only for a real mouse: on touch screens a tap opens it and a tap elsewhere closes it.
document.addEventListener('pointerover', (e) => { const b = e.pointerType === 'mouse' && e.target.closest?.('.bi'); if (b) showTip(b); });
document.addEventListener('pointerout', (e) => { if (e.pointerType === 'mouse' && e.target.closest?.('.bi')) hideTip(); });
document.addEventListener('focusin', (e) => { const b = e.target.closest?.('.bi'); if (b) showTip(b); });
document.addEventListener('focusout', (e) => { if (e.target.closest?.('.bi')) hideTip(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('.bi');
  if (b && b !== tipFor) showTip(b); else if (!b) hideTip();
});
// Hide on real scrolling, not the small scroll the browser does when focusing the icon.
window.addEventListener('scroll', () => { if (Date.now() - tipAt > 500) hideTip(); }, { passive: true });

// ---------- routing ----------
// Map pages are #m-<id> (older links #/m/<id> still work).
function currentId() {
  const h = location.hash.match(/^#(?:m-|\/m\/)(.+)$/);
  return h ? decodeURIComponent(h[1]) : null;
}
// In-app history, so "back" returns where you came from (Upgrades -> map -> back = Upgrades, at the
// same scroll spot) instead of always home. Each entry: { h: hash, y: scroll, pop: brawler card open }.
let nav = (() => { try { const v = JSON.parse(sessionStorage.getItem('nav') || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })();
let pendingScroll = 0; // where route() should scroll after a navigation (null = stay put)
let pendingPop = null; // brawler card to reopen after going back
const saveNav = () => { try { sessionStorage.setItem('nav', JSON.stringify(nav.slice(-30))); } catch { /* private mode */ } };
function trackNav() {
  const h = location.hash || '#';
  const top = nav[nav.length - 1];
  if (top?.h === h) { pendingScroll = top.y || 0; } // reload
  else if (nav[nav.length - 2]?.h === h) { nav.pop(); pendingScroll = nav[nav.length - 1].y || 0; pendingPop = nav[nav.length - 1].pop ?? null; } // back
  else { nav.push({ h, y: 0 }); pendingScroll = 0; }
  if (nav.length) delete nav[nav.length - 1].pop;
  saveNav();
}
let scrollSave = null;
window.addEventListener('scroll', () => {
  clearTimeout(scrollSave);
  scrollSave = setTimeout(() => { if (nav.length) { nav[nav.length - 1].y = Math.round(scrollY); saveNav(); } }, 120);
}, { passive: true });
// Label and target for the back link: the previous screen in this visit, or home.
function backTarget() {
  const prev = nav[nav.length - 2]?.h;
  if (!prev) return { label: 'Home', inApp: false };
  if (prev === '#' || prev === '') return { label: 'Home', inApp: true };
  if (prev === '#upgrades') return { label: 'Upgrades', inApp: true };
  if (prev === '#updates') return { label: 'Balance changes', inApp: true };
  if (prev === '#method') return { label: 'How we rank', inApp: true };
  const b = prev.match(/^#b-(\d+)$/)?.[1];
  if (b && DATA.brawlers[b]) return { label: DATA.brawlers[b].n, inApp: true };
  const m = prev.match(/^#m-(.+)$/)?.[1];
  const mm = m && mapsById.get(decodeURIComponent(m));
  if (mm) return { label: mm.name, inApp: true };
  return { label: 'Home', inApp: false };
}
const backLink = () => `<a class="back" href="#" data-back>← ${esc(backTarget().label)}</a>`;
function goBack() {
  if (backTarget().inApp) history.back(); else location.hash = '';
}
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('[data-back]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  goBack();
});

let lastBrawler = null;
function route() {
  const scrollTo = pendingScroll;
  pendingScroll = null;
  const reopen = pendingPop;
  pendingPop = null;
  const afterRender = () => {
    if (scrollTo != null) window.scrollTo(0, scrollTo);
    if (reopen) openPop(reopen);
  };
  requestAnimationFrame(() => { const r = q.getBoundingClientRect(); fab.classList.toggle('away', !searchView.hidden && r.bottom > 0 && r.top < innerHeight); });
  const id = currentId();
  const map = id && mapsById.get(id);
  const bid = location.hash.match(/^#b-(\d+)$/)?.[1];
  upView.hidden = true;
  const onUp = location.hash === '#upgrades', onUpd = location.hash === '#updates';
  if (onUpd) $('#updLink').setAttribute('aria-current', 'page'); else $('#updLink').removeAttribute('aria-current');
  if (onUp) $('#upLink').setAttribute('aria-current', 'page'); else $('#upLink').removeAttribute('aria-current');
  if (onUp) {
    renderUpgrades();
    upView.hidden = false;
    mapView.hidden = true;
    searchView.hidden = true;
    document.title = 'Upgrades · Brawl Picks';
  } else if (location.hash === '#method') {
    renderMethod();
    mapView.hidden = false;
    searchView.hidden = true;
    document.title = 'How we rank · Brawl Picks';
  } else if (onUpd) {
    renderUpdates();
    mapView.hidden = false;
    searchView.hidden = true;
    document.title = 'Balance changes · Brawl Picks';
  } else if (bid && DATA.brawlers[bid]) {
    if (bid !== lastBrawler) { bShowAll = false; lastBrawler = bid; }
    renderBrawler(bid);
    mapView.hidden = false;
    searchView.hidden = true;
    document.title = `${DATA.brawlers[bid].n} · Brawl Picks`;
  } else if (map) {
    renderMap(map);
    mapView.hidden = false;
    searchView.hidden = true;
    document.title = `${map.name} · Brawl Picks`;
  } else {
    mapView.hidden = true;
    searchView.hidden = false;
    document.title = 'Brawl Picks';
    renderLive();
    renderUpdBanner();
    renderResults();
    if (matchMedia('(pointer: fine)').matches && scrollTo === 0 && !reopen) q.focus({ preventScroll: true });
  }
  $('#upBack').innerHTML = `← ${esc(backTarget().label)}`;
  afterRender();
}

function openBrawler(id) {
  location.hash = `#b-${id}`;
  q.blur();
}
function open(id) {
  location.hash = `#m-${encodeURIComponent(id)}`;
  q.blur();
}

// ---------- events ----------
// Clear button at the right of the search box (the browser's own one differs per browser).
const qClear = $('#qClear');
const syncClear = () => { qClear.hidden = !q.value; $('#kbdHint').hidden = !!q.value; };
qClear.addEventListener('click', () => { q.value = ''; sel = 0; syncClear(); renderResults(); q.focus(); });
q.addEventListener('input', () => { sel = 0; syncClear(); renderResults(); });
q.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSel(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSel(-1); }
  else if (e.key === 'Enter' && shown[sel]) { e.preventDefault(); shown[sel].brawler ? openBrawler(shown[sel].brawler) : open(shown[sel].id); }
  else if (e.key === 'Escape') { q.value = ''; sel = 0; syncClear(); renderResults(); }
});
q.addEventListener('focus', () => q.select());
$('#moreMaps').addEventListener('click', () => { showOthers = !showOthers; renderResults(); });
results.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id], li[data-b]');
  if (li?.dataset.b) openBrawler(li.dataset.b); else if (li) open(li.dataset.id);
});
$('#chips').addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c) return;
  if (c.dataset.f) { rankedOnly = !rankedOnly; store.set('rankedOnly', rankedOnly ? '1' : '0'); }
  else modeFilter = modeFilter === c.dataset.mode ? null : c.dataset.mode;
  renderChips();
  sel = 0;
  renderResults();
});
// Jump to search from anywhere: "/" or Ctrl+K / Cmd+K, or the floating search button.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const shortcut = isMac ? '⌘K' : 'Ctrl+K';
function goSearch() {
  hideTip();
  if (searchView.hidden) { location.hash = ''; trackNav(); route(); } // now, so phones open the keyboard
  window.scrollTo(0, 0);
  q.focus(); // inside the tap/keypress, so phones open the keyboard
  q.select();
}
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || openModal()) return; // dialogs handle their own keys
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); goSearch(); }
  else if (e.key === '/' && !typing) { e.preventDefault(); goSearch(); }
  else if (e.key === 'Escape' && (!mapView.hidden || !upView.hidden) && !typing) goBack();
});
const fab = $('#searchFab');
// No floating search button while the search box itself is on screen.
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([en]) => fab.classList.toggle('away', en.isIntersecting && !searchView.hidden)).observe(q);
}
fab.title = `Search maps and brawlers (/ or ${shortcut})`;
// Out of the way while reading: hide the floating button when scrolling down, show it again on the
// way back up (it would otherwise sit on top of ranks and prices near the bottom-right).
let fabY = scrollY;
window.addEventListener('scroll', () => {
  const y = scrollY;
  if (y > fabY + 8 && y > 120) fab.classList.add('hide');
  else if (y < fabY - 8 || y <= 120) fab.classList.remove('hide');
  if (Math.abs(y - fabY) > 8) fabY = y;
}, { passive: true });
fab.addEventListener('click', goSearch);
$('#kbdHint').textContent = isMac ? '⌘K' : '/';

// One-time tip about the shortcut (computers only).
function maybeShowTip() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches || store.get('searchTipSeen') === '1') return;
  const d = $('#searchTip');
  $('#tipKeys').innerHTML = `<kbd>/</kbd> or <kbd>${shortcut}</kbd>`;
  d.hidden = false;
  const ok = $('#tipOk');
  ok.focus();
  ok.addEventListener('click', () => { d.hidden = true; store.set('searchTipSeen', '1'); q.focus(); }, { once: true });
}
setTimeout(maybeShowTip, 1200);
window.addEventListener('hashchange', () => { hidePop(false, true); trackNav(); route(); });
window.addEventListener('popstate', () => { if (!history.state?.bpop) hidePop(true, true); });

load();
