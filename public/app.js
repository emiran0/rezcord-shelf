import * as THREE from 'three';

// ===================================================================== setup
const $ = (s) => document.querySelector(s);
const S = 1.6;            // sleeve size (world units)
const R = S * 0.475;      // record radius
const PEEK = 0.3;         // portrait: how far (× S) the record rises out of the sleeve
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// item.art = { th, sm, lg, source } chosen by the server (Apple / Deezer / Discogs)
const artUrl = (x, k) => x.art?.[k] || (k === 'th' ? x.thumb || x.cover : x.cover);
const imgSrc = (u) => (!u ? '' : u.startsWith('/') ? u : `/api/img?u=${encodeURIComponent(u)}`);
// Original release year (from the Discogs master) first; the pressing year only as a fallback.
const yearOf = (x) => x.originalYear || x.year || null;
const cleanArtist = (a) => (a || '').replace(/\*/g, '').replace(/\s\(\d+\)/g, '');

const SORTS = {
  artist: 'Artist',
  added: 'Recently Added',
  year: 'Year',
  title: 'Title',
  plays: 'Most Played',
  recent: 'Recently Played',
  price: 'Lowest Price', // wishlist only
};
const WISHLIST_ONLY_SORTS = new Set(['price']);
const COLLECTION_ONLY_SORTS = new Set(['plays', 'recent']);

// ---- wishlist marketplace info: item.market = { n, low, cur, at } (from Discogs)
const marketUrl = (id) => `https://www.discogs.com/sell/release/${id}?sort=price%2Casc`;
function fmtPrice(m, short = false) {
  if (!m || m.low == null) return null;
  const big = m.low >= 1000;
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency: m.cur || 'EUR',
    notation: short && big ? 'compact' : 'standard',
    maximumFractionDigits: m.low >= 10 || short ? 0 : 2,
  }).format(m.low);
}
const forSaleText = (m) => (!m ? 'Price not checked yet' : m.n ? `${m.n} for sale` : 'None for sale right now');
const isWishlist = () => state.tab === 'wantlist';
// The saved sort, unless it doesn't apply to this tab (then Artist).
const activeSort = () => ((isWishlist() ? COLLECTION_ONLY_SORTS : WISHLIST_ONLY_SORTS).has(state.sort) ? 'artist' : state.sort);

// One-time move of settings saved under the old "crate." prefix.
for (const k of ['tab', 'sort.v2', 'mode', 'focus']) {
  const old = localStorage.getItem(`crate.${k}`);
  if (old === null) continue;
  if (localStorage.getItem(`rezcord.${k}`) === null) localStorage.setItem(`rezcord.${k}`, old);
  localStorage.removeItem(`crate.${k}`);
}

const state = {
  lib: { collection: [], wantlist: [] },
  listens: {},
  queue: [],
  me: { user: null, admin: false },
  demo: false,
  updatedAt: null,
  tab: localStorage.getItem('rezcord.tab') || 'collection',
  sort: SORTS[localStorage.getItem('rezcord.sort.v2')] ? localStorage.getItem('rezcord.sort.v2') : 'artist',
  query: '',
  items: [],
  pos: 0,
  target: 0,
  focus: -1,
  detail: false,
  detailT: 0,
  queueOpen: false,
  mode: localStorage.getItem('rezcord.mode') === 'list' ? 'list' : '3d',
};
const isAdmin = () => state.me.admin;

const canvas = $('#stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setClearColor(0x000000, 0);
const ANISO = Math.min(8, renderer.capabilities.getMaxAnisotropy());

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
const shelf = new THREE.Group();
scene.add(shelf);
const view = { W: 1, H: 1, size: 300, wpp: 0.005, portrait: true, safeTop: 0, side: 5, headroom: 1 };

// Layout is computed in screen pixels (so the cover lines up with the HTML
// title block underneath it) and converted to world units.
function resize() {
  const W = window.innerWidth, H = window.innerHeight;
  renderer.setSize(W, H, false);
  camera.aspect = W / H;
  view.W = W; view.H = H;
  view.portrait = H >= W;
  document.body.classList.toggle('landscape', !view.portrait);
  view.side = view.portrait ? 7 : 6;
  const topbar = $('#topbar');
  view.safeTop = Math.max(0, parseFloat(getComputedStyle(topbar).paddingTop) - 10);
  const top = topbar.offsetHeight;
  const bottom = $('#bottombar').offsetHeight;
  if (!view.portrait) { layoutLandscape(W, H, top, bottom); scrub.measure(); return; }
  const infoH = $('#info').offsetHeight || 80;
  const gap = 20;
  const peekVis = view.portrait ? PEEK + R / S - 0.5 : 0; // visible record above the sleeve (× S)
  const avail = H - top - bottom - infoH - gap - 24;
  const size = Math.max(100, view.portrait
    ? Math.min(W * 0.76, avail / (1 + peekVis), 540)
    : Math.min(W * 0.34, avail));
  view.size = size;
  view.wpp = S / size;

  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.set(0, 0, (H * view.wpp) / (2 * tan));
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();

  const compH = size * (1 + peekVis) + gap + infoH;
  const free = H - top - bottom - compH;
  const coverTop = top + Math.max(8, free * 0.45) + size * peekVis;
  // room above the peeking record for extra LPs stacked upward (world units)
  view.headroom = Math.max(0, Math.max(8, free * 0.45) - 10) * view.wpp;
  const coverCX = view.portrait ? W / 2 : W / 2 - size * 0.2;
  shelf.position.set((coverCX - W / 2) * view.wpp, (H / 2 - (coverTop + size / 2)) * view.wpp, 0);

  const info = $('#info');
  info.style.left = `${coverCX - size / 2}px`;
  info.style.top = `${coverTop + size + gap}px`;
  info.style.width = `${view.portrait ? size : Math.min(W - 40, size * 1.45)}px`;
  scrub.measure();
}

// Landscape phone: height is the scarce resource, so the title block moves
// beside the shelf instead of under it. The shelf (cover + tight side stack)
// lives in the left ~60% of the screen; title, artist and buttons sit in a
// column on the right, vertically centred on the cover.
function layoutLandscape(W, H, top, bottom) {
  const safeL = Math.max(0, parseFloat(getComputedStyle($('#topbar')).paddingLeft) - 16); // notch side
  const avail = H - top - bottom - 12;
  // the side stack reaches ~1.15 cover-widths each side of the centre
  const size = Math.max(100, Math.min(avail * 0.94, W * 0.27, 560));
  view.size = size;
  view.wpp = S / size;
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.set(0, 0, (H * view.wpp) / (2 * tan));
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();

  const coverCX = Math.max(safeL + size * 0.62, W * 0.29);
  const coverCY = top + 6 + avail / 2;
  shelf.position.set((coverCX - W / 2) * view.wpp, (H / 2 - coverCY) * view.wpp, 0);

  const info = $('#info');
  const left = Math.max(coverCX + size * 1.25, W * 0.6);
  info.style.left = `${left}px`;
  info.style.width = `${Math.max(160, W - left - 28)}px`;
  view.coverCY = coverCY;
  view.infoMinTop = top;
  centerInfo();
}
// Landscape: keep the title column centred on the cover as its height changes.
function centerInfo() {
  if (view.portrait) return;
  const info = $('#info');
  info.style.top = `${Math.max(view.infoMinTop, view.coverCY - info.offsetHeight / 2)}px`;
}
window.addEventListener('resize', () => resize());
// the browser's own toolbars move when a phone rotates; measure after they settle
window.addEventListener('orientationchange', () => setTimeout(resize, 250));

// ================================================================== textures
const loader = new THREE.TextureLoader();

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
const solidTex = (c) => canvasTex(4, 4, (g, w, h) => { g.fillStyle = c; g.fillRect(0, 0, w, h); });
const placeholders = { light: solidTex('#e3e3e8'), dark: solidTex('#1c1c1e') };
const placeholderTex = () => placeholders[darkMQ.matches ? 'dark' : 'light'];

// Soft drop shadow (visible on the light background, invisible on black).
const shadowTex = canvasTex(256, 256, (g) => {
  g.shadowColor = 'rgba(0,0,0,1)';
  g.shadowBlur = 30;
  g.shadowOffsetX = 1000;
  g.fillStyle = '#000';
  g.fillRect(48 - 1000, 52, 160, 160);
});

function avgColor(img) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    return [r / n, gg / n, b / n].map(Math.round);
  } catch { return null; }
}

const texCache = new Map(); // url -> { tex, color, promise, used }
function getTex(url) {
  let e = texCache.get(url);
  if (!e) {
    e = { tex: null, color: null, used: 0 };
    e.promise = new Promise((resolve) => {
      loader.load(imgSrc(url), (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = ANISO;
        e.tex = t;
        e.color = avgColor(t.image);
        resolve(t);
      }, undefined, () => resolve(null));
    });
    texCache.set(url, e);
  }
  e.used = performance.now();
  return e;
}

function evictTextures() {
  if (texCache.size <= 48) return;
  const inUse = new Set([...live.values()].flatMap((o) => [o.url, artUrl(o.item, 'sm')]));
  const old = [...texCache].filter(([u, e]) => e.tex && !inUse.has(u)).sort((a, b) => a[1].used - b[1].used);
  for (const [u, e] of old.slice(0, texCache.size - 36)) { e.tex.dispose(); texCache.delete(u); }
}

// =================================================================== sleeves
const D = 0.06;           // sleeve thickness: wide enough to show a printed spine (fits 4 discs)
const sleeveGeo = new THREE.BoxGeometry(S, S, D);
const shadowGeo = new THREE.PlaneGeometry(S * 1.6, S * 1.6);
const sleeveFaceGeo = new THREE.PlaneGeometry(S, S);
const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.22, depthWrite: false });
const live = new Map(); // item index -> sleeve object
const pool = [];        // recycled sleeves: no allocation/GC while scrolling fast

const scheme = { dim: 0.02, back: 0.75, gloss: 0.1 };
function applyScheme() {
  const dark = darkMQ.matches;
  shadowMat.opacity = dark ? 0 : 0.22;
  scheme.dim = dark ? 0.09 : 0.02;
  scheme.back = dark ? 0.35 : 0.75;
  scheme.gloss = dark ? 0.16 : 0.1;
  for (const o of live.values()) if (!o.spineRGB) drawSpine(o);
}
darkMQ.addEventListener?.('change', applyScheme);
applyScheme();

