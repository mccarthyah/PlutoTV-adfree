// TEMPORARY. A made-up provider: 90 s of film in three parts with two 30 s ad breaks, packaged the
// way Pluto packages a film (separate sound, AES-128, clocks restarting in every part).
// Film pictures are grey, Y = 16 + 2 * film time; ads are red. Cues say the film time.
import {execFileSync} from 'node:child_process';
import {createCipheriv, randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, readdirSync} from 'node:fs';
import http from 'node:http';
import {join} from 'node:path';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
export const PORT = 8080, HOST = 'http://localhost:' + PORT;
const CLIP = '193_pluto/clip/60d9ed26e474d5001abd5b3f_mock_film';
const CLIPS = [
  {film: 0, seconds: 30, path: `${CLIP}/1080pDRM/20250417_224801/hls/0-30000`},
  {seconds: 15, path: 'mp4/v1/471/c(ts)/p(471%2F6b24bdd56a0f07c7a6124d96%2F720p)', packaged: true},
  {seconds: 15, path: '0_ad/creative/691f751e3be450b9d14b7aa6_ad/720p/20251120_200758/hls'},
  {film: 30, seconds: 27.5, path: `${CLIP}/1080pDRM/20250417_224801/hls/30000-57500`},
  {seconds: 15, path: 'v1/mp4/c(ts)/p(5_ad%2Fcreative%2F69729c48a15cefa1dfd1c47e_ad%2F720p)', packaged: true},
  {seconds: 15, path: 'mp4/v1/92a/c(ts)/p(92a%2F6afdcb9ebac3dd822a5d5bf8%2F720p)', packaged: true},
  {film: 57.5, seconds: 32.5, path: `${CLIP}/1080pDRM/20250417_224801/hls/57500-90000`},
];

