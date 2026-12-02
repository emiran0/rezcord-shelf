// Demo data: fictional records with generated SVG covers, so the UI can be
// tried without a Discogs account. Everything is deterministic per id.

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

const ARTISTS = [
  'Velvet Static', 'The Lowland Hum', 'Mara Oyelaran', 'Neon Harbor', 'Pale Orchard', 'Juniper & The Tides',
  'Kasimir Volk', 'Sunday Arcade', 'Delta Moth', 'Iris Calloway', 'Cold Brass Ensemble', 'Halcyon Drive',
  'Tomoko Ren', 'Ghost Atlas', 'Ruby Fennimore', 'Copper Lanterns', 'Wren Hollow', 'Ocean Satellite',
  'Midnight Cartography', 'Ada Thorne Quartet', 'Static Bloom', 'Ferro & Lune', 'Blue Meridian', 'Saint Avalon',
  'Lux Paloma', 'The Quiet Engines', 'Odile Marchetti', 'Westward Choir',
];
const WORDS = [
  'Afterglow', 'Tide', 'Paper', 'Moon', 'Glass', 'House', 'Northern', 'Lights', 'Slow', 'Motion', 'Heart', 'Silver',
  'Summer', 'Static', 'River', 'Neon', 'Dust', 'Golden', 'Hour', 'Velvet', 'Echo', 'Orbit', 'Satellite', 'Garden',
  'Midnight', 'Signal', 'Harbor', 'Fever', 'Dream', 'Cassette', 'Mirror', 'Coast', 'Ember', 'Parade', 'Season',
  'Telephone', 'Window', 'Weather', 'Holiday', 'Cathedral', 'Machine', 'Postcard', 'Lullaby', 'Avenue', 'Comet',
];
const GENRES = [['Electronic', 'Synth-pop'], ['Rock', 'Indie Rock'], ['Jazz', 'Modal'], ['Funk / Soul', 'Disco'], ['Pop', 'Dream Pop'], ['Hip Hop', 'Boom Bap'], ['Folk, World, & Country', 'Folk']];
const PALETTES = [
  ['#f4e9d8', '#e4572e', '#17bebb', '#2e282a'],
  ['#0b132b', '#3a506b', '#5bc0be', '#f7f7ff'],
  ['#ffcb77', '#fe6d73', '#17c3b2', '#227c9d'],
  ['#1a1a1a', '#f2cc8f', '#e07a5f', '#81b29a'],
  ['#ede0d4', '#7f5539', '#b08968', '#2b2d42'],
  ['#3d0c11', '#d4af37', '#f5f0e1', '#a4161a'],
  ['#073b4c', '#06d6a0', '#118ab2', '#ffd166'],
  ['#22223b', '#c9ada7', '#f2e9e4', '#9a8c98'],
  ['#1b1b3a', '#ff4d6d', '#ffd6e0', '#ffb703'],
  ['#2b2d42', '#e9ff70', '#ff70a6', '#70d6ff'],
  ['#f1faee', '#e63946', '#1d3557', '#a8dadc'],
  ['#10002b', '#7b2cbf', '#e0aaff', '#ff9e00'],
];

const titleCase = (ws) => ws.join(' ');
function makeTitle(r, min, max) {
  const n = min + Math.floor(r() * (max - min + 1));
  const ws = new Set();
  while (ws.size < n) ws.add(pick(r, WORDS));
  return titleCase([...ws]);
}

function album(id) {
  const r = mulberry32(id * 7919);
  const artist = ARTISTS[id % ARTISTS.length];
  const title = makeTitle(r, 1, 3);
  const g = pick(r, GENRES);
  const originalYear = 1962 + Math.floor(r() * 60);
  return {
    id,
    instanceId: id,
    title,
    artist,
    originalYear,
    // about half the demo records are later reissues
    year: r() < 0.5 ? originalYear : Math.min(2026, originalYear + 5 + Math.floor(r() * 40)),
    notes: r() < 0.4 ? [{ field: 'Media Condition', value: 'Near Mint (NM or M-)' }, { field: 'Sleeve Condition', value: 'Very Good Plus (VG+)' }] : [],
    cover: `/api/demo/cover/${id}.svg`,
    thumb: `/api/demo/cover/${id}.svg`,
    // a few double and triple LPs, so the demo shows several discs sliding out
    formats: [id % 7 === 0 ? '3× Vinyl' : id % 4 === 0 ? '2× Vinyl' : 'Vinyl', 'LP', 'Album'],
    labels: [{ name: 'Fictional Records', catno: `FR-${100 + id}` }],
    genres: [g[0]],
    styles: [g[1]],
    addedAt: new Date(Date.UTC(2024, 0, 1) + id * 86400000 * 9).toISOString(),
    rating: 0,
  };
}

export function makeDemoLibrary() {
  const collection = Array.from({ length: 28 }, (_, i) => album(i + 1)).reverse();
  const wantlist = Array.from({ length: 10 }, (_, i) => album(i + 101));
  return { collection, wantlist, updatedAt: new Date().toISOString(), user: 'demo' };
}

