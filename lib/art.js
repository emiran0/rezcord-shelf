// HD cover artwork.
//
// Discogs images are user uploads: often small, and often photos of a physical
// copy (shrink-wrap, background, glare). Streaming stores carry the clean,
// official artwork at high resolution, and their CDNs resize on request:
//   1. Apple / iTunes Search API  — up to 1500px+ (no key needed)
//   2. Deezer API                 — up to 1400px   (no key needed)
//   3. Discogs                    — fallback when neither store has the album
// Each album gets every candidate we can find; the best one is used unless the
// user picks another in the dashboard.

import fs from 'node:fs/promises';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'RezcordShelf/0.5 (+self-hosted record collection viewer)';

function limiter(gapMs) {
  let chain = Promise.resolve();
  let next = 0;
  return (fn) => {
    const run = chain.then(async () => {
      const w = next - Date.now();
      if (w > 0) await sleep(w);
      next = Date.now() + gapMs;
      return fn();
    });
    chain = run.catch(() => {});
    return run;
  };
}
export const itunesQ = limiter(3200); // Apple allows roughly 20 searches / minute
export const deezerQ = limiter(300);

export async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------- matching
export const norm = (s) => (s || '')
  .toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/\(.*?\)|\[.*?\]/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|a|an)\b/g, ' ')
  .replace(/\s+/g, ' ').trim();
const EXTRA = /\b(remaster(ed)?|deluxe|edition|expanded|anniversary|version|bonus|tracks?|reissue|stereo|mono|lp|ep|single|vinyl|explicit|\d+(st|nd|rd|th))\b/g;
export const titleKey = (s) => norm(s).replace(EXTRA, ' ').replace(/\s+/g, ' ').trim();
export const cleanArtist = (s) => (s || '').replace(/\*/g, '').replace(/\s\(\d+\)/g, '').trim();

export function dice(a, b) {
  const A = new Set(a.split(' ').filter(Boolean)), B = new Set(b.split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return (2 * n) / (A.size + B.size);
}
function artistMatch(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x) || dice(x, y) >= 0.6;
}
// Store releases that share a name with the album but aren't it.
const SPINOFF = /\b(remix(es|ed)?|b ?sides?|demos?|karaoke|tribute|instrumentals?|acoustic|sessions|live at|live from|in the style of|covers?|reimagined|commentary)\b/;
const isShortForm = (raw, kind) => /\s-\s(single|ep)\s*$/i.test(raw || '') || /^(single|ep)$/i.test(kind || '');

function score(want, got, various) {
  if (!various && !artistMatch(want.artist, got.artist)) return 0;
  // A single or EP only counts when the Discogs record is one too
  // ("This Old Dog - Single" is not the album This Old Dog).
  if (isShortForm(got.title, got.kind) && !want.short) return 0;
  const a = titleKey(want.title), b = titleKey(got.title);
  if (!a || !b) return 0;
  // "Currents B-Sides & Remixes" is not "Currents"
  const extra = norm(got.title).replace(norm(want.title), ' ');
  if (SPINOFF.test(extra) && !SPINOFF.test(norm(want.title))) return 0;
  let s = a === b ? 1 : b.includes(a) || a.includes(b) ? 0.85 : dice(a, b);
  if (norm(got.title) === norm(want.title)) s += 0.05; // prefer the plain edition over "Deluxe"
  return s >= (various ? 0.9 : 0.6) ? s : 0;
}
function pickBest(results, want, various) {
  let best = null, bestScore = 0;
  for (const r of results) {
    const s = score(want, r, various);
    if (s > bestScore) { best = r; bestScore = s; }
  }
  return best;
}

// ----------------------------------------------------------------- sources
// opts.short: the Discogs record is itself a single / EP
export async function fromItunes(artist, title, various, opts = {}) {
  const terms = [...new Set([
    various ? title : `${artist} ${title}`,
    various ? titleKey(title) : `${artist} ${titleKey(title)}`,
  ].map((t) => t.replace(/[()[\]]/g, ' ').replace(/\s+/g, ' ').trim()))];
  for (const term of terms) {
    const url = `https://itunes.apple.com/search?${new URLSearchParams({ term, entity: 'album', media: 'music', limit: '25' })}`;
    const j = await itunesQ(() => getJson(url));
    const best = pickBest((j.results || []).map((r) => ({ id: r.collectionId, artist: r.artistName, title: r.collectionName, art: r.artworkUrl100 })), { artist, title, short: opts.short }, various);
    if (best?.art) {
      const base = best.art.replace(/\/[^/]+$/, '');
      return { source: 'itunes', albumId: best.id, th: `${base}/200x200bb.jpg`, sm: `${base}/600x600bb.jpg`, lg: `${base}/1500x1500bb.jpg`, title: best.title, artist: best.artist };
    }
  }
  return null;
}

