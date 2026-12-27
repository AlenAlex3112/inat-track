import { fetchYear } from './inat.js';
import { curate } from './curate.js';
import { thinToLength } from './thin.js';
import { stopTime, stateAt, formatRange } from './film.js';
import { loadGeo, countryAt, drawFrame, requestTiles } from './render.js';
import { exportMp4, pickCodec, plan } from './export.js';
import * as tiles from './tiles.js';

const $ = id => document.getElementById(id);
const SIZES = { wide: [1920, 1080], square: [1080, 1080], tall: [1080, 1920] };
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const canvas = $('view'), ctx = canvas.getContext('2d', { alpha: false });
let records = null, film = null, info = null, result = null, cut = null, time = 0, playing = false, last = 0, exporting = null, loading = null;

const thisYear = Math.max(2026, new Date().getFullYear());
for (let y = thisYear; y >= 2000; y--) $('year').add(new Option(y, y, y === 2026, y === 2026));

const say = (msg, bad) => { $('status').textContent = msg; $('status').classList.toggle('bad', !!bad); };
const size = () => SIZES[$('shape').value];

function rebuild(keepPlace) {
  const at = film && keepPlace ? time / film.duration : 0;
  const minKm = +$('detail').value;
  result = curate(records, { mergeKm: minKm });
  if (!result.stops.length) {
    film = null; $('studio').hidden = true;
    return say('None of these observations has a location the map can use.', true);
  }
  for (const s of result.stops) s.country = countryAt(s.lat, s.lon);
  result.stats.countries = new Set(result.stops.map(s => s.country).filter(Boolean)).size;
  const [w, h] = size();
  cut = thinToLength(result.stops, +$('target').value, { aspect: w / h, minKm, speed: +$('speed').value });
  film = cut.film;
  info.stats = result.stats;
  canvas.width = w * 2 / 3; canvas.height = h * 2 / 3;
  canvas.style.aspectRatio = `${w} / ${h}`; canvas.style.setProperty('--ratio', w / h);
  time = at * film.duration;
  $('seek').max = film.duration;
  $('studio').hidden = false;
  tiles.forget();
  describe(); loadPhotos(); paint();
}

function describe() {
  const { report: r } = result, stops = cut.stops, all = result.stops.length;
  $('length').textContent = stops.length === all ? `${all} stops, ${clock(film.duration)} long`
    : `${stops.length} of ${all} stops, ${clock(film.duration)} long. Every stop skipped is within ${Math.ceil(cut.reachKm)} km of one shown, and stays on the map as a dot.`;
  describeSize();
  const notes = [
    [r.coveredByPublic, 'obscured or vague, on days that also have exact public records'],
    [r.nearCurrent, 'obscured, but consistent with the stop already shown'],
    [r.noLocation, 'with no public location'], [r.noDate, 'with no public date'], [r.tooVague, 'accurate only to 60 km or worse'],
  ].filter(n => n[0]).map(([n, t]) => { const li = document.createElement('li'); li.textContent = `${n.toLocaleString('en-IN')} ${t}`; return li; });
  if (r.jumps.length) {
    const li = document.createElement('li'); li.append(`${r.jumps.length} that would need travel over 1,000 km/h. Check the date or pin: `);
    r.jumps.forEach((j, i) => { const a = document.createElement('a'); a.href = `https://www.inaturalist.org/observations/${j.id}`; a.textContent = j.day; a.target = '_blank'; a.rel = 'noopener'; li.append(i ? ', ' : '', a); });
    notes.push(li);
  }
  $('used').textContent = `${r.used.toLocaleString('en-IN')} of ${r.total.toLocaleString('en-IN')} observations are on the map.` + (notes.length ? ' Left out:' : '');
  $('notes').replaceChildren(...notes);
  $('stops').replaceChildren(...stops.map((s, i) => {
    const li = document.createElement('li'), b = document.createElement('button');
    const d = document.createElement('span'), p = document.createElement('span'), n = document.createElement('span');
    d.textContent = formatRange(s.start, s.end); p.textContent = s.label + (result.stats.countries > 1 && s.country ? `, ${s.country}` : '') + (s.approx ? ' (approximate)' : ''); n.textContent = s.count;
    b.append(d, p, n); b.type = 'button';
    b.onclick = () => { setPlaying(false); seek(stopTime(film, i)); canvas.scrollIntoView({ block: 'nearest' }); };
    li.append(b); return li;
  }));
}

