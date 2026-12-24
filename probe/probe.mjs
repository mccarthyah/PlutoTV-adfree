// Temporary probe: run the app's real ad-removal filter (packages/core/services/adfree.js)
// against live Pluto titles and record exactly what happens. Deleted once the fix lands.
import {loadFilm, parseMaster, parseMedia, filmSegments, assetOf} from '../packages/core/services/adfree.js';

const BOOT = 'https://boot.pluto.tv/v4/start';
const FALLBACK_STITCHER = 'https://cfd-v4-service-channel-stitcher-use1-1.prd.pluto.tv';
const query = obj => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(obj[k]))).join('&');
const note = msg => console.log('::notice::' + String(msg).replace(/[\r\n]+/g, ' ').slice(0, 400));

async function bootSession({serverSideAds = true, country = null} = {}) {
  const clientID = '11111111-2222-4333-8444-555555555555';
  const params = {appName: 'web', appVersion: '1.0.0', deviceVersion: '145.0.0', deviceModel: 'web',
    deviceMake: 'chrome', deviceType: 'web', clientID, clientModelNumber: '1.0.0', serverSideAds,
    notificationVersion: 1, appLaunchCount: 1};
  if (country) params.country = country;
  const r = await fetch(BOOT + '?' + query(params));
  if (!r.ok) throw new Error('boot HTTP ' + r.status);
  const data = await r.json();
  let sp = {};
  if (typeof data.stitcherParams === 'string') {
    for (const part of data.stitcherParams.replace(/^\?/, '').split('&')) {
      const i = part.indexOf('=');
      if (i > 0) { try { sp[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1)); } catch (_) {} }
    }
  } else if (data.stitcherParams && typeof data.stitcherParams === 'object') sp = {...data.stitcherParams};
  const host = typeof data.servers?.stitcher === 'string' && /^https:\/\/[a-z0-9.-]+\.pluto\.tv\/?$/i.test(data.servers.stitcher)
    ? data.servers.stitcher.replace(/\/$/, '') : FALLBACK_STITCHER;
  return {token: data.sessionToken, params: sp, host,
    region: data.session?.activeRegion, countryCode: data.session?.countryCode, serverSideAds};
}

async function getJSON(uri, token) {
  const r = await fetch(uri, {headers: {Authorization: 'Bearer ' + token}});
  if (!r.ok) throw new Error('JSON HTTP ' + r.status + ' ' + uri.slice(0, 80));
  return r.json();
}

// Same get() as packages/core/services/film.js.
async function get(uri) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(uri, {signal: controller.signal});
    if (!r.ok) throw new Error('Playlist HTTP ' + r.status);
    return {text: await r.text(), url: r.url || uri};
  } finally { clearTimeout(timer); }
}

function stitchUri(session, episodeId) {
  return session.host + '/v2/stitch/hls/episode/' + episodeId + '/master.m3u8?' +
    query({...session.params, jwt: session.token, masterJWTPassthrough: true, includeExtendedEvents: true});
}

const round = n => Math.round(n * 1000) / 1000;

async function probeTitle(label, session, title, episodeId, expectedSeconds) {
  const uri = stitchUri(session, episodeId);
  const rec = {label, title, episodeId, expectedSeconds};
  note(`Probing [${label}] ${title} (${episodeId}) expected ${expectedSeconds}s`);
  try {
    const film = await loadFilm(uri, {get, expectedSeconds});
    rec.outcome = 'ok';
    rec.filmSeconds = round(film.seconds);
    rec.adSeconds = round(film.adSeconds);
    note(`[${label}] ${title}: OK film ${Math.round(film.seconds)}s ads removed ${Math.round(film.adSeconds)}s`);
  } catch (e) {
    rec.outcome = 'throw';
    rec.error = String(e.message || e);
    note(`[${label}] ${title}: THREW ${rec.error}`);
  }
  return rec;
}

