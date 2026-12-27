import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { curate, placeName, distKm } from '../js/curate.js';
import { priority, select, thinToLength } from '../js/thin.js';
import { buildFilm, stateAt, flight } from '../js/film.js';

let id = 0;
const ob = (day, h, lat, lon, x = {}) => ({
  id: ++id, observed_on: day, time_observed_at: h === null ? null : `${day}T${String(h).padStart(2, '0')}:00:00+05:30`,
  location: `${lat},${lon}`, obscured: false, positional_accuracy: null, public_positional_accuracy: null, place_guess: null, photos: [], ...x,
});
const obsc = { obscured: true, public_positional_accuracy: 29000 };

test('blank accuracy counts as usable', () => {
  assert.equal(curate([ob('2026-01-01', 9, 13, 77.5)]).stops[0].approx, false);
});
test('obscured points are ignored on days with public ones', () => {
  const r = curate([ob('2026-01-01', 9, 13, 77.5), ob('2026-01-01', 10, 13.2, 77.7, obsc), ob('2026-01-01', 11, 13, 77.5)]);
  assert.equal(r.stops.length, 1);
  assert.equal(r.report.coveredByPublic, 1);
});
test('obscured-only day away from the last stop becomes an approximate stop', () => {
  const r = curate([ob('2026-01-01', 9, 13, 77.5), ob('2026-01-02', 9, 11, 76, obsc), ob('2026-01-02', 10, 11.1, 76.1, obsc)]);
  assert.deepEqual(r.stops.map(s => s.approx), [false, true]);
  assert.ok(r.stops[1].radiusKm >= 29);
});
test('an obscured photo is never shown at an exact stop, and coordinates are rounded', () => {
  const photos = [{ url: 'https://x/photos/1/square.jpg', license_code: 'cc-by' }];
  const r = curate([ob('2026-01-01', 9, 13.12345, 77.56789), ob('2026-01-01', 9, 13.12, 77.57, { ...obsc, photos })]);
  assert.equal(r.stops[0].photo, null);
  assert.deepEqual(r.stops[0].cells, [{ lat: 13.12, lon: 77.57, n: 1 }]);
});
test('impossible jump is dropped and reported; a real flight is kept', () => {
  const r = curate([ob('2026-01-01', 9, 13, 77.5), ob('2026-01-01', 10, 51, 0), ob('2026-01-01', 11, 13, 77.5), ob('2026-01-01', 20, 28.6, 77.2)]);
  assert.equal(r.report.jumps.length, 1);
  assert.equal(r.stops.length, 2);
});
test('untimed record joins its nearest neighbour that day', () => {
  const r = curate([ob('2026-01-01', 9, 13, 77.5), ob('2026-01-01', 15, 12, 76.5), ob('2026-01-01', null, 13.01, 77.5)]);
  assert.deepEqual(r.stops.map(s => s.count), [2, 1]);
});
test('every record is accounted for', () => {
  const recs = [ob('2026-01-01', 9, 13, 77.5), ob('2026-01-01', 9, 13, 77.6, obsc), { ...ob('2026-01-02', 9, 1, 1), location: null },
    ob('2026-01-02', 9, 13.1, 77.6, obsc), ob('2026-01-03', 9, 13, 77, { positional_accuracy: 90000 })];
  const { report: r } = curate(recs);
  assert.equal(r.used + r.noLocation + r.noDate + r.tooVague + r.coveredByPublic + r.nearCurrent + r.jumps.length, recs.length);
});
test('place names drop addresses and codes', () => {
  assert.equal(placeName('8GFP+WXC, Parumala, Kerala 689626, India').text, 'Parumala, Kerala');
  assert.equal(placeName('27, Venkatala, Yelahanka, Bengaluru, Karnataka 560064, India').text, 'Bengaluru, Karnataka');
  assert.equal(placeName('Karnataka, IN').text, 'Karnataka');
  assert.equal(placeName('12 High St, Kerala 689626, India').text, 'Kerala');
  assert.equal(placeName(null), null);
});
test('date line crossing stays short', () => {
  const { stops } = curate([ob('2026-01-01', 9, -17, 179.5), ob('2026-01-03', 9, -17, -179)]);
  const f = buildFilm(stops);
  assert.ok(Math.abs(f.nodes[1].x - f.nodes[0].x) < 0.01);
});
test('camera is continuous and never closer than the minimum view', () => {
  const { stops } = curate([ob('2026-01-01', 9, 13, 77.5), ob('2026-02-01', 9, 28, 77), ob('2026-02-03', 9, 28.15, 77), ob('2026-03-01', 9, 40, -100)]);
  const f = buildFilm(stops);
  const minW = Math.min(...f.nodes.map(n => n.view.w));
  let prev = null;
  for (let t = 0; t < f.duration; t += 1 / 120) {
    const c = stateAt(f, t).cam;
    assert.ok(Number.isFinite(c.x + c.y + c.w) && c.w >= minW * 0.999);
    if (prev) assert.ok(Math.hypot(c.x - prev.x, c.y - prev.y) < 0.25 * c.w && Math.abs(Math.log(c.w / prev.w)) < 0.25, `jump at ${t}`);
    prev = c;
  }
});
test('a round-the-world year fits in one world, in every shape', () => {
  const trip = [[13, 77.5], [51.5, -0.3], [-1.4, 35], [37.8, -122.4], [-17.8, 178], [-13.8, -171.8], [-33.9, 151], [64, -22], [13, 77.5]];
  const { stops } = curate(trip.map(([a, b], i) => ob(`2026-0${i + 1}-01`, 9, a, b)));
  for (const aspect of [16 / 9, 1, 9 / 16]) {
    const f = buildFilm(stops, { aspect }), c = stateAt(f, f.duration).cam;
    const w = c.w * Math.max(1, aspect), h = c.w / Math.min(1, aspect);
    assert.ok(w <= 1 + 1e-9);
    for (const n of f.nodes) {
      const x = n.x - Math.round(n.x - c.x);
      assert.ok(Math.abs(x - c.x) <= w / 2 && Math.abs(n.y - c.y) <= h / 2, `stop out of frame at ${aspect}`);
    }
    assert.ok(Math.abs(c.x - f.nodes.at(-1).x) <= 0.5 + 1e-9);
  }
});
test('flight ends exactly where it should', () => {
  const b = { x: 0.7, y: 0.4, w: 0.001 }, e = flight({ x: 0.2, y: 0.5, w: 0.01 }, b).at(0.999999);
  assert.ok(Math.abs(e.x - b.x) < 1e-5 && Math.abs(e.w - b.w) < 1e-5);
});
test('India outline includes Aksai Chin, Gilgit, Shaksgam, Tawang and not Lahore', () => {
  const d = JSON.parse(readFileSync(new URL('../data/countries.json', import.meta.url)));
  const { scale: [sx, sy], translate: [tx, ty] } = d.transform;
  const arc = i => { let x = 0, y = 0; const a = d.arcs[i < 0 ? ~i : i].map(([p, q]) => [(x += p) * sx + tx, (y += q) * sy + ty]); return i < 0 ? a.reverse() : a; };
  const g = Object.values(d.objects)[0].geometries.find(g => g.properties?.ADMIN === 'India');
  const rings = (g.type === 'Polygon' ? [g.arcs] : g.arcs).flat().map(r => r.flatMap(arc));
  const inside = (x, y) => rings.reduce((c, r) => {
    for (let i = 1; i < r.length; i++) { const a = r[i - 1], b = r[i]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; }
    return c;
  }, false);
  assert.deepEqual([[79.5, 35.2], [74.31, 35.92], [76.2, 36.3], [91.87, 27.59], [74.34, 31.55]].map(p => inside(...p)), [true, true, true, true, false]);
});

