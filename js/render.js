import * as tiles from './tiles.js';
import { mercX, mercY, unitsPerKm, stateAt, along, formatRange } from './film.js';

const GOLD = '#ffc53d', SOFT = '#7fe0d0', INK = '#0b1416';
const TITLE = '600 {}px "Barlow Condensed", "Arial Narrow", sans-serif', BODY = '{}px Barlow, "Segoe UI", sans-serif';
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const font = (f, px, w = '') => (w ? w + ' ' : '') + f.replace('{}', px.toFixed(1));

const geo = { countries: [], states: [], places: [], shapes: [] };
function decode(topo) {
  const { scale: [sx, sy], translate: [tx, ty] } = topo.transform;
  // topo.hide: stretches of other countries' borders that repeat India's from a second source
  return topo.arcs.map((a, n) => {
    const pts = new Float64Array(a.length * 2);
    let x = 0, y = 0, x0 = 9, x1 = -9, y0 = 9, y1 = -9;
    a.forEach(([dx, dy], i) => {
      x += dx; y += dy;
      const X = mercX(x * sx + tx), Y = mercY(y * sy + ty);
      pts[2 * i] = X; pts[2 * i + 1] = Y;
      x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
    });
    return { pts, x0, x1, y0, y1, hide: topo.hide?.[n] };
  });
}
export async function loadGeo() {
  const j = async n => { const r = await fetch(`data/${n}.json`); if (!r.ok) throw new Error(`Map file ${n} is missing.`); return r.json(); };
  const [c, s, p] = await Promise.all([j('countries'), j('states'), j('places'),
    ...['600 20px "Barlow Condensed"', '400 20px Barlow', '600 20px Barlow'].map(f => document.fonts.load(f))]);
  const arc = i => { const p = geo.countries[i < 0 ? ~i : i].pts, o = []; for (let k = 0; k < p.length; k += 2) o.push([p[k], p[k + 1]]); return i < 0 ? o.reverse() : o; };
  geo.countries = decode(c);
  geo.shapes = Object.values(c.objects)[0].geometries.filter(g => g.arcs && g.properties?.ADMIN).map(g => {
    const rings = (g.type === 'Polygon' ? [g.arcs] : g.arcs).flat().map(r => r.flatMap(arc));
    return { name: g.properties.ADMIN, rings };
  });
  geo.states = decode(s);
  geo.places = p.map(([name, lon, lat, rank]) => ({ name, x: mercX(lon), y: mercY(lat), rank }));
}

