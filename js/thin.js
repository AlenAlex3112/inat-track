// Shortens a film by visiting fewer stops while keeping the spread of places, then of dates. Pure functions.
import { distKm } from './curate.js';
import { buildFilm } from './film.js';

const day = s => Date.parse(s) / 864e5;

// Stop indexes, most worth keeping first, so any prefix is itself a well-spread selection.
// Three picks in four take the stop farthest from everything kept; the fourth fills the longest gap in time.
export function priority(stops, nearKm = 10) {
  const n = stops.length, when = stops.map(s => day(s.start));
  const far = new Array(n).fill(Infinity), gap = new Array(n).fill(Infinity), left = new Set(stops.keys()), order = [];
  const keep = i => {
    order.push(i); left.delete(i);
    for (const j of left) {
      far[j] = Math.min(far[j], distKm(stops[i], stops[j]));
      gap[j] = Math.min(gap[j], Math.abs(when[i] - when[j]));
    }
  };
  keep(0);
  if (n > 1) keep(n - 1);
  while (left.size) {
    const pick = score => {
      let best = -1;
      for (const j of left) if (best < 0 || score[j] > score[best] || (score[j] === score[best] && stops[j].count > stops[best].count)) best = j;
      return best;
    };
    const place = pick(far);
    keep(order.length % 4 === 3 || far[place] <= nearKm ? pick(gap) : place);
  }
  return order;
}

// Kept stops in date order; each carries the stops skipped just before it.
export function select(stops, order, k) {
  const kept = new Set(order.slice(0, k)), out = [];
  let skipped = [];
  stops.forEach((s, i) => { if (kept.has(i)) { out.push({ ...s, skipped }); skipped = []; } else skipped.push(s); });
  return out;
}

// Short cuts also move faster, so more places fit: up to 1.75 times at 30 seconds, no change from 3 minutes up
const paceFor = seconds => Math.max(1, Math.min(1.75, 1 + 0.75 * Math.log(180 / seconds) / Math.log(6)));

export function thinToLength(stops, seconds, options) {
  const all = select(stops, stops.map((_, i) => i), stops.length), film = buildFilm(all, options);
  if (!seconds || film.duration <= seconds || stops.length < 3) return { stops: all, film, reachKm: 0 };
  options = { ...options, speed: (options.speed || 1) * paceFor(seconds) };
  const order = priority(stops, options.minKm), make = k => { const s = select(stops, order, k); return { stops: s, film: buildFilm(s, options) }; };
  let lo = 2, hi = stops.length;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (make(m).film.duration <= seconds) lo = m; else hi = m; }
  const best = make(lo);
  // How far the least well represented skipped stop is from one that is shown
  let reachKm = 0;
  for (const s of best.stops.flatMap(b => b.skipped)) reachKm = Math.max(reachKm, Math.min(...best.stops.map(b => distKm(b, s))));
  return { ...best, reachKm };
}
