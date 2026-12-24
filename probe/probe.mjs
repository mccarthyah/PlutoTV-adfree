// Temporary probe: run the app's real ad-removal filter (packages/core/services/adfree.js)
// against live Pluto titles and record exactly what happens. Deleted once the fix lands.
import {loadFilm, parseMaster, parseMedia, filmSegments, assetOf} from '../packages/core/services/adfree.js';

const BOOT = 'https://boot.pluto.tv/v4/start';
const FALLBACK_STITCHER = 'https://cfd-v4-service-channel-stitcher-use1-1.prd.pluto.tv';
const query = obj => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(obj[k]))).join('&');
const note = msg => console.log('::notice::' + String(msg).replace(/[\r\n]+/g, ' ').slice(0, 400));

async function bootSession({serverSideAds = true, country = null} = {}) {
  const clientID = '11111111-2222-4333-8444-555555555555';
  const params = {appName: 'web', appVersion: '1.0.0', deviceVersion: '145.0.0', deviceModel: 'web', deviceModel: 'web',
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

// --- copies of adfree.js internals for diagnostics (keep in sync with that file)
function cut(media, keep) {
  const parts = [], segments = [];
  let film = 0, joined = true;
  media.segments.forEach((s, i) => {
    if (!keep[i]) { joined = true; return; }
    if (joined || s.gap) parts.push({start: film, streamStart: s.at, seconds: 0});
    const part = parts[parts.length - 1];
    segments.push({...s, part: parts.length - 1, offset: part.seconds, first: joined || s.gap});
    part.seconds += s.duration;
    film += s.duration;
    joined = false;
  });
  return {...media, segments, parts, seconds: film};
}
function cutByTime(media, parts) {
  const seconds = parts.map(() => 0);
  const segments = [];
  for (const s of media.segments) {
    const middle = s.at + s.duration / 2;
    const part = parts.findIndex(p => middle >= p.streamStart && middle < p.streamStart + p.seconds);
    if (part < 0) continue;
    segments.push({...s, part, offset: seconds[part], first: seconds[part] === 0});
    seconds[part] += s.duration;
  }
  return {...media, segments, parts: parts.map((p, i) => ({...p, seconds: seconds[i]})), seconds: seconds.reduce((a, b) => a + b, 0)};
}
const sameParts = (a, b) => a.length === b.length && a.every((p, i) => Math.abs(p.seconds - b[i].seconds) < 1);
const round = n => Math.round(n * 1000) / 1000;

async function diagnose(uri) {
  const diag = {};
  const top = await get(uri);
  const master = parseMaster(top.text, top.url || uri);
  diag.master = {variants: master.variants.length, audio: master.audio.length, subtitles: master.subtitles.length};
  const loadOne = async item => {
    try {
      const r = await get(item.uri);
      const media = parseMedia(r.text, r.url || item.uri);
      return {...item, media, error: (!media.ended ? 'no ENDLIST' : !media.segments.length ? 'no segments' : null)};
    } catch (e) { return {...item, error: String(e.message || e)}; }
  };
  const videos = [];
  for (const v of master.variants) videos.push(await loadOne(v));
  diag.variants = videos.map(v => ({bandwidth: v.bandwidth, height: v.height,
    segments: v.media?.segments.length ?? 0, seconds: v.media ? round(v.media.seconds) : 0,
    ended: v.media?.ended ?? false, error: v.error}));
  const first = videos.find(v => v.media && v.media.ended && v.media.segments.length);
  if (!first) { diag.verdict = 'no playable video playlist'; return diag; }
  const media = first.media;
  const totals = {}, advertTotals = {};
  media.segments.forEach(s => {
    const a = assetOf(s.uri);
    if (a.advert) advertTotals[a.family] = (advertTotals[a.family] || 0) + s.duration;
    else totals[a.family] = (totals[a.family] || 0) + s.duration;
  });
  diag.families = Object.entries(totals).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([f, s]) => ({family: f, seconds: round(s)}));
  diag.advertFamilies = Object.entries(advertTotals).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([f, s]) => ({family: f, seconds: round(s)}));
  const film = cut(media, filmSegments(media.segments));
  diag.videoFilm = {seconds: round(film.seconds), total: round(media.seconds),
    parts: film.parts.map(p => ({start: round(p.start), streamStart: round(p.streamStart), seconds: round(p.seconds)}))};
  diag.clipIds = {};
  media.segments.forEach((s, i) => {
    const a = assetOf(s.uri);
    const e = diag.clipIds[a.family + '/' + a.id] || (diag.clipIds[a.family + '/' + a.id] = {seconds: 0, first: i, last: i, advert: a.advert});
    e.seconds += s.duration; e.last = i;
  });
  diag.clipIds = Object.entries(diag.clipIds).sort((x, y) => y[1].seconds - x[1].seconds).slice(0, 12)
    .map(([k, v]) => ({id: k.slice(0, 90), seconds: round(v.seconds), first: v.first, last: v.last, advert: v.advert}));
  for (const a of master.audio) {
    const loaded = await loadOne(a);
    if (!loaded.media) { diag.audioError = loaded.error; continue; }
    let byFamily = cut(loaded.media, filmSegments(loaded.media.segments));
    const byTime = cutByTime(loaded.media, film.parts);
    diag.audio = {
      unanimous: true,
      seconds: round(loaded.media.seconds),
      byFamilyParts: byFamily.parts.map(p => round(p.seconds)),
      byTimeParts: byTime.parts.map(p => round(p.seconds)),
      videoParts: film.parts.map(p => round(p.seconds)),
      familyMatches: sameParts(byFamily.parts, film.parts),
      timeMatches: sameParts(byTime.parts, film.parts),
    };
    if (!sameParts(byFamily.parts, film.parts)) byFamily = byTime;
    if (sameParts(byFamily.parts, film.parts)) diag.audio.accepted = true;
    break;
  }
  return diag;
}

