const API = 'https://api.inaturalist.org/v2/observations';
const FIELDS = '(id:!t,observed_on:!t,time_observed_at:!t,location:!t,obscured:!t,positional_accuracy:!t,' +
  'public_positional_accuracy:!t,place_guess:!t,captive:!t,taxon:(preferred_common_name:!t,name:!t,rank_level:!t,observations_count:!t),photos:(url:!t,license_code:!t))';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(params, signal) {
  const url = `${API}?${new URLSearchParams(params)}`;
  for (let attempt = 0; ; attempt++) {
    let res = null;
    try { res = await fetch(url, { signal }); } catch (e) { if (signal?.aborted) throw e; }
    if (res?.ok) return res.json();
    if (res && res.status !== 429 && res.status < 500) {
      throw new Error(`iNaturalist has no user called “${params.user_login}”. Check the username in their profile link.`);
    }
    if (attempt === 4) throw new Error('iNaturalist isn’t responding. Wait a minute, then try again.');
    await sleep(1500 * 2 ** attempt);
  }
}

// Month by month, three at a time: quick, and inside iNaturalist's request limits.
export async function fetchYear(user, year, onProgress, signal) {
  const { total_results: total } = await get({ user_login: user, year, per_page: 0 }, signal);
  const all = new Map(), months = Array.from({ length: 12 }, (_, i) => i + 1);
  onProgress(0, total);
  if (!total) return [];
  await Promise.all([0, 1, 2].map(async () => {
    for (let m; (m = months.shift());) {
      const mm = String(m).padStart(2, '0'), last = new Date(Date.UTC(year, m, 0)).getUTCDate();
      for (let above = 0; ;) {
        const { results } = await get({
          user_login: user, d1: `${year}-${mm}-01`, d2: `${year}-${mm}-${last}`,
          per_page: 200, order_by: 'id', order: 'asc', id_above: above, fields: FIELDS,
        }, signal);
        for (const o of results) all.set(o.id, o);
        onProgress(all.size, total);
        if (results.length < 200) break;
        above = results.at(-1).id;
      }
    }
  }));
  return [...all.values()];
}
