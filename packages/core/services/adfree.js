// Ad-free Pluto VOD: reads the provider's HLS playlists and writes new ones that list the film only.
// Nothing is remuxed or stored. No React Native imports here, so `node --test` can run it directly.
//
// Words used below: the *stream* is what Pluto sends (film + ads); a *part* is a stretch of film
// between two ad breaks; *film time* counts film only, so it is the clock the viewer sees.

export function resolveUrl(base, ref) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return ref;
  // The query goes first: React Native's own URL class keeps it and builds a broken address.
  const [, origin = '', path = '/'] = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)([^?#]*)/i.exec(base) || [];
  if (ref.startsWith('//')) return origin.slice(0, origin.indexOf('//')) + ref;
  if (ref.startsWith('/')) return origin + ref;
  const query = ref.search(/[?#]/);
  const refPath = query < 0 ? ref : ref.slice(0, query);
  const out = [];
  for (const piece of (path.slice(0, path.lastIndexOf('/') + 1) + refPath).split('/')) {
    if (piece === '..') { if (out.length > 1) out.pop(); } else if (piece !== '.') out.push(piece);
  }
  return origin + out.join('/') + (query < 0 ? '' : ref.slice(query));
}

export function attributes(line) {
  const out = {};
  for (const m of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g)) out[m[1]] = m[2] ?? m[3];
  return out;
}

const absolute = (line, base) => line.replace(/\bURI="([^"]*)"/, (_, uri) => `URI="${resolveUrl(base, uri)}"`);

export function parseMaster(text, base) {
  const variants = [], audio = [], subtitles = [];
  let info = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) info = line;
    else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attributes(line);
      const list = {AUDIO: audio, SUBTITLES: subtitles}[a.TYPE];
      if (list && a.URI) list.push({line, attrs: a, uri: resolveUrl(base, a.URI)});
    } else if (line && !line.startsWith('#') && info) {
      const a = attributes(info);
      // Pluto gives the height in the address, h(576), and not as RESOLUTION.
      const height = Number(/^\d+x(\d+)$/.exec(a.RESOLUTION || '')?.[1] || /\bh\((\d+)\)/.exec(line)?.[1]) || 0;
      variants.push({line: info, attrs: a, height, bandwidth: Number(a.BANDWIDTH) || 0, uri: resolveUrl(base, line)});
      info = null;
    }
  }
  variants.sort((a, b) => b.bandwidth - a.bandwidth);
  return {variants, audio, subtitles};
}

export function parseMedia(text, base) {
  const segments = [];
  let sequence = 0, target = 0, version = 3, duration = 0, at = 0;
  let keys = [], keysUsed = false, map = null, range = null, gap = false;
  const rangeEnd = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) duration = parseFloat(line.slice(8)) || 0;
    else if (line.startsWith('#EXT-X-KEY:')) {
      if (keysUsed) { keys = []; keysUsed = false; }
      if (attributes(line).METHOD !== 'NONE') keys.push(absolute(line, base));
    } else if (line.startsWith('#EXT-X-MAP:')) map = absolute(line, base);
    else if (line.startsWith('#EXT-X-BYTERANGE:')) range = line.slice(17);
    else if (line === '#EXT-X-DISCONTINUITY') gap = true;
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.slice(22)) || 0;
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) target = Number(line.slice(22)) || 0;
    else if (line.startsWith('#EXT-X-VERSION:')) version = Math.max(3, Number(line.slice(15)) || 3);
    else if (!line.startsWith('#')) {
      const uri = resolveUrl(base, line);
      if (range) { // an implied offset follows on from the segment before, which may be cut
        const [length, offset] = range.split('@').map(Number);
        const from = offset ?? rangeEnd[uri] ?? 0;
        rangeEnd[uri] = from + length;
        range = `${length}@${from}`;
      }
      // A key without an IV takes it from the segment's number, which changes when ads are cut.
      const iv = '0x' + (sequence + segments.length).toString(16).padStart(32, '0');
      segments.push({uri, duration, at, gap, map, range,
        keys: keys.map(k => (/\bMETHOD=AES-128\b/.test(k) && !/\bIV=/.test(k) ? `${k},IV=${iv}` : k))});
      at += duration;
      keysUsed = true;
      gap = false;
      range = null;
      duration = 0;
    }
  }
  return {segments, target, version, seconds: at, ended: /^#EXT-X-ENDLIST/m.test(text)};
}

