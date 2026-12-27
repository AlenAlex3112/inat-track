// Turns raw iNaturalist records into an ordered list of stops. Pure functions, no DOM.
export const PRECISE_M = 1000;      // public points at or under this accuracy (or with none given) form the route
export const MAX_APPROX_M = 60000;  // anything vaguer than this says nothing useful about travel
const EARTH_KM = 6371.0088;
const rad = d => d * Math.PI / 180;

export function distKm(a, b) {
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Longitude moved to within 180 degrees of a reference, so averages work across the date line.
const near = (lon, ref) => lon - 360 * Math.round((lon - ref) / 360);
const wrap = lon => near(lon, 0);

// Coarse place name. Street addresses, plot numbers and plus codes in place_guess are never used.
export function placeName(guess) {
  if (!guess) return null;
  const parts = guess.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length > 1) parts.pop(); // country
  const region = parts.pop()?.replace(/\s+[A-Z]*\d[\w-]*(\s+\w*\d\w*)?$/, '').trim();
  if (!region || /\d/.test(region)) return null;
  const town = parts.pop();
  return town && !/[\d+]/.test(town) && town.length <= 32
    ? { text: `${town}, ${region}`, detail: 2 } : { text: region, detail: 1 };
}

function toPoint(o) {
  const [lat, lon] = o.location.split(',').map(Number);
  const acc = o.public_positional_accuracy ?? o.positional_accuracy ?? null;
  const photo = (o.photos || []).find(p => p.url && p.license_code);
  return {
    id: o.id, day: o.observed_on, t: o.time_observed_at ? Date.parse(o.time_observed_at) : null,
    // About 1 km: enough for this map, too coarse to pick out a house.
    lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100,
    acc, approx: !!o.obscured || (acc !== null && acc > PRECISE_M), obscured: !!o.obscured,
    place: placeName(o.place_guess),
    // Species only: a genus or subspecies total says nothing about how rare the find is
    species: o.taxon?.rank_level === 10 && o.taxon.observations_count > 0 && !o.captive
      ? { name: o.taxon.preferred_common_name || o.taxon.name, total: o.taxon.observations_count } : null,
    photo: photo && {
      url: photo.url.replace(/\/(square|small|thumb)\./, '/medium.'), license: photo.license_code,
      name: o.taxon?.preferred_common_name || o.taxon?.name || '',
    },
  };
}

// Timed records in order. An untimed one sits beside the nearest timed one that day, else at day's end.
function orderDay(points, mergeKm) {
  const out = points.filter(p => p.t !== null).sort((a, b) => a.t - b.t || a.id - b.id);
  for (const p of points.filter(p => p.t === null).sort((a, b) => a.id - b.id)) {
    let best = -1, bestD = mergeKm;
    out.forEach((q, i) => { const d = distKm(p, q); if (d <= bestD) { best = i; bestD = d; } });
    out.splice(best < 0 ? out.length : best + 1, 0, p);
  }
  return out;
}

function newStop(p) {
  return { lat: p.lat, lon: p.lon, approx: p.approx, points: [p] };
}
function addPoint(s, p) {
  const n = s.points.length;
  s.lat += (p.lat - s.lat) / (n + 1);
  s.lon = wrap(s.lon + (near(p.lon, s.lon) - s.lon) / (n + 1));
  s.points.push(p);
}
function absorb(s, other) { for (const p of other.points) addPoint(s, p); }

const firstT = s => s.points.find(p => p.t !== null)?.t ?? null;
const lastT = s => s.points.findLast(p => p.t !== null)?.t ?? null;
function impossible(a, b) {
  const d = distKm(a, b), t0 = lastT(a), t1 = firstT(b);
  if (d < 200 || t0 === null || t1 === null) return false;
  return d / Math.max((t1 - t0) / 3.6e6, 1 / 60) > 1000;
}