async function probeTitle(label, session, title, episodeId, expectedSeconds) {
  const uri = stitchUri(session, episodeId);
  const rec = {label, title, episodeId, expectedSeconds};
  note(`Probing [${label}] ${title} (${episodeId}) expected ${expectedSeconds}s`);
  try {
    const film = await loadFilm(uri, {get, expectedSeconds});
    rec.outcome = 'ok';
    rec.film = {seconds: round(film.seconds), adSeconds: round(film.adSeconds),
      parts: film.parts.map(p => ({start: round(p.start), streamStart: round(p.streamStart), seconds: round(p.seconds)})),
      removed: Object.fromEntries(Object.entries(film.removed).map(([k, v]) => [k.slice(0, 80), round(v)]))};
    note(`[${label}] ${title}: OK film ${Math.round(film.seconds)}s ads removed ${Math.round(film.adSeconds)}s in ${film.parts.length} parts`);
    if (film.adSeconds > 20) {
      try { rec.diag = await diagnose(uri); } catch (e2) { rec.diagError = String(e2.message || e2); }
    }
  } catch (e) {
    rec.outcome = 'throw';
    rec.error = String(e.message || e);
    note(`[${label}] ${title}: THREW ${rec.error}`);
    try { rec.diag = await diagnose(uri); } catch (e2) { rec.diagError = String(e2.message || e2); }
  }
  return rec;
}

const stitchedId = x => (/episode\/([a-zA-Z0-9_-]+)\//.exec(x.stitched?.urls?.[0]?.url || '') || [])[1];

async function catalogueItems(session) {
  const catalogue = await getJSON('https://api.pluto.tv/v3/vod/categories?includeItems=true&deviceType=web', session.token);
  return (catalogue.categories || []).flatMap(c => (c.items || []).map(x => ({...x, _cat: c.name})));
}

async function seriesEpisode(session, seriesId, seasonNo, epNo) {
  const s = await getJSON('https://api.pluto.tv/v3/vod/series/' + encodeURIComponent(seriesId) + '/seasons?includeItems=true&deviceType=web', session.token);
  const seasons = Array.isArray(s) ? s : (s.seasons || []);
  const eps = seasons.flatMap(se => (se.episodes || se.items || []).map(e => ({e, season: se.number ?? se.seasonNumber})));
  return eps.find(({e, season}) => Number(season) === Number(seasonNo) && Number(e.number ?? e.episodeNumber) === Number(epNo)) || eps[0];
}

const sample = (arr, n) => {
  if (arr.length <= n) return [...arr];
  const out = [], step = arr.length / n;
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  return out;
};

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const cur = items[i++];
      try { out.push(await fn(cur)); } catch (e) { out.push({error: String(e.message || e), title: cur.title}); }
    }
  }
  await Promise.all(Array.from({length: n}, worker));
  return out;
}