// Glossy-sleeve sheen: a soft diagonal light streak that slides across a cover
// as it turns, like light catching a shrink-wrapped LP.
const glareBase = canvasTex(512, 512, (g, w, h) => {
  g.translate(w / 2, h / 2);
  g.rotate(-0.6);
  const gr = g.createLinearGradient(-w * 0.22, 0, w * 0.22, 0);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.42, 'rgba(255,255,255,0.55)');
  gr.addColorStop(0.5, 'rgba(255,255,255,0.8)');
  gr.addColorStop(0.58, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(-w * 0.22, -h, w * 0.44, h * 2);
});
glareBase.wrapS = glareBase.wrapT = THREE.ClampToEdgeWrapping;

// The sleeve's left/right edges are a printed spine: the cover's average colour
// with "Artist · Title" running top to bottom, like a record on a real shelf.
const SPINE_W = 64, SPINE_H = Math.round(SPINE_W * S / D);
const placeholderRGB = () => (darkMQ.matches ? [44, 44, 46] : [222, 222, 227]);

function fitText(g, text, max) {
  if (g.measureText(text).width <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (g.measureText(`${text.slice(0, m).trimEnd()}…`).width <= max) lo = m; else hi = m - 1;
  }
  return lo ? `${text.slice(0, lo).trimEnd()}…` : '';
}

function drawSpine(o) {
  const g = o.spineCanvas.getContext('2d'), w = SPINE_W, h = SPINE_H;
  const rgb = o.spineRGB || placeholderRGB();
  g.fillStyle = `rgb(${rgb.join(',')})`;
  g.fillRect(0, 0, w, h);
  // Folded-cardboard shading: darker at both creases, a faint highlight down the middle.
  const fold = g.createLinearGradient(0, 0, w, 0);
  fold.addColorStop(0, 'rgba(0,0,0,0.3)');
  fold.addColorStop(0.2, 'rgba(0,0,0,0)');
  fold.addColorStop(0.5, 'rgba(255,255,255,0.07)');
  fold.addColorStop(0.8, 'rgba(0,0,0,0)');
  fold.addColorStop(1, 'rgba(0,0,0,0.3)');
  g.fillStyle = fold;
  g.fillRect(0, 0, w, h);
  o.rim.color.setRGB(...rgb.map((v) => (v / 255) * 0.8), THREE.SRGBColorSpace);

  const item = o.item;
  if (!item) { o.spineTex.needsUpdate = true; return; }
  const light = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 > 0.58;
  const ink = light ? '29,29,31' : '255,255,255';
  const font = (wt) => `${wt} ${Math.round(w * 0.4)}px "Plus Jakarta Sans Variable", system-ui, sans-serif`;
  const pad = w * 0.9, room = h - pad * 2, gap = w * 0.35;

  g.save();
  g.translate(w / 2, 0);
  g.rotate(Math.PI / 2); // text runs top to bottom, read with the head tilted right
  g.textBaseline = 'middle';
  g.font = font(800);
  const artist = fitText(g, cleanArtist(item.artist).toUpperCase(), room * 0.55);
  const aw = g.measureText(artist).width;
  g.fillStyle = `rgba(${ink},0.92)`;
  g.fillText(artist, pad, 1);
  g.font = font(500);
  const title = fitText(g, item.title || '', room - aw - gap);
  g.fillStyle = `rgba(${ink},0.7)`;
  g.fillText(title, pad + aw + gap, 1);
  g.restore();
  o.spineTex.needsUpdate = true;
}

// Spines drawn before the web font finished loading used the fallback font.
document.fonts?.ready.then(() => { for (const o of live.values()) drawSpine(o); });

function createSleeve() {
  const front = new THREE.MeshBasicMaterial({ map: placeholderTex() });
  const back = new THREE.MeshBasicMaterial({ map: placeholderTex() });
  const spineCanvas = document.createElement('canvas');
  spineCanvas.width = SPINE_W; spineCanvas.height = SPINE_H;
  const spineTex = new THREE.CanvasTexture(spineCanvas);
  spineTex.colorSpace = THREE.SRGBColorSpace;
  spineTex.anisotropy = ANISO;
  const spine = new THREE.MeshBasicMaterial({ map: spineTex });
  const rim = new THREE.MeshBasicMaterial({ color: 0xdedee3 }); // top and bottom edges
  // BoxGeometry face order: +x, -x, +y, -y, +z (front), -z (back)
  const mesh = new THREE.Mesh(sleeveGeo, [spine, spine, rim, rim, front, back]);
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.position.set(0, -S * 0.05, -D / 2 - 0.02);
  shadow.renderOrder = -1;
  const glareTex = glareBase.clone();
  glareTex.needsUpdate = true;
  const glare = new THREE.MeshBasicMaterial({ map: glareTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 });
  const glareMesh = new THREE.Mesh(sleeveFaceGeo, glare);
  glareMesh.position.z = D / 2 + 0.0005;
  const stickerMat = new THREE.MeshBasicMaterial({ map: stickerTex('WANT') });
  const sticker = new THREE.Mesh(stickerGeo, stickerMat);
  sticker.position.set(S * 0.37, S * 0.37, D / 2 + 0.002);
  sticker.rotation.z = -0.22;
  sticker.visible = false;
  const group = new THREE.Group();
  group.add(shadow, mesh, glareMesh, sticker);
  return { group, mesh, front, back, spine, rim, spineCanvas, spineTex, spineRGB: null, glare, sticker, stickerMat, gen: 0 };
}

// Wishlist sleeves wear a round record-store price sticker: the lowest price
// on the Discogs marketplace, or "WANT" when nobody is selling it.
const stickerGeo = new THREE.CircleGeometry(S * 0.105, 48);
const stickerCache = new Map();
function stickerTex(label) {
  if (stickerCache.has(label)) return stickerCache.get(label);
  const t = canvasTex(256, 256, (g, w) => {
    const c = w / 2;
    g.fillStyle = '#ffa424';
    g.fillRect(0, 0, w, w);
    g.strokeStyle = 'rgba(0,0,0,0.18)'; g.lineWidth = 6;
    g.beginPath(); g.arc(c, c, c - 14, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#1d1d1f';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const font = (px) => `800 ${px}px "Plus Jakarta Sans Variable", system-ui, sans-serif`;
    let px = 86;
    g.font = font(px);
    while (g.measureText(label).width > w * 0.74 && px > 30) { px -= 4; g.font = font(px); }
    g.fillText(label, c, c + 4);
  });
  t.anisotropy = ANISO;
  stickerCache.set(label, t);
  return t;
}
const stickerLabel = (item) => fmtPrice(item.market, true) || 'WANT';

function makeSleeve(i) {
  const o = pool.pop() || createSleeve();
  o.i = i;
  o.item = state.items[i];
  o.mesh.userData.index = i;
  o.gen++;
  o.url = null;
  o.hasTex = false;
  o.front.map = o.back.map = placeholderTex();
  // Tint the spine straight away if this cover's colour is already known.
  o.spineRGB = texCache.get(artUrl(o.item, 'sm'))?.color || null;
  drawSpine(o);
  o.sticker.visible = isWishlist();
  if (o.sticker.visible) o.stickerMat.map = stickerTex(stickerLabel(o.item));
  shelf.add(o.group);
  return o; // cover texture is attached in the frame loop once scrolling slows down
}

function setCover(o, url) {
  if (!url || o.url === url) return;
  o.url = url;
  const gen = o.gen;
  const e = getTex(url);
  const apply = (t) => {
    // Show whatever arrives first; only the latest requested URL may replace a real cover.
    if (!t || o.gen !== gen || (o.url !== url && o.hasTex)) return;
    o.hasTex = true;
    o.front.map = o.back.map = t;
    if (!o.spineRGB && e.color) { o.spineRGB = e.color; drawSpine(o); }
    if (o.i === state.focus && isSettled()) drawLabelFor(o);
  };
  e.tex ? apply(e.tex) : e.promise.then(apply);
}

function releaseSleeve(o) {
  o.gen++;
  if (recordHolder.parent === o.group) o.group.remove(recordHolder);
  shelf.remove(o.group);
  pool.push(o);
}

function syncLive() {
  const n = state.items.length;
  const c = clamp(Math.round(state.pos), 0, Math.max(0, n - 1));
  const lo = Math.max(0, c - view.side), hi = Math.min(n - 1, c + view.side);
  let changed = false;
  for (const [i, o] of live) if (i < lo || i > hi) { releaseSleeve(o); live.delete(i); changed = true; }
  for (let i = lo; i <= hi; i++) if (!live.has(i)) { live.set(i, makeSleeve(i)); changed = true; }
  if (changed) evictTextures();
}

function clearLive() {
  for (const o of live.values()) releaseSleeve(o);
  live.clear();
}

// ==================================================================== record
const LABEL_R = 0.36; // label radius as a fraction of the record radius
const grooves = document.createElement('canvas');
grooves.width = grooves.height = 1024;
{
  const g = grooves.getContext('2d'), c = 512;
  g.fillStyle = '#111112';
  g.beginPath(); g.arc(c, c, c, 0, Math.PI * 2); g.fill();
  for (let r = c * LABEL_R + 8; r < c - 6; r += 2.2) {
    g.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.45)';
    g.lineWidth = 1.1;
    g.beginPath(); g.arc(c, c, r, 0, Math.PI * 2); g.stroke();
  }
  for (const f of [0.52, 0.64, 0.75, 0.86]) {
    g.strokeStyle = 'rgba(255,255,255,0.06)'; g.lineWidth = 3;
    g.beginPath(); g.arc(c, c, c * f, 0, Math.PI * 2); g.stroke();
  }
  g.strokeStyle = 'rgba(255,255,255,0.1)'; g.lineWidth = 5;
  g.beginPath(); g.arc(c, c, c - 3, 0, Math.PI * 2); g.stroke();
}
const labelCanvas = document.createElement('canvas');
labelCanvas.width = labelCanvas.height = 1024;
const recordTex = new THREE.CanvasTexture(labelCanvas);
recordTex.colorSpace = THREE.SRGBColorSpace;
recordTex.anisotropy = ANISO;
let labelUrl = null;