const stitchedId = x => (/episode\/([a-zA-Z0-9_-]+)\//.exec(x.stitched?.urls?.[0]?.url || '') || [])[1];

async function catalogueItems(session) {
  const catalogue = await getJSON('https://api.pluto.tv/v3/vod/categories?includeItems=true&deviceType=web', session.token);
  return (catalogue.categories || []).flatMap(c => (c.items || []).map(x => ({...x, _cat: c.name})));
}

const sample = (arr, n) => {
  if (arr.length <= n) return [...arr];
  const out = [], step = arr.length / n;
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  return out;
};

const slotOf = x => Number(x.duration || 0) / 1000;
const origOf = x => Number(x.originalContentDuration || 0) / 1000;

// Cheap screen: master + first video playlist only.
async function screenTitle(session, cand) {
  const uri = stitchUri(session, cand.episodeId);
  const rec = {kind: cand.kind, title: cand.title, cat: cand.cat, episodeId: cand.episodeId,
    slotSeconds: cand.expectedSeconds, origSeconds: cand.origSeconds || 0};
  const top = await get(uri);
  const master = parseMaster(top.text, top.url || uri);
  if (!master.variants.length) { rec.error = 'no variants'; return rec; }
  let r = await get(master.variants[0].uri);
  let media = parseMedia(r.text, r.url || master.variants[0].uri);
  if (!media.segments.length) { // the stitcher occasionally answers an empty playlist; ask once more
    await new Promise(res => setTimeout(res, 1500));
    r = await get(master.variants[0].uri);
    media = parseMedia(r.text, r.url || master.variants[0].uri);
  }
  if (!media.segments.length) { rec.error = 'empty-media'; return rec; }
  rec.total = round(media.seconds);
  const keep = filmSegments(media.segments);
  rec.keptSeconds = round(keep.reduce((sum, k, idx) => sum + (k ? media.segments[idx].duration : 0), 0));
  return rec;
}

async function main() {
  const results = [];
  const session = await bootSession({serverSideAds: true});
  const items = await catalogueItems(session);
  results.push({label: 'catalogue', items: items.length, region: session.region, countryCode: session.countryCode});

  const directMovies = items.filter(x => stitchedId(x) && x.type === 'movie');
  const seriesItems = items.filter(x => !stitchedId(x) && (x.type === 'series' || x.type === 'tv' || (x.seasonsNumbers || []).length));
  const movieOrig = {
    total: directMovies.length,
    present: directMovies.filter(x => origOf(x) > 0).length,
    equalSlot: directMovies.filter(x => origOf(x) > 0 && origOf(x) === slotOf(x)).length,
    greaterSlot: directMovies.filter(x => origOf(x) > slotOf(x)).length,
  };
  results.push({label: 'orig-stats-movies', ...movieOrig});
  note(`Catalogue: ${items.length} items, movies ${directMovies.length}, series ${seriesItems.length}; movie orig present ${movieOrig.present}/${movieOrig.total}`);

  const candidates = [];
  const seen = new Set();
  const add = c => { if (c.episodeId && !seen.has(c.episodeId)) { seen.add(c.episodeId); candidates.push(c); return true; } return false; };
  for (const x of sample(directMovies, 60))
    add({kind: 'movie', title: x.name, cat: x._cat, episodeId: stitchedId(x), expectedSeconds: slotOf(x), origSeconds: origOf(x)});

  let epOrigPresent = 0, epOrigTotal = 0, epOrigEqual = 0, epOrigGreater = 0;
  const seriesPicks = sample(seriesItems, 200);
  for (let idx = 0; idx < seriesPicks.length; idx++) {
    const x = seriesPicks[idx];
    try {
      const s = await getJSON('https://api.pluto.tv/v3/vod/series/' + encodeURIComponent(x._id || x.id) + '/seasons?includeItems=true&deviceType=web', session.token);
      const allEps = (Array.isArray(s) ? s : (s.seasons || [])).flatMap(se =>
        (se.episodes || se.items || []).map(e => ({e, season: se.number ?? se.seasonNumber, num: e.number ?? e.episodeNumber})));
      const first = allEps.find(p => Number(p.season) === 1 && Number(p.num) === 1) || allEps[0];
      if (first?.e && stitchedId(first.e)) {
        epOrigTotal++;
        if (origOf(first.e) > 0) epOrigPresent++;
        if (origOf(first.e) > 0 && origOf(first.e) === slotOf(first.e)) epOrigEqual++;
        if (origOf(first.e) > slotOf(first.e)) epOrigGreater++;
        add({kind: 'episode', title: (x.name || 'series') + ' S' + (first.season ?? 1) + 'E' + (first.num ?? 1) + ' ' + (first.e.name || ''),
          cat: x._cat, episodeId: stitchedId(first.e), expectedSeconds: slotOf(first.e), origSeconds: origOf(first.e)});
        if (idx % 3 === 0 && allEps.length > 2) {
          const late = allEps[allEps.length - 1];
          if (late?.e && stitchedId(late.e))
            add({kind: 'episode', title: (x.name || 'series') + ' SxEx ' + (late.e.name || ''), cat: x._cat,
              episodeId: stitchedId(late.e), expectedSeconds: slotOf(late.e), origSeconds: origOf(late.e)});
        }
      }
    } catch (e) { note(`series lookup failed ${x.name}: ${e.message}`); }
  }
  results.push({label: 'orig-stats-episodes', total: epOrigTotal, present: epOrigPresent, equalSlot: epOrigEqual, greaterSlot: epOrigGreater});
  note(`Candidates: ${candidates.length}; episode orig present ${epOrigPresent}/${epOrigTotal}`);

  // Sequential: concurrent master→media sequences on one session come back empty from the stitcher.
  const screens = [];
  for (const c of candidates) {
    try { screens.push(await screenTitle(session, c)); }
    catch (e) { screens.push({error: String(e.message || e), title: c.title, kind: c.kind}); }
    if (screens.length % 50 === 0) note(`Screened ${screens.length}/${candidates.length}`);
  }
  results.push(...screens);

  const flagged = screens.filter(s2 => s2.slotSeconds > 0 && s2.keptSeconds !== undefined && s2.keptSeconds < 0.7 * s2.slotSeconds);
  note(`Low kept/slot (<0.70): ${flagged.length}: ${flagged.map(f => f.title.slice(0, 30)).join(' | ')}`);
  for (const f of flagged) {
    results.push(await probeTitle('slot-expected', session, f.title, f.episodeId, f.slotSeconds));
    const origExp = f.origSeconds > 0 ? Math.min(f.origSeconds, f.slotSeconds) : f.slotSeconds;
    results.push(await probeTitle('orig-expected', session, f.title, f.episodeId, origExp));
  }

  const {writeFileSync} = await import('node:fs');
  writeFileSync('probe-results.json', JSON.stringify(results, null, 2) + '\n');
  note('Wrote probe-results.json with ' + results.length + ' records');
}

main().catch(e => { console.log('::error::Probe failed: ' + String(e.message || e)); process.exit(1); });