export async function fromDeezer(artist, title, various, opts = {}) {
  const queries = [...new Set(various
    ? [`album:"${title}"`]
    : [`artist:"${artist}" album:"${title}"`, `${artist} ${titleKey(title)}`])];
  for (const q of queries) {
    const j = await deezerQ(() => getJson(`https://api.deezer.com/search/album?${new URLSearchParams({ q, limit: '25' })}`));
    if (j.error) throw new Error(`deezer ${j.error.type || 'error'}`);
    const best = pickBest((j.data || []).map((r) => ({ id: r.id, artist: r.artist?.name, title: r.title, kind: r.record_type, art: r.cover_xl })), { artist, title, short: opts.short }, various);
    if (best?.art) {
      const at = (n) => best.art.replace(/\/\d+x\d+-/, `/${n}x${n}-`);
      return { source: 'deezer', albumId: best.id, th: at(250), sm: at(600), lg: at(1400), title: best.title, artist: best.artist };
    }
  }
  return null;
}

// Bump when matching rules change: entries from older rules get looked up again
// (manual cover picks are kept).
export const MATCH_VERSION = 2;
export const isShortRelease = (item) => (item.formats || []).some((f) => /^(single|ep|maxi-single)$|7"/i.test(f));

// ------------------------------------------------------------------- store
export function createArtStore({ file, log, enabled = true }) {
  let db = {}; // id -> { itunes?, deezer?, choice?, checkedAt, error? }
  let running = false;
  let saveChain = Promise.resolve();

  const ready = fs.readFile(file, 'utf8').then((t) => { db = JSON.parse(t); }).catch(() => {});
  const save = () => (saveChain = saveChain.then(async () => {
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(db));
    await fs.rename(tmp, file);
  }).catch((e) => log('art save failed:', e.message)));

  function discogsCandidate(item, releaseLg) {
    return { source: 'discogs', th: item.thumb || item.cover, sm: item.cover, lg: releaseLg || item.cover };
  }

  function effective(item, releaseLg) {
    const e = db[item.id];
    const order = e?.choice ? [e.choice, 'itunes', 'deezer'] : ['itunes', 'deezer'];
    for (const s of order) if (e?.[s]) return e[s];
    return discogsCandidate(item, releaseLg);
  }

  function candidates(item, releaseLg) {
    const e = db[item.id] || {};
    return {
      choice: e.choice || null,
      checkedAt: e.checkedAt || null,
      error: e.error || null,
      current: effective(item, releaseLg).source,
      options: [e.itunes, e.deezer, discogsCandidate(item, releaseLg)].filter(Boolean),
    };
  }

  async function resolve(item) {
    const artist = cleanArtist(item.artist);
    const various = /^various/i.test(artist);
    const opts = { short: isShortRelease(item) };
    const [it, dz] = await Promise.allSettled([fromItunes(artist, item.title, various, opts), fromDeezer(artist, item.title, various, opts)]);
    const prev = db[item.id] || {};
    const entry = { v: MATCH_VERSION, choice: prev.choice, checkedAt: new Date().toISOString() };
    if (it.status === 'fulfilled' && it.value) entry.itunes = it.value;
    else if (it.status === 'rejected' && prev.itunes) entry.itunes = prev.itunes;
    if (dz.status === 'fulfilled' && dz.value) entry.deezer = dz.value;
    else if (dz.status === 'rejected' && prev.deezer) entry.deezer = prev.deezer;
    const errs = [it, dz].filter((r) => r.status === 'rejected').map((r) => r.reason.message);
    if (errs.length) entry.error = errs.join('; ');
    db[item.id] = entry;
    return entry;
  }

  const needs = (item) => {
    const e = db[item.id];
    if (!e || e.v !== MATCH_VERSION) return true; // matched by an older, looser matcher: redo
    // Retry lookups that failed because of a network/rate-limit error after 6 hours.
    return !!e.error && Date.now() - Date.parse(e.checkedAt) > 6 * 3600e3;
  };

  // Resolves when every album has been looked up. If a pass is already running,
  // wait for it, then look up anything that arrived meanwhile (e.g. a new sync).
  let runP = null;
  async function resolveAll(items) {
    await ready;
    if (!enabled) return;
    if (runP) { await runP; return resolveAll(items); }
    const todo = items.filter(needs);
    if (!todo.length) return;
    runP = (async () => {
      running = true;
      log(`looking up HD artwork for ${todo.length} albums (~${Math.ceil((todo.length * 3.3) / 60)} min)`);
      let found = 0;
      try {
        for (let i = 0; i < todo.length; i++) {
          const e = await resolve(todo[i]);
          if (e.itunes || e.deezer) found++;
          if (i % 10 === 9) await save();
        }
      } finally {
        running = false;
        await save();
        log(`HD artwork: found ${found} of ${todo.length}`);
      }
    })().finally(() => { runP = null; });
    return runP;
  }

  return {
    ready,
    entry: (id) => db[id] || null,
    effective,
    candidates,
    pending: (items) => (enabled ? items.filter((x) => !db[x.id] || db[x.id].v !== MATCH_VERSION).length : 0),
    resolveAll,
    async choose(id, source) {
      await ready;
      db[id] = { ...(db[id] || {}), choice: source || undefined };
      await save();
    },
    async refresh(item) {
      await ready;
      const e = await resolve(item);
      await save();
      return e;
    },
  };
}