function drawRecordLabel(img, rgb) {
  const g = labelCanvas.getContext('2d'), c = 512, lr = c * LABEL_R;
  g.clearRect(0, 0, 1024, 1024);
  g.drawImage(grooves, 0, 0);
  g.save();
  g.beginPath(); g.arc(c, c, lr, 0, Math.PI * 2); g.clip();
  g.fillStyle = rgb ? `rgb(${rgb.join(',')})` : '#8e8e93';
  g.fillRect(c - lr, c - lr, lr * 2, lr * 2);
  if (img) g.drawImage(img, c - lr, c - lr, lr * 2, lr * 2);
  g.restore();
  g.fillStyle = '#000';
  g.beginPath(); g.arc(c, c, 12, 0, Math.PI * 2); g.fill();
  recordTex.needsUpdate = true;
}
drawRecordLabel(null, null);
// Redrawing the 1024px label is the most expensive thing on a focus change, so
// it only happens once the shelf has come to rest on a record.
function drawLabelFor(o) {
  const e = texCache.get(o.url);
  if (!e?.tex || labelUrl === o.url) return;
  labelUrl = o.url;
  drawRecordLabel(e.tex.image, e.color);
}

// Multi-LP releases slide out one disc per LP, fanned to the right behind the
// first one: DISC_STEP apart, so you can count them without them drifting off.
const MAX_DISCS = 4;
const DISC_STEP = S * 0.1;
const DISC_GAP = 0.014; // spacing through the sleeve's thickness
// Vinyl count from Discogs formats such as "2× Vinyl" (several entries add up).
function discCount(item) {
  let n = 0;
  for (const f of item?.formats || []) {
    const m = /^(?:(\d+)× )?Vinyl$/i.exec(f);
    if (m) n += Number(m[1] || 1);
  }
  return clamp(n || 1, 1, MAX_DISCS);
}

const recordHolder = new THREE.Group();
const recordMat = new THREE.MeshBasicMaterial({ map: recordTex });
const discGeo = new THREE.CylinderGeometry(R, R, 0.012, 128, 1);
const discEdgeMat = new THREE.MeshBasicMaterial({ color: 0x0a0a0a });
const discs = Array.from({ length: MAX_DISCS }, () => {
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(discGeo, [discEdgeMat, recordMat, recordMat]);
  mesh.rotation.x = Math.PI / 2; // cap faces the camera; spin around local Y
  group.add(mesh);
  recordHolder.add(group);
  return { group, mesh };
});

// A static highlight that stays put while the disc spins underneath it.
if (CanvasRenderingContext2D.prototype.createConicGradient) {
  const shineTex = canvasTex(512, 512, (g, w) => {
    const c = w / 2;
    const cg = g.createConicGradient(-0.9, c, c);
    for (const [s, a] of [[0, 0], [0.05, 0.16], [0.12, 0], [0.5, 0], [0.55, 0.1], [0.62, 0], [1, 0]]) cg.addColorStop(s, `rgba(255,255,255,${a})`);
    g.fillStyle = cg;
    g.beginPath(); g.arc(c, c, c - 2, 0, Math.PI * 2); g.arc(c, c, c * LABEL_R, 0, Math.PI * 2, true); g.fill();
  });
  const shineGeo = new THREE.PlaneGeometry(R * 2, R * 2);
  const shineMat = new THREE.MeshBasicMaterial({ map: shineTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  for (const d of discs) {
    const shine = new THREE.Mesh(shineGeo, shineMat);
    shine.position.z = 0.0075;
    d.group.add(shine);
  }
}
let recOut = 0;
let spin = 0;

// ==================================================================== layout
// Positions follow smooth (tanh-based) curves of the offset d, so a cover moving
// from the centre into the side stack never changes speed abruptly — the old
// piecewise layout had a visible "kink" at the first neighbour that made
// finger-swiping feel jerky.
function layout(d) {
  const a = Math.abs(d);
  if (view.portrait) {
    // Big centred cover; neighbours tucked behind, peeking in from the edges.
    const t = Math.tanh(2 * d);
    return { x: S * (0.36 * t + 0.13 * d), z: -S * (0.62 * Math.abs(t) + 0.08 * a), ry: -1.2 * Math.tanh(1.7 * d) };
  }
  // Landscape: a tight stack so the shelf fits the left side of the screen.
  const t = Math.tanh(1.6 * d);
  return { x: S * (0.5 * t + 0.09 * d), z: -S * (0.62 * Math.abs(t) + 0.07 * a), ry: -1.15 * Math.tanh(1.6 * d) };
}

function detailPose() {
  // Where the focused sleeve (+ record pulled out to the right, ~1.55 S wide) sits with the sheet open.
  const { W, H, wpp } = view;
  const panel = $('#panel');
  // owned: sleeve + record pulled out (~1.55 sleeve widths); wishlist: just the sleeve
  // each extra LP fans out another DISC_STEP to the right
  const extra = isWishlist() ? 0 : (discCount(state.items[state.focus]) - 1) * (DISC_STEP / S);
  const comp = isWishlist() ? 1.1 : 1.55 + extra, shift = isWishlist() ? 0 : 0.27 + extra / 2;
  let size, cx, cy;
  if (view.portrait) {
    const t0 = view.safeTop + 16, b0 = H - panel.offsetHeight - 18;
    size = Math.min((W * 0.9) / comp, (b0 - t0) * 0.94);
    cx = W / 2 - shift * size; cy = (t0 + b0) / 2;
  } else {
    const lw = W - panel.offsetWidth;
    size = Math.min((lw * 0.86) / comp, H * 0.72);
    cx = lw / 2 - shift * size; cy = H / 2;
  }
  return { x: (cx - W / 2) * wpp - shelf.position.x, y: (H / 2 - cy) * wpp - shelf.position.y, sc: size / view.size };
}

// ============================================================== render loop
let last = performance.now();
let prevPos = 0, vel = 0;
let momentum = 0; // items/s while a flicked shelf glides
// A jump (restore, search, tab switch) is not a scroll: don't let it read as speed.
function resetMotion() { prevPos = state.pos; vel = 0; momentum = 0; }
const isSettled = () => !drag && !scrub.active && !momentum && Math.abs(state.pos - state.target) < 0.02 && Math.abs(vel) < 0.5;

// Motion model:
//  • finger down  → the shelf eases toward the finger every frame (smooths out
//                   irregular touch events instead of jumping to each one)
//  • flick        → free glide with friction, like a real scroll view…
//  • slow enough  → …then a soft spring settles onto the nearest record
function stepMotion(dt, n) {
  if (drag) {
    state.pos += (state.target - state.pos) * (1 - Math.exp(-dt * 30));
    return;
  }
  if (momentum) {
    state.pos += momentum * dt;
    momentum *= Math.exp(-dt * 3.2);
    const out = state.pos < 0 || state.pos > n - 1;
    if (out || Math.abs(momentum) < 2.2) {
      // land on the record we're drifting toward
      state.target = clampIndex(Math.round(state.pos + (out ? 0 : momentum * 0.16)));
      momentum = 0;
    }
    return;
  }
  const k = scrub.active ? 18 : 10;
  state.pos += (state.target - state.pos) * (1 - Math.exp(-dt * k));
  if (Math.abs(state.target - state.pos) < 1e-4) state.pos = state.target;
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (state.mode === 'list') return; // 3D view hidden: don't spend battery on it
  const n = state.items.length;

  stepMotion(dt, n);
  // scroll velocity (items/s), smoothed — covers lean slightly into fast scrolls
  vel = lerp(vel, dt > 0 ? (state.pos - prevPos) / dt : 0, 1 - Math.exp(-dt * 10));
  prevPos = state.pos;
  const fast = Math.abs(vel) > 7;
  const lean = clamp(-vel * 0.045, -0.22, 0.22);
  state.detailT += ((state.detail ? 1 : 0) - state.detailT) * (1 - Math.exp(-dt * 6));

  syncLive();
  const f = n ? clamp(Math.round(state.pos), 0, n - 1) : -1;
  if (f !== state.focus) setFocus(f);

  const t = ease(clamp(state.detailT, 0, 1));
  const dp = detailPose();
  for (const o of live.values()) {
    // While flying through the collection, skip loading covers that will be gone in a moment.
    if (!o.url && (!fast || Math.abs(o.i - state.pos) < 1.5)) setCover(o, artUrl(o.item, 'sm'));
    const d = o.i - state.pos;
    let { x, z, ry } = layout(d), y = 0, sc = 1;
    const b = 1 - Math.min(Math.abs(d), 6) * scheme.dim;
    if (o.i === state.focus) {
      x = lerp(x, dp.x, t); y = lerp(0, dp.y, t); z = lerp(z, 0, t);
      ry = lerp(ry, 0.16, t); sc = lerp(1, dp.sc, t);
    } else {
      x += (Math.sign(o.i - state.focus) || 1) * view.W * view.wpp * t;
    }
    ry += lean * (1 - t);
    o.group.position.set(x, y, z);
    o.group.rotation.y = ry;
    o.group.scale.setScalar(sc);
    o.front.color.setScalar(b);
    o.back.color.setScalar(b * scheme.back);
    o.spine.color.setScalar(b * 0.94); // edges sit slightly in shade next to the cover
    if (o.sticker.visible) o.stickerMat.color.setScalar(b);
    // sheen: rests just off the cover's top-left corner, sweeps across as it turns/scrolls
    o.glare.map.offset.x = clamp(0.62 + d * 0.55 + ry * 0.12, -1, 1.2);
    o.glare.map.offset.y = -o.glare.map.offset.x * 0.35;
    o.glare.opacity = scheme.gloss * (0.55 + 0.6 * Math.min(1, Math.abs(d))) * (1 - 0.6 * t);
  }

  // Only records you own have a vinyl to slide out.
  const fo = isWishlist() ? null : live.get(state.focus);
  if (fo) {
    if (recordHolder.parent !== fo.group) fo.group.add(recordHolder);
    const settled = Math.abs(state.pos - state.focus) < 0.12 && !drag && !scrub.active;
    if (settled && labelUrl !== fo.url && fo.hasTex) drawLabelFor(fo);
    recOut += ((settled ? 1 : 0) - recOut) * (1 - Math.exp(-dt * (settled ? 4.5 : 16)));
    const e = ease(clamp(recOut, 0, 1));
    recordHolder.position.x = e * lerp(view.portrait ? 0 : S * 0.36, S * 0.55, t);
    recordHolder.position.y = e * lerp(view.portrait ? S * PEEK : 0, 0, t);
    const targetSpin = settled ? lerp(0.5, 3.49, t) : 0; // 3.49 rad/s ≈ 33⅓ rpm
    spin += (targetSpin - spin) * (1 - Math.exp(-dt * 2));
    // Extra LPs fan out the way the record slides: upward on the portrait
    // shelf, to the right in landscape and in the album sheet.
    const n = discCount(fo.item);
    const up = view.portrait ? 1 - t : 0;
    const len = Math.hypot(1 - up, up) || 1;
    // portrait: never let the top disc run into the top bar on short screens
    const stepY = n > 1 ? Math.min(DISC_STEP, view.headroom / (n - 1)) : 0;
    const sx = ((1 - up) / len) * DISC_STEP, sy = (up / len) * lerp(DISC_STEP, stepY, up);
    discs.forEach((d, k) => {
      d.group.visible = k < n;
      if (k >= n) return;
      // first disc in front, the rest stacked behind it inside the sleeve
      d.group.position.set(e * k * sx, e * k * sy, ((n - 1) / 2 - k) * DISC_GAP);
      d.mesh.rotation.y -= spin * dt;
    });
  } else if (recordHolder.parent) {
    recordHolder.parent.remove(recordHolder);
  }

  scrub.update(Math.abs(vel));
  renderer.render(scene, camera);
}

// ===================================================================== focus
let settleTimer = 0;
function setFocus(f) {
  state.focus = f;
  recOut = 0;
  updateInfo();
  if (f < 0) return;
  const item = state.items[f];
  if (state.detail) renderPanel(item);
  clearTimeout(settleTimer);
  settleTimer = setTimeout(onSettle, 280);
}

function onSettle() {
  const f = state.focus;
  if (f < 0 || !state.items[f]) return;
  if (!isSettled()) { settleTimer = setTimeout(onSettle, 150); return; }
  const item = state.items[f];
  localStorage.setItem('rezcord.focus', String(item.id));
  const o = live.get(f);
  if (o) setCover(o, artUrl(item, 'lg')); // full-resolution artwork for the focused record
  loadRelease(item.id).catch(() => {});
  for (const k of [1, -1, 2]) { const nb = state.items[f + k]; if (nb) loadRelease(nb.id).catch(() => {}); }
}

const relCache = new Map();
function loadRelease(id) {
  if (!relCache.has(id)) {
    const p = fetch(`/api/release/${id}`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
    p.catch(() => relCache.delete(id));
    relCache.set(id, p);
  }
  return relCache.get(id);
}

// ================================================================ scrubber
// A custom scrubber: follows the shelf smoothly every frame, shows section ticks
// (letters / decades / years) and a bubble with where you are while moving.
function sectionInfo(item) {
  if (!item) return { key: '', main: '' };
  switch (activeSort()) {
    case 'artist': case 'title': {
      const c = (sortKey(activeSort() === 'title' ? item.title : item.artist)[0] || '#').toUpperCase();
      const l = /[A-Z]/.test(c) ? c : '#';
      return { key: l, main: l, tick: l };
    }
    case 'year': {
      const y = yearOf(item);
      return { key: y ? `${Math.floor(y / 10) * 10}` : '?', main: y ? String(y) : '—', tick: y ? `’${String(Math.floor(y / 10) * 10).slice(2)}` : '' };
    }
    case 'added': {
      const d = item.addedAt ? new Date(item.addedAt) : null;
      return { key: d ? String(d.getFullYear()) : '?', main: d ? d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '—', tick: d ? String(d.getFullYear()) : '' };
    }
    case 'plays': {
      const n = listensOf(item.id).length;
      return { key: String(n), main: n ? `${n}×` : 'Unplayed' };
    }
    case 'price': {
      const p = fmtPrice(item.market, true);
      return { key: p || '—', main: p || '—' };
    }
    case 'recent': {
      const l = listensOf(item.id).at(-1);
      return { key: l ? l.slice(0, 7) : 'never', main: l ? ago(l) : 'Not played' };
    }
  }
  return { key: '', main: '' };
}

const scrub = (() => {
  const el = $('#scrub'), needle = $('#scrubNeedle'), chip = $('#scrubChip');
  let width = 1, left = 0, hideT = 0, shown = false, lastMain = null, lastFrac = -1;
  const api = { active: false };

  api.measure = () => {
    const r = el.getBoundingClientRect();
    width = Math.max(1, r.width);
    left = r.left;
    lastFrac = -1;
  };
  api.renderTicks = () => { lastMain = null; }; // (section labels are only shown in the chip now)
  const fracOf = (p) => { const n = state.items.length; return n > 1 ? clamp(p / (n - 1), 0, 1) : 0; };

  // The chip appears while the finger is down or the shelf is gliding fast, and
  // fades shortly after either stops. (Only the transitions touch the timer.)
  const showChip = (on) => {
    if (on) {
      clearTimeout(hideT); hideT = 0;
      if (!shown) { chip.classList.add('show'); shown = true; }
    } else if (shown && !hideT) {
      hideT = setTimeout(() => { chip.classList.remove('show'); shown = false; hideT = 0; }, api.lifted ? 120 : 380);
    }
  };

  // called every frame from the render loop
  api.update = (speed) => {
    const n = state.items.length;
    const frac = fracOf(state.pos);
    if (Math.abs(frac - lastFrac) > 0.0003) {
      lastFrac = frac;
      const x = frac * width;
      needle.style.setProperty('--x', `${x.toFixed(2)}px`);
      el.style.setProperty('--p', frac.toFixed(4));
      chip.style.setProperty('--x', `${clamp(left + x, 28, window.innerWidth - 28).toFixed(1)}px`);
    }
    const s = sectionInfo(state.items[clamp(Math.round(state.pos), 0, Math.max(0, n - 1))]);
    if (s.main !== lastMain) {
      lastMain = s.main;
      chip.textContent = s.main;
      if (api.active) navigator.vibrate?.(3);
    }
    showChip(n > 1 && (api.active || (!!drag && drag.moved) || speed > 6));
  };

  const setFromX = (clientX) => {
    const n = state.items.length;
    if (n < 2) return;
    state.target = clamp((clientX - left) / width, 0, 1) * (n - 1);
  };
  el.addEventListener('pointerdown', (e) => {
    if (!state.items.length) return;
    api.measure();
    api.active = true;
    api.lifted = false;
    momentum = 0;
    el.classList.add('active');
    el.setPointerCapture(e.pointerId);
    setFromX(e.clientX);
  });
  el.addEventListener('pointermove', (e) => { if (api.active) setFromX(e.clientX); });
  const end = () => {
    if (!api.active) return;
    api.active = false;
    api.lifted = true;
    el.classList.remove('active');
    state.target = clampIndex(Math.round(state.target));
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    const k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (k) { e.preventDefault(); e.stopPropagation(); step(k); }
  });
  return api;
})();

// =================================================================== listens
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function ago(iso) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [u, sec] of units) if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), u);
  return 'just now';
}
const fmtDate = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const listensOf = (id) => state.listens[id] || [];
const timesLabel = (n) => (n === 1 ? 'Played once' : `Played ${n} times`);

