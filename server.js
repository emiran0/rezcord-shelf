// rezcord.shelf — self-hosted 3D viewer for a Discogs collection + wantlist.
// Zero-dependency Node server: syncs Discogs, caches JSON + images on disk,
// serves the static frontend.

import http from 'node:http';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeDemoLibrary, makeDemoRelease, demoCoverSvg } from './lib/demo.js';
import { createArtStore } from './lib/art.js';
import { createAuth } from './lib/auth.js';
import { createQueue } from './lib/queue.js';
import { createPreviews } from './lib/previews.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT) || 8080;
const TOKEN = (process.env.DISCOGS_TOKEN || '').trim();
const USERNAME = (process.env.DISCOGS_USERNAME || '').trim();
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const SYNC_HOURS = Number(process.env.SYNC_INTERVAL_HOURS) || 12;
const DEMO = process.argv.includes('--demo') || process.env.DEMO === '1' || !USERNAME;
const UA = 'RezcordShelf/0.5 (+self-hosted Discogs collection viewer)';

const PUBLIC_DIR = path.join(__dirname, 'public');
const THREE_DIR = path.join(__dirname, 'node_modules', 'three', 'build');
const FONT_DIR = path.join(__dirname, 'node_modules', '@fontsource-variable', 'plus-jakarta-sans');
const REL_DIR = path.join(DATA_DIR, 'releases');
const IMG_DIR = path.join(DATA_DIR, 'img');
const LIB_FILE = path.join(DATA_DIR, 'library.json');
const ART_FILE = path.join(DATA_DIR, 'art.json');
const MASTERS_FILE = path.join(DATA_DIR, 'masters.json');
const QUEUE_FILE = path.join(DATA_DIR, DEMO ? 'queue-demo.json' : 'queue.json');
for (const d of [DATA_DIR, REL_DIR, IMG_DIR]) mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- Discogs API
// Discogs allows 60 req/min authenticated, 25 unauthenticated. One shared,
// prioritised queue keeps us under that.
const MIN_GAP = TOKEN ? 1050 : 2500;
const queue = [];
let pumping = false;
let nextAt = 0;

function discogs(pathname, { priority = false, tag = null } = {}) {
  return new Promise((resolve, reject) => {
    const job = { pathname, resolve, reject, tag };
    priority ? queue.unshift(job) : queue.push(job);
    pump();
  });
}

function promote(tag) {
  const i = queue.findIndex((j) => j.tag === tag);
  if (i > 0) queue.unshift(...queue.splice(i, 1));
}

async function pump() {
  if (pumping) return;
  pumping = true;
  while (queue.length) {
    const wait = nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    const job = queue.shift();
    try { job.resolve(await doFetch(job.pathname)); } catch (e) { job.reject(e); }
  }
  pumping = false;
}

async function doFetch(p, attempt = 0) {
  const url = p.startsWith('http') ? p : `https://api.discogs.com${p}`;
  const headers = { 'User-Agent': UA, Accept: 'application/vnd.discogs.v2.discogs+json' };
  if (TOKEN) headers.Authorization = `Discogs token=${TOKEN}`;
  const res = await fetch(url, { headers });
  nextAt = Date.now() + MIN_GAP;
  const remaining = res.headers.get('x-discogs-ratelimit-remaining');
  if (remaining !== null && Number(remaining) < 3) nextAt = Date.now() + 15000;
  if (res.status === 429 && attempt < 5) {
    log('rate limited, backing off');
    await sleep(30000);
    return doFetch(p, attempt + 1);
  }
  if (!res.ok) throw new Error(`Discogs ${res.status} ${res.statusText} for ${p}`);
  return res.json();
}

async function fetchAll(p, key) {
  const out = [];
  let next = p;
  while (next) {
    const j = await discogs(next);
    out.push(...(j[key] || []));
    next = j.pagination?.urls?.next || null;
  }
  return out;
}

// ------------------------------------------------------------- normalisation
const cleanName = (n = '') => n.replace(/\s\(\d+\)$/, '').trim();

function artistStr(artists = []) {
  return artists
    .map((a, i) => {
      if (i === artists.length - 1) return cleanName(a.anv || a.name);
      const j = (a.join || ',').trim();
      return cleanName(a.anv || a.name) + (j === ',' ? ', ' : ` ${j} `);
    })
    .join('')
    .trim();
}

