// Lays stops out on a timeline and answers "what does the camera see at time t?". Pure functions.
export const mercX = lon => (lon + 180) / 360;
export const mercY = lat => {
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
// Mercator units spanned by one km at this y
export const unitsPerKm = y => 1 / (40075.017 * Math.cos(latOf(y) * Math.PI / 180));

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = t => t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
const DAY = 864e5;

// Smooth zoom-and-pan (van Wijk & Nuij 2003): pull back, cross, push in.
export function flight(a, b, rho = 1.25) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), r2 = rho * rho;
  if (d < Math.min(a.w, b.w) * 1e-6) {
    const S = Math.log(b.w / a.w) / rho;
    return { S: Math.abs(S), at: s => ({ x: a.x, y: a.y, w: a.w * Math.exp(rho * S * s), f: s }) };
  }
  const b0 = (b.w ** 2 - a.w ** 2 + r2 * r2 * d * d) / (2 * a.w * r2 * d);
  const b1 = (b.w ** 2 - a.w ** 2 - r2 * r2 * d * d) / (2 * b.w * r2 * d);
  const r0 = -Math.asinh(b0), r1 = -Math.asinh(b1), S = (r1 - r0) / rho;
  return {
    S, at: s => {
      if (s >= 1) return { ...b, f: 1 };
      const k = rho * S * s + r0;
      const f = clamp(a.w / (r2 * d) * (Math.cosh(r0) * Math.tanh(k) - Math.sinh(r0)), 0, 1);
      return { x: a.x + f * dx, y: a.y + f * dy, w: a.w * Math.cosh(r0) / Math.cosh(k), f };
    },
  };
}

// A point along the gently bowed line between two stops
export function along(a, b, f) {
  const dx = b.x - a.x, dy = b.y - a.y, k = 0.36 * f * (1 - f);
  return { x: a.x + dx * f + dy * k, y: a.y + dy * f - dx * k };
}

// Smallest view holding every stop, going round whichever side of the globe is shorter, never more than one world wide.
function overviewOf(nodes, aspect) {
  const xs = nodes.map(n => n.x - Math.floor(n.x)).sort((a, b) => a - b), ys = nodes.map(n => n.y);
  let gap = xs[0] + 1 - xs.at(-1), start = xs[0];
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; start = xs[i]; }
  const arc = 1 - gap, y0 = Math.min(...ys), y1 = Math.max(...ys), wide = Math.max(1, aspect), high = Math.min(1, aspect);
  const fit = Math.max(1.5 * arc / wide, 1.7 * (y1 - y0) * high, 80 * unitsPerKm((y0 + y1) / 2));
  const w = Math.min(fit, Math.max(1 / wide, 1.15 * (y1 - y0) * high));
  return { x: start + arc / 2, y: (y0 + y1) / 2, w };
}