// The listen button turns into an "Undo" button for a few seconds after a tap,
// so an accidental press is one more tap to fix.
let pendingUndo = null; // { id, at, timer }
async function logListen(item) {
  if (!isAdmin()) return;
  if (pendingUndo?.id === item.id) return undoListen();
  const at = new Date().toISOString();
  (state.listens[item.id] ||= []).push(at);
  clearTimeout(pendingUndo?.timer);
  pendingUndo = { id: item.id, at, timer: setTimeout(() => { pendingUndo = null; refreshListenUI(item); }, 5000) };
  refreshListenUI(item, true);
  navigator.vibrate?.(8);
  toast(`Listened to “${item.title}”`, { label: 'Undo', fn: () => undoListen() });
  try {
    const r = await fetch(`/api/listens/${item.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ at }) });
    if (!r.ok) throw new Error(r.status === 401 ? 'Sign in again to log listens' : `HTTP ${r.status}`);
  } catch (e) { toast(`Couldn’t save: ${e.message}`); }
}

async function undoListen() {
  const u = pendingUndo;
  if (!u) return;
  clearTimeout(u.timer);
  pendingUndo = null;
  const arr = listensOf(u.id);
  const i = arr.lastIndexOf(u.at);
  if (i >= 0) arr.splice(i, 1);
  if (!arr.length) delete state.listens[u.id];
  const item = [...state.lib.collection, ...state.lib.wantlist].find((x) => x.id === u.id);
  if (item) refreshListenUI(item);
  $('#toast').hidden = true;
  toast('Listen removed');
  try { await fetch(`/api/listens/${u.id}?at=${encodeURIComponent(u.at)}`, { method: 'DELETE' }); } catch { /* ignore */ }
}

async function removeListen(item, at) {
  const arr = listensOf(item.id);
  const i = arr.lastIndexOf(at);
  if (i >= 0) arr.splice(i, 1);
  if (!arr.length) delete state.listens[item.id];
  refreshListenUI(item);
  try { await fetch(`/api/listens/${item.id}?at=${encodeURIComponent(at)}`, { method: 'DELETE' }); } catch { /* ignore */ }
}

function refreshListenUI(item, pulse = false) {
  if (state.mode === 'list') updateListRow(item.id);
  if (currentId() !== item.id) return;
  updateInfo();
  if (pulse) {
    const b = $('#listenBtn');
    b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse');
  }
  const slot = $('#listenSlot');
  if (slot) slot.innerHTML = listenBlock(item);
}

// ===================================================================== queue
const inQueue = (id) => state.queue.find((q) => q.id === id);
let queueTimer = 0;

async function loadQueue() {
  try {
    const r = await fetch('/api/queue').then((res) => res.json());
    state.queue = r.items || [];
    queueChanged();
  } catch { /* offline */ }
}
function pollQueue() {
  clearTimeout(queueTimer);
  queueTimer = setTimeout(async () => { await loadQueue(); pollQueue(); }, state.queueOpen ? 8000 : 30000);
}
function queueChanged() {
  const n = state.queue.length;
  const badge = $('#queueBadge');
  badge.hidden = !n;
  badge.textContent = n > 99 ? '99+' : n;
  updateInfo();
  if (state.queueOpen) renderQueue();
  const item = state.items[state.focus];
  const slot = $('#requestSlot');
  if (slot && item) slot.innerHTML = requestBlock(item);
}

async function requestAlbum(item) {
  if (state.tab !== 'collection' || !state.lib.collection.some((x) => x.id === item.id)) return;
  try {
    const res = await fetch('/api/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id }) });
    const r = await res.json();
    if (!res.ok) throw new Error(r.error || `HTTP ${res.status}`);
    state.queue = r.items;
    queueChanged();
    navigator.vibrate?.(8);
    const b = $('#requestBtn');
    b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse');
    const entry = inQueue(item.id);
    toast(r.created ? `Added to the queue · #${r.position}` : 'Already queued — request counted', {
      label: 'Undo',
      fn: async () => {
        const u = await fetch(`/api/queue/${entry.qid}/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: r.token }) }).then((x) => x.json());
        state.queue = u.items || state.queue;
        queueChanged();
      },
    });
  } catch (e) { toast(e.message); }
}

const QI = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg>',
  req: '<svg viewBox="0 0 24 24"><path d="M4 6.5h11M4 11.5h11M4 16.5h7"/><path d="M18 13v7M14.5 16.5h7"/></svg>',
};

function renderQueue() {
  const body = $('#queueBody');
  const byId = new Map(state.lib.collection.map((x) => [x.id, x]));
  const items = state.queue;
  const head = `<div class="q-head"><h2>Up Next</h2>${isAdmin() && items.length ? '<button class="text-btn" data-qclear>Clear</button>' : ''}</div>`;
  const hint = isAdmin()
    ? `<p class="q-hint">Mark a record <b>Played</b> to take it off the queue and log a listen, or remove it without logging.</p>`
    : `<p class="q-hint">Want to hear something? Tap ${QI.req} under any record to add it to the queue.</p>`;
  if (!items.length) {
    body.innerHTML = head + `<div class="q-empty"><b>Nothing queued yet</b>Requests show up here.</div>` + (isAdmin() ? '' : hint);
    return;
  }
  body.innerHTML = head + hint + `<ol class="q-list">${items.map((q, i) => {
    const x = byId.get(q.id) || q;
    return `<li class="q-row" data-qid="${esc(q.qid)}" data-id="${q.id}">
      <span class="q-num">${i + 1}</span>
      <img src="${esc(imgSrc(artUrl(x, 'th')))}" alt="" loading="lazy">
      <div class="q-text"><b>${esc(x.title)}</b><span>${esc(cleanArtist(x.artist))}${q.requests > 1 ? ` · <em>${q.requests}× requested</em>` : ''} · ${esc(ago(q.lastRequestedAt || q.requestedAt))}</span></div>
      ${isAdmin() ? `<div class="q-actions"><button class="played" data-qplayed aria-label="Mark as played">${QI.check}Played</button><button class="remove" data-qremove aria-label="Remove from queue">${QI.x}</button></div>` : ''}
    </li>`;
  }).join('')}</ol>`;
}

$('#queueBody').addEventListener('click', async (e) => {
  const row = e.target.closest('.q-row');
  try {
    if (e.target.closest('[data-qclear]')) {
      if (!confirm(`Clear all ${state.queue.length} records from the queue? No listens will be logged.`)) return;
      state.queue = (await api('/api/queue', 'DELETE')).items;
      queueChanged();
      return toast('Queue cleared');
    }
    if (!row) return;
    const qid = row.dataset.qid;
    if (e.target.closest('[data-qplayed]')) {
      const r = await api(`/api/queue/${qid}/played`, 'POST');
      state.queue = r.items;
      if (r.listen) state.listens[r.listen.id] = r.listen.listens;
      queueChanged();
      const item = state.lib.collection.find((x) => x.id === Number(row.dataset.id));
      if (item) refreshListenUI(item);
      return toast('Played — listen logged');
    }
    if (e.target.closest('[data-qremove]')) {
      state.queue = (await api(`/api/queue/${qid}`, 'DELETE')).items;
      queueChanged();
      return toast('Removed from the queue');
    }
    // tap a row: show that record
    const id = Number(row.dataset.id);
    if (state.tab !== 'collection') { state.tab = 'collection'; localStorage.setItem('rezcord.tab', 'collection'); }
    if (state.query) closeSearch();
    rebuild(id);
    const i = state.items.findIndex((x) => x.id === id);
    if (i >= 0) {
      state.pos = state.target = i; resetMotion();
      setFocus(i);
      openDetail({ fromQueue: true });
    }
  } catch (err) { toast(err.message); }
});

async function api(url, method = 'GET', body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
  return j;
}

function openQueue() {
  closeMenu();
  if (state.detail) hideDetail();
  state.queueOpen = true;
  document.body.classList.add('queue-open');
  $('#queuePanel').setAttribute('aria-hidden', 'false');
  $('#scrim').hidden = false;
  renderQueue();
  loadQueue();
  pollQueue();
  if (history.state?.detail) history.replaceState({ queue: true }, '');
  else if (!history.state?.queue) history.pushState({ queue: true }, '');
}
function hideQueue() {
  state.queueOpen = false;
  document.body.classList.remove('queue-open');
  $('#queuePanel').setAttribute('aria-hidden', 'true');
  $('#scrim').hidden = true;
  pollQueue();
}
function closeQueue() { if (history.state?.queue) history.back(); else hideQueue(); }
$('#queueBtn').addEventListener('click', openQueue);
$('#queueClose').addEventListener('click', closeQueue);
$('#scrim').addEventListener('click', closeQueue);

// ================================================================ info + UI
function updateInfo() {
  const n = state.items.length;
  const item = state.items[state.focus];
  $('#scrub').setAttribute('aria-valuemax', String(n));
  $('#scrub').setAttribute('aria-valuenow', String(state.focus + 1));
  const lb = $('#listenBtn'), rb = $('#requestBtn'), sb = $('#shopBtn');
  if (!item) {
    $('#infoTitle').textContent = state.query ? 'No Results' : state.tab === 'wantlist' ? 'Wishlist Is Empty' : 'No Records';
    $('#infoArtist').textContent = state.query ? `Nothing matches “${state.query}”` : '';
    $('#infoMeta').textContent = '';
    lb.hidden = rb.hidden = sb.hidden = true;
    return;
  }
  const ls = listensOf(item.id);
  $('#infoTitle').textContent = item.title;
  $('#infoArtist').textContent = item.artist;
  if (isWishlist()) {
    // "Wanted" in the wishlist accent leads the line, so the mode is obvious at a glance
    $('#infoMeta').innerHTML = `<span class="wanted">Wanted</span>${[yearOf(item), item.styles?.[0] || item.genres?.[0]].filter(Boolean).map((s) => ` · ${esc(s)}`).join('')}`;
  } else {
    $('#infoMeta').textContent = [yearOf(item), (item.styles?.[0] || item.genres?.[0]), ls.length ? `Played ${ago(ls.at(-1))}` : null].filter(Boolean).join(' · ');
  }

  // Wishlist: one "shop" button with the lowest marketplace price.
  sb.hidden = !isWishlist();
  if (isWishlist()) {
    const p = fmtPrice(item.market);
    sb.href = marketUrl(item.id);
    sb.classList.toggle('none', !p);
    $('#shopLabel').textContent = p ? `From ${p}` : item.market ? 'None for sale' : 'Shop';
    sb.setAttribute('aria-label', `${forSaleText(item.market)} on Discogs${p ? `, from ${p}` : ''}`);
  }

  const owned = state.tab === 'collection';
  lb.hidden = !owned;
  rb.hidden = !owned;
  const undoing = pendingUndo?.id === item.id;
  lb.classList.toggle('undo', undoing);
  lb.classList.toggle('on', ls.length > 0 && !undoing);
  $('#listenCount').textContent = undoing ? 'Undo' : ls.length || '';
  lb.setAttribute('aria-label', undoing ? 'Undo the listen you just logged' : ls.length ? `${timesLabel(ls.length)}. Log another listen` : 'Log a listen');
  const q = inQueue(item.id);
  rb.classList.toggle('queued', !!q);
  $('#requestLabel').textContent = q ? 'Queued' : 'Request';
  rb.setAttribute('aria-label', q ? 'In the queue — request again' : 'Add to the party queue');
  centerInfo();
}

// Sort ignoring leading articles and accents: "A Tribe Called Quest" files under T.
const sortKey = (s) => (s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/^(the|a|an)\s+/i, '').replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase();
const lastListen = (x) => listensOf(x.id).at(-1) || '';

function rebuild(keepId) {
  const q = state.query.trim().toLowerCase();
  let list = [...(state.lib[state.tab] || [])];
  if (q) list = list.filter((x) => `${x.artist} ${x.title} ${yearOf(x) || ''} ${x.year || ''} ${(x.labels || []).map((l) => l.name).join(' ')} ${(x.genres || []).join(' ')} ${(x.styles || []).join(' ')}`.toLowerCase().includes(q));
  const byArtist = (a, b) => sortKey(a.artist).localeCompare(sortKey(b.artist)) || (yearOf(a) || 9999) - (yearOf(b) || 9999) || a.title.localeCompare(b.title);
  const by = {
    artist: byArtist,
    added: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    year: (a, b) => (yearOf(a) || 9999) - (yearOf(b) || 9999) || byArtist(a, b),
    title: (a, b) => sortKey(a.title).localeCompare(sortKey(b.title)),
    plays: (a, b) => listensOf(b.id).length - listensOf(a.id).length || byArtist(a, b),
    recent: (a, b) => lastListen(b).localeCompare(lastListen(a)) || byArtist(a, b),
    price: (a, b) => (a.market?.low ?? Infinity) - (b.market?.low ?? Infinity) || byArtist(a, b),
  }[activeSort()];
  list.sort(by);
  document.body.classList.toggle('wishlist', isWishlist());
  state.items = list;
  clearLive();
  const idx = keepId != null ? list.findIndex((x) => x.id === keepId) : -1;
  state.pos = state.target = Math.max(0, idx);
  resetMotion();
  // 3D: force setFocus on the next frame. List: the frame loop is paused, so set it directly.
  state.focus = state.mode === 'list' ? (list.length ? Math.max(0, idx) : -1) : -2;
  if (!list.length && state.detail) closeDetail();
  const tabs = $('#tabs');
  tabs.dataset.active = state.tab;
  tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === state.tab)));
  scrub.renderTicks();
  if (state.mode === 'list') { renderList(); scrollListTo(Math.max(0, idx)); updateInfo(); }
}

const currentId = () => state.items[state.focus]?.id;

// ================================================================ list view
const HEADPHONES_SM = '<svg viewBox="0 0 24 24"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.8"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.8"/></svg>';

function sectionOf(item) {
  if (activeSort() === 'year') { const y = yearOf(item); return y ? `${Math.floor(y / 10) * 10}s` : 'Unknown'; }
  const key = activeSort() === 'title' ? sortKey(item.title) : sortKey(item.artist);
  const c = (key[0] || '#').toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}

function rowHtml(x, i) {
  const n = listensOf(x.id).length;
  return `<li class="row" data-i="${i}" data-id="${x.id}">
    <img src="${esc(imgSrc(artUrl(x, 'th')))}" alt="" loading="lazy" decoding="async">
    <div class="row-text"><b>${esc(x.title)}</b><span>${esc(cleanArtist(x.artist))}${yearOf(x) ? ` · ${yearOf(x)}` : ''}</span></div>
    ${isWishlist()
      ? `<span class="row-price ${x.market?.low == null ? 'none' : ''}">${esc(fmtPrice(x.market, true) || (x.market ? 'None for sale' : ''))}</span>`
      : n ? `<span class="row-plays">${HEADPHONES_SM}${n}</span>` : ''}
  </li>`;
}

function renderList() {
  const ul = $('#listItems');
  const grouped = ['artist', 'title', 'year'].includes(activeSort());
  let html = '', cur = null;
  const letters = [];
  state.items.forEach((x, i) => {
    if (grouped) {
      const sec = sectionOf(x);
      if (sec !== cur) { cur = sec; letters.push(sec); html += `<li class="section" data-sec="${esc(sec)}">${esc(sec)}</li>`; }
    }
    html += rowHtml(x, i);
  });
  if (!state.items.length) html = `<li class="empty">${state.query ? `Nothing matches “${esc(state.query)}”` : 'Nothing here yet'}</li>`;
  ul.innerHTML = html;
  const idx = $('#alphaIndex');
  idx.innerHTML = grouped && letters.length > 4 && activeSort() !== 'year'
    ? letters.map((l) => `<span data-sec="${esc(l)}">${esc(l)}</span>`).join('') : '';
}

function scrollListTo(i) {
  const row = $(`#listItems .row[data-i="${i}"]`);
  if (row) row.scrollIntoView({ block: 'center' });
}

function updateListRow(id) {
  const row = $(`#listItems .row[data-id="${id}"]`);
  if (!row) return;
  const i = Number(row.dataset.i);
  row.outerHTML = rowHtml(state.items[i], i);
}

$('#listItems').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  const i = Number(row.dataset.i);
  state.pos = state.target = i; resetMotion();
  setFocus(i);
  openDetail();
});

{
  const idx = $('#alphaIndex');
  let bubble = null;
  const jump = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-sec]');
    if (!el || !idx.contains(el)) return;
    const sec = $(`#listItems .section[data-sec="${CSS.escape(el.dataset.sec)}"]`);
    if (sec) $('#listScroll').scrollTop = sec.offsetTop - parseFloat(getComputedStyle($('#listScroll')).paddingTop) + 4;
    if (!bubble) { bubble = document.createElement('div'); bubble.className = 'index-bubble'; document.body.append(bubble); }
    if (bubble.textContent !== el.dataset.sec) { bubble.textContent = el.dataset.sec; navigator.vibrate?.(3); }
  };
  const end = () => { bubble?.remove(); bubble = null; };
  idx.addEventListener('pointerdown', (e) => { idx.setPointerCapture(e.pointerId); jump(e); });
  idx.addEventListener('pointermove', (e) => { if (bubble) jump(e); });
  idx.addEventListener('pointerup', end);
  idx.addEventListener('pointercancel', end);
}