function describeSize() {
  const { width, height, bitrate } = plan(size(), $('quality').value), mb = bitrate * film.duration / 8e6;
  $('weight').textContent = `${width} × ${height}, about ${mb < 10 ? Math.max(1, Math.round(mb)) : Math.round(mb / 5) * 5} MB`;
}

// info.photos maps a photo URL to its bitmap, or to null while it is still loading
function loadPhotos() {
  if (!$('photos').checked) { info.photos = null; return; }
  const map = info.photos ||= new Map(), before = info.photosReady;
  const todo = [...new Set(cut.stops.map(s => s.photo?.url).filter(u => u && !map.has(u)))];
  for (const u of todo) map.set(u, null);
  const order = new Map(cut.stops.map((s, i) => [s.photo?.url, i]));
  const next = () => { // whichever is needed soonest from the playhead
    if (!todo.length) return null;
    const st = film && stateAt(film, time), cur = st ? st.at ?? st.to ?? 0 : 0, wait = u => { const d = order.get(u) - cur; return d < 0 ? 1e6 - d : d; };
    let best = 0;
    for (let i = 1; i < todo.length; i++) if (wait(todo[i]) < wait(todo[best])) best = i;
    return todo.splice(best, 1)[0];
  };
  info.photosReady = Promise.all([before, ...Array.from({ length: 16 }, async () => {
    for (let u; (u = next());) {
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) continue;
        const full = await createImageBitmap(await r.blob()), s = Math.min(full.width, full.height), px = Math.min(s, 260);
        map.set(u, await createImageBitmap(full, (full.width - s) / 2, (full.height - s) / 2, s, s, { resizeWidth: px, resizeHeight: px, resizeQuality: 'high' }));
        full.close();
        if (!playing && !exporting) paint();
      } catch { /* the stop simply shows no photo */ }
    }
  })]);
}

let painting = 0;
function paint() {
  if (!film) return;
  const id = ++painting, t = time;
  drawFrame(ctx, canvas.width, canvas.height, film, t, info);
  if (!playing) requestTiles(film, t, canvas.width, canvas.height).then(() => { if (id === painting && film) drawFrame(ctx, canvas.width, canvas.height, film, t, info); });
  $('seek').value = time; $('clock').textContent = `${clock(time)} / ${clock(film.duration)}`;
  const st = stateAt(film, t), n = st.at ?? st.to;
  $('seek').setAttribute('aria-valuetext', n === undefined ? clock(time) : `${film.nodes[n].label}, ${formatRange(film.nodes[n].start, film.nodes[n].end)}`);
}
function seek(t) { time = Math.max(0, Math.min(film.duration, t)); tiles.forget(); paint(); }
function setPlaying(on) {
  if (on && time >= film.duration - .05) time = 0;
  playing = on; $('play').textContent = on ? 'Pause' : 'Play';
  if (on) { last = performance.now(); requestAnimationFrame(tick); } else paint();
}
function tick(now) {
  if (!playing || !film) return;
  time += Math.min(.1, (now - last) / 1000); last = now;
  if (time >= film.duration) { time = film.duration; return setPlaying(false); }
  for (const a of [2, 1, .5, 0]) requestTiles(film, Math.min(time + a, film.duration), canvas.width, canvas.height);
  paint(); requestAnimationFrame(tick);
}

const geoReady = loadGeo();
geoReady.catch(e => say(`${e.message} Reload the page to try again.`, true));

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const user = $('user').value.trim().replace(/^.*\/(people|users)\//, '').replace(/^@/, '').replace(/[/?#].*$/, '');
  const year = +$('year').value;
  if (!user) return;
  loading?.abort(); exporting?.abort();
  const mine = loading = new AbortController();
  setPlaying(false); film = null; $('studio').hidden = true;
  say('Looking up observations…');
  try {
    const got = await fetchYear(user, year, (n, total) => { if (mine === loading) say(`Loading ${n.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')} observations…`); }, mine.signal);
    await geoReady;
    if (mine !== loading) return;
    if (!got.length) return say(`${user} has no observations dated ${year}. Try another year.`, true);
    records = got; info = { user, year, stats: null, photos: null };
    say(''); rebuild(false);
    history.replaceState(null, '', `?${new URLSearchParams({ user, year })}`);
  } catch (err) { if (mine === loading && err.name !== 'AbortError') say(err.message, true); }
});