const formatStr = (formats = []) =>
  formats.flatMap((f) => [
    (Number(f.qty) > 1 ? `${f.qty}× ` : '') + f.name,
    ...(f.descriptions || []),
    ...(f.text ? [f.text] : []),
  ]);

let fieldNames = {}; // collection custom field id -> name ("Media Condition", …)

function normNotes(notes) {
  if (typeof notes === 'string') return notes.trim() ? [{ field: 'Notes', value: notes.trim() }] : [];
  return (notes || [])
    .filter((n) => String(n.value ?? '').trim())
    .map((n) => ({ field: fieldNames[n.field_id] || 'Note', value: String(n.value).trim() }));
}

function normItem(item) {
  const b = item.basic_information || {};
  return {
    id: b.id,
    masterId: b.master_id || null,
    notes: normNotes(item.notes),
    instanceId: item.instance_id ?? null,
    title: b.title,
    artist: artistStr(b.artists),
    year: b.year || null,
    cover: b.cover_image || b.thumb || '',
    thumb: b.thumb || '',
    formats: formatStr(b.formats),
    labels: (b.labels || []).map((l) => ({ name: cleanName(l.name), catno: l.catno })),
    genres: b.genres || [],
    styles: b.styles || [],
    addedAt: item.date_added || null,
    rating: item.rating || 0,
  };
}

function flattenTracks(list = []) {
  const out = [];
  for (const t of list) {
    if (t.type_ === 'heading') { out.push({ heading: t.title }); continue; }
    if (t.type_ === 'index') {
      if (t.title) out.push({ heading: t.title });
      for (const s of t.sub_tracks || []) out.push(track(s));
      continue;
    }
    out.push(track(t));
  }
  return out;
  function track(t) {
    return { position: t.position || '', title: t.title, duration: t.duration || '', artist: t.artists ? artistStr(t.artists) : null };
  }
}

function normRelease(j) {
  return {
    id: j.id,
    title: j.title,
    artist: artistStr(j.artists),
    year: j.year || null,
    released: j.released_formatted || j.released || null,
    country: j.country || null,
    labels: (j.labels || []).map((l) => ({ name: cleanName(l.name), catno: l.catno })),
    formats: formatStr(j.formats),
    genres: j.genres || [],
    styles: j.styles || [],
    tracklist: flattenTracks(j.tracklist),
    images: (j.images || []).map((i) => ({ uri: i.uri, w: i.width, h: i.height, type: i.type })),
    videos: (j.videos || []).map((v) => ({ uri: v.uri, title: v.title, duration: v.duration })),
    notes: (j.notes || '').slice(0, 2000),
    rating: j.community?.rating?.average || null,
    url: j.uri || `https://www.discogs.com/release/${j.id}`,
    fetchedAt: new Date().toISOString(),
  };
}

// --------------------------------------------------------------- library sync
let library = { collection: [], wantlist: [], updatedAt: null, user: USERNAME };
let syncing = false;
let lastError = null;

async function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data));
  await fs.rename(tmp, file);
}

async function sync() {
  if (DEMO || syncing) return;
  syncing = true;
  lastError = null;
  log(`syncing Discogs library for ${USERNAME}…`);
  try {
    const u = encodeURIComponent(USERNAME);
    try {
      const f = await discogs(`/users/${u}/collection/fields`);
      fieldNames = Object.fromEntries((f.fields || []).map((x) => [x.id, x.name]));
    } catch (e) { log('collection fields unavailable:', e.message); }
    const col = await fetchAll(`/users/${u}/collection/folders/0/releases?per_page=100&sort=added&sort_order=desc`, 'releases');
    let wants = [];
    try { wants = await fetchAll(`/users/${u}/wants?per_page=100`, 'wants'); }
    catch (e) { log('wantlist unavailable:', e.message); }
    // Collection may contain the same release more than once (multiple copies).
    const seen = new Set();
    const collection = col.map(normItem).filter((x) => x.id && !seen.has(x.id) && seen.add(x.id));
    library = { collection, wantlist: wants.map(normItem).filter((x) => x.id), updatedAt: new Date().toISOString(), user: USERNAME };
    await writeJson(LIB_FILE, library);
    log(`synced: ${library.collection.length} in collection, ${library.wantlist.length} wanted`);
    fetchMasters().then(fetchMarket);
    prefetchReleases();
    enrich();
  } catch (e) {
    lastError = e.message;
    log('sync failed:', e.message);
  } finally {
    syncing = false;
  }
}

// ------------------------------------------------------------ release details
const relMem = new Map();
const relPending = new Map();