function setMode(mode) {
  state.mode = mode;
  localStorage.setItem('rezcord.mode', mode);
  document.body.classList.toggle('list-mode', mode === 'list');
  $('#list').hidden = mode !== 'list';
  $('#viewToggleLabel').textContent = mode === 'list' ? 'View as 3D Shelf' : 'View as List';
  if (mode === 'list') {
    renderList();
    scrollListTo(Math.max(0, state.focus));
  } else {
    // pick up where the list was: the 3D shelf jumps to the last opened record
    state.pos = state.target = Math.max(0, state.focus); resetMotion();
    state.focus = -2;
    last = performance.now();
    resize();
  }
}
$('#viewToggle').addEventListener('click', () => {
  closeMenu();
  if (state.detail) closeDetail();
  setMode(state.mode === 'list' ? '3d' : 'list');
});

// ============================================================ detail sheet
const ICON = {
  spotify: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9.5"/><path d="M7.3 9.6c3.2-.9 6.6-.6 9.4.9M7.8 12.6c2.6-.7 5.4-.5 7.7.8M8.4 15.4c2-.5 4.1-.3 5.9.6"/></svg>',
  youtube: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10.2 9.4v5.2l4.4-2.6z" fill="currentColor"/></svg>',
  discogs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="5.5" stroke-width="1.2"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/></svg>',
  headphones: '<svg viewBox="0 0 24 24"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="1.8"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="1.8"/></svg>',
};
const spotifyUrl = (q) => `https://open.spotify.com/search/${encodeURIComponent(q)}`;
const ytSearchUrl = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
const norm = (s) => (s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

function matchVideo(title, videos) {
  const n = norm(title);
  if (!videos?.length || n.length < 3) return null;
  const hits = videos.filter((v) => ` ${(v.title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${n} `));
  return hits.sort((a, b) => a.title.length - b.title.length)[0] || null;
}

