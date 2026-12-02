// 30-second track previews from the stores we already match albums against.
//   Apple (iTunes lookup)  — stable URLs, cached on disk
//   Deezer (album tracks)  — signed URLs that expire, so only the album id is
//                            cached and the track list is fetched fresh
// Spotify no longer gives preview clips to new apps (since late 2024).
// Each Discogs track is matched to a store track by title, with position as a
// fallback when both lists have the same length.

import fs from 'node:fs/promises';
import { fromItunes, fromDeezer, getJson, itunesQ, deezerQ, norm, dice, cleanArtist, MATCH_VERSION, isShortRelease } from './art.js';

const DAY = 24 * 3600e3;
const TRACK_NOISE = /\b(remaster(ed)?|version|mono|stereo|single|edit|mix|live|bonus|demo|instrumental|feat|ft|featuring|\d{4})\b/g;
const trackKey = (s) => norm(String(s || '').replace(/\s[-–—]\s.*$/, '')).replace(TRACK_NOISE, ' ').replace(/\s+/g, ' ').trim();

function scoreTitle(a, b) {
  const x = trackKey(a), y = trackKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length > 3 && y.length > 3 && (x.includes(y) || y.includes(x))) return 0.85;
  return dice(x, y);
}

// discogsTitles: string[]; store: [{ t, u }] → url-or-null per Discogs track
export function matchTracks(discogsTitles, store) {
  const out = new Array(discogsTitles.length).fill(null);
  const used = new Set();
  const pairs = [];
  discogsTitles.forEach((dt, i) => store.forEach((s, j) => {
    const sc = scoreTitle(dt, s.t);
    if (sc >= 0.6) pairs.push([sc, i, j]);
  }));
  pairs.sort((a, b) => b[0] - a[0]);
  for (const [, i, j] of pairs) if (!out[i] && !used.has(j)) { out[i] = store[j].u; used.add(j); }
  if (store.length === discogsTitles.length) {
    out.forEach((u, i) => { if (!u && !used.has(i)) { out[i] = store[i].u; used.add(i); } });
  }
  return out;
}

export function createPreviews({ file, log, art, getRelease, enabled = true }) {
  let db = {}; // releaseId -> { source, albumId, tracks?, at } | { none: true, at }
  let chain = Promise.resolve();
  const ready = fs.readFile(file, 'utf8').then((t) => { db = JSON.parse(t); }).catch(() => {});
  const save = () => (chain = chain.then(async () => {
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(db));
    await fs.rename(tmp, file);
  }).catch((e) => log('previews save failed:', e.message)));

  const deezerMem = new Map(); // albumId -> { at, tracks }
  const pending = new Map();

  async function appleTracks(albumId) {
    const j = await itunesQ(() => getJson(`https://itunes.apple.com/lookup?id=${albumId}&entity=song&limit=200`));
    return (j.results || [])
      .filter((r) => r.wrapperType === 'track' && r.previewUrl)
      .sort((a, b) => (a.discNumber - b.discNumber) || (a.trackNumber - b.trackNumber))
      .map((r) => ({ t: r.trackName, u: r.previewUrl }));
  }
  async function deezerTracks(albumId) {
    const hit = deezerMem.get(albumId);
    if (hit && Date.now() - hit.at < 15 * 60e3) return hit.tracks;
    const j = await deezerQ(() => getJson(`https://api.deezer.com/album/${albumId}/tracks?limit=200`));
    const tracks = (j.data || [])
      .filter((r) => r.preview)
      .sort((a, b) => (a.disk_number - b.disk_number) || (a.track_position - b.track_position))
      .map((r) => ({ t: r.title, u: r.preview }));
    deezerMem.set(albumId, { at: Date.now(), tracks });
    return tracks;
  }

  // n = number of tracks on the Discogs release. A store album with far fewer
  // tracks is probably a single/remix release, so the other store gets a chance.
  async function resolve(item, n) {
    const artist = cleanArtist(item.artist);
    const various = /^various/i.test(artist);
    const opts = { short: isShortRelease(item) };
    const e0 = art.entry(item.id);
    const e = e0?.v === MATCH_VERSION ? e0 : null; // only trust ids from the current matcher
    const enough = (tracks) => tracks.length >= Math.max(1, Math.floor(n * 0.5));
    const now = Date.now(), v = MATCH_VERSION;
    let best = null;

    let itId = e ? e.itunes?.albumId : undefined;
    if (itId === undefined) itId = (await fromItunes(artist, item.title, various, opts))?.albumId;
    if (itId) {
      const tracks = await appleTracks(itId);
      if (tracks.length) best = { v, source: 'itunes', albumId: itId, tracks, count: tracks.length, at: now };
      if (best && enough(tracks)) return best;
    }
    let dzId = e ? e.deezer?.albumId : undefined;
    if (dzId === undefined) dzId = (await fromDeezer(artist, item.title, various, opts))?.albumId;
    if (dzId) {
      const tracks = await deezerTracks(dzId);
      if (tracks.length > (best?.count || 0)) best = { v, source: 'deezer', albumId: dzId, count: tracks.length, at: now };
    }
    return best || { v, none: true, at: now };
  }

  const isStale = (rec) => !rec || rec.v !== MATCH_VERSION || (rec.none && Date.now() - rec.at > 7 * DAY) || (rec.source === 'itunes' && Date.now() - rec.at > 30 * DAY);

  async function storeTracks(item, n) {
    await ready;
    let rec = db[item.id];
    if (isStale(rec)) {
      if (!pending.has(item.id)) {
        pending.set(item.id, resolve(item, n).then((r) => { db[item.id] = r; save(); return r; }).finally(() => pending.delete(item.id)));
      }
      rec = await pending.get(item.id);
    }
    if (rec.none) return { source: null, tracks: [] };
    if (rec.source === 'itunes') return { source: 'itunes', tracks: rec.tracks };
    return { source: 'deezer', tracks: await deezerTracks(rec.albumId) };
  }

  async function forRelease(item) {
    if (!enabled) return { source: null, previews: [] };
    const rel = await getRelease(item.id);
    const titles = (rel.tracklist || []).filter((t) => !t.heading).map((t) => t.title);
    const store = await storeTracks(item, titles.length);
    return { source: store.source, previews: store.tracks.length ? matchTracks(titles, store.tracks) : titles.map(() => null) };
  }

  // Background pass after each sync, so play buttons are ready before anyone
  // opens a new record. Only albums without a fresh lookup are touched.
  let prefetchP = null;
  async function prefetchAll(items) {
    await ready;
    if (!enabled) return;
    if (prefetchP) { await prefetchP; return prefetchAll(items); }
    const todo = items.filter((x) => isStale(db[x.id]));
    if (!todo.length) return;
    prefetchP = (async () => {
      log(`looking up track previews for ${todo.length} albums`);
      let found = 0;
      for (const item of todo) {
        try {
          const r = await forRelease(item);
          if (r.previews.some(Boolean)) found++;
        } catch (e) { log(`previews ${item.id}:`, e.message); }
      }
      log(`track previews: found for ${found} of ${todo.length}`);
    })().finally(() => { prefetchP = null; });
    return prefetchP;
  }

  return {
    forRelease,
    prefetchAll,
  };
}