// Which programme or advert a segment belongs to, from its address. Pluto's film segments are under
// <n>_pluto/clip/<id>_<title>/; adverts under <n>_ad/creative/<id>_ad/ or <n>/<id>/. Audio is packaged
// on demand and carries the same path, encoded, inside p(...). Supplier libraries (Paramount, Warner
// and the like) use the same <n>_<supplier>/clip/<id>/ shape, so an advert served from the film's own
// library is told apart by its clip id, not by the family alone.
export function assetOf(uri) {
  const packaged = /\/p\(([^)]*)/.exec(uri);
  let path = packaged ? packaged[1] : uri.replace(/^[a-z]+:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(path); i++) {
    try { path = decodeURIComponent(path); } catch (_) { break; }
  }
  const [first = '', second = '', third = ''] = path.split('/').filter(Boolean);
  const kind = first.replace(/^[0-9a-f]+_/i, '');
  const programme = kind === 'pluto' && second === 'clip';
  return {
    programme,
    family: kind + '/' + second,
    id: programme || kind === 'ad' || second === 'clip' ? third : second,
    advert: /dai\.google\.com/i.test(uri) || /filler/i.test(path) || (!programme && /_ad(\/|_bumper|$)/i.test(path)),
  };
}

// The film's segments, by address: true for each one to keep.
export function filmSegments(segments) {
  const assets = segments.map(s => assetOf(s.uri));
  const totals = {}, ids = {};
  assets.forEach((a, i) => {
    if (a.advert) return;
    totals[a.family] = (totals[a.family] || 0) + segments[i].duration;
    const entry = ids[a.id] || (ids[a.id] = {family: a.family, seconds: 0, first: i, last: i});
    entry.seconds += segments[i].duration;
    entry.last = i;
  });
  const family = Object.keys(totals).sort((a, b) => totals[b] - totals[a])[0];
  const clips = Object.entries(ids).filter(([, c]) => c.family === family); // (adverts repeat, too)
  // An episode may be made of several clips one after the other. A short clip in the middle of a
  // longer one that then goes on is a promotion, even if it comes from the programme library.
  return assets.map((a, i) => !a.advert && a.family === family &&
    !clips.some(([id, c]) => id !== a.id && c.first < i && i < c.last && c.seconds > ids[a.id].seconds));
}

// Cuts a playlist down to the segments kept; a new part starts at each join.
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

const sameParts = (a, b) => a.length === b.length && a.every((p, i) => Math.abs(p.seconds - b[i].seconds) < 1);

// The same cut made by time, for a playlist whose addresses do not say what is film (subtitles
// have placeholders both in ads and in stretches without dialogue).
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

async function inBatches(items, size, work) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(work)));
  return out;
}

// Reads a VOD master playlist and everything it lists. get(uri) resolves to {text, url}.
// Throws, with a reason fit to show, when it cannot be sure which segments are the film.
export async function loadFilm(uri, {get, expectedSeconds = 0}) {
  const top = await get(uri);
  const master = parseMaster(top.text, top.url || uri);
  if (!master.variants.length) throw new Error('No video in the playlist');
  const load = async item => {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await get(item.uri);
        const media = parseMedia(r.text, r.url || item.uri);
        if (!media.ended || !media.segments.length) throw new Error('Playlist is not a complete film');
        return {...item, media};
      } catch (error) {
        lastError = error;
        if (!attempt) { // the stitcher can answer an empty playlist until its master is asked for again
          try { await get(uri); } catch (_) {}
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    }
    return {...item, error: lastError};
  };

  const videos = (await inBatches(master.variants, 3, load));
  const firstGood = videos.find(v => v.media);
  if (!firstGood) throw videos[0].error;
  for (const v of videos) if (v.media) v.film = cut(v.media, filmSegments(v.media.segments));
  const {parts, seconds} = firstGood.film;
  const total = firstGood.media.seconds;
  if (seconds < total / 2) throw new Error('Could not tell the film from the ads');
  if (expectedSeconds > 0 && seconds < expectedSeconds * 0.6)
    throw new Error(`Only ${Math.round(seconds / 60)} of ${Math.round(expectedSeconds / 60)} min recognised as film`);
  const variants = videos.filter(v => v.film && sameParts(v.film.parts, parts));

  const audio = [];
  for (const a of await inBatches(master.audio, 3, load)) {
    if (!a.media) continue;
    let film = cut(a.media, filmSegments(a.media.segments));
    if (!sameParts(film.parts, parts)) film = cutByTime(a.media, parts);
    if (sameParts(film.parts, parts)) audio.push({...a, film});
  }
  if (master.audio.length && !audio.length) throw new Error('Sound does not line up with the picture');

  const subtitles = [];
  for (const s of await inBatches(master.subtitles, 3, load)) {
    if (s.media) subtitles.push({...s, film: cutByTime(s.media, parts)});
  }

  const removed = {};
  const kept = new Set(firstGood.film.segments.map(s => s.at));
  for (const s of firstGood.media.segments) {
    if (kept.has(s.at)) continue;
    const {family, id} = assetOf(s.uri);
    const name = family.includes(id) ? family : `${family}/${id}`;
    removed[name] = (removed[name] || 0) + s.duration;
  }
  return {variants, audio, subtitles, parts, seconds, adSeconds: total - seconds, removed,
    heights: [...new Set(variants.map(v => v.height).filter(Boolean))].sort((a, b) => b - a)};
}