function listenBlock(item) {
  const ls = listensOf(item.id);
  if (!isAdmin()) {
    return ls.length ? `<div class="stats-line">${timesLabel(ls.length)} · last ${esc(ago(ls.at(-1)))}</div>` : '';
  }
  const recent = ls.slice(-5).reverse();
  const undoing = pendingUndo?.id === item.id;
  return `
    <div class="listen-row">
      <div class="stats">${ls.length ? timesLabel(ls.length) : 'Not played yet'}<small>${ls.length ? `Last played ${esc(ago(ls.at(-1)))}` : 'Log a listen when you spin it'}</small></div>
      <button class="listen ${undoing ? 'undo' : ls.length ? 'on' : ''}" data-listen aria-label="${undoing ? 'Undo the listen you just logged' : 'Log a listen'}">${ICON.headphones}<span>${undoing ? 'Undo' : '+1'}</span></button>
    </div>
    ${recent.length ? `<div class="history">${recent.map((at) => `<button data-remove="${esc(at)}" title="Tap to remove">${esc(fmtDate(at))}</button>`).join('<span>·</span>')}</div>` : ''}`;
}

const BAG = '<svg viewBox="0 0 24 24"><path d="M5 8h14l-1.2 11.2a1 1 0 0 1-1 .8H7.2a1 1 0 0 1-1-.8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>';

function requestBlock(item) {
  if (isWishlist()) {
    // Wishlist: the main action is finding a copy.
    const m = item.market, p = fmtPrice(m);
    return `<a class="wide-btn buy" href="${marketUrl(item.id)}" target="_blank" rel="noopener">${BAG}${p ? `Buy from ${esc(p)} <small>· ${esc(forSaleText(m))}</small>` : 'Find it on Discogs'}</a>
      <div class="market-note">${m ? `${m.n ? 'Lowest price on the Discogs marketplace' : 'Nobody is selling this pressing right now'} · checked ${esc(ago(new Date(m.at).toISOString()))}` : 'Marketplace prices are checked after each sync'}</div>`;
  }
  if (state.tab !== 'collection') return '';
  const q = inQueue(item.id);
  return `<button class="wide-btn ${q ? 'queued' : ''}" data-request>${QI.req}${q ? `In the queue${q.requests > 1 ? ` · ${q.requests}× requested` : ''}` : 'Request this record'}</button>`;
}

// "Your copy": the pressing you own (often a reissue), plus your Discogs notes.
function copyBlock(item, rel) {
  const label = (rel?.labels || item.labels || [])[0];
  const rows = [
    ['Pressing', [item.year, rel?.country].filter(Boolean).join(' · ')],
    rel?.released && rel.released !== String(item.year) ? ['Released', rel.released] : null,
    label ? ['Label', `${label.name}${label.catno && label.catno !== 'none' ? ` · ${label.catno}` : ''}`] : null,
    ['Format', (rel?.formats || item.formats || []).join(', ')],
    isWishlist() && item.addedAt ? ['Wanted since', fmtDay(item.addedAt)] : null,
    state.tab === 'collection' && item.addedAt ? ['Added', fmtDay(item.addedAt)] : null,
    ...(item.notes || []).map((n) => [n.field, n.value]),
  ].filter((r) => r && r[1]);
  if (!rows.length) return '';
  return `<div class="copy"><h4>${state.tab === 'collection' ? 'Your copy' : 'This release'}</h4><dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></div>`;
}