// aspect = width / height. A view's w is the mercator span of the frame's SHORT side.
export function buildFilm(stops, { aspect = 16 / 9, minKm = 10, speed = 1 } = {}) {
  let ref = mercX(stops[0].lon);
  const nodes = stops.map(s => {
    let x = mercX(s.lon); x -= Math.round(x - ref); ref = x;
    const y = mercY(s.lat), km = unitsPerKm(y);
    let span = minKm * km;
    if (s.approx) span = Math.max(span, s.radiusKm * 2.8 * km);
    const cells = s.cells.map(c => ({ x: mercX(c.lon) + x - mercX(s.lon), y: mercY(c.lat), n: c.n }));
    for (const c of cells) {
      span = Math.max(span, 2.7 * Math.abs(c.x - x) / Math.max(1, aspect), 2.7 * Math.abs(c.y - y) * Math.min(1, aspect));
    }
    const skipped = (s.skipped || []).map(q => { const X = mercX(q.lon); return { x: X - Math.round(X - x), y: mercY(q.lat), approx: q.approx, start: q.start, end: q.end }; });
    return { ...s, x, y, cells, skipped, view: { x, y, w: span } };
  });
  const overview = overviewOf(nodes.flatMap(n => [n, ...n.skipped]), aspect);
  // Same view, on whichever copy of the world the trip starts and ends on
  const beside = n => ({ ...overview, x: overview.x + Math.round(n.x - overview.x) });
  const opening = beside(nodes[0]), closing = beside(nodes.at(-1));

  const segs = [];
  let t = 0;
  const push = (dur, o) => { segs.push({ t0: t, dur: dur / speed, ...o }); t += dur / speed; };
  const fly = (a, b, o) => { const fl = flight(a, b); push(clamp(0.5 * fl.S, 0.9, 4.5), { ...o, fl }); };
  push(2.8, { kind: 'intro', cam: opening });
  fly(opening, nodes[0].view, { kind: 'enter', to: 0 });
  nodes.forEach((n, i) => {
    push(1.1 + 0.28 * Math.log(n.count), { kind: 'stop', at: i, cam: n.view });
    if (i < nodes.length - 1) fly(n.view, nodes[i + 1].view, { kind: 'leg', from: i, to: i + 1 });
  });
  fly(nodes.at(-1).view, closing, { kind: 'leave', from: nodes.length - 1 });
  push(6, { kind: 'outro', cam: closing });
  return { nodes, overview, segs, duration: t, aspect, minKm };
}

export function stateAt(film, time) {
  const t = clamp(time, 0, film.duration - 1e-6);
  let lo = 0, hi = film.segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (film.segs[m].t0 <= t) lo = m; else hi = m - 1; }
  const seg = film.segs[lo], p = clamp((t - seg.t0) / seg.dur, 0, 1), dt = t - seg.t0;
  const st = { kind: seg.kind, p, dt, left: seg.dur - dt, cam: seg.cam, sharp: 1, legF: null };
  const N = film.nodes, d = s => Date.parse(s);
  if (seg.fl) {
    st.cam = seg.fl.at(ease(p));
    st.sharp = 0; // half-resolution tiles while moving, full once settled
    st.legF = st.cam.f;
  }
  // Keep the frame off the empty space beyond the poles; centre the map if it can't be filled
  const half = st.cam.w / Math.min(1, film.aspect) / 2;
  st.cam = { ...st.cam, y: half < 0.5 ? clamp(st.cam.y, half, 1 - half) : 0.5 };
  if (seg.kind === 'stop') {
    st.at = seg.at; st.reached = seg.at;
    st.sharp = clamp(dt / 0.35, 0, 1) * clamp(st.left / 0.2, 0, 1);
    st.date = d(N[seg.at].start) + (d(N[seg.at].end) - d(N[seg.at].start)) * p;
  } else if (seg.kind === 'leg') {
    st.reached = seg.from; st.from = seg.from; st.to = seg.to;
    st.date = d(N[seg.from].end) + (d(N[seg.to].start) - d(N[seg.from].end)) * st.legF;
  } else if (seg.kind === 'leave' || seg.kind === 'outro') {
    st.reached = N.length - 1; st.date = d(N.at(-1).end);
  } else { st.reached = -1; st.date = d(N[0].start); }
  return st;
}

export function stopTime(film, i) {
  const s = film.segs.find(s => s.kind === 'stop' && s.at === i);
  return s.t0 + Math.min(0.4, s.dur / 2);
}

export function formatRange(a, b) {
  const A = new Date(a + 'T00:00Z'), B = new Date(b + 'T00:00Z');
  const m = x => x.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  if (a === b) return `${A.getUTCDate()} ${m(A)}`;
  return m(A) === m(B) ? `${A.getUTCDate()}–${B.getUTCDate()} ${m(A)}` : `${A.getUTCDate()} ${m(A)} – ${B.getUTCDate()} ${m(B)}`;
}
export { DAY };
