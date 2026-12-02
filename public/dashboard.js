// rezcord.shelf dashboard: collection + listening stats, listen editing, cover picker.
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const imgSrc = (u) => (!u ? '' : u.startsWith('/') ? u : `/api/img?u=${encodeURIComponent(u)}`);
const artUrl = (x, k) => x.art?.[k] || (k === 'th' ? x.thumb || x.cover : x.cover);
const cleanArtist = (a) => (a || '').replace(/\*/g, '').replace(/\s\(\d+\)/g, '');
const sortKey = (s) => (s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/^(the|a|an)\s+/i, '').toLowerCase();
const SOURCE = { itunes: 'Apple Music', deezer: 'Deezer', discogs: 'Discogs' };
const X_ICON = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg>';

const state = { collection: [], wantlist: [], byId: new Map(), listens: {}, view: 'overview', expanded: new Set(), lq: '', playedOnly: false, coverFilter: 'all' };

// ====================================================================== data
async function load() {
  const [lib, listens, me] = await Promise.all([
    fetch('/api/library').then((r) => r.json()),
    fetch('/api/listens').then((r) => r.json()),
    fetch('/api/me').then((r) => r.json()).catch(() => ({ admin: false })),
  ]);
  state.admin = !!me.admin;
  document.body.classList.toggle('admin', state.admin);
  state.collection = lib.collection || [];
  state.wantlist = lib.wantlist || [];
  state.byId = new Map([...state.wantlist, ...state.collection].map((x) => [x.id, x]));
  state.listens = listens || {};
  state.artPending = lib.artPending || 0;
}
const listensOf = (id) => state.listens[id] || [];

async function api(url, method = 'GET', body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

let toastTimer = 0;
function toast(msg, action) {
  const t = $('#toast');
  $('#toastText').textContent = msg;
  const b = $('#toastAction');
  b.hidden = !action;
  b.textContent = action?.label || '';
  b.onclick = action ? () => { action.fn(); t.hidden = true; } : null;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 5000 : 3000);
}

// ==================================================================== charts
// Column chart: one series, rounded data-ends anchored to the baseline, 2px gaps,
// recessive grid, hover/tap tooltip.
function niceMax(v) {
  if (v <= 4) return Math.max(1, Math.ceil(v));
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}
function barPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
// Charts are drawn at their real pixel width (so text stays 11px on a phone):
// columnChart() returns a slot; drawCharts() measures each slot and fills it.
const chartData = new Map();
let chartSeq = 0;
function columnChart(data, opts = {}) {
  const key = `c${chartSeq++}`;
  chartData.set(key, { data, opts });
  return `<div class="chart-slot" data-chart="${key}" style="min-height:${opts.height || 150}px"></div>`;
}
function drawCharts() {
  document.querySelectorAll('.chart-slot').forEach((slot) => {
    const c = chartData.get(slot.dataset.chart);
    if (c && slot.clientWidth) slot.innerHTML = columnSvg(c.data, { ...c.opts, width: slot.clientWidth });
  });
}
let resizeT = 0;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(drawCharts, 120); });