async function getRelease(id, priority = false) {
  if (DEMO) return makeDemoRelease(id);
  if (relMem.has(id)) return relMem.get(id);
  const file = path.join(REL_DIR, `${id}.json`);
  try {
    const r = JSON.parse(await fs.readFile(file, 'utf8'));
    relMem.set(id, r);
    return r;
  } catch { /* not cached yet */ }
  if (relPending.has(id)) {
    if (priority) promote(id);
    return relPending.get(id);
  }
  const p = discogs(`/releases/${id}`, { priority, tag: id })
    .then(normRelease)
    .then(async (r) => { await writeJson(file, r); relMem.set(id, r); return r; })
    .finally(() => relPending.delete(id));
  relPending.set(id, p);
  return p;
}

function prefetchReleases() {
  const ids = [...library.collection, ...library.wantlist].map((x) => x.id);
  let n = 0;
  for (const id of ids) {
    if (relMem.has(id) || relPending.has(id) || existsSync(path.join(REL_DIR, `${id}.json`))) continue;
    getRelease(id).catch((e) => log(`release ${id}:`, e.message));
    n++;
  }
  if (n) log(`prefetching ${n} release details in background (~${Math.ceil((n * MIN_GAP) / 60000)} min)`);
}

// ------------------------------------------------------- original release year
// A release is one pressing (often a recent reissue). Its "master" groups every
// version of the album and carries the original release year.
let masters = {}; // masterId -> year (0 = unknown)
try { masters = JSON.parse(await fs.readFile(MASTERS_FILE, 'utf8')); } catch { /* none yet */ }
let mastersRunning = false;

async function fetchMasters() {
  if (DEMO || mastersRunning) return;
  const todo = [...new Set(allItems().map((x) => x.masterId).filter((id) => id && !(id in masters)))];
  if (!todo.length) return;
  mastersRunning = true;
  log(`looking up original release years for ${todo.length} albums`);
  try {
    for (let i = 0; i < todo.length; i++) {
      try {
        const m = await discogs(`/masters/${todo[i]}`);
        masters[todo[i]] = Number(m.year) || 0;
      } catch (e) {
        if (/ 404 /.test(e.message)) masters[todo[i]] = 0;
        else log(`master ${todo[i]}:`, e.message);
      }
      if (i % 10 === 9) await writeJson(MASTERS_FILE, masters);
    }
  } finally {
    await writeJson(MASTERS_FILE, masters).catch(() => {});
    mastersRunning = false;
  }
}
// --------------------------------------------------- wishlist: marketplace stats
// Lowest price + number of copies for sale, in the account's own currency.
// Refreshed after each sync when older than 12 hours.
const MARKET_FILE = path.join(DATA_DIR, 'market.json');
let market = {}; // releaseId -> { n, low, cur, at }
try { market = JSON.parse(await fs.readFile(MARKET_FILE, 'utf8')); } catch { /* none yet */ }
let marketRunning = false;
let currency = null;

async function fetchMarket() {
  if (DEMO || marketRunning || !TOKEN) return; // marketplace stats need a token
  marketRunning = true;
  try {
    if (!currency) {
      try { currency = (await discogs(`/users/${encodeURIComponent(USERNAME)}`)).curr_abbr || 'USD'; }
      catch { currency = 'USD'; }
    }
    const todo = library.wantlist.filter((x) => !market[x.id] || Date.now() - market[x.id].at > 12 * 3600e3);
    if (!todo.length) return;
    log(`checking marketplace prices for ${todo.length} wishlist records`);
    for (let i = 0; i < todo.length; i++) {
      try {
        const s = await discogs(`/marketplace/stats/${todo[i].id}?curr_abbr=${currency}`);
        market[todo[i].id] = {
          n: s.num_for_sale || 0,
          low: s.lowest_price?.value ?? null,
          cur: s.lowest_price?.currency || currency,
          blocked: !!s.blocked_from_sale,
          at: Date.now(),
        };
      } catch (e) { log(`market ${todo[i].id}:`, e.message); }
      if (i % 10 === 9) await writeJson(MARKET_FILE, market);
    }
  } finally {
    await writeJson(MARKET_FILE, market).catch(() => {});
    marketRunning = false;
  }
}

const originalYear = (x) => (x.masterId && masters[x.masterId]) || x.originalYear || null;

// ---------------------------------------------------------------- image proxy
const IMG_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const imgPending = new Map();
let imgActive = 0;