export function countryAt(lat, lon) {
  // The outline is simplified, so a town on the shore can land in the sea: then look a few km around it
  for (const d of [0, 0.03, 0.08]) for (const [i, j] of d ? [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]] : [[0, 0]]) {
    const name = countryExactly(lat + i * d, lon + j * d);
    if (name) return name;
  }
  return null;
}
function countryExactly(lat, lon) {
  const x = mercX(lon), y = mercY(lat);
  for (const { name, rings } of geo.shapes) {
    let inside = false;
    for (const r of rings) for (let i = 1; i < r.length; i++) {
      const a = r[i - 1], b = r[i];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    if (inside) return name;
  }
  return null;
}

const project = (cam, W, H) => {
  const k = Math.min(W, H) / cam.w;
  return { k, X: x => (x - cam.x) * k + W / 2, Y: y => (y - cam.y) * k + H / 2, x0: cam.x - W / 2 / k, x1: cam.x + W / 2 / k, y0: cam.y - H / 2 / k, y1: cam.y + H / 2 / k };
};

// Which imagery to draw, bottom layer first. Blue Marble for wide views, fading into Sentinel-2 close in.
function layers(cam, W, H, sharp) {
  const z = Math.log2(Math.min(W, H) / cam.w / 256), mix = clamp((z - 7.3) / 1.2), out = [];
  const add = (src, alpha) => {
    const full = clamp(Math.floor(z + 0.45), 0, tiles.MAX_Z[src]), half = Math.max(0, Math.min(full, Math.floor(z - 0.55)));
    out.push({ src, z: half, alpha });
    if (full > half && sharp > 0) out.push({ src, z: full, alpha: alpha * sharp });
  };
  if (mix < 1) add('wide', 1);
  if (mix > 0) add('close', mix);
  return out;
}
function* cover(pr, z) {
  const n = 2 ** z;
  for (let y = Math.max(0, Math.floor(pr.y0 * n)); y <= Math.min(n - 1, Math.floor(pr.y1 * n)); y++)
    for (let x = Math.floor(pr.x0 * n); x <= Math.floor(pr.x1 * n); x++) yield [x, y, ((x % n) + n) % n];
}
// Every tile a frame needs; export waits on these so no frame is ever half-loaded.
export function requestTiles(film, t, W, H) {
  const st = stateAt(film, t), pr = project(st.cam, W, H), jobs = [];
  for (const l of layers(st.cam, W, H, st.sharp)) for (const [, y, wx] of cover(pr, l.z)) jobs.push(tiles.want(l.src, l.z, wx, y));
  return Promise.all(jobs);
}
function drawLayer(c, pr, { src, z, alpha }) {
  const s = pr.k / 2 ** z;
  c.globalAlpha = alpha;
  for (const [x, y, wx] of cover(pr, z)) {
    for (let up = 0; up <= Math.min(z, 7); up++) { // falls back to a coarser tile, then to Blue Marble
      const p = tiles.peek(src, z - up, wx >> up, y >> up) || (z - up <= 8 && tiles.peek('wide', z - up, wx >> up, y >> up));
      if (!p) continue;
      const f = 256 / 2 ** up, m = 2 ** up - 1;
      c.drawImage(p, (wx & m) * f, (y & m) * f, f, f, pr.X(x / 2 ** z), pr.Y(y / 2 ** z), s + 0.6, s + 0.6);
      break;
    }
  }
  c.globalAlpha = 1;
}

function lines(c, pr, arcs, minPx) {
  c.beginPath();
  const eps = minPx / pr.k;
  for (let o = Math.floor(pr.x0); o <= Math.floor(pr.x1); o++) {
    for (const a of arcs) {
      if (a.x1 + o < pr.x0 || a.x0 + o > pr.x1 || a.y1 < pr.y0 || a.y0 > pr.y1) continue;
      if (a.x1 - a.x0 < eps && a.y1 - a.y0 < eps) continue;
      const p = a.pts;
      let lx = pr.X(p[0] + o), ly = pr.Y(p[1]);
      c.moveTo(lx, ly);
      for (let i = 2; i < p.length; i += 2) {
        const x = pr.X(p[i] + o), y = pr.Y(p[i + 1]);
        const edge = v => v < 1e-5 || v > 1 - 1e-5; // where the data is cut at 180 degrees: not a border
        if ((edge(p[i]) && edge(p[i - 2])) || a.hide?.some(([s, e]) => i / 2 > s && i / 2 <= e)) { c.moveTo(x, y); lx = x; ly = y; continue; }
        if (i < p.length - 2 && Math.abs(x - lx) + Math.abs(y - ly) < 1.2) continue;
        c.lineTo(x, y); lx = x; ly = y;
      }
    }
  }
}

function halo(c, text, x, y, S, fill = '#fff') {
  c.lineJoin = 'round'; c.lineWidth = 4 * S; c.strokeStyle = 'rgba(8,16,18,.75)';
  c.strokeText(text, x, y); c.fillStyle = fill; c.fillText(text, x, y);
}

function cityLabels(c, pr, W, H, S, km, taken) {
  const reach = 11.5 - Math.log2(Math.max(km, 10) / 10) * 1.12;
  let n = 0;
  c.textAlign = 'left'; c.textBaseline = 'middle';
  for (const p of geo.places) {
    const a = clamp(reach - p.rank);
    if (a <= 0 || n >= 26) break;
    const px = p.x + Math.round((pr.x0 + pr.x1) / 2 - p.x);
    if (px < pr.x0 || px > pr.x1 || p.y < pr.y0 || p.y > pr.y1) continue;
    const X = pr.X(px), Y = pr.Y(p.y), size = (p.rank <= 2 ? 24 : 20) * S;
    c.font = font(BODY, size, p.rank <= 2 ? '600' : '400');
    const w = c.measureText(p.name).width + 14 * S;
    const box = [X - 6 * S, Y - size * .7, X + w + 6 * S, Y + size * .7];
    if (box[2] > W || taken.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    taken.push(box); n++;
    c.globalAlpha = a * .92;
    c.fillStyle = '#fff'; c.beginPath(); c.arc(X, Y, 3 * S, 0, 7); c.fill();
    halo(c, p.name, X + 9 * S, Y, S * .8);
    c.globalAlpha = 1;
  }
}

function trail(c, pr, film, st, S) {
  const N = film.nodes, upto = st.reached, step = 28;
  c.lineCap = 'round';
  const leg = (a, b, f, alpha) => {
    const A = N[a], B = N[b];
    const pad = Math.hypot(B.x - A.x, B.y - A.y) * .1;
    if (Math.max(A.x, B.x) + pad < pr.x0 || Math.min(A.x, B.x) - pad > pr.x1 || Math.max(A.y, B.y) + pad < pr.y0 || Math.min(A.y, B.y) - pad > pr.y1) return;
    c.beginPath();
    for (let i = 0; i <= step; i++) { const p = along(A, B, f * i / step); c.lineTo(pr.X(p.x), pr.Y(p.y)); }
    c.setLineDash(A.approx || B.approx ? [10 * S, 9 * S] : []);
    c.strokeStyle = `rgba(8,16,18,${.5 * alpha})`; c.lineWidth = 7 * S; c.stroke();
    c.strokeStyle = GOLD; c.globalAlpha = alpha; c.lineWidth = 3.4 * S; c.stroke(); c.globalAlpha = 1;
  };
  const end = st.kind === 'outro' || st.kind === 'leave';
  for (let i = 1; i <= upto; i++) leg(i - 1, i, 1, end ? .85 : Math.max(.28, 1 - (upto - i) * .11));
  if (st.kind === 'leg') leg(st.from, st.to, st.legF, 1);
  c.setLineDash([]);
}

// Stops left out to shorten the film: no visit, but the dot keeps their place on the map
function skippedOn(c, pr, film, st, S) {
  for (let i = 0; i <= st.reached; i++) for (const q of film.nodes[i].skipped) {
    if (q.x < pr.x0 || q.x > pr.x1 || q.y < pr.y0 || q.y > pr.y1) continue;
    c.beginPath(); c.arc(pr.X(q.x), pr.Y(q.y), 4.5 * S, 0, 7);
    c.fillStyle = q.approx ? SOFT : GOLD; c.fill(); c.strokeStyle = INK; c.lineWidth = 1.5 * S; c.stroke();
  }
}
function stopsOn(c, pr, film, st, S) {
  film.nodes.forEach((n, i) => {
    if (i > st.reached && !(st.kind === 'enter' && i === 0)) return;
    const X = pr.X(n.x), Y = pr.Y(n.y), here = st.at === i;
    const kmPx = unitsPerKm(n.y) * pr.k, reach = (n.radiusKm + 60) * kmPx + 60;
    if (X < -reach || Y < -reach || X > pr.X(pr.x1) + reach || Y > pr.Y(pr.y1) + reach) return;
    if (n.approx) {
      const r = Math.max(n.radiusKm * kmPx, 9 * S);
      c.globalAlpha = here ? 1 : .55;
      c.fillStyle = 'rgba(127,224,208,.2)'; c.strokeStyle = SOFT; c.lineWidth = 2 * S;
      c.setLineDash([7 * S, 7 * S]); c.beginPath(); c.arc(X, Y, r, 0, 7); c.fill(); c.stroke();
      c.setLineDash([]); c.globalAlpha = 1;
      return;
    }
    const spread = kmPx > 4 * S; // close enough to tell 1 km cells apart
    if (spread) {
      const grow = here ? clamp(st.dt / .5) : 1;
      for (const q of n.cells) {
        const r = Math.min(Math.max((.28 + .12 * Math.log2(q.n)) * kmPx, 5 * S), .7 * kmPx + 5 * S) * grow;
        c.beginPath(); c.arc(pr.X(q.x), pr.Y(q.y), r, 0, 7);
        c.fillStyle = `rgba(255,197,61,${here ? .42 : .2})`; c.fill();
        c.strokeStyle = `rgba(255,232,176,${here ? .95 : .45})`; c.lineWidth = 1.6 * S; c.stroke();
      }
    } else {
      c.beginPath(); c.arc(X, Y, (3.5 + 1.5 * Math.log2(1 + n.count)) * S * .8, 0, 7);
      c.fillStyle = GOLD; c.fill(); c.strokeStyle = INK; c.lineWidth = 1.5 * S; c.stroke();
    }
  });
  if (st.kind === 'leg') {
    const p = along(film.nodes[st.from], film.nodes[st.to], st.legF), X = pr.X(p.x), Y = pr.Y(p.y);
    c.beginPath(); c.arc(X, Y, 10 * S, 0, 7); c.fillStyle = '#fff'; c.fill();
    c.lineWidth = 5 * S; c.strokeStyle = GOLD; c.stroke();
  }
}

function fit(c, text, max) {
  if (c.measureText(text).width <= max) return text;
  while (text.length > 1 && c.measureText(text + '…').width > max) text = text.slice(0, -1);
  return text.trimEnd() + '…';
}

let insetCache = null;
function inset(c, film, st, W, H, S, m) {
  const N = film.nodes, sz = 210 * S, key = film;
  const o = film.overview, cam = { x: o.x, y: o.y, w: Math.min(Math.max(o.w * Math.max(1, film.aspect) * .8, 3e-3), 1) };
  if (insetCache?.key !== key || insetCache.sz !== sz) {
    const cv = new OffscreenCanvas(Math.ceil(sz), Math.ceil(sz)), g = cv.getContext('2d'), p = project(cam, sz, sz);
    g.fillStyle = 'rgba(11,20,22,.78)'; g.fillRect(0, 0, sz, sz);
    lines(g, p, geo.states, .6); g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = S; g.stroke();
    lines(g, p, geo.countries, .6); g.strokeStyle = 'rgba(255,255,255,.65)'; g.lineWidth = 1.3 * S; g.stroke();
    insetCache = { key, sz, cv };
  }
  // Fades out when the main view is already the wide one
  const a = clamp(Math.log2(o.w / st.cam.w) - .8);
  if (a <= 0) return;
  const x = W - m - sz, y = m, p = project(cam, sz, sz);
  c.save(); c.globalAlpha = a; c.beginPath(); c.roundRect(x, y, sz, sz, 10 * S); c.clip();
  c.drawImage(insetCache.cv, x, y);
  c.fillStyle = 'rgba(255,197,61,.6)';
  const home = v => v - Math.round(v - o.x);
  for (let i = 0; i <= st.reached; i++) for (const q of [N[i], ...N[i].skipped]) { c.beginPath(); c.arc(x + p.X(home(q.x)), y + p.Y(q.y), 2.4 * S, 0, 7); c.fill(); }
  const X = x + p.X(home(st.cam.x)), Y = y + p.Y(st.cam.y);
  c.beginPath(); c.arc(X, Y, 7 * S, 0, 7); c.strokeStyle = '#fff'; c.lineWidth = 2.5 * S; c.stroke();
  c.restore();
}

function scaleBar(c, cam, pr, x, y, S) {
  const pxKm = unitsPerKm(cam.y) * pr.k, max = 190 * S / pxKm;
  const p = 10 ** Math.floor(Math.log10(max)), km = [5, 2, 1].map(v => v * p).find(v => v <= max) || p, w = km * pxKm;
  c.strokeStyle = '#fff'; c.lineWidth = 2.5 * S; c.beginPath();
  c.moveTo(x, y - 8 * S); c.lineTo(x, y); c.lineTo(x + w, y); c.lineTo(x + w, y - 8 * S); c.stroke();
  c.font = font(BODY, 18 * S, '600'); c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  halo(c, `${km} km`, x + w + 10 * S, y, S * .7);
}

function yearBar(c, film, st, year, W, y, S, m) {
  const a = Date.UTC(year, 0, 1), b = Date.UTC(year + 1, 0, 1), X = d => m + (W - 2 * m) * clamp((d - a) / (b - a));
  c.fillStyle = 'rgba(255,255,255,.25)'; c.fillRect(m, y, W - 2 * m, 3 * S);
  c.fillStyle = GOLD; c.fillRect(m, y, X(st.date) - m, 3 * S);
  film.nodes.forEach((n, i) => {
    if (i > st.reached) return;
    for (const q of [...n.skipped, n]) {
      c.fillStyle = q.approx ? SOFT : GOLD;
      c.fillRect(X(Date.parse(q.start)), y - 7 * S, Math.max(2 * S, X(Date.parse(q.end) + 864e5) - X(Date.parse(q.start))), 7 * S);
    }
  });
  c.beginPath(); c.arc(X(st.date), y + 1.5 * S, 7 * S, 0, 7); c.fillStyle = '#fff'; c.fill();
  c.font = font(BODY, 17 * S); c.fillStyle = 'rgba(255,255,255,.85)'; c.textAlign = 'left'; c.textBaseline = 'top';
  'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').forEach((t, i) => c.fillText(W < 1300 * S ? t[0] : t, X(Date.UTC(year, i, 1)), y + 12 * S));
}

// info: { user, year, stats, photos: Map(url -> ImageBitmap) | null }
export function drawFrame(c, W, H, film, t, info) {
  const st = stateAt(film, t), S = Math.min(W, H) / 1080, m = 48 * S, pr = project(st.cam, W, H);
  const km = st.cam.w / unitsPerKm(st.cam.y);
  c.globalAlpha = 1; c.fillStyle = INK; c.fillRect(0, 0, W, H);
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  for (const l of layers(st.cam, W, H, st.sharp)) drawLayer(c, pr, l);

  c.lineJoin = 'round';
  const sa = clamp(Math.log2(9000 / km));
  if (sa > 0) { lines(c, pr, geo.states, 2.5); c.strokeStyle = `rgba(255,255,255,${.34 * sa})`; c.lineWidth = 1.2 * S; c.stroke(); }
  lines(c, pr, geo.countries, 1.5); c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = 2 * S; c.stroke();

  // Stops sit on one copy of the world; draw them on every copy in view
  const xs = film.nodes.map(n => n.x), lo = Math.floor(pr.x0 - Math.max(...xs)), hi = Math.ceil(pr.x1 - Math.min(...xs));
  const copies = [];
  for (let o = lo; o <= hi; o++) copies.push({ ...pr, X: x => pr.X(x + o), x0: pr.x0 - o, x1: pr.x1 - o });
  for (const q of copies) trail(c, q, film, st, S);
  for (const q of copies) skippedOn(c, q, film, st, S);
  for (const q of copies) stopsOn(c, q, film, st, S);

  const barY = H - 74 * S, cardH = 250 * S;
  cityLabels(c, pr, W, H, S, km, [[0, H - cardH - 90 * S, Math.min(W, 1000 * S), H], [0, barY - 30 * S, W, H], [W - 270 * S, 0, W, 270 * S], [0, 0, 420 * S, 130 * S]]);

  let g = c.createLinearGradient(0, H - 430 * S, 0, H);
  g.addColorStop(0, 'rgba(6,14,18,0)'); g.addColorStop(1, 'rgba(6,14,18,.88)');
  c.fillStyle = g; c.fillRect(0, H - 430 * S, W, 430 * S);

  const opening = st.kind === 'intro' || st.kind === 'enter', ending = st.kind === 'outro';
  const big = opening ? (st.kind === 'intro' ? 1 : clamp(1 - st.p * 4)) : ending ? clamp(st.dt / .8) : 0;
  c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  c.globalAlpha = ending ? 1 : 1 - big; c.font = font(BODY, 24 * S, '600');
  halo(c, `${info.user} · ${info.year}`, m, m + 24 * S, S * .8); c.globalAlpha = 1;

  // Card for the stop we're at, or heading to
  const idx = st.kind === 'stop' ? st.at : st.kind === 'leg' && st.p > .8 ? st.to : st.kind === 'enter' && st.p > .8 ? 0 : -1;
  if (idx >= 0) {
    const n = film.nodes[idx], a = st.kind === 'stop' ? clamp(st.left / .2) : clamp((st.p - .8) * 5);
    c.globalAlpha = a;
    const img = info.photos?.get(n.photo?.url), box = 200 * S, base = barY - 48 * S;
    let x = m;
    if (img) {
      const s = Math.min(img.width, img.height);
      c.save(); c.beginPath(); c.roundRect(m, base - box, box, box, 8 * S); c.clip();
      c.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, m, base - box, box, box); c.restore();
      x += box + 26 * S;
    }
    const max = W - x - m, up = n.rarest ? 32 * S : 0;
    c.font = font(BODY, 30 * S, '600'); c.fillStyle = n.approx ? SOFT : GOLD;
    c.fillText(fit(c, formatRange(n.start, n.end) + (info.stats.countries > 1 && n.country ? ` · ${n.country}` : ''), max), x, base - 118 * S - up);
    c.font = font(TITLE, 68 * S); c.fillStyle = '#fff'; c.fillText(fit(c, n.label, max), x, base - 54 * S - up);
    c.font = font(BODY, 24 * S); c.fillStyle = 'rgba(255,255,255,.88)';
    const line = `${n.count.toLocaleString('en-IN')} observation${n.count > 1 ? 's' : ''}` + (n.approx ? ' · approximate area' : '');
    c.fillText(line, x, base - 18 * S - up);
    if (n.rarest) {
      const tail = `, ${n.rarest.total.toLocaleString('en-IN')} on iNaturalist`;
      c.font = font(BODY, 24 * S, '600'); c.fillStyle = GOLD;
      c.fillText(`Rarest: ${fit(c, n.rarest.name, max - c.measureText('Rarest: ' + tail).width)}${tail}`, x, base - 18 * S);
    }
    if (img) {
      c.font = font(BODY, 16 * S); c.fillStyle = 'rgba(255,255,255,.75)';
      c.fillText(fit(c, `${n.rarest ? 'Photo' : n.photo.name + ', photo'} © ${info.user}, ${n.photo.license.toUpperCase()}`, max), x, base + 8 * S);
    }
    c.globalAlpha = 1;
  }
  if (big > 0) {
    c.globalAlpha = big;
    const base = barY - 60 * S, s = info.stats;
    c.font = font(TITLE, 120 * S);
    halo(c, fit(c, ending ? `${info.year} in the field` : info.user, W - 2 * m), m, base - 62 * S, S);
    c.font = font(BODY, 32 * S, '600'); c.fillStyle = GOLD;
    const f = v => Math.round(v).toLocaleString('en-IN');
    const parts = ending ? [...(s.countries > 1 ? [`${s.countries} countries`] : []), `${f(s.places)} places`, `about ${f(s.km / 10) === '0' ? f(s.km) : f(Math.round(s.km / 100) * 100)} km between stops`, `${f(s.days)} days`, `${f(s.observations)} observations`]
      : [`A year of iNaturalist observations, ${info.year}`];
    const rows = [''];
    for (const q of parts) { const nx = rows.at(-1) ? rows.at(-1) + '  ·  ' + q : q; if (c.measureText(nx).width > W - 2 * m && rows.at(-1)) rows.push(q); else rows[rows.length - 1] = nx; }
    rows.forEach((r, i) => c.fillText(r, m, base - (rows.length - 1 - i) * 40 * S + (rows.length > 1 ? 24 * S : -10 * S)));
    c.globalAlpha = 1;
  }

  inset(c, film, st, W, H, S, m);
  yearBar(c, film, st, info.year, W, barY, S, m);
  scaleBar(c, st.cam, pr, m, m + 70 * S, S);
  const credit = `${tiles.CREDIT}. Observations: iNaturalist. Borders: DataMeet, Natural Earth.`;
  c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = 'rgba(255,255,255,.72)';
  c.font = font(BODY, 14 * S);
  if (c.measureText(credit).width <= W - 2 * m) c.fillText(credit, m, H - 13 * S);
  else {
    const cut = credit.indexOf(', contains') + 1;
    c.fillText(credit.slice(0, cut), m, H - 24 * S); c.fillText(credit.slice(cut + 1), m, H - 7 * S);
  }
}