function columnSvg(data, { height = 150, labelEvery = 1, aria = '', width = 600 } = {}) {
  const W = width, padL = 26, padB = 20, padT = 6, H = height;
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const plotH = H - padB - padT, colW = (W - padL) / data.length, gap = Math.min(2, colW * 0.15);
  const y = (v) => padT + plotH - (v / max) * plotH;
  let g = '';
  for (const v of [0, max / 2, max]) {
    if (v !== Math.round(v) && v !== 0) continue;
    g += `<line class="${v === 0 ? 'base' : 'grid'}" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/>`;
    g += `<text x="${padL - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  }
  data.forEach((d, i) => {
    const x = padL + i * colW + gap / 2, w = colW - gap;
    g += `<rect class="bar-hit" x="${padL + i * colW}" y="${padT}" width="${colW}" height="${plotH}" data-tip="${esc(d.tip ?? `${d.label}: ${d.value}`)}"/>`;
    if (d.value > 0) g += `<path class="bar" d="${barPath(x, y(d.value), w, plotH + padT - y(d.value), 4)}"/>`;
    if (i % labelEvery === 0 && d.axis !== '') g += `<text x="${padL + i * colW + colW / 2}" y="${H - 5}" text-anchor="middle">${esc(d.axis ?? d.label)}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${g}</svg>`;
}
function hbars(rows, { img = false } = {}) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="hbars">${rows.map((r) => `
    <div class="hbar ${img ? 'with-img' : ''}">
      ${img ? `<img src="${esc(imgSrc(r.img))}" alt="" loading="lazy">` : ''}
      <div class="lab">${esc(r.label)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</div>
      <div class="track"><div class="fill" style="width:${(r.value / max) * 100}%"></div></div>
      <div class="val">${r.value}</div>
    </div>`).join('')}</div>`;
}

// tooltip for every chart on the page
{
  const tip = $('#tip');
  let hideT = 0;
  const show = (e) => {
    const hit = e.target.closest?.('.bar-hit');
    document.querySelectorAll('.chart .hl').forEach((n) => n.classList.remove('hl'));
    if (!hit) { tip.hidden = true; return; }
    hit.nextElementSibling?.classList?.contains('bar') && hit.nextElementSibling.classList.add('hl');
    const r = hit.getBoundingClientRect();
    tip.innerHTML = esc(hit.dataset.tip).replace(/^([^:]+):/, '<b>$1</b>:');
    tip.style.left = `${Math.min(window.innerWidth - 70, Math.max(70, r.left + r.width / 2))}px`;
    tip.style.top = `${r.top + 24}px`;
    tip.hidden = false;
    clearTimeout(hideT);
    if (e.pointerType === 'touch') hideT = setTimeout(() => { tip.hidden = true; }, 1800);
  };
  document.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') show(e); });
  document.addEventListener('pointerdown', show);
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
}

// ================================================================== overview
function startOfWeek(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
const fmtDay = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function renderOverview() {
  const col = state.collection;
  const events = Object.entries(state.listens).flatMap(([id, arr]) => arr.map((t) => ({ id: Number(id), t: new Date(t) })));
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const thisMonth = events.filter((e) => e.t >= monthStart).length;
  const played = col.filter((x) => listensOf(x.id).length).length;
  const pct = col.length ? Math.round((played / col.length) * 100) : 0;
  const tiles = [
    ['Records', col.length, `${state.wantlist.length} on wishlist`],
    ['Listens', events.length, `${thisMonth} this month`],
    ['Played', `${pct}%`, `${played} of ${col.length} records`],
    ['Albums logged', Object.keys(state.listens).length, events.length ? `last ${fmtDay(new Date(Math.max(...events.map((e) => e.t))))}` : 'none yet'],
  ];

  // listens per week, last 16 weeks
  const w0 = startOfWeek(now);
  const weeks = Array.from({ length: 16 }, (_, i) => { const d = new Date(w0); d.setDate(d.getDate() - (15 - i) * 7); return d; });
  const perWeek = weeks.map((d, i) => {
    const end = new Date(d); end.setDate(end.getDate() + 7);
    const value = events.filter((e) => e.t >= d && e.t < end).length;
    return { label: `Week of ${fmtDay(d)}`, value, axis: i % 4 === 0 ? fmtDay(d) : '' };
  });
  // hour of day / day of week (local time)
  const hours = Array.from({ length: 24 }, (_, h) => {
    const name = new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
    return { label: name, value: events.filter((e) => e.t.getHours() === h).length, axis: h % 6 === 0 ? name : '' };
  });
  const dayNames = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(undefined, { weekday: 'short' })); // 2024-01-01 is a Monday
  const days = dayNames.map((name, i) => ({ label: name, value: events.filter((e) => (e.t.getDay() + 6) % 7 === i).length }));

  const counts = [...new Set(events.map((e) => e.id))].map((id) => ({ id, n: listensOf(id).length })).sort((a, b) => b.n - a.n);
  const topAlbums = counts.slice(0, 8).map(({ id, n }) => {
    const x = state.byId.get(id);
    return { label: x?.title || `Release ${id}`, sub: cleanArtist(x?.artist), value: n, img: x ? artUrl(x, 'th') : '' };
  });
  const byArtist = new Map();
  for (const { id, n } of counts) { const a = cleanArtist(state.byId.get(id)?.artist) || 'Unknown'; byArtist.set(a, (byArtist.get(a) || 0) + n); }
  const topArtists = [...byArtist].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, value]) => ({ label, value }));

  const genres = new Map();
  for (const x of col) for (const g of x.genres || []) genres.set(g, (genres.get(g) || 0) + 1);
  const genreRows = [...genres].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, value]) => ({ label, value }));
  const styles = new Map();
  for (const x of col) for (const s of x.styles || []) styles.set(s, (styles.get(s) || 0) + 1);
  const styleRows = [...styles].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, value]) => ({ label, value }));

  // records added per month, last 18 months
  const months = Array.from({ length: 18 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - 17 + i, 1));
  const growth = months.map((m, i) => {
    const end = new Date(m.getFullYear(), m.getMonth() + 1, 1);
    const value = col.filter((x) => x.addedAt && new Date(x.addedAt) >= m && new Date(x.addedAt) < end).length;
    return { label: m.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }), value, axis: i % 3 === 0 ? m.toLocaleDateString(undefined, { month: 'short' }) : '' };
  });

  // records by decade of original release
  const yearOf = (x) => x.originalYear || x.year || null;
  const decs = col.map(yearOf).filter(Boolean).map((y) => Math.floor(y / 10) * 10);
  const decades = decs.length ? Array.from({ length: (Math.max(...decs) - Math.min(...decs)) / 10 + 1 }, (_, i) => {
    const d = Math.min(...decs) + i * 10;
    return { label: `${d}s`, value: decs.filter((x) => x === d).length, axis: `’${String(d).slice(2)}` };
  }) : [];

  const unplayed = col.filter((x) => !listensOf(x.id).length).sort((a, b) => sortKey(a.artist).localeCompare(sortKey(b.artist)));
  const noListens = '<p class="empty-note">Log listens from the main view (the headphones button) to see this.</p>';

  $('#view-overview').innerHTML = `
    <div class="tiles">${tiles.map(([k, v, s]) => `<div class="tile"><div class="k">${k}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`).join('')}</div>
    <div class="card"><h2>Listening activity</h2><div class="sub">Listens per week, last 16 weeks</div>
      ${events.length ? columnChart(perWeek, { aria: 'Listens per week' }) : noListens}</div>
    <div class="two">
      <div class="card"><h2>Time of day</h2><div class="sub">When you put a record on</div>
        ${events.length ? columnChart(hours, { height: 130, aria: 'Listens by hour of day' }) : noListens}</div>
      <div class="card"><h2>Day of week</h2><div class="sub">Listens per weekday</div>
        ${events.length ? columnChart(days, { height: 130, aria: 'Listens by day of week' }) : noListens}</div>
    </div>
    <div class="two">
      <div class="card"><h2>Most played</h2><div class="sub">Albums by listen count</div>
        ${topAlbums.length ? hbars(topAlbums, { img: true }) : noListens}</div>
      <div class="card"><h2>Top artists</h2><div class="sub">Listens per artist</div>
        ${topArtists.length ? hbars(topArtists) : noListens}</div>
    </div>
    <div class="two">
      <div class="card"><h2>Genres</h2><div class="sub">Records per genre (a record can have several)</div>${hbars(genreRows)}</div>
      <div class="card"><h2>Styles</h2><div class="sub">Most common styles</div>${hbars(styleRows)}</div>
    </div>
    ${decades.length ? `<div class="card"><h2>Decades</h2><div class="sub">Records by original release decade</div>
      ${columnChart(decades, { height: 130, aria: 'Records by decade of original release' })}</div>` : ''}
    <div class="card"><h2>Collection growth</h2><div class="sub">Records added per month, last 18 months</div>
      ${columnChart(growth, { aria: 'Records added per month' })}</div>
    <div class="card"><h2>Not played yet</h2><div class="sub">${unplayed.length} of ${col.length} records have no listens logged</div>
      <div class="thumbs">${unplayed.slice(0, 24).map((x) => `<img src="${esc(imgSrc(artUrl(x, 'th')))}" alt="${esc(`${x.title} — ${cleanArtist(x.artist)}`)}" title="${esc(`${x.title} — ${cleanArtist(x.artist)}`)}" loading="lazy">`).join('')}</div>
      ${unplayed.length > 24 ? `<div class="more">and ${unplayed.length - 24} more</div>` : ''}</div>`;
}