export function makeDemoRelease(id) {
  const a = album(id);
  const r = mulberry32(id * 104729);
  const perSide = 4 + Math.floor(r() * 3);
  const tracklist = [];
  for (const side of ['A', 'B']) {
    for (let i = 1; i <= perSide; i++) {
      const secs = 150 + Math.floor(r() * 240);
      tracklist.push({ position: `${side}${i}`, title: makeTitle(r, 1, 3), duration: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`, artist: null });
    }
  }
  return {
    ...a,
    released: String(a.year),
    country: pick(r, ['UK', 'US', 'Germany', 'Japan', 'France', 'Netherlands']),
    tracklist,
    images: [{ uri: a.cover, w: 1200, h: 1200, type: 'primary' }],
    videos: [],
    notes: 'Demo record — fictional artist and title.',
    rating: null,
    url: 'https://www.discogs.com/',
  };
}

// ------------------------------------------------------------- cover artwork
export function demoCoverSvg(id) {
  const a = album(id);
  const r = mulberry32(id * 31337);
  const [c0, c1, c2, c3] = pick(r, PALETTES);
  const style = id % 6;
  const S = 1200;
  let art = '';

  if (style === 0) { // sunburst
    const cx = 600, cy = 760, n = 28;
    for (let k = 0; k < n; k += 2) {
      const a1 = (k / n) * Math.PI * 2, a2 = ((k + 1) / n) * Math.PI * 2;
      art += `<polygon points="${cx},${cy} ${cx + Math.cos(a1) * 2000},${cy + Math.sin(a1) * 2000} ${cx + Math.cos(a2) * 2000},${cy + Math.sin(a2) * 2000}" fill="${c1}"/>`;
    }
    art += `<circle cx="${cx}" cy="${cy}" r="230" fill="${c2}"/><circle cx="${cx}" cy="${cy}" r="120" fill="${c3}"/>`;
  } else if (style === 1) { // overlapping rings
    for (let k = 0; k < 7; k++) {
      art += `<circle cx="${200 + r() * 800}" cy="${250 + r() * 750}" r="${120 + r() * 320}" fill="none" stroke="${[c1, c2, c3][k % 3]}" stroke-width="${30 + r() * 70}" opacity="0.88"/>`;
    }
  } else if (style === 2) { // diagonal stripes
    art += `<g transform="rotate(-32 600 600)">`;
    for (let x = -800; x < 2000; x += 110) art += `<rect x="${x}" y="-600" width="${40 + r() * 40}" height="2400" fill="${x % 220 === 0 ? c1 : c2}"/>`;
    art += `</g><rect x="0" y="780" width="1200" height="420" fill="${c3}"/>`;
  } else if (style === 3) { // dot grid
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
      const rad = 8 + r() * 40;
      art += `<circle cx="${50 + x * 100}" cy="${50 + y * 100}" r="${rad}" fill="${r() > 0.5 ? c1 : c2}"/>`;
    }
  } else if (style === 4) { // giant type
    const word = esc(a.title.split(' ')[0].toUpperCase());
    art += `<rect width="${S}" height="${S}" fill="${c1}"/>`;
    art += `<text x="-30" y="760" font-family="Impact, 'Arial Black', sans-serif" font-size="${Math.min(560, 4200 / Math.max(3, word.length))}" fill="${c0}" letter-spacing="-10">${word}</text>`;
    art += `<rect x="0" y="0" width="1200" height="1200" fill="none" stroke="${c3}" stroke-width="60"/>`;
  } else { // waves
    for (let k = 0; k < 10; k++) {
      const y0 = 140 + k * 100, amp = 30 + r() * 60, ph = r() * 6;
      let d = `M -20 ${y0}`;
      for (let x = 0; x <= 1240; x += 40) d += ` L ${x} ${(y0 + Math.sin(x / 120 + ph) * amp).toFixed(1)}`;
      art += `<path d="${d}" fill="none" stroke="${[c1, c2, c3][k % 3]}" stroke-width="26" stroke-linecap="round"/>`;
    }
  }

  const dark = style === 2 ? c0 : c3;
  const textFill = style === 4 ? c3 : style === 2 ? c0 : c0 === '#1a1a1a' || c0.startsWith('#0') || c0.startsWith('#1') || c0.startsWith('#2') || c0.startsWith('#3') ? '#ffffff' : dark;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
<rect width="${S}" height="${S}" fill="${c0}"/>
${art}
<text x="70" y="${style === 2 ? 930 : 130}" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="54" letter-spacing="6" fill="${style === 2 ? c0 : textFill}">${esc(a.artist.toUpperCase())}</text>
<text x="70" y="${style === 2 ? 1030 : 1120}" font-family="Georgia, 'Times New Roman', serif" font-style="italic" font-size="76" fill="${style === 2 ? c0 : textFill}">${esc(a.title)}</text>
</svg>`;
}