export function build(dir) {
  const files = new Map(); // address -> bytes
  const run = args => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  const lists = {v576: [], v720: [], audio: [], subs: []};
  CLIPS.forEach((c, n) => {
    const isFilm = c.film !== undefined;
    const paint = isFilm ? `lum='16+2*(T+${c.film})':cb=128:cr=128` : 'lum=81:cb=90:cr=240';
    const tone = isFilm ? 300 + c.film * 5 : 1500;
    const ts = ['-output_ts_offset', '1', '-f', 'segment', '-segment_time', '5', '-segment_format', 'mpegts', '-segment_format_options', 'mpegts_copyts=1'];
    for (const [name, size] of [['v576', '320x180'], ['v720', '480x270']]) {
      const at = join(dir, `${n}-${name}`); mkdirSync(at, {recursive: true});
      run(['-f', 'lavfi', '-i', `color=c=black:s=${size}:r=25:d=${c.seconds},format=yuv420p,geq=${paint}`, '-c:v', 'libx264', '-profile:v', 'main',
        '-preset', 'veryfast', '-crf', '20', '-bf', '2', '-force_key_frames', 'expr:gte(t,n_forced*5)', ...ts, join(at, '%05d.ts')]);
    }
    const at = join(dir, `${n}-audio`); mkdirSync(at, {recursive: true});
    run(['-f', 'lavfi', '-i', `sine=f=${tone}:r=48000:d=${c.seconds}`, '-ac', '2', '-c:a', 'aac', '-b:a', '96k', ...ts, join(at, '%05d.ts')]);

    for (const name of ['v576', 'v720', 'audio']) {
      const encrypted = !c.packaged, key = randomBytes(16), base = `${HOST}/${c.path}`;
      if (encrypted) files.set(`${base}/${name}.key`, key);
      lists[name].push('#EXT-X-DISCONTINUITY', ...(encrypted ? [] : ['#EXT-X-KEY:METHOD=NONE']));
      readdirSync(join(dir, `${n}-${name}`)).sort().forEach((f, i) => {
        const plain = readFileSync(join(dir, `${n}-${name}`, f));
        const iv = Buffer.alloc(16); iv.writeUInt32BE(i + 1, 12);
        const cipher = createCipheriv('aes-128-cbc', key, iv);
        const url = `${base}/${name}-${f}`;
        files.set(url, encrypted ? Buffer.concat([cipher.update(plain), cipher.final()]) : plain);
        if (encrypted) lists[name].push(`#EXT-X-KEY:METHOD=AES-128,URI="${base}/${name}.key",IV=0x${iv.toString('hex')}`);
        lists[name].push(`#EXTINF:${Math.min(5, c.seconds - i * 5)},`, url);
      });
    }
    lists.subs.push('#EXT-X-DISCONTINUITY');
    for (let t = 0; t < c.seconds; t += 5) {
      const url = `${HOST}/${isFilm ? c.path + '/en-cc' : 'playout/placeholder/subtitles'}/${n}-${t}.vtt`;
      const clock = s => `00:00:${s.toFixed(3).padStart(6, '0')}`;
      let text = 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:90000,LOCAL:00:00:00.000\n\n';
      for (let s = t; isFilm && s < Math.min(t + 5, c.seconds); s++) text += `${clock(s)} --> ${clock(Math.min(s + 1, c.seconds))}\ncue ${c.film + s}\n\n`;
      files.set(url, Buffer.from(text));
      lists.subs.push(`#EXTINF:${Math.min(5, c.seconds - t)},`, url);
    }
  });
  const M = `${HOST}/v2/stitch/hls/episode/film1/`;
  for (const [name, lines] of Object.entries(lists)) files.set(`${M}${name}.m3u8`, Buffer.from(
    ['#EXTM3U', '#EXT-X-VERSION:5', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-TARGETDURATION:5', '#EXT-X-MEDIA-SEQUENCE:0', ...lines, '#EXT-X-ENDLIST'].join('\n')));
  files.set(`${M}master.m3u8`, Buffer.from(`#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English CC",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="subs.m3u8?jwt=t"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8?jwt=t"
#EXT-X-STREAM-INF:BANDWIDTH=300000,CODECS="avc1.4D401E,mp4a.40.2",AUDIO="audio",SUBTITLES="subs"
v576.m3u8?jwt=t
#EXT-X-STREAM-INF:BANDWIDTH=600000,CODECS="avc1.4D401E,mp4a.40.2",AUDIO="audio",SUBTITLES="subs"
v720.m3u8?jwt=t
`));
  const json = x => Buffer.from(JSON.stringify(x));
  files.set(`${HOST}/v4/start`, json({sessionToken: 't', stitcherParams: '', servers: {}}));
  files.set(`${HOST}/v2/channels`, json([]));
  files.set(`${HOST}/v3/vod/categories`, json({categories: [{name: 'Mock', items: [{_id: 'film1', name: 'Mock film', type: 'movie', duration: 90000,
    stitched: {urls: [{url: 'https://service-stitcher.clusters.pluto.tv/stitch/hls/episode/film1/master.m3u8'}]}}]}]}));
  return files;
}

// onLog gets what the app reports; requested lists every address asked for.
export function serve(files, {onLog, mode, requested}) {
  return http.createServer(async (req, res) => {
    const path = req.url.split('?')[0], url = HOST + path;
    if (path === '/mode') return res.end(mode());
    if (path === '/log') { let b = ''; for await (const c of req) b += c; onLog(JSON.parse(b)); return res.end(); }
    requested.push(path);
    const body = files.get(url);
    if (!body) { res.statusCode = 404; return res.end(); }
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', /m3u8$/.test(path) ? 'application/vnd.apple.mpegurl' : /ts$/.test(path) ? 'video/mp2t' : /vtt$/.test(path) ? 'text/vtt' : /key$/.test(path) ? 'application/octet-stream' : 'application/json');
    if (!range) { res.setHeader('Content-Length', body.length); return res.end(body); }
    const from = Number(range[1]), to = Math.min(range[2] ? Number(range[2]) : Infinity, body.length - 1);
    res.writeHead(206, {'Content-Range': `bytes ${from}-${to}/${body.length}`, 'Content-Length': to - from + 1});
    res.end(body.subarray(from, to + 1));
  }).listen(PORT, '0.0.0.0');
}