// =================================================================== listens
const fmtTs = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const localInputValue = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function listensRows() {
  const q = state.lq.trim().toLowerCase();
  const seen = new Set();
  let items = [...state.collection, ...state.wantlist].filter((x) => !seen.has(x.id) && seen.add(x.id));
  // listens for records no longer in the library still show up
  for (const id of Object.keys(state.listens)) if (!seen.has(Number(id))) items.push({ id: Number(id), title: `Release ${id}`, artist: 'Not in library', art: null });
  if (state.playedOnly) items = items.filter((x) => listensOf(x.id).length);
  if (q) items = items.filter((x) => `${x.title} ${x.artist}`.toLowerCase().includes(q));
  return items.sort((a, b) => listensOf(b.id).length - listensOf(a.id).length || sortKey(a.artist).localeCompare(sortKey(b.artist)));
}

function lrowHtml(x) {
  const ls = listensOf(x.id);
  const open = state.expanded.has(x.id);
  return `<div class="lrow" data-id="${x.id}">
    <div class="lrow-main" data-toggle>
      <img src="${esc(imgSrc(artUrl(x, 'th')))}" alt="" loading="lazy">
      <div class="lrow-text"><b>${esc(x.title)}</b><span>${esc(cleanArtist(x.artist))}${ls.length ? ` · last ${esc(fmtDay(new Date(ls.at(-1))))}` : ''}</span></div>
      ${state.admin
        ? `<div class="stepper"><button data-act="dec" aria-label="Remove latest listen" ${ls.length ? '' : 'disabled'}>−</button><span>${ls.length}</span><button data-act="inc" aria-label="Add a listen now">+</button></div>`
        : `<div class="stepper"><span style="padding:0 10px">${ls.length}</span></div>`}
    </div>
    ${open ? `<div class="lrow-detail">
      <div class="ts-list">${ls.length ? [...ls].reverse().map((t) => `<div class="ts"><span>${esc(fmtTs(t))}</span>${state.admin ? `<button data-act="del" data-at="${esc(t)}" aria-label="Delete this listen">${X_ICON}</button>` : ''}</div>`).join('') : '<div class="note">No listens yet.</div>'}</div>
      ${state.admin ? `<div class="add-ts"><input type="datetime-local" value="${localInputValue()}" max="${localInputValue()}"><button class="small-btn accent" data-act="add">Add listen</button>
      ${ls.length ? '<button class="small-btn danger" data-act="clear">Clear all</button>' : ''}</div>` : ''}
    </div>` : ''}
  </div>`;
}