const busy = () => { // months around one city, with a few far trips
  const recs = [];
  for (let i = 0; i < 120; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i * 3)).toISOString().slice(0, 10);
    const trip = { 30: [28.6, 77.2], 60: [23.7, 92.7], 90: [15.5, 73.8] }[i] || [13 + (i % 5) * .15, 77.5 + (i % 3) * .15];
    recs.push(ob(d, 9, ...trip));
  }
  return curate(recs).stops;
};
test('thinning meets the target, keeps far trips, order and both ends', () => {
  const stops = busy(), opt = { aspect: 16 / 9, minKm: 10, speed: 1 };
  for (const target of [30, 60, 120]) {
    const r = thinToLength(stops, target, opt);
    assert.ok(r.film.duration <= target && r.film.duration > target * .7, `${target}: ${r.film.duration}`);
    assert.equal(r.stops[0].start, stops[0].start);
    assert.equal(r.stops.at(-1).start, stops.at(-1).start);
    assert.deepEqual(r.stops.map(s => s.start), r.stops.map(s => s.start).sort());
    assert.equal(r.stops.length + r.stops.reduce((n, s) => n + s.skipped.length, 0), stops.length);
    if (target >= 60) for (const p of [{ lat: 28.6, lon: 77.2 }, { lat: 23.7, lon: 92.7 }, { lat: 15.5, lon: 73.8 }]) assert.ok(r.stops.some(s => distKm(s, p) < 15));
  }
});
test('no target, or a film already short enough, keeps every stop', () => {
  const stops = busy(), opt = { aspect: 1, minKm: 10, speed: 1 };
  assert.equal(thinToLength(stops, 0, opt).stops.length, stops.length);
  assert.equal(thinToLength(stops.slice(0, 2), 5, opt).stops.length, 2);
});
test('priority lists each stop once', () => {
  const stops = busy(), o = priority(stops);
  assert.equal(new Set(o).size, stops.length);
  assert.equal(select(stops, o, 10).length, 10);
});

test('the rarest open, wild, species-level record is named and pictured', () => {
  const tx = (name, observations_count, rank_level = 10, x = {}) => ob('2026-01-01', 9, 13, 77.5, {
    taxon: { name, observations_count, rank_level }, photos: [{ url: `https://x/${name}/square.jpg`, license_code: 'cc-by' }], ...x });
  const recs = [tx('Common', 90000), tx('Rare', 40), tx('Genus', 3, 20), tx('Subspecies', 2, 5), tx('Captive', 1, 10, { captive: true }), tx('Secret', 5, 10, obsc)];
  const [s] = curate(recs).stops;
  assert.equal(s.rarest.name, 'Rare');
  assert.equal(s.photo.name, 'Rare');
  const noLicence = curate([tx('Common', 90000), tx('Rare', 40, 10, { photos: [] })]).stops[0];
  assert.equal(noLicence.rarest.name, 'Rare');
  assert.equal(noLicence.photo, null);
  assert.equal(curate([tx('Genus', 3, 20)]).stops[0].rarest, null);
});