// --- writing playlists

const PATCHABLE = /^#EXT-X-KEY:(?=.*\bMETHOD=AES-128\b)(?!.*KEYFORMAT="(?!identity"))/;

function mediaPlaylist(film, uriOf) {
  const longest = film.segments.reduce((n, s) => Math.max(n, Math.round(s.duration)), film.target);
  const out = ['#EXTM3U', `#EXT-X-VERSION:${film.version}`, '#EXT-X-PLAYLIST-TYPE:VOD',
    `#EXT-X-TARGETDURATION:${longest}`, '#EXT-X-MEDIA-SEQUENCE:0'];
  let keys = '', map = null;
  film.segments.forEach((s, i) => {
    const local = uriOf?.(s, i);
    if (!local) {
      if (i && s.first) out.push('#EXT-X-DISCONTINUITY');
      const now = s.keys.join('\n') || (keys ? '#EXT-X-KEY:METHOD=NONE' : '');
      if (now !== keys) out.push(now);
      keys = s.keys.length ? now : '';
      if (s.map && s.map !== map) out.push(map = s.map);
      if (s.range) out.push('#EXT-X-BYTERANGE:' + s.range);
    }
    out.push(`#EXTINF:${s.duration},`, local || s.uri);
  });
  return out.concat('#EXT-X-ENDLIST', '').join('\n');
}

// 'Auto' lets the TV choose; 'Maximum' or a height pins one.
export function variantsFor(film, quality) {
  if (quality === 'Maximum') return film.variants.slice(0, 1);
  const chosen = film.variants.filter(v => v.height === Number(quality));
  return chosen.length ? chosen : film.variants;
}