function renderListens() {
  const v = $('#view-listens');
  if (!v.dataset.ready) {
    v.innerHTML = `
      <div class="toolbar">
        <label class="field"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg><input id="lq" type="search" placeholder="Find an album" autocomplete="off"></label>
        <button class="chip-toggle" id="playedOnly" aria-pressed="false">Played only</button>
      </div>
      <div class="lrows" id="lrows"></div>
      ${state.admin ? '' : '<p class="note">Sign in as an admin (main page ••• menu) to edit listens.</p>'}
      <div class="card admin-only"><h2>Your data</h2>
        <p class="note">Listens are saved on the server in <code>data/listens.json</code>, which is kept across restarts and container rebuilds. Export a copy now and then as a backup.</p>
        <div class="data-actions">
          <button class="small-btn" id="exportBtn">Export listens</button>
          <label class="small-btn" style="display:inline-grid;place-items:center;cursor:pointer">Import…<input type="file" id="importFile" accept="application/json,.json" hidden></label>
          <button class="small-btn danger" id="clearAllBtn">Clear all listens</button>
        </div></div>`;
    v.dataset.ready = '1';
    $('#lq').addEventListener('input', (e) => { state.lq = e.target.value; renderListRows(); });
    $('#playedOnly').addEventListener('click', (e) => { state.playedOnly = !state.playedOnly; e.currentTarget.setAttribute('aria-pressed', String(state.playedOnly)); renderListRows(); });
    $('#lrows').addEventListener('click', onListClick);
    $('#exportBtn').addEventListener('click', exportListens);
    $('#importFile').addEventListener('change', importListens);
    $('#clearAllBtn').addEventListener('click', clearAll);
  }
  renderListRows();
}
function renderListRows() {
  const rows = listensRows();
  $('#lrows').innerHTML = rows.length ? rows.map(lrowHtml).join('') : '<p class="empty-note" style="padding:20px">No albums match.</p>';
}
function rerenderRow(id) {
  const el = $(`#lrows .lrow[data-id="${id}"]`);
  const x = state.byId.get(id) || { id, title: `Release ${id}`, artist: 'Not in library' };
  if (el) el.outerHTML = lrowHtml(x);
}

