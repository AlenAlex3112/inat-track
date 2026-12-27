// Both sources may appear in exported video: Blue Marble is public domain, Sentinel-2 cloudless 2016 is CC BY 4.0.
// To change the imagery, change the URL and CREDIT together, and check the new licence allows video export.
const SOURCES = {
  wide: (z, x, y) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/${z}/${y}/${x}.jpeg`,
  close: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`,
};
export const CREDIT = 'Imagery: EOxCloudless (cloudless.eox.at) by EOX IT Services GmbH, contains modified Copernicus Sentinel data 2016, CC BY 4.0; NASA Blue Marble';
export const MAX_Z = { wide: 8, close: 14 };
const LIMIT = 900, PARALLEL = 16;

const cache = new Map(); // key -> { img, promise }
const queue = [];
let active = 0;
export const stats = { failed: 0 };

async function load(src, z, x, y) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(SOURCES[src](z, x, y), { signal: AbortSignal.timeout(15000) });
      if (r.ok) return await createImageBitmap(await r.blob());
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 400 * (i + 1)));
  }
  return null;
}
function pump() {
  while (active < PARALLEL && queue.length) {
    const job = queue.pop(); // newest first: what's on screen matters most
    active++;
    load(...job.id).then(img => {
      job.entry.img = img;
      if (!img) { stats.failed++; job.entry.dead = Date.now(); }
      active--; job.done(); pump();
    });
  }
}
export function peek(src, z, x, y) {
  const k = `${src}/${z}/${x}/${y}`, e = cache.get(k);
  if (e) { cache.delete(k); cache.set(k, e); }
  return e?.img || null;
}
export function want(src, z, x, y) {
  const k = `${src}/${z}/${x}/${y}`;
  let e = cache.get(k);
  if (e && !(e.dead && Date.now() - e.dead > 30000)) return e.promise;
  e = { img: null };
  e.promise = new Promise(done => queue.push({ id: [src, z, x, y], entry: e, done }));
  cache.set(k, e);
  for (const [old, o] of cache) {
    if (cache.size <= LIMIT) break;
    if (o.img) { o.img.close(); cache.delete(old); } else if (o.dead) cache.delete(old);
  }
  pump();
  return e.promise;
}
// Drop queued work nobody is waiting for any more (after a seek)
export function forget() {
  for (const j of queue.splice(0)) { cache.delete(j.id.join('/')); j.done(); }
}