$('play').onclick = () => setPlaying(!playing);
$('seek').oninput = () => { if (playing) setPlaying(false); seek(+$('seek').value); };
$('quality').onchange = describeSize;
for (const id of ['detail', 'shape', 'target']) $(id).onchange = () => { setPlaying(false); rebuild(true); };
$('speed').onchange = () => { const p = playing; setPlaying(false); rebuild(true); if (p) setPlaying(true); };
$('speed').oninput = () => { $('speedOut').textContent = `${(+$('speed').value).toFixed(2).replace(/0$/, '')}×`; };
$('photos').onchange = () => { loadPhotos(); paint(); };

function offer(blob, name) {
  const a = $('download'); if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
  a.href = URL.createObjectURL(blob); a.download = name; a.hidden = false; a.textContent = `Download ${name}`;
  a.click();
}

$('export').onclick = async () => {
  if (exporting) return exporting.abort();
  setPlaying(false);
  const shape = plan(size(), $('quality').value), name = `${info.user}-${info.year}.mp4`, out = $('exportStatus');
  const lock = on => { for (const id of ['detail', 'shape', 'target', 'quality', 'speed', 'photos', 'play', 'seek', 'card']) $(id).disabled = on; $('stops').inert = on; $('export').textContent = on ? 'Cancel' : 'Make MP4'; $('bar').hidden = !on; };
  let fileHandle = null;
  if (window.showSaveFilePicker) {
    try { fileHandle = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }] }); }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const codec = 'VideoEncoder' in window ? await pickCodec(shape) : null;
  if (!codec) { out.textContent = 'This browser can’t write MP4 video. Open the page in a current Chrome or Edge on a computer.'; return; }
  const ctl = exporting = new AbortController(), began = performance.now(), missed = tiles.stats.failed;
  lock(true); $('download').hidden = true; out.textContent = 'Preparing…';
  try {
    if (info.photos) { out.textContent = 'Loading photos…'; await info.photosReady; ctl.signal.throwIfAborted(); }
    const blob = await exportMp4({
      film, info, ...shape, codec, fileHandle, signal: ctl.signal,
      onProgress: p => {
        $('bar').value = p;
        const left = (performance.now() - began) / 1000 * (1 / p - 1);
        out.textContent = `${Math.round(p * 100)}%` + (p > .03 && p < 1 ? `, about ${clock(left)} left. Keep this tab open.` : '');
      },
    });
    const lost = tiles.stats.failed - missed;
    const warn = lost ? ` ${lost} map tiles didn’t load, so some areas may look soft.` : '';
    if (blob) offer(blob, name);
    out.textContent = (blob ? 'Video ready.' : `Saved ${fileHandle.name}.`) + warn;
  } catch (e) {
    out.textContent = e.name === 'AbortError' ? 'Cancelled.' : `The video stopped: ${e.message}`;
  } finally { exporting = null; lock(false); paint(); }
};
// The closing frame as a still, at twice the video's resolution so it also prints well
$('card').onclick = async () => {
  setPlaying(false);
  const [w, h] = size().map(v => v * 2), still = film, about = info, out = $('exportStatus'), missed = tiles.stats.failed;
  const name = `${about.user}-${about.year}-summary.jpg`;
  $('card').disabled = true; $('download').hidden = true; out.textContent = 'Making the summary…';
  try {
    // Twice, because moving the slider meanwhile drops tiles still waiting to load
    for (let i = 0; i < 2; i++) await requestTiles(still, still.duration, w, h);
    const cv = new OffscreenCanvas(w, h);
    drawFrame(cv.getContext('2d', { alpha: false }), w, h, still, still.duration, about);
    offer(await cv.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), name);
    const lost = tiles.stats.failed - missed;
    out.textContent = `Summary ready, ${w} × ${h}.` + (lost ? ` ${lost} map tiles didn’t load, so some areas may look soft.` : '');
  } catch (e) { out.textContent = `The summary couldn’t be saved: ${e.message}`; } finally { $('card').disabled = !!exporting; }
};
addEventListener('beforeunload', e => { if (exporting) e.preventDefault(); });

const q = new URLSearchParams(location.search);
if (q.get('year') >= 2000 && q.get('year') <= thisYear) $('year').value = q.get('year');
if (q.get('user')) { $('user').value = q.get('user'); $('form').requestSubmit(); }
