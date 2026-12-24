// TEMPORARY. Starts the real app and presses its buttons, reporting to run.mjs.
import * as React from 'react';

const SERVER = 'http://localhost:8080';
const rt = require('react/jsx-runtime');
const realFetch = global.fetch;
const log = (event, data) => realFetch(SERVER + '/log', {method: 'POST', body: JSON.stringify({event, ...data})}).catch(() => {});
const buttons = new Map();
let player = null, video = null, now = -1, loads = 0, last = null, ended = false, cue = '';

const textOf = x => (x == null || typeof x === 'boolean' ? '' : Array.isArray(x) ? x.map(textOf).join('') :
  typeof x === 'object' ? textOf(x.props?.title) + textOf(x.props?.children) : String(x));

function watch(props) {
  if (typeof props?.onPress === 'function') buttons.set((props.title ?? textOf(props.children)).trim(), props.onPress);
  if (props?.item && props.retry) player = props;
  if (props?.source && props.onProgress) {
    video = props;
    const {onProgress, onLoad, onError, onEnd} = props;
    Object.assign(props, {
      progressUpdateInterval: 100,
      onProgress: e => {
        now = e.currentTime;
        if (last === null || Math.abs(now - last) >= 0.5) { last = now; log('progress', {now, playable: e.playableDuration}); }
        onProgress(e);
      },
      onLoad: e => { loads++; log('load', {duration: e.duration, audio: e.audioTracks, text: e.textTracks}); onLoad(e); },
      onError: e => { log('error', {error: e.error}); onError(e); },
      onEnd: e => { ended = true; log('end', {now}); onEnd(e); },
      onTextTrackDataChanged: e => { if (e.subtitleTracks !== cue) { cue = e.subtitleTracks; log('cue', {cue, now}); } },
    });
  }
}
for (const name of ['jsx', 'jsxs']) {
  const make = rt[name];
  rt[name] = (type, props, key) => { watch(props); return make(type, props, key); };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(test, seconds, what) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (test()) return true;
  throw new Error('Timed out: ' + what);
}
async function press(name, seconds = 60) {
  const find = () => [...buttons.keys()].find(k => (typeof name === 'string' ? k === name : name.test(k)));
  await until(find, seconds, 'button ' + name);
  const key = find(), action = buttons.get(key);
  buttons.clear();
  log('press', {key: key.slice(0, 80)});
  action();
  await sleep(700);
}
const seek = async (to, play) => {
  log('seek', {to, from: now});
  video.ref.current.seek(to);
  await sleep(400);
  await until(() => now >= to + play || ended, 60, `playing ${play} s after ${to}, at ${now}`);
};

async function mock() {
  await press(/^Mock film/);
  await press('Play');
  await until(() => loads === 1, 40, 'load');
  log('status', {status: player.item.adStatus, uri: video.source.uri});
  await press('Settings');
  await press('English CC');
  await until(() => now > 4, 40, 'start');
  await seek(26, 9);    // across the first join, at 30
  await seek(53, 9);    // across the second, at 57.5
  await seek(10, 3);    // back over both
  await seek(40, 5);
  await press('Back');
  await press('Resume');
  await until(() => loads === 2, 40, 'second load');
  await until(() => now > 40, 40, 'resume');
  log('resumed', {now});
  await sleep(3000);
  await seek(80, 5);
  await until(() => ended, 40, 'end');
}

async function real() {
  await until(() => buttons.has('Movies'), 90, 'catalogue');
  await sleep(8000);
  await press('Movies');
  await sleep(2000);
  const tabs = /^(Home|Live|Movies|Series|Search|Library|All)$/;
  const titles = [...buttons.keys()].filter(k => /\d+ min$/.test(k) && !tabs.test(k)).slice(0, 3);
  log('titles', {titles, buttons: buttons.size});
  for (const title of titles) {
    try {
      const at = loads;
      await press(title);
      await press('Play');
      await until(() => loads > at, 90, 'load');
      const {film, adStatus, expectedSeconds, adFree} = player.item;
      log('film', {title, adStatus, adFree, expectedSeconds, seconds: film?.seconds, adSeconds: film?.adSeconds, removed: film?.removed,
        parts: film?.parts.map(p => [Math.round(p.start), Math.round(p.streamStart)])});
      now = -1;
      await until(() => now > 6, 60, 'start');
      for (const p of (film?.parts || []).slice(1, 4)) await seek(p.start - 4, 9);
      await seek(60, 4);
    } catch (e) { log('problem', {title, message: String(e.message)}); }
    if (buttons.has('Diagnostics')) await press('Back');
    await press('Back');
    await sleep(1000);
  }
}

(async () => {
  const mode = await (await realFetch(SERVER + '/mode')).text();
  if (mode === 'mock') {
    global.fetch = (url, options) => realFetch(String(url).replace(/^https:\/\/[^/]*pluto\.tv/, SERVER), options);
  }
  log('start', {mode});
  require('../index.js');
  try { await (mode === 'mock' ? mock : real)(); log('done', {ok: true}); }
  catch (e) { log('done', {ok: false, message: String(e.message), now, buttons: [...buttons.keys()].slice(0, 12).map(k => k.slice(0, 40)), status: player?.item.adStatus}); }
})();
