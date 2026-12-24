// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveUrl, parseMaster, parseMedia, loadFilm, publishFilm, patchTable, toFilmTime, toStreamTime,
  subtitleTracks, withFilmSubtitles,
} from '../src/services/adfree.js';

// One real ad break as Pluto served it on 2026-12-23: addresses, order and durations.
const HOST = 'https://siloh-ns1.plutotv.net';
const CLIP = '193_pluto/clip/60d9ed26e474d5001abd5b3f_transformers_revenge_of_the_fallen_35321_001_240_16x9_1920x1080_2398p_eng_2ch_h264_25mb_84201290_ftr/1080pDRM/20250417_224801/hls';
const OLD_AD = '0_ad/creative/691f751e3be450b9d14b7aa6_ad/720p/20251120_200758/hls';
const iv = n => 'IV=0x' + (n + 1).toString(16).padStart(32, '0');
const run = (count, last, line) => Array.from({length: count}, (_, i) =>
  [...line(i).slice(0, -1), `#EXTINF:${i === count - 1 ? last : 5},`, line(i).at(-1)]).flat();
const encrypted = (dir, name, count, last) => ['#EXT-X-DISCONTINUITY', ...run(count, last, i =>
  [`#EXT-X-KEY:METHOD=AES-128,URI="${HOST}/${dir}/hls_600_keyfile_0.key",${iv(i)}`, `${HOST}/${dir}/${name(String(i).padStart(5, '0'))}`])];
const film = (part, count, last) => encrypted(`${CLIP}/${part}`, n => `hls_600-${n}.ts`, count, last);
const packaged = (prefix, path, count, last) => ['#EXT-X-DISCONTINUITY', '#EXT-X-KEY:METHOD=NONE', ...run(count, last, i =>
  [`${HOST}/${prefix}/c(ts)/h(default)/max(${count})/rev(1)/p(${path}%2Fvideo_600.mp4)/head(0-1)/frag(1-2)/sign/v1/x=/${i}.ts`])];
const BREAK = [
  ...packaged('mp4/v1', '471%2F6b24bdd56a0f07c7a6124d96%2F720p', 9, 5.133), // no "_ad" anywhere
  ...encrypted(OLD_AD, n => `hls_600_${n}.ts`, 7, 0.033),
  ...packaged('v1/mp4', '5_ad%2Fcreative%2F69729c48a15cefa1dfd1c47e_ad%2F720p', 6, 5.033),
  ...packaged('v1/mp4', '0_ad%2Fcreative%2F6ac331b97acf06613c6ff58f_ad%2F720p', 3, 5),
  ...packaged('mp4/v1', '92a%2F6afdcb9ebac3dd822a5d5bf8%2F720p', 3, 5.1), // nor here
];
const ONE = film('0-528279', 106, 3.267), TWO = film('528280-1097014', 114, 3.7);

const playlist = (...lines) => ['#EXTM3U', '#EXT-X-VERSION:5', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-TARGETDURATION:5',
  '#EXT-X-MEDIA-SEQUENCE:0', ...lines.flat(2), '#EXT-X-ENDLIST'].join('\n');
const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subtitle/lang(en)/playlist.m3u8?jwt=t"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/lang(en)/audio.m3u8?jwt=t"
#EXT-X-STREAM-INF:BANDWIDTH=1042180,CODECS="avc1.64001F,mp4a.40.2",AUDIO="audio",SUBTITLES="subs"
v(1)h(576)/playlist.m3u8?jwt=t
#EXT-X-STREAM-INF:BANDWIDTH=2500000,CODECS="avc1.64001F,mp4a.40.2",AUDIO="audio",SUBTITLES="subs"
v(1)h(720)/playlist.m3u8?jwt=t
`;
const AT = 'https://stitcher.example/v2/stitch/hls/episode/x/master.m3u8?jwt=t';

async function open(video, {audio = video, subtitles = video, master = MASTER, expectedSeconds} = {}) {
  const get = async url => ({url, text: url.includes('master') ? master : url.includes('/audio/') ? audio : url.includes('/subtitle/') ? subtitles : video});
  const loaded = await loadFilm(AT, {get, expectedSeconds});
  const texts = [];
  const serve = text => `http://127.0.0.1:1/t/${texts.push(text) - 1}.m3u8`;
  const textAt = url => texts[Number(/(\d+)\.m3u8$/.exec(url)[1])];
  return {film: loaded, serve, textAt};
}
const near = (a, b, by = 0.01) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