// Publishes the film and returns the address to play. serve(text) gives a local URL for a playlist.
// segmentUrl(track, i), if given, is where the local service answers with that segment, re-timed.
// withSubtitles lists them for the player (iOS). On the TV the app draws them itself (subtitleTracks).
export function publishFilm(film, {quality, serve, segmentUrl, withSubtitles}) {
  const publish = item => {
    const url = serve(mediaPlaylist(item.film, segmentUrl && ((s, i) => segmentUrl(item, i))));
    if (!url) throw new Error('The app could not host the playlist');
    return url;
  };
  const out = ['#EXTM3U', '#EXT-X-VERSION:5'];
  const subtitles = withSubtitles ? film.subtitles.filter(s => s.film.segments.length) : [];
  for (const t of [...film.audio, ...subtitles]) out.push(t.line.replace(/\bURI="[^"]*"/, () => `URI="${publish(t)}"`));
  const unused = subtitles.length ? /,CLOSED-CAPTIONS=("[^"]*"|[^,]*)/g : /,(SUBTITLES|CLOSED-CAPTIONS)=("[^"]*"|[^,]*)/g;
  for (const v of variantsFor(film, quality)) out.push(v.line.replace(unused, ''), publish(v));
  const master = serve(out.join('\n') + '\n');
  if (!master) throw new Error('The app could not host the playlist');
  return master;
}

// What the local service needs to fetch, decrypt and re-time each segment. Lines, in order:
//   K <key address>
//   S <part> <part start> <offset in part> <first of part> <key number or -> <IV or -> <address>
// Times are 90 kHz ticks of film time. Segments are numbered as listed.
export function patchTable(film, quality) {
  const lines = [], keyNumbers = new Map(), firstOf = new Map();
  const ticks = seconds => Math.round(seconds * 90000);
  let count = 0;
  for (const item of [...variantsFor(film, quality), ...film.audio]) {
    firstOf.set(item, count);
    for (const s of item.film.segments) {
      if (s.map || s.range || s.keys.length > 1 || (s.keys[0] && !PATCHABLE.test(s.keys[0])))
        throw new Error('This film is packaged in a way that cannot be re-timed');
      const key = s.keys[0] && attributes(s.keys[0]);
      if (key && !keyNumbers.has(key.URI)) {
        keyNumbers.set(key.URI, keyNumbers.size);
        lines.push('K ' + key.URI);
      }
      lines.push(['S', s.part, ticks(film.parts[s.part].start), ticks(s.offset), s.first ? 1 : 0,
        key ? keyNumbers.get(key.URI) : '-', key ? key.IV.replace(/^0x/i, '').padStart(32, '0') : '-', s.uri].join(' '));
      count++;
    }
  }
  return {table: lines.join('\n') + '\n', numberOf: (item, i) => firstOf.get(item) + i};
}

// --- film time and stream time

export function toFilmTime(parts, time) {
  let film = 0;
  for (const p of parts || []) {
    if (time < p.streamStart) return film;
    film = p.start + Math.min(p.seconds, time - p.streamStart);
  }
  return parts?.length ? film : time;
}

export function toStreamTime(parts, time) {
  const part = (parts || []).filter(p => time >= p.start).pop();
  return part ? part.streamStart + (time - part.start) : time;
}

// --- subtitles
// Pluto restarts the subtitle clock in every part, so after the first ad break the TV app's
// subtitle reader shows them at the wrong time. Each segment's address gets a note of where it
// belongs, which withFilmSubtitles() reads when the segment is fetched.

const NOTE = /#film=([\d.]+),([\d.]+),([\d.]+)$/;

export function subtitleTracks(film, serve) {
  return film.subtitles.map(s => ({
    title: s.attrs.NAME || '', language: s.attrs.LANGUAGE || '', type: 'application/x-mpegURL',
    uri: serve(mediaPlaylist({...s.film, segments: s.film.segments.map(x => ({...x, keys: []}))}, x =>
      `${x.uri}#film=${film.parts[x.part].start.toFixed(3)},${x.offset.toFixed(3)},${x.duration.toFixed(3)}`)),
  })).filter(t => t.uri);
}

const seconds = stamp => stamp.split(':').reduce((n, x) => n * 60 + Number(x), 0);
const stamp = t => {
  const ms = Math.max(0, Math.round(t * 1000));
  const two = n => String(n).padStart(2, '0');
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
};

export function retimeSubtitles(text, partStart, offset, duration) {
  const CUE = /^((?:\d+:)?\d+:\d+\.\d+)([ \t]+-->[ \t]+)((?:\d+:)?\d+:\d+\.\d+)/gm;
  const local = seconds(/X-TIMESTAMP-MAP=.*?LOCAL:([\d:.]+)/.exec(text)?.[1] || '0');
  const first = CUE.exec(text);
  CUE.lastIndex = 0;
  // Cue times normally count from the start of the part; accept ones that count from the segment.
  const at = first ? seconds(first[1]) - local : 0;
  const fromSegment = offset > duration + 5 && at <= duration + 5;
  const shift = partStart - local + (fromSegment ? offset : 0);
  return text.replace(/^X-TIMESTAMP-MAP=.*\r?\n/m, '')
    .replace(CUE, (_, a, arrow, b) => stamp(seconds(a) + shift) + arrow + stamp(seconds(b) + shift));
}

export function withFilmSubtitles(fetch) {
  return (input, init) => {
    const note = typeof input === 'string' ? NOTE.exec(input) : null;
    if (!note) return fetch(input, init);
    const [partStart, offset, duration] = note.slice(1).map(Number);
    return fetch(input.slice(0, note.index), init).then(r => ({
      ok: r.ok, status: r.status, url: r.url,
      text: async () => retimeSubtitles(await r.text(), partStart, offset, duration),
    }));
  };
}