async function onListClick(e) {
  const row = e.target.closest('.lrow');
  if (!row) return;
  const id = Number(row.dataset.id);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act && !state.admin) return;
  try {
    if (act === 'inc') {
      const r = await api(`/api/listens/${id}`, 'POST', { at: new Date().toISOString() });
      state.listens[id] = r.listens;
    } else if (act === 'dec') {
      const r = await api(`/api/listens/${id}`, 'DELETE');
      setListens(id, r.listens);
    } else if (act === 'del') {
      const r = await api(`/api/listens/${id}?at=${encodeURIComponent(e.target.closest('[data-act]').dataset.at)}`, 'DELETE');
      setListens(id, r.listens);
    } else if (act === 'add') {
      const val = row.querySelector('input[type="datetime-local"]').value;
      if (!val) return;
      const r = await api(`/api/listens/${id}`, 'POST', { at: new Date(val).toISOString() });
      state.listens[id] = r.listens;
      toast(`Added a listen on ${fmtTs(new Date(val).toISOString())}`);
    } else if (act === 'clear') {
      const before = [...listensOf(id)];
      const r = await api(`/api/listens/${id}?all=1`, 'DELETE');
      setListens(id, r.listens);
      toast(`Cleared ${before.length} listens`, { label: 'Undo', fn: async () => { const u = await api(`/api/listens/${id}`, 'PUT', { listens: before }); setListens(id, u.listens); rerenderRow(id); } });
    } else if (e.target.closest('[data-toggle]')) {
      state.expanded.has(id) ? state.expanded.delete(id) : state.expanded.add(id);
    } else return;
    rerenderRow(id);
  } catch (err) { toast(`Couldn’t save: ${err.message}`); }
}
function setListens(id, arr) { if (arr?.length) state.listens[id] = arr; else delete state.listens[id]; }

