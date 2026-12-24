// Temporary probe: run the app's real ad-removal filter (packages/core/services/adfree.js)
// against live Pluto titles and record exactly what happens. Deleted once the fix lands.
import {loadFilm, parseMaster, parseMedia, filmSegments, assetOf} from '../packages/core/services/adfree.js';

const BOOT = 'https://boot.pluto.tv/v4/start';
const FALLBACK_STITCHER = 'https://cfd-v4-service-channel-stitcher-use1-1.prd.pluto.tv';
const query = obj => Object.keys(obj).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(obj[k]))).join('&');
const note = msg => console.log('::notice::' + String(msg).replace(/[\r\n]+/g, ' ').slice(0, 400));

async function bootSession() {
  const clientID = '11111111-2222-4333-8444-555555555555';
  const url = BOOT + '?' + query({appName: 'web', appVersion: '1.0.0', deviceVersion: '145.0.0', deviceModel: 'web',
    deviceMake: 'chrome', deviceType: 'web', clientID, clientModelNumber: '1.0.0', serverSideAds: true,
    notificationVersion: 1, appLaunchCount: 1});
  const r = await fetch(url);
  if (!r.ok) throw new Error('boot HTTP ' + r.status);
  const data = await r.json();
  let params = {};
  if (typeof data.stitcherParams === 'string') {
    for (const part of data.stitcherParams.replace(/^\?/, '').split('&')) {
      const i = part.indexOf('=');
      if (i > 0) { try { params[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1)); } catch (_) {} }
    }
  } else if (data.stitcherParams && typeof data.stitcherParams === 'object') params = {...data.stitcherParams};
  const host = typeof data.servers?.stitcher === 'string' && /^https:\/\/[a-z0-9.-]+\.pluto\.tv\/?$/i.test(data.servers.stitcher)
    ? data.servers.stitcher.replace(/\/$/, '') : FALLBACK_STITCHER;
  return {token: data.sessionToken, params, host, region: data.session?.activeRegion};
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
  diag.clipIds = Object.entries(diag.clipIds).sort((x, y) => y[1].seconds - x[1].seconds).slice(0, 10)
    .map(([k, v]) => ({id: k.slice(0, 90), seconds: round(v.seconds), first: v.first, last: v.last, advert: v.advert}));
  for (const a of master.audio) {
    const loaded = await loadOne(a);
    if (!loaded.media) { diag.audioError = loaded.error; continue; }
    let byFamily = cut(loaded.media, filmSegments(loaded.media.segments));
    const byTime = cutByTime(loaded.media, film.parts);
    diag.audio = {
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

async function probeTitle(session, title, episodeId, expectedSeconds) {
  const uri = stitchUri(session, episodeId);
  const rec = {title, episodeId, expectedSeconds};
  note(`Probing ${title} (${episodeId}) expected ${expectedSeconds}s`);
  try {
    const film = await loadFilm(uri, {get, expectedSeconds});
    rec.outcome = 'ok';
    rec.film = {seconds: round(film.seconds), adSeconds: round(film.adSeconds),
      parts: film.parts.map(p => ({start: round(p.start), streamStart: round(p.streamStart), seconds: round(p.seconds)})),
      removed: Object.fromEntries(Object.entries(film.removed).map(([k, v]) => [k.slice(0, 80), round(v)]))};
    note(`${title}: OK film ${Math.round(film.seconds)}s ads removed ${Math.round(film.adSeconds)}s in ${film.parts.length} parts`);
  } catch (e) {
    rec.outcome = 'throw';
    rec.error = String(e.message || e);
    note(`${title}: THREW ${rec.error}`);
    try { rec.diag = await diagnose(uri); } catch (e2) { rec.diagError = String(e2.message || e2); }
  }
  return rec;
}

async function main() {
  const session = await bootSession();
  note('Region ' + session.region + ' stitcher ' + session.host);
  const catalogue = await getJSON('https://api.pluto.tv/v3/vod/categories?includeItems=true&deviceType=web', session.token);
  const items = (catalogue.categories || []).flatMap(c => (c.items || []).map(x => ({...x, _cat: c.name})));
  note('Catalogue items ' + items.length);
  const byId = new Map();
  const add = (title, id, expected) => { if (id && !byId.has(id)) byId.set(id, {title, id, expected}); };
  const stitchedId = x => (/episode\/([a-zA-Z0-9_-]+)\//.exec(x.stitched?.urls?.[0]?.url || '') || [])[1];

  for (const x of items.filter(x => /spider-man/i.test(x.name || ''))) add(x.name, stitchedId(x), Number(x.duration || 0) / 1000);
  const south = items.filter(x => /south park/i.test(x.name || ''));
  for (const x of south.slice(0, 4)) {
    if (x.seriesID && (x.type === 'series' || (x.seasonsNumbers || []).length)) {
      try {
        const s = await getJSON('https://api.pluto.tv/v3/vod/series/' + encodeURIComponent(x.seriesID) + '/seasons?includeItems=true&deviceType=web', session.token);
        const seasons = Array.isArray(s) ? s : (s.seasons || []);
        const eps = seasons.flatMap(se => (se.episodes || se.items || []).map(e => ({e, season: se.number ?? se.seasonNumber})));
        const ep1 = eps.find(({e, season}) => Number(season) === 1 && Number(e.number ?? e.episodeNumber) === 1) || eps[0];
        if (ep1) add(x.name + ' S' + (ep1.season ?? '?') + 'E' + (ep1.e.number ?? ep1.e.episodeNumber ?? '?') + ' ' + (ep1.e.name || ''), stitchedId(ep1.e), Number(ep1.e.duration || 0) / 1000);
      } catch (e) { note('South Park seasons failed: ' + e.message); }
    } else add(x.name, stitchedId(x), Number(x.duration || 0) / 1000);
  }
  // Samples: first movie-like item and first series episode not already picked.
  const sampleMovie = items.find(x => stitchedId(x) && x.type === 'movie');
  if (sampleMovie) add('Sample movie: ' + sampleMovie.name, stitchedId(sampleMovie), Number(sampleMovie.duration || 0) / 1000);
  const sampleSeries = items.find(x => x.seriesID && x.seriesID !== south[0]?.seriesID && (x.type === 'series' || (x.seasonsNumbers || []).length));
  if (sampleSeries) {
    try {
      const s = await getJSON('https://api.pluto.tv/v3/vod/series/' + encodeURIComponent(sampleSeries.seriesID) + '/seasons?includeItems=true&deviceType=web', session.token);
      const seasons = Array.isArray(s) ? s : (s.seasons || []);
      const eps = seasons.flatMap(se => (se.episodes || se.items || []).map(e => ({e, season: se.number ?? se.seasonNumber})));
      if (eps[0]) add('Sample series: ' + sampleSeries.name + ' ' + (eps[0].e.name || ''), stitchedId(eps[0].e), Number(eps[0].e.duration || 0) / 1000);
    } catch (e) { note('Sample series failed: ' + e.message); }
  }

  const results = [{region: session.region, catalogueItems: items.length,
    spiderFound: items.filter(x => /spider-man/i.test(x.name || '')).map(x => x.name),
    southParkFound: south.map(x => x.name + ' (' + (x.type || '?') + ')')}];
  for (const t of byId.values()) results.push(await probeTitle(session, t.title, t.id, t.expected || 0));
  const {writeFileSync} = await import('node:fs');
  writeFileSync('probe-results.json', JSON.stringify(results, null, 2) + '\n');
  note('Wrote probe-results.json with ' + results.length + ' records');
}

main().catch(e => { console.log('::error::Probe failed: ' + String(e.message || e)); process.exit(1); });