test('a real ad break goes completely, and all of the film stays', async () => {
  const {film: f, serve, textAt} = await open(playlist(ONE, BREAK, TWO));
  near(f.seconds, 528.267 + 568.7);
  near(f.adSeconds, 135.3, 0.05);
  assert.deepEqual(f.heights, [720, 576]);
  const master = textAt(publishFilm(f, {quality: 'Auto', serve}));
  assert.equal(master.match(/#EXT-X-STREAM-INF/g).length, 2);
  assert.doesNotMatch(master, /SUBTITLES/);
  for (const url of master.match(/http:\S+\.m3u8/g)) {
    const media = parseMedia(textAt(url), url);
    assert.equal(media.segments.length, 220);
    assert.ok(media.segments.every(s => s.uri.includes('_pluto/clip/') && s.keys[0].includes('_pluto/clip/')));
    assert.equal(textAt(url).match(/#EXT-X-DISCONTINUITY/g).length, 1);
    assert.match(media.segments[106].keys[0], /IV=0x0{31}1$/);
  }
});

test('ads before the film and after it', async () => {
  const {film: f} = await open(playlist(BREAK, ONE, BREAK, TWO, BREAK));
  near(f.seconds, 1096.967);
  assert.deepEqual(f.parts.map(p => Math.round(p.streamStart)), [135, 799]);
});

test('film time and stream time convert both ways', async () => {
  const {film: {parts}} = await open(playlist(BREAK, ONE, BREAK, TWO));
  for (const t of [0, 100, 528, 529, 1000]) near(toFilmTime(parts, toStreamTime(parts, t)), t);
  near(toStreamTime(parts, 600), 600 + 2 * 135.299, 0.05);
  near(toFilmTime(parts, 700), 528.267); // inside the second break
  assert.equal(toStreamTime(undefined, 5), 5);
});

test('table for the local service', async () => {
  const {film: f} = await open(playlist(ONE, BREAK, TWO));
  const {table, numberOf} = patchTable(f, '720');
  const lines = table.trim().split('\n');
  assert.equal(lines.filter(l => l[0] === 'K').length, 2);
  const segments = lines.filter(l => l[0] === 'S');
  assert.equal(segments.length, 440); // one variant and the sound
  assert.equal(numberOf(f.audio[0], 3), 223);
  assert.equal(segments[107], `S 1 ${Math.round(528.267 * 90000)} 450000 0 1 ${'2'.padStart(32, '0')} ${HOST}/${CLIP}/528280-1097014/hls_600-00001.ts`);
});

test('a promotion from the programme library, in the middle of the film', async () => {
  const promo = encrypted('193_pluto/clip/aaaaaaaaaaaaaaaaaaaaaaaa_promo/1080pDRM/hls/0-30000', n => `hls_600-${n}.ts`, 6, 5);
  near((await open(playlist(ONE, promo, TWO))).film.seconds, 1096.967);
});

test('a programme made of several clips keeps them all', async () => {
  const second = encrypted('193_pluto/clip/bbbbbbbbbbbbbbbbbbbbbbbb_part_two/1080pDRM/hls/0-500000', n => `hls_600-${n}.ts`, 100, 5);
  near((await open(playlist(ONE, BREAK, second))).film.seconds, 1028.267);
});

test('keys without an IV keep the one their old segment number gave them', async () => {
  const bare = playlist(ONE, BREAK, TWO).replace(/,IV=0x[0-9a-f]+/g, '');
  const {film: f, serve, textAt} = await open(bare);
  const video = textAt(publishFilm(f, {quality: '720', serve})).match(/http:\S+\.m3u8/g)[1];
  const at = 106 + 28; // segments before the second part
  assert.ok(parseMedia(textAt(video), video).segments[106].keys[0].endsWith(`IV=0x${at.toString(16).padStart(32, '0')}`));
});

test('refuses rather than guesses', async () => {
  const unknown = Array.from({length: 4}, (_, i) => ['#EXTINF:5,', `https://cdn${i}.example/show${i}/a/1.ts`]);
  await assert.rejects(open(playlist(unknown)), /Could not tell the film from the ads/);
  await assert.rejects(open(playlist(ONE, BREAK), {expectedSeconds: 8900}), /Only 9 of 148 min/);
  await assert.rejects(open(playlist(ONE, BREAK, TWO), {audio: playlist(ONE)}), /Sound does not line up/);
  await assert.rejects(open(playlist(ONE).replace('#EXT-X-ENDLIST', '')), /not a complete film/);
});

test('a short film is measured against its own runtime, not its broadcast slot', async () => {
  // Catalogue duration is the slot (film + ads, rounded up); callers pass the film runtime as expectedSeconds.
  await assert.rejects(open(playlist(ONE, BREAK), {expectedSeconds: 2700}), /Only 9 of 45 min/);
  const {film: f} = await open(playlist(ONE, BREAK), {expectedSeconds: 528});
  near(f.seconds, 528.267, 0.01);
});

test('ads packaged as clips from the film supplier library are still ads', async () => {
  const supplier = id => `891_paramount_network/clip/${id}/1080pDRM/20261204_x/hls`;
  const sFilm = (part, count, last) => encrypted(`${supplier('6090d69f0a2f8d00131704a9_int')}/${part}`, n => `seg_${n}.ts`, count, last);
  const sAd = encrypted(supplier('6aeb31839d3acb8ab6afcdf1_ad_int'), n => `seg_${n}.ts`, 6, 5.133);
  const {film: f} = await open(playlist(
    sFilm('0-314763', 63, 4.763),
    sFilm('314763-833362', 104, 3.362),
    sAd,
    sFilm('833362-1318143', 97, 4.781)));
  near(f.seconds, 314.763 + 518.362 + 484.781);
  near(f.adSeconds, 30.133);
});

test('a playlist that comes back empty first is asked for again', async () => {
  const video = playlist(ONE, BREAK, TWO);
  const seen = new Set();
  const get = async url => {
    if (url.includes('master')) return {url, text: MASTER};
    if (!seen.has(url)) { seen.add(url); return {url, text: '#EXTM3U\n#EXT-X-ENDLIST\n'}; }
    return {url, text: video};
  };
  const loaded = await loadFilm(AT, {get});
  near(loaded.seconds, 528.267 + 568.7);
});

test('subtitles after a break move to film time', async () => {
  const vtt = part => run(part === '0-528279' ? 106 : 114, part === '0-528279' ? 3.267 : 3.7, i =>
    [`${HOST}/${CLIP}/${part}/en-cc/${String(i).padStart(5, '0')}.vtt`]);
  const blank = run(28, 0.299, () => [`${HOST}/playout/placeholder/subtitles/vtt/rev/1/pts/90000/subtitle.vtt`]);
  const {film: f, serve, textAt} = await open(playlist(ONE, BREAK, TWO), {
    subtitles: playlist(vtt('0-528279'), '#EXT-X-DISCONTINUITY', blank, '#EXT-X-DISCONTINUITY', vtt('528280-1097014'))});
  const [track] = subtitleTracks(f, serve);
  const urls = parseMedia(textAt(track.uri), track.uri).segments.map(s => s.uri);
  assert.equal(urls.length, 220);
  const asked = [];
  const fetch = withFilmSubtitles(async url => {
    asked.push(url);
    return {ok: true, status: 200, url, text: async () =>
      'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:90000,LOCAL:00:00:00.000\n\n00:00:11.500 --> 00:00:13.000 line:90%\nHello\n'};
  });
  const text = await (await fetch(urls[108])).text(); // 10 s into the second part
  assert.match(text, /^00:08:59\.767 --> 00:09:01\.267 line:90%\nHello$/m);
  assert.doesNotMatch(asked[0], /#/);
});

test('subtitles inside the master, for iOS', async () => {
  const {film: f} = await open(playlist(ONE, BREAK, TWO));
  const hosted = {};
  const serve = text => { const uri = `asset://dwarfbox/${Object.keys(hosted).length}.m3u8`; hosted[uri] = text; return uri; };
  const uri = publishFilm(f, {quality: 'Auto', serve, withSubtitles: true});
  const master = parseMaster(hosted[uri], uri);
  assert.equal(master.variants.length, 2);
  assert.equal(master.variants[0].attrs.SUBTITLES, 'subs');
  assert.equal(master.subtitles.length, 1);
  for (const t of [...master.variants, ...master.audio, ...master.subtitles]) {
    assert.equal(parseMedia(hosted[t.uri], t.uri).segments.length, 220);
    assert.equal(hosted[t.uri].match(/#EXT-X-DISCONTINUITY/g).length, 1);
  }
  const plain = MASTER.replace(/#EXT-X-MEDIA:TYPE=SUBTITLES.*\n/, '');
  const {film: silent} = await open(playlist(ONE, BREAK, TWO), {master: plain});
  assert.doesNotMatch(hosted[publishFilm(silent, {quality: '720', serve, withSubtitles: true})], /SUBTITLES/);
});

test('addresses', () => {
  assert.equal(resolveUrl(AT, 'a/b.m3u8?jwt=t'), 'https://stitcher.example/v2/stitch/hls/episode/x/a/b.m3u8?jwt=t');
  assert.equal(resolveUrl(AT, '../y/b.ts'), 'https://stitcher.example/v2/stitch/hls/episode/y/b.ts');
  assert.equal(resolveUrl(AT, '/b.ts'), 'https://stitcher.example/b.ts');
  assert.equal(parseMaster(MASTER, AT).variants[0].height, 720);
});