// Cheap screen: master + first video playlist only. Flags anything whose film packaging
// might defeat filmSegments (JIT pattern, many families, low kept ratio).
async function screenTitle(session, cand) {
  const uri = stitchUri(session, cand.episodeId);
  const rec = {kind: cand.kind, title: cand.title, cat: cand.cat, episodeId: cand.episodeId,
    expectedSeconds: cand.expectedSeconds};
  const top = await get(uri);
  const master = parseMaster(top.text, top.url || uri);
  if (!master.variants.length) { rec.error = 'no variants'; return rec; }
  const r = await get(master.variants[0].uri);
  const media = parseMedia(r.text, r.url || master.variants[0].uri);
  rec.total = round(media.seconds);
  rec.segments = media.segments.length;
  const firstSeg = media.segments[0];
  rec.firstPattern = !firstSeg ? 'none' : (/dai\.google\.com/i.test(firstSeg.uri) ? 'dai'
    : /\/p\(/.test(firstSeg.uri) ? 'jit' : assetOf(firstSeg.uri).programme ? 'clip' : 'other');
  const totals = {}, advertTotals = {}, samples = {};
  media.segments.forEach(s2 => {
    const a = assetOf(s2.uri);
    if (!(a.family in samples)) samples[a.family] = s2.uri.slice(0, 400);
    if (a.advert) advertTotals[a.family] = (advertTotals[a.family] || 0) + s2.duration;
    else totals[a.family] = (totals[a.family] || 0) + s2.duration;
  });
  rec.familyCount = Object.keys(totals).length;
  rec.topFamilies = Object.entries(totals).sort((a2, b2) => b2[1] - a2[1]).slice(0, 4).map(([f, v]) => ({f: f.slice(0, 40), s: round(v)}));
  rec.advertSeconds = round(Object.values(advertTotals).reduce((a2, b2) => a2 + b2, 0));
  const keep = filmSegments(media.segments);
  rec.keptSeconds = round(keep.reduce((sum, k, idx) => sum + (k ? media.segments[idx].duration : 0), 0));
  rec.flags = [];
  if (rec.firstPattern === 'jit') rec.flags.push('jit-pattern');
  if (rec.total > 0 && rec.keptSeconds < 0.9 * rec.total) rec.flags.push('low-keep-total');
  if (rec.expectedSeconds > 0 && rec.keptSeconds < 0.65 * rec.expectedSeconds) rec.flags.push('low-keep-expected');
  if (rec.familyCount > 3) rec.flags.push('many-families');
  if (rec.flags.length) {
    rec.firstSegUri = firstSeg ? firstSeg.uri.slice(0, 400) : null;
    rec.familySamples = Object.entries(samples).slice(0, 8);
    rec.runs = [];
    let run = null;
    media.segments.forEach(s2 => {
      const a = assetOf(s2.uri);
      const key = a.family + '/' + a.id;
      if (run && run.key === key) { run.seconds += s2.duration; }
      else { run = {key: key.slice(0, 60), seconds: s2.duration, programme: a.programme, advert: a.advert}; rec.runs.push(run); }
    });
    rec.runCount = rec.runs.length;
    rec.runs = rec.runs.slice(0, 48).map(r2 => ({...r2, seconds: round(r2.seconds)}));
    note(`FLAGGED ${cand.kind} ${cand.title.slice(0, 40)}: ${rec.flags.join(',')} pattern=${rec.firstPattern} families=${rec.familyCount} kept=${rec.keptSeconds}/${rec.total} exp=${rec.expectedSeconds}`);
  }
  return rec;
}

async function main() {
  const results = [];
  const session = await bootSession({serverSideAds: true});
  const items = await catalogueItems(session);
  results.push({label: 'catalogue', items: items.length, region: session.region, countryCode: session.countryCode});

  const directMovies = items.filter(x => stitchedId(x) && x.type === 'movie');
  // Same series test as packages/core/services/vod.js; a series is identified by its own _id.
  const seriesItems = items.filter(x => !stitchedId(x) && (x.type === 'series' || x.type === 'tv' || (x.seasonsNumbers || []).length));
  note(`Catalogue: ${items.length} items, movies ${directMovies.length}, series ${seriesItems.length}`);

  const candidates = [];
  const seen = new Set();
  const add = c => { if (c.episodeId && !seen.has(c.episodeId)) { seen.add(c.episodeId); candidates.push(c); return true; } return false; };
  for (const x of sample(directMovies, 60))
    add({kind: 'movie', title: x.name, cat: x._cat, episodeId: stitchedId(x), expectedSeconds: Number(x.duration || 0) / 1000});
  let seriesResolved = 0, lateAdded = 0;
  const seriesPicks = sample(seriesItems, 200);
  for (let idx = 0; idx < seriesPicks.length; idx++) {
    const x = seriesPicks[idx];
    try {
      const s = await getJSON('https://api.pluto.tv/v3/vod/series/' + encodeURIComponent(x._id || x.id) + '/seasons?includeItems=true&deviceType=web', session.token);
      const allEps = (Array.isArray(s) ? s : (s.seasons || [])).flatMap(se =>
        (se.episodes || se.items || []).map(e => ({e, season: se.number ?? se.seasonNumber, num: e.number ?? e.episodeNumber})));
      const first = allEps.find(p => Number(p.season) === 1 && Number(p.num) === 1) || allEps[0];
      if (first?.e && stitchedId(first.e)) {
        if (add({kind: 'episode', title: (x.name || 'series') + ' S' + (first.season ?? 1) + 'E' + (first.num ?? 1) + ' ' + (first.e.name || ''),
          cat: x._cat, episodeId: stitchedId(first.e), expectedSeconds: Number(first.e.duration || 0) / 1000})) seriesResolved++;
        if (idx % 3 === 0 && allEps.length > 2) {
          const late = allEps[allEps.length - 1];
          if (late?.e && stitchedId(late.e) &&
            add({kind: 'episode', title: (x.name || 'series') + ' SxEx ' + (late.e.name || ''), cat: x._cat,
              episodeId: stitchedId(late.e), expectedSeconds: Number(late.e.duration || 0) / 1000})) lateAdded++;
        }
      }
    } catch (e) { note(`series lookup failed ${x.name}: ${e.message}`); }
  }
  note(`Candidates: ${candidates.length} (series first episodes ${seriesResolved}, late episodes ${lateAdded})`);

  // Sequential: concurrent master→media sequences on one session come back empty from the stitcher.
  const screens = [];
  for (const c of candidates) {
    try { screens.push(await screenTitle(session, c)); }
    catch (e) { screens.push({error: String(e.message || e), title: c.title, kind: c.kind}); }
    if (screens.length % 50 === 0) note(`Screened ${screens.length}/${candidates.length}`);
  }
  results.push(...screens);
  const flagged = screens.filter(s2 => s2.flags && s2.flags.length);
  note(`Screened ${screens.length}, flagged ${flagged.length}: ${flagged.map(f => f.title.slice(0, 30)).join(' | ')}`);

  for (const f of flagged) {
    results.push(await probeTitle('flagged:' + f.flags.join('+'), session, f.title, f.episodeId, f.expectedSeconds));
  }
  const jitCount = screens.filter(s2 => s2.firstPattern === 'jit').length;
  note(`Done. jit-pattern screens: ${jitCount}. Full probes: ${flagged.length}.`);

  const {writeFileSync} = await import('node:fs');
  writeFileSync('probe-results.json', JSON.stringify(results, null, 2) + '\n');
  note('Wrote probe-results.json with ' + results.length + ' records');
}

main().catch(e => { console.log('::error::Probe failed: ' + String(e.message || e)); process.exit(1); });