async function downloadImage(url, file) {
  while (imgActive >= 4) await sleep(50);
  imgActive++;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`image ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, buf);
    await fs.rename(tmp, file);
  } finally {
    imgActive--;
  }
}

async function serveImage(req, res, raw) {
  let url;
  try { url = new URL(raw); } catch { return sendText(res, 400, 'bad url'); }
  if (url.protocol !== 'https:' || !/(^|\.)(discogs\.com|mzstatic\.com|dzcdn\.net)$/.test(url.hostname)) return sendText(res, 403, 'forbidden host');
  let ext = path.extname(url.pathname).toLowerCase();
  if (!IMG_TYPES[ext]) ext = '.jpg';
  const hash = crypto.createHash('sha1').update(url.href).digest('hex');
  const file = path.join(IMG_DIR, hash + ext);
  if (!existsSync(file)) {
    if (!imgPending.has(hash)) imgPending.set(hash, downloadImage(url.href, file).finally(() => imgPending.delete(hash)));
    try { await imgPending.get(hash); } catch (e) { return sendText(res, 502, e.message); }
  }
  res.writeHead(200, { 'Content-Type': IMG_TYPES[ext], 'Cache-Control': 'public, max-age=31536000, immutable' });
  createReadStream(file).pipe(res);
}

// ------------------------------------------------------------------- listens
// { [releaseId]: [ISO timestamps, oldest first] } — album-level play log.
const LISTENS_FILE = path.join(DATA_DIR, DEMO ? 'listens-demo.json' : 'listens.json');
let listens = {};
try { listens = JSON.parse(await fs.readFile(LISTENS_FILE, 'utf8')); } catch { /* none yet */ }
let listensWrite = Promise.resolve();
const saveListens = () => (listensWrite = listensWrite.then(() => writeJson(LISTENS_FILE, listens)).catch((e) => log('listens save failed:', e.message)));

async function readBody(req, limit = 4096) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error('body too large');
  }
  return body ? JSON.parse(body) : {};
}

function sanitizeListens(data) {
  const out = {};
  if (!data || typeof data !== 'object') return out;
  for (const [id, arr] of Object.entries(data)) {
    if (!/^\d+$/.test(id) || !Array.isArray(arr)) continue;
    const ts = arr.filter((t) => typeof t === 'string' && !Number.isNaN(Date.parse(t))).map((t) => new Date(t).toISOString());
    if (ts.length) out[id] = [...new Set(ts)].sort();
  }
  return out;
}

// ------------------------------------------------------- accounts + party queue
const auth = createAuth({ usersEnv: process.env.ADMIN_USERS, secretFile: path.join(DATA_DIR, 'session.key'), log });
const partyQueue = createQueue({ file: QUEUE_FILE, writeJson, log });
const clientIp = (req) => (process.env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

// Guests can request albums; keep a single phone from flooding the queue.
const requestHits = new Map();
function requestLimited(ip) {
  const now = Date.now();
  const hits = (requestHits.get(ip) || []).filter((t) => now - t < 10 * 60e3);
  hits.push(now);
  requestHits.set(ip, hits);
  return hits.length > 30;
}

function requireAdmin(req, res) {
  if (auth.isAdmin(req)) return true;
  sendJson(res, 401, { error: 'Sign in as an admin to do this' });
  return false;
}

// ------------------------------------------------------------------- artwork
const art = createArtStore({ file: ART_FILE, log, enabled: !DEMO });
const previews = createPreviews({ file: path.join(DATA_DIR, 'previews.json'), log, art, getRelease, enabled: !DEMO });
const allItems = () => [...library.collection, ...library.wantlist];

// After a sync (and at startup): HD covers first, then track previews, which
// reuse the album matches the cover pass found. Both skip anything cached, so
// after the first run only newly added records cost any lookups.
function enrich() {
  art.resolveAll(allItems())
    .then(() => previews.prefetchAll(allItems())) // collection first, then wishlist
    .catch((e) => log('background lookups failed:', e.message));
}

function releaseLg(id) {
  const r = relMem.get(id);
  const img = r?.images?.find((i) => i.type === 'primary') || r?.images?.[0];
  return img?.uri || null;
}

// ---------------------------------------------------------------------- HTTP
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function sendText(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}
function sendJson(res, code, data, cache = 'no-store') {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache });
  res.end(JSON.stringify(data));
}

async function serveStatic(res, root, rel, cache) {
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(root)) return sendText(res, 403, 'forbidden');
  try {
    const st = await fs.stat(file);
    if (!st.isFile()) throw new Error('not a file');
    res.writeHead(200, { 'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache });
    createReadStream(file).pipe(res);
  } catch {
    sendText(res, 404, 'not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  try {
    if (p === '/api/library') {
      const withArt = (x) => ({ ...x, originalYear: originalYear(x), art: art.effective(x, releaseLg(x.id)) });
      return sendJson(res, 200, {
        ...library,
        collection: library.collection.map(withArt),
        wantlist: library.wantlist.map((x) => ({ ...withArt(x), market: market[x.id] || null })),
        demo: DEMO, syncing, error: lastError, artPending: art.pending(allItems()),
      });
    }
    if (p === '/api/sync' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      sync();
      return sendJson(res, 202, { ok: true, syncing: true });
    }

    // ---- accounts
    if (p === '/api/me') return sendJson(res, 200, { user: auth.userFromReq(req), admin: auth.isAdmin(req), open: auth.open });
    if (p === '/api/login' && req.method === 'POST') {
      const ip = clientIp(req);
      if (auth.limited(ip)) return sendJson(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
      const { user, pass } = await readBody(req);
      const ok = auth.login(req, user, pass, ip);
      if (!ok) return sendJson(res, 401, { error: 'Wrong username or password' });
      res.setHeader('Set-Cookie', ok.cookie);
      return sendJson(res, 200, { user: ok.name, admin: true });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', auth.logoutCookie(req));
      return sendJson(res, 200, { user: null, admin: auth.open });
    }

    // ---- party queue (guests may request; admins manage)
    let m;
    if (p === '/api/queue' && req.method === 'GET') return sendJson(res, 200, { items: partyQueue.list() });
    if (p === '/api/queue' && req.method === 'POST') {
      if (requestLimited(clientIp(req))) return sendJson(res, 429, { error: 'Easy there — too many requests. Try again in a few minutes.' });
      const { id } = await readBody(req);
      const album = library.collection.find((x) => x.id === Number(id));
      if (!album) return sendJson(res, 404, { error: 'That record isn’t in the collection' });
      const r = await partyQueue.add(album);
      return sendJson(res, 200, { created: r.created, token: r.token, position: r.position, items: r.queue });
    }
    if (p === '/api/queue' && req.method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      await partyQueue.clear();
      return sendJson(res, 200, { items: [] });
    }
    if ((m = p.match(/^\/api\/queue\/([a-f0-9]+)\/undo$/)) && req.method === 'POST') {
      const { token } = await readBody(req);
      const ok = await partyQueue.undo(m[1], String(token || ''));
      return sendJson(res, ok ? 200 : 403, { ok, items: partyQueue.list() });
    }
    if ((m = p.match(/^\/api\/queue\/([a-f0-9]+)\/played$/)) && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const entry = await partyQueue.remove(m[1]);
      let at = null;
      if (entry) {
        at = new Date().toISOString();
        (listens[entry.id] ||= []).push(at);
        listens[entry.id].sort();
        await saveListens();
      }
      return sendJson(res, 200, { items: partyQueue.list(), listen: entry ? { id: entry.id, at, listens: listens[entry.id] } : null });
    }
    if ((m = p.match(/^\/api\/queue\/([a-f0-9]+)$/)) && req.method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      await partyQueue.remove(m[1]);
      return sendJson(res, 200, { items: partyQueue.list() });
    }

    if ((m = p.match(/^\/api\/release\/(\d+)$/))) {
      const r = await getRelease(Number(m[1]), true);
      return sendJson(res, 200, r, 'private, max-age=300');
    }
    if ((m = p.match(/^\/api\/previews\/(\d+)$/))) {
      const item = allItems().find((x) => x.id === Number(m[1]));
      if (!item) return sendJson(res, 404, { error: 'not in library' });
      return sendJson(res, 200, await previews.forRelease(item), 'private, max-age=600');
    }
    if (p === '/api/listens' && req.method === 'GET') return sendJson(res, 200, listens);
    if (p.startsWith('/api/listens') && !requireAdmin(req, res)) return;
    if (p === '/api/listens' && req.method === 'PUT') { // import: { data, mode: 'merge' | 'replace' }
      const { data, mode } = await readBody(req, 5_000_000);
      const clean = sanitizeListens(data);
      if (mode === 'replace') listens = clean;
      else for (const [id, arr] of Object.entries(clean)) listens[id] = [...new Set([...(listens[id] || []), ...arr])].sort();
      await saveListens();
      return sendJson(res, 200, listens);
    }
    if ((m = p.match(/^\/api\/listens\/(\d+)$/))) {
      const id = m[1];
      if (req.method === 'POST') {
        const { at } = await readBody(req);
        const ts = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : new Date().toISOString();
        (listens[id] ||= []).push(ts);
        listens[id].sort();
        await saveListens();
        return sendJson(res, 200, { id: Number(id), listens: listens[id] });
      }
      if (req.method === 'PUT') { // replace this album's whole log
        const { listens: arr } = await readBody(req, 200_000);
        const clean = sanitizeListens({ [id]: arr })[id] || [];
        if (clean.length) listens[id] = clean; else delete listens[id];
        await saveListens();
        return sendJson(res, 200, { id: Number(id), listens: listens[id] || [] });
      }
      if (req.method === 'DELETE' && url.searchParams.get('all') === '1') {
        delete listens[id];
        await saveListens();
        return sendJson(res, 200, { id: Number(id), listens: [] });
      }
      if (req.method === 'DELETE') { // undo: drop a specific timestamp, or the latest one
        const at = url.searchParams.get('at');
        const arr = listens[id] || [];
        const i = at ? arr.lastIndexOf(at) : arr.length - 1;
        if (i >= 0) arr.splice(i, 1);
        if (!arr.length) delete listens[id];
        await saveListens();
        return sendJson(res, 200, { id: Number(id), listens: listens[id] || [] });
      }
    }
    if ((m = p.match(/^\/api\/art\/(\d+)(\/refresh)?$/))) {
      const id = Number(m[1]);
      const item = allItems().find((x) => x.id === id);
      if (!item) return sendJson(res, 404, { error: 'not in library' });
      if (req.method === 'POST' && !requireAdmin(req, res)) return;
      if (m[2] && req.method === 'POST') await art.refresh(item);
      else if (req.method === 'POST') {
        const { choice } = await readBody(req);
        if (choice && !['itunes', 'deezer', 'discogs'].includes(choice)) return sendJson(res, 400, { error: 'bad choice' });
        await art.choose(id, choice);
      }
      return sendJson(res, 200, { ...art.candidates(item, releaseLg(id)), art: art.effective(item, releaseLg(id)) });
    }
    if (p === '/api/img') return serveImage(req, res, url.searchParams.get('u') || '');
    if (DEMO && (m = p.match(/^\/api\/demo\/cover\/(\d+)\.svg$/))) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' });
      return res.end(demoCoverSvg(Number(m[1])));
    }
    if (p === '/healthz') return sendText(res, 200, 'ok');
    if (p.startsWith('/vendor/three/')) return serveStatic(res, THREE_DIR, p.slice('/vendor/three/'.length), 'public, max-age=86400');
    if (p.startsWith('/vendor/font/')) return serveStatic(res, FONT_DIR, p.slice('/vendor/font/'.length), 'public, max-age=604800');
    if (p.startsWith('/api/')) return sendText(res, 404, 'not found');
    return serveStatic(res, PUBLIC_DIR, p === '/' ? 'index.html' : p === '/dashboard' ? 'dashboard.html' : p, 'no-cache');
  } catch (e) {
    log('error', p, e.message);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
  }
});

// ---------------------------------------------------------------------- boot
if (DEMO) {
  library = makeDemoLibrary();
  log('DEMO mode — set DISCOGS_USERNAME (and DISCOGS_TOKEN) to use your own collection');
} else {
  try {
    library = JSON.parse(await fs.readFile(LIB_FILE, 'utf8'));
    log(`loaded cached library (${library.collection.length} records, synced ${library.updatedAt})`);
    enrich();
  } catch { /* first run */ }
  for (const f of await fs.readdir(REL_DIR).catch(() => [])) {
    if (!f.endsWith('.json')) continue;
    try { const r = JSON.parse(await fs.readFile(path.join(REL_DIR, f), 'utf8')); relMem.set(r.id, r); } catch { /* skip */ }
  }
  if (!TOKEN) log('warning: no DISCOGS_TOKEN — only public data, slower rate limit, and images may be missing');
  sync();
  setInterval(sync, SYNC_HOURS * 3600 * 1000).unref();
}

server.listen(PORT, () => log(`rezcord.shelf listening on http://localhost:${PORT}`));