function finish(s) {
  const days = s.points.map(p => p.day).sort();
  const cells = new Map();
  for (const p of s.points) {
    const k = p.lat + ',' + p.lon, c = cells.get(k);
    if (c) c.n++; else cells.set(k, { lat: p.lat, lon: near(p.lon, s.lon), n: 1 });
  }
  const votes = new Map();
  for (const p of s.points) if (p.place) {
    const v = votes.get(p.place.text) || { ...p.place, n: 0 };
    v.n++; votes.set(p.place.text, v);
  }
  const top = [...votes.values()].sort((a, b) => b.detail - a.detail || b.n - a.n)[0];
  // Records whose species may be named here. Obscured ones never are at an exact stop: that would reveal the place.
  const open = s.points.filter(p => s.approx || !p.obscured), photos = open.filter(p => p.photo);
  const rarest = open.filter(p => p.species).sort((a, b) => a.species.total - b.species.total || !!b.photo - !!a.photo || a.id - b.id)[0];
  return {
    lat: s.lat, lon: s.lon, approx: s.approx, count: s.points.length,
    start: days[0], end: days.at(-1), days: new Set(days).size, cells: [...cells.values()],
    radiusKm: s.approx ? Math.max(...s.points.map(p => (p.acc ?? 30000) / 1000), 5) : 0,
    label: top?.text || (s.approx ? 'Approximate area' : 'Unnamed place'),
    rarest: rarest?.species || null,
    // The photo is always of the species named; with none named, one from the middle of the visit
    photo: (rarest ? rarest.photo : photos[Math.floor(photos.length / 2)]?.photo) || null,
  };
}

export function curate(records, { mergeKm = 10 } = {}) {
  const report = { total: records.length, used: 0, noLocation: 0, noDate: 0, tooVague: 0, coveredByPublic: 0, nearCurrent: 0, jumps: [] };
  const byDay = new Map();
  for (const o of records) {
    if (!o.observed_on) { report.noDate++; continue; }
    if (!o.location) { report.noLocation++; continue; }
    const p = toPoint(o);
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) { report.noLocation++; continue; }
    if (p.approx && p.acc !== null && p.acc > MAX_APPROX_M) { report.tooVague++; continue; }
    if (!byDay.has(p.day)) byDay.set(p.day, []);
    byDay.get(p.day).push(p);
  }

  let stops = [];
  for (const day of [...byDay.keys()].sort()) {
    let pts = byDay.get(day);
    const precise = pts.filter(p => !p.approx);
    if (precise.length) { report.coveredByPublic += pts.length - precise.length; pts = precise; }
    for (const p of orderDay(pts, mergeKm)) {
      const cur = stops.at(-1);
      if (cur) {
        const d = distKm(cur, p);
        if (p.approx && !cur.approx && d <= (p.acc ?? 30000) / 1000) { report.nearCurrent++; continue; }
        if (p.approx === cur.approx && d <= (p.approx ? Math.max(mergeKm, 40) : mergeKm)) { addPoint(cur, p); continue; }
      }
      stops.push(newStop(p));
    }
  }

  // A few records that need over 1,000 km/h both to reach and to leave are a wrong date or pin.
  stops = stops.filter((s, i) => {
    const bad = i > 0 && i < stops.length - 1 && s.points.length <= 3 &&
      impossible(stops[i - 1], s) && impossible(s, stops[i + 1]);
    if (bad) report.jumps.push(...s.points.map(p => ({ id: p.id, day: p.day })));
    return !bad;
  });
  const merged = [];
  for (const s of stops) {
    const prev = merged.at(-1);
    if (prev && prev.approx === s.approx && distKm(prev, s) <= mergeKm) absorb(prev, s); else merged.push(s);
  }

  const out = merged.map(finish);
  report.used = out.reduce((n, s) => n + s.count, 0);
  const places = [];
  for (const s of out) if (!places.some(p => distKm(p, s) <= Math.max(mergeKm, s.radiusKm, p.radiusKm))) places.push(s);
  let km = 0;
  for (let i = 1; i < out.length; i++) km += distKm(out[i - 1], out[i]);
  const days = new Set([...byDay.keys()]).size;
  return { stops: out, report, stats: { places: places.length, km, days, observations: records.length } };
}