function exportListens() {
  const albums = Object.fromEntries(Object.keys(state.listens).map((id) => { const x = state.byId.get(Number(id)); return [id, x ? `${cleanArtist(x.artist)} — ${x.title}` : null]; }));
  const blob = new Blob([JSON.stringify({ app: 'rezcord.shelf', exportedAt: new Date().toISOString(), listens: state.listens, albums }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rezcord-shelf-listens-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importListens(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    const data = json.listens || json;
    const n = Object.values(data).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0);
    if (!confirm(`Merge ${n} listens from this file into your log? Existing listens are kept; exact duplicates are skipped.`)) return;
    state.listens = await api('/api/listens', 'PUT', { data, mode: 'merge' });
    renderListRows();
    toast('Listens imported');
  } catch (err) { toast(`Import failed: ${err.message}`); }
}
async function clearAll() {
  const total = Object.values(state.listens).reduce((s, a) => s + a.length, 0);
  if (!total) return toast('Nothing to clear');
  if (!confirm(`Delete all ${total} listens? Export first if you might want them back.`)) return;
  if (!confirm('Really delete every listen? This can’t be undone.')) return;
  state.listens = await api('/api/listens', 'PUT', { data: {}, mode: 'replace' });
  renderListRows();
  toast('All listens cleared');
}

// ==================================================================== covers
function coverCell(x) {
  const src = x.art?.source || 'discogs';
  return `<div class="cover-cell" data-id="${x.id}">
    <div class="img"><img src="${esc(imgSrc(artUrl(x, 'th')))}" alt="" loading="lazy"><span class="src ${src}">${SOURCE[src]}</span></div>
    <b>${esc(x.title)}</b><span>${esc(cleanArtist(x.artist))}</span></div>`;
}
function renderCovers() {
  const v = $('#view-covers');
  const all = [...state.collection, ...state.wantlist.filter((w) => !state.collection.some((c) => c.id === w.id))];
  const filtered = state.coverFilter === 'discogs' ? all.filter((x) => (x.art?.source || 'discogs') === 'discogs') : all;
  const counts = all.reduce((m, x) => { const s = x.art?.source || 'discogs'; m[s] = (m[s] || 0) + 1; return m; }, {});
  v.innerHTML = `
    <div class="card"><h2>Album artwork</h2>
      <p class="note">Covers come from Apple Music first (up to 1500px), then Deezer (1400px), and fall back to Discogs photos when neither store has the album.
      ${counts.itunes || 0} from Apple Music, ${counts.deezer || 0} from Deezer, ${counts.discogs || 0} from Discogs${state.artPending ? ` · still looking up ${state.artPending}` : ''}.
      If one is wrong, tap it to pick another.</p>
      <div class="toolbar" style="margin-top:10px">
        <button class="chip-toggle" data-cf="all" aria-pressed="${state.coverFilter === 'all'}">All (${all.length})</button>
        <button class="chip-toggle" data-cf="discogs" aria-pressed="${state.coverFilter === 'discogs'}">Discogs only (${counts.discogs || 0})</button>
      </div></div>
    <div class="cover-grid">${filtered.map(coverCell).join('')}</div>`;
}
$('#view-covers').addEventListener('click', (e) => {
  const cf = e.target.closest('[data-cf]');
  if (cf) { state.coverFilter = cf.dataset.cf; renderCovers(); return; }
  const cell = e.target.closest('.cover-cell');
  if (cell) openCoverPicker(Number(cell.dataset.id));
});

async function openCoverPicker(id) {
  const x = state.byId.get(id);
  openModal('<p class="note" style="padding:24px 0">Loading options…</p>');
  try { renderPicker(x, await api(`/api/art/${id}`)); }
  catch (err) { $('#modalBody').innerHTML = `<p class="note" style="padding:24px 0">Couldn’t load: ${esc(err.message)}</p>`; }
}
function renderPicker(x, info) {
  $('#modalBody').innerHTML = `
    <h3>${esc(x.title)}</h3>
    <div class="sub">${esc(cleanArtist(x.artist))} · using ${SOURCE[info.current]}${info.choice ? ' (your pick)' : ' (automatic)'}</div>
    ${state.admin ? '' : '<p class="note" style="margin:0 0 12px">Sign in as an admin to change the cover.</p>'}
    <div class="options">${info.options.map((o) => `
      <button class="option" data-choice="${o.source}" aria-pressed="${o.source === info.current}" ${state.admin ? '' : 'disabled'}>
        <img src="${esc(imgSrc(o.sm))}" alt="">
        <b>${SOURCE[o.source]}</b>
        <span>${o.title ? esc(`${o.title} — ${o.artist}`) : 'Photo from the Discogs listing'}</span>
      </button>`).join('')}</div>
    ${state.admin ? `<div class="modal-actions">
      ${info.choice ? '<button class="small-btn" data-auto>Use automatic choice</button>' : ''}
      <button class="small-btn" data-refresh>Search the stores again</button>
    </div>` : ''}`;
  $('#modalBody').onclick = async (e) => {
    if (!state.admin) return;
    try {
      let next;
      const opt = e.target.closest('[data-choice]');
      if (opt) next = await api(`/api/art/${x.id}`, 'POST', { choice: opt.dataset.choice });
      else if (e.target.closest('[data-auto]')) next = await api(`/api/art/${x.id}`, 'POST', { choice: null });
      else if (e.target.closest('[data-refresh]')) { e.target.textContent = 'Searching…'; next = await api(`/api/art/${x.id}/refresh`, 'POST'); }
      else return;
      x.art = next.art;
      renderPicker(x, next);
      const cell = $(`#view-covers .cover-cell[data-id="${x.id}"]`);
      if (cell) cell.outerHTML = coverCell(x);
    } catch (err) { toast(`Couldn’t update: ${err.message}`); }
  };
}

function openModal(html) {
  $('#modalBody').innerHTML = html;
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }
$('#modalClose').addEventListener('click', closeModal);
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ===================================================================== views
const VIEWS = ['overview', 'listens', 'covers'];
function show(view) {
  state.view = VIEWS.includes(view) ? view : 'overview';
  const i = VIEWS.indexOf(state.view);
  $('#dashTabs').dataset.active = String(i);
  document.querySelectorAll('#dashTabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === state.view)));
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== state.view;
  chartData.clear();
  ({ overview: renderOverview, listens: renderListens, covers: renderCovers })[state.view]();
  drawCharts();
}
document.querySelectorAll('#dashTabs button').forEach((b) => b.addEventListener('click', () => {
  history.replaceState(null, '', `#${b.dataset.view}`);
  show(b.dataset.view);
  window.scrollTo({ top: 0 });
}));

window.addEventListener('hashchange', () => show(location.hash.slice(1)));
load().then(() => show(location.hash.slice(1))).catch((e) => {
  $('#view-overview').innerHTML = `<p class="note">Couldn’t load data: ${esc(e.message)}</p>`;
});