function panelHeader(item, rel) {
  const r = rel || item;
  const year = yearOf(item);
  const meta = [year ? `${year}` : null, (r.styles?.length ? r.styles : r.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ');
  const artist = cleanArtist(r.artist);
  return `
    <img class="d-art" alt="" src="${esc(imgSrc(artUrl(item, 'sm')))}" srcset="${esc(imgSrc(artUrl(item, 'sm')))} 600w, ${esc(imgSrc(artUrl(item, 'lg')))} 1500w" sizes="300px">
    <h2 class="d-title">${esc(r.title)}</h2>
    <div class="d-artist">${esc(artist)}</div>
    <div class="d-meta">${esc(meta)}</div>
    <div class="d-actions">
      <a class="btn" href="${spotifyUrl(`${r.title} ${artist}`)}" target="_blank" rel="noopener">${ICON.spotify}Spotify</a>
      <a class="btn" href="${ytSearchUrl(`${artist} ${r.title} full album`)}" target="_blank" rel="noopener">${ICON.youtube}YouTube</a>
      <a class="btn" href="${esc(rel?.url || `https://www.discogs.com/release/${item.id}`)}" target="_blank" rel="noopener">${ICON.discogs}Discogs</a>
    </div>
    <div id="requestSlot">${requestBlock(item)}</div>
    <div id="listenSlot">${state.tab === 'collection' ? listenBlock(item) : ''}</div>
    ${copyBlock(item, rel)}`;
}

function trackList(item, rel) {
  const albumArtist = cleanArtist(rel.artist || item.artist);
  const various = /^various/i.test(albumArtist);
  const hasHeadings = rel.tracklist.some((t) => t.heading);
  let side = null, html = '', k = -1;
  for (const t of rel.tracklist) {
    if (t.heading) { html += `<li class="side">${esc(t.heading)}</li>`; continue; }
    k++; // index among real tracks — matches the server's preview list
    if (!hasHeadings) {
      const m = /^([A-Z])/i.exec(t.position || '');
      const s = m ? m[1].toUpperCase() : null;
      if (s && s !== side) { side = s; html += `<li class="side">Side ${esc(s)}</li>`; }
    }
    const artist = cleanArtist(t.artist) || (various ? '' : albumArtist);
    const q = `${t.title} ${artist}`.trim();
    const vid = matchVideo(t.title, rel.videos);
    html += `<li class="tr">
      <span class="pos" data-ti="${k}" data-title="${esc(t.title)}">${esc(t.position)}</span>
      <span class="name">${esc(t.title)}${t.artist ? `<small>${esc(cleanArtist(t.artist))}</small>` : ''}</span>
      <span class="dur">${esc(t.duration)}</span>
      <span class="links">
        <a href="${spotifyUrl(q)}" target="_blank" rel="noopener" aria-label="Find ${esc(t.title)} on Spotify">${ICON.spotify}</a>
        <a href="${vid ? esc(vid.uri) : ytSearchUrl(q)}" class="${vid ? '' : 'search-only'}" target="_blank" rel="noopener" aria-label="${vid ? 'Play' : 'Search'} ${esc(t.title)} on YouTube">${ICON.youtube}</a>
      </span>
    </li>`;
  }
  return `<ol class="tl">${html || '<li class="side">No tracklist on Discogs</li>'}</ol>`;
}

// ============================================================ track previews
// 30-second clips from Apple Music / Deezer, matched per track by the server.
const previewCache = new Map(); // releaseId -> { at, promise }
function loadPreviews(id) {
  const hit = previewCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.promise; // Deezer links expire; refresh now and then
  const promise = fetch(`/api/previews/${id}`).then((r) => (r.ok ? r.json() : { previews: [] })).catch(() => ({ previews: [] }));
  previewCache.set(id, { at: Date.now(), promise });
  return promise;
}

const PV_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><circle class="pv-track" cx="16" cy="16" r="13.5"/><circle class="pv-ring" cx="16" cy="16" r="13.5" pathLength="1"/><path class="pv-play" d="M13.2 10.6v10.8l8.6-5.4z"/><path class="pv-pause" d="M13 11v10M19 11v10"/></svg>';

function attachPreviews(item, body) {
  loadPreviews(item.id).then(({ previews = [], source }) => {
    if (currentId() !== item.id || !state.detail) return;
    let n = 0;
    body.querySelectorAll('.pos[data-ti]').forEach((el) => {
      const url = previews[Number(el.dataset.ti)];
      if (!url || el.querySelector('.pv')) return;
      n++;
      el.classList.add('has-pv');
      el.innerHTML = `<button class="pv" data-pv="${esc(url)}" aria-label="Play a preview of ${esc(el.dataset.title)}">${PV_ICON}</button>`;
    });
    const legend = body.querySelector('.legend');
    if (legend && n) legend.textContent = `▶ plays a 30-second preview from ${source === 'deezer' ? 'Deezer' : 'Apple Music'}. ${legend.textContent}`;
  });
}

const player = (() => {
  const audio = new Audio();
  audio.preload = 'none';
  let btn = null, raf = 0;
  const tick = () => {
    if (!btn) return;
    btn.style.setProperty('--prog', (audio.currentTime / (audio.duration || 30)).toFixed(4));
    raf = requestAnimationFrame(tick);
  };
  function stop() {
    cancelAnimationFrame(raf);
    audio.pause();
    if (btn) { btn.classList.remove('playing', 'loading'); btn.style.setProperty('--prog', 0); }
    btn = null;
  }
  async function toggle(b) {
    if (btn === b) return stop();
    stop();
    btn = b;
    b.classList.add('loading');
    audio.src = b.dataset.pv;
    try {
      await audio.play();
      if (btn !== b) return;
      b.classList.remove('loading');
      b.classList.add('playing');
      tick();
    } catch (e) {
      if (btn === b) { stop(); if (e.name !== 'AbortError') toast('Couldn’t play this preview'); }
    }
  }
  audio.addEventListener('ended', stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  return { toggle, stop };
})();

function renderPanel(item) {
  player.stop();
  const body = $('#panelBody');
  body.innerHTML = panelHeader(item, null) + `<div class="tl">${'<div class="skel"></div>'.repeat(8)}</div>`;
  body.scrollTop = 0;
  loadPreviews(item.id); // start the lookup alongside the tracklist
  loadRelease(item.id).then((rel) => {
    if (currentId() !== item.id || !state.detail) return;
    const hasVideos = rel.videos?.length > 0;
    const keep = body.scrollTop;
    body.innerHTML = panelHeader(item, rel) + trackList(item, rel)
      + (rel.notes ? `<div class="notes">${esc(rel.notes)}</div>` : '')
      + `<div class="legend">${hasVideos ? 'Darker YouTube icons open a matching video listed on Discogs; lighter ones open a search.' : 'Track links open a Spotify or YouTube search.'}</div>`;
    body.scrollTop = keep;
    attachPreviews(item, body);
  }).catch((e) => {
    if (currentId() !== item.id) return;
    body.innerHTML = panelHeader(item, null) + `<p class="notes">Couldn’t load the tracklist (${esc(e.message)}). The server may still be fetching it from Discogs — try again in a moment.</p>`;
  });
}

$('#panelBody').addEventListener('click', (e) => {
  const item = state.items[state.focus];
  if (!item) return;
  const pv = e.target.closest('[data-pv]');
  if (pv) return player.toggle(pv);
  if (e.target.closest('[data-listen]')) logListen(item);
  if (e.target.closest('[data-request]')) requestAlbum(item);
  const rm = e.target.closest('[data-remove]');
  if (rm && isAdmin() && confirm(`Remove the listen from ${fmtDate(rm.dataset.remove)}?`)) removeListen(item, rm.dataset.remove);
});

function openDetail({ fromQueue = false } = {}) {
  const item = state.items[state.focus];
  if (!item) return;
  closeMenu();
  if (fromQueue || state.queueOpen) hideQueue();
  state.detail = true;
  document.body.classList.add('detail');
  $('#panel').setAttribute('aria-hidden', 'false');
  renderPanel(item);
  if (history.state?.queue) history.replaceState({ detail: true }, '');
  else if (!history.state?.detail) history.pushState({ detail: true }, '');
}
function hideDetail() {
  player.stop();
  state.detail = false;
  document.body.classList.remove('detail');
  $('#panel').setAttribute('aria-hidden', 'true');
}
function closeDetail() {
  if (history.state?.detail) history.back(); else hideDetail();
}
window.addEventListener('popstate', () => {
  if (!history.state?.detail) hideDetail();
  if (!history.state?.queue) hideQueue();
});
$('#closeBtn').addEventListener('click', closeDetail);

// Drag a sheet's grabber down to dismiss it.
function sheetDrag(grab, panel, close) {
  let y0 = null, dy = 0;
  grab.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; grab.setPointerCapture(e.pointerId); panel.classList.add('dragging'); });
  grab.addEventListener('pointermove', (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.clientY - y0);
    panel.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (y0 === null) return;
    y0 = null;
    panel.classList.remove('dragging');
    panel.style.transform = '';
    if (dy > 80) close();
  };
  grab.addEventListener('pointerup', end);
  grab.addEventListener('pointercancel', end);
}
sheetDrag($('#grabber'), $('#panel'), closeDetail);
sheetDrag($('#queueGrabber'), $('#queuePanel'), closeQueue);

// ===================================================================== input
let drag = null;
// One record per this many pixels of finger travel; with the layout above the
// centre cover then moves roughly 1:1 under the finger.
const pxPerItem = () => view.size * (view.portrait ? 0.85 : 0.9);
const clampIndex = (i) => clamp(i, 0, Math.max(0, state.items.length - 1));
const step = (k) => { momentum = 0; state.target = clampIndex(Math.round(state.target) + k); };

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag) return;
  closeMenu();
  momentum = 0; // catch a gliding shelf, like touching a spinning platter
  state.target = state.pos;
  scrub.lifted = false;
  drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, p0: state.pos, moved: false, hist: [[performance.now(), state.pos]] };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x0;
  if (!drag.moved && Math.hypot(dx, e.clientY - drag.y0) > 8) { drag.moved = true; drag.x0 = e.clientX; drag.p0 = state.pos; }
  if (!drag.moved || !state.items.length) return;
  const n = state.items.length;
  let p = drag.p0 - (e.clientX - drag.x0) / pxPerItem();
  if (p < 0) p *= 0.35; else if (p > n - 1) p = n - 1 + (p - n + 1) * 0.35; // rubber band
  state.target = p;
  const now = performance.now();
  drag.hist.push([now, p]);
  while (drag.hist.length > 2 && now - drag.hist[0][0] > 100) drag.hist.shift(); // last ~100ms
});
function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null;
  scrub.lifted = true;
  if (!d.moved) { if (!cancelled) tap(e); return; }
  const [t0, p0] = d.hist[0];
  const [t1, p1] = d.hist[d.hist.length - 1];
  const held = performance.now() - t1 > 80; // finger stopped before lifting: no flick
  const v = !held && t1 > t0 ? ((p1 - p0) / (t1 - t0)) * 1000 : 0; // items/s
  if (Math.abs(v) > 2.5) momentum = clamp(v, -45, 45); // glide on from where the shelf is now
  else state.target = clampIndex(Math.round(state.target)); // settle on the record under the finger
}
canvas.addEventListener('pointerup', (e) => endDrag(e, false));
canvas.addEventListener('pointercancel', (e) => endDrag(e, true));

const raycaster = new THREE.Raycaster();
function tap(e) {
  const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects([...live.values()].map((o) => o.mesh), false);
  if (!hits.length) { if (state.detail) closeDetail(); return; }
  const i = hits[0].object.userData.index;
  if (i === state.focus) { if (!state.detail) openDetail(); }
  else state.target = i;
}

let wheelAcc = 0, wheelTimer = 0;
window.addEventListener('wheel', (e) => {
  if (e.target.closest('.sheet, .menu, .list, .dialog')) return;
  e.preventDefault();
  const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 40 : 1);
  wheelAcc += d;
  while (wheelAcc > 60) { step(1); wheelAcc -= 60; }
  while (wheelAcc < -60) { step(-1); wheelAcc += 60; }
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelAcc = 0; }, 180);
}, { passive: false });

window.addEventListener('keydown', (e) => {
  if (e.target.matches('input') && e.key !== 'Escape') return;
  if (!$('#signin').hidden) { if (e.key === 'Escape') closeSignin(); return; }
  const keys = {
    ArrowRight: () => step(1), ArrowDown: () => step(1), ArrowLeft: () => step(-1), ArrowUp: () => step(-1),
    PageDown: () => step(10), PageUp: () => step(-10), Home: () => { state.target = 0; }, End: () => { state.target = clampIndex(1e9); },
    Enter: () => (state.detail ? closeDetail() : openDetail()), ' ': () => (state.detail ? closeDetail() : openDetail()),
    l: () => { const it = state.items[state.focus]; if (it && state.tab === 'collection') logListen(it); },
    q: () => (state.queueOpen ? closeQueue() : openQueue()),
    Escape: () => {
      if (e.target.matches('input')) closeSearch();
      else if (!$('#menu').hidden) closeMenu();
      else if (state.queueOpen) closeQueue();
      else if (state.detail) closeDetail();
    },
  };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});

$('#listenBtn').addEventListener('click', () => { const it = state.items[state.focus]; if (it) logListen(it); });
$('#requestBtn').addEventListener('click', () => { const it = state.items[state.focus]; if (it) requestAlbum(it); });

document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => {
  if (state.tab === b.dataset.tab) return;
  state.tab = b.dataset.tab;
  localStorage.setItem('rezcord.tab', state.tab);
  if (state.detail) closeDetail();
  rebuild();
}));

// ---- search
function openSearch() {
  closeMenu();
  $('#mainBar').hidden = true;
  $('#searchBar').hidden = false;
  $('#search').focus();
}
function closeSearch() {
  const input = $('#search');
  input.value = '';
  input.blur();
  $('#searchBar').hidden = true;
  $('#mainBar').hidden = false;
  if (state.query) { state.query = ''; rebuild(currentId()); }
}
$('#searchBtn').addEventListener('click', openSearch);
$('#searchCancel').addEventListener('click', closeSearch);
let searchTimer = 0;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = e.target.value; rebuild(currentId()); }, 150);
});
$('#search').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

// ---- menu
const CHECK = '<svg class="check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function renderMenu() {
  const hidden = isWishlist() ? COLLECTION_ONLY_SORTS : WISHLIST_ONLY_SORTS;
  $('#sortOptions').innerHTML = Object.entries(SORTS).filter(([k]) => !hidden.has(k)).map(([k, label]) =>
    `<button class="menu-item" role="menuitemradio" data-sort="${k}" aria-checked="${activeSort() === k}"><span>${label}</span>${CHECK}</button>`).join('');
  $('#syncedAt').textContent = state.demo ? 'Demo mode' : state.updatedAt ? `Updated ${ago(state.updatedAt)}` : '';
  const mu = $('#menuUser');
  mu.hidden = !state.me.user;
  mu.innerHTML = state.me.user ? `Signed in as <b>${esc(state.me.user)}</b>` : '';
  $('#authLabel').textContent = state.me.user ? 'Sign out' : 'Sign in';
  $('#authBtn').hidden = state.me.open; // no admin accounts configured: nothing to sign in to
}
function closeMenu() { $('#menu').hidden = true; }
$('#menuBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const m = $('#menu');
  if (m.hidden) { renderMenu(); m.hidden = false; } else m.hidden = true;
});
$('#sortOptions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  state.sort = b.dataset.sort;
  localStorage.setItem('rezcord.sort.v2', state.sort);
  closeMenu();
  rebuild(currentId());
});
document.addEventListener('pointerdown', (e) => {
  if (!$('#menu').hidden && !e.target.closest('#menu, #menuBtn')) closeMenu();
});

// ---- accounts (hidden in the menu; guests never see a prompt)
function applyMe(me) {
  state.me = { user: me.user || null, admin: !!me.admin, open: !!me.open };
  document.body.classList.toggle('admin', state.me.admin);
  updateInfo();
  if (state.detail && state.items[state.focus]) renderPanel(state.items[state.focus]);
  if (state.queueOpen) renderQueue();
}
function openSignin() {
  closeMenu();
  $('#siError').hidden = true;
  $('#signin').hidden = false;
  setTimeout(() => $('#siUser').focus(), 50);
}
function closeSignin() { $('#signin').hidden = true; $('#siPass').value = ''; }
$('#authBtn').addEventListener('click', async () => {
  if (!state.me.user) return openSignin();
  closeMenu();
  const me = await api('/api/logout', 'POST').catch(() => ({ user: null, admin: false }));
  applyMe(me);
  toast('Signed out');
});
$('#siCancel').addEventListener('click', closeSignin);
$('#signin').addEventListener('click', (e) => { if (e.target.id === 'signin') closeSignin(); });
$('#signinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#siSubmit');
  btn.disabled = true;
  try {
    const me = await api('/api/login', 'POST', { user: $('#siUser').value, pass: $('#siPass').value });
    closeSignin();
    applyMe(me);
    toast(`Signed in as ${me.user}`);
  } catch (err) {
    $('#siError').textContent = err.message;
    $('#siError').hidden = false;
  } finally { btn.disabled = false; }
});

// ---- toast
let toastTimer = 0;
function toast(msg, action) {
  const t = $('#toast');
  $('#toastText').textContent = msg;
  const btn = $('#toastAction');
  btn.hidden = !action;
  btn.textContent = action?.label || '';
  btn.onclick = action ? () => { t.hidden = true; action.fn(); } : null;
  t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 5000 : 3000);
}

// ====================================================================== data
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fetchLibrary = () => fetch('/api/library').then((r) => r.json());

function applyLibrary(lib, keepId) {
  state.lib = { collection: lib.collection || [], wantlist: lib.wantlist || [] };
  state.demo = !!lib.demo;
  state.updatedAt = lib.updatedAt;
  rebuild(keepId);
}

$('#syncBtn').addEventListener('click', async () => {
  const btn = $('#syncBtn');
  if (state.demo) { closeMenu(); return toast('Demo mode — add your Discogs details to .env'); }
  if (btn.classList.contains('busy')) return;
  btn.classList.add('busy');
  $('#syncLabel').textContent = 'Syncing…';
  try {
    await api('/api/sync', 'POST');
    let lib;
    do { await sleep(2500); lib = await fetchLibrary(); } while (lib.syncing);
    applyLibrary(lib, currentId());
    if (lib.artPending) watchLibrary();
    toast(lib.error ? `Sync failed: ${lib.error}` : `Synced ${lib.collection.length} records`);
  } catch (e) {
    toast(`Sync failed: ${e.message}`);
  } finally {
    btn.classList.remove('busy');
    $('#syncLabel').textContent = 'Sync with Discogs';
    renderMenu();
  }
});

// While the server is still finding HD artwork / original years, refresh in place.
let libTimer = 0, libPolls = 0;
function watchLibrary() {
  clearTimeout(libTimer);
  libTimer = setTimeout(async () => {
    try {
      libPolls++;
      const lib = await fetchLibrary();
      const fresh = new Map([...lib.collection, ...lib.wantlist].map((x) => [x.id, x]));
      let yearsChanged = false, pricesChanged = false;
      for (const x of [...state.lib.collection, ...state.lib.wantlist]) {
        const f = fresh.get(x.id);
        if (!f) continue;
        if (f.originalYear !== x.originalYear) { x.originalYear = f.originalYear; yearsChanged = true; }
        if ('market' in f && f.market?.at !== x.market?.at) {
          x.market = f.market;
          pricesChanged = true;
          for (const o of live.values()) if (o.item.id === x.id && o.sticker.visible) o.stickerMat.map = stickerTex(stickerLabel(x));
          if (state.mode === 'list' && isWishlist()) updateListRow(x.id);
        }
        if (f.art && f.art.sm !== x.art?.sm) {
          x.art = f.art;
          for (const o of live.values()) if (o.item.id === x.id) { o.url = null; o.hasTex = false; setCover(o, artUrl(x, o.i === state.focus ? 'lg' : 'sm')); }
          if (state.mode === 'list') updateListRow(x.id);
        }
      }
      if (yearsChanged || pricesChanged) {
        updateInfo();
        if (activeSort() === 'year' || activeSort() === 'price') rebuild(currentId());
      }
      const waiting = lib.artPending
        || [...fresh.values()].some((x) => x.masterId && x.originalYear == null)
        || lib.wantlist.some((x) => !x.market);
      if (waiting && libPolls < 60) watchLibrary(); // give up after ~12 minutes (e.g. no token = no prices)
    } catch { watchLibrary(); }
  }, 12000);
}

async function boot() {
  const overlay = $('#overlay');
  overlay.hidden = false;
  try {
    const [libRes, listens, me] = await Promise.all([
      fetchLibrary(),
      fetch('/api/listens').then((r) => r.json()).catch(() => ({})),
      fetch('/api/me').then((r) => r.json()).catch(() => ({ user: null, admin: false })),
    ]);
    let lib = libRes;
    state.listens = listens;
    applyMe(me);
    while (!lib.updatedAt && lib.syncing) {
      $('#overlayText').textContent = 'Syncing with Discogs…';
      await sleep(2500);
      lib = await fetchLibrary();
    }
    if (!lib.updatedAt && lib.error) {
      $('#overlayText').textContent = `Couldn’t reach Discogs: ${lib.error}`;
      return;
    }
    const savedId = Number(localStorage.getItem('rezcord.focus')) || undefined;
    applyLibrary(lib, savedId);
    setMode(state.mode);
    overlay.hidden = true;
    loadQueue();
    pollQueue();
    watchLibrary();
    if (lib.demo) toast('Demo mode — fictional records');
  } catch (e) {
    $('#overlayText').textContent = `Couldn’t load the library: ${e.message}`;
  }
}

resize();
requestAnimationFrame(frame);
boot();
