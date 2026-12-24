// TEMPORARY. Runs the app in the booted simulator: node run.mjs mock|real <app> <result file>
import {execFileSync, execFile} from 'node:child_process';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build, serve} from './mock.mjs';

const [, , mode, app, result] = process.argv;
const dir = process.env.RUNNER_TEMP || tmpdir(), here = new URL('.', import.meta.url).pathname;
const started = Date.now(), t = () => ((Date.now() - started) / 1000).toFixed(1);
const out = [], logs = [], requested = [], shots = [];
let now = -1, done = false;
const say = line => { out.push(line); console.log(line); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const files = mode === 'mock' ? build(join(dir, 'mock')) : new Map();

serve(files, {mode: () => mode, requested, onLog(e) {
  e.at = (Date.now() - started) / 1000;
  logs.push(e);
  if (e.now !== undefined && e.event === 'progress') now = e.now;
  if (e.event === 'done') done = true;
  if (!['progress', 'cue'].includes(e.event)) say(`${t()} ${JSON.stringify({...e, at: undefined})}`.slice(0, 1500));
}});

const simctl = (...a) => execFileSync('xcrun', ['simctl', ...a]).toString();
try { simctl('uninstall', 'booted', 'org.dwarfbox.ios'); } catch (_) {}
simctl('install', 'booted', app);
simctl('launch', 'booted', 'org.dwarfbox.ios');
const limit = started + (mode === 'mock' ? 6 : 12) * 60000;
let shot = 0;
while (!done && Date.now() < limit) {
  const before = now, file = join(dir, `shot-${mode}.png`);
  try {
    simctl('io', 'booted', 'screenshot', file);
    const after = now;
    if (mode === 'mock') {
      const seen = execFileSync(process.env.PYTHON, [join(here, 'look.py'), file, join(dir, `thumb-${++shot % 1000}.jpg`)]).toString().trim();
      shots.push({at: t(), before, after, seen, shot});
    }
  } catch (e) { say('screenshot: ' + String(e.message).slice(0, 200)); }
  await sleep(300);
}
if (!done) say('NOT DONE in time');

if (mode === 'mock') {
  const progress = logs.filter(e => e.event === 'progress');
  let worst = {gap: 0};
  for (let i = 1; i < progress.length; i++) {
    const a = progress[i - 1], b = progress[i], step = b.now - a.now, gap = b.at - a.at - step;
    if (step > 0 && step < 1.5 && gap > worst.gap) worst = {gap, at: b.now};
  }
  const cues = logs.filter(e => e.event === 'cue' && /cue/.test(e.cue)).map(e => [Number(/cue ([\d.]+)/.exec(e.cue)[1]), e.now]);
  const film = shots.filter(s => s.seen.startsWith('film')).map(s => [Number(s.seen.split(' ')[1]), s.before, s.after]);
  const offBy = film.map(([seen, a, b]) => Math.max(0, a - seen, seen - b));
  const ads = requested.filter(p => /471|_ad|92a/.test(p) && !/m3u8/.test(p));
  say(`RESULT longest stall while playing: ${worst.gap.toFixed(2)} s at ${worst.at}`);
  say(`RESULT ad addresses requested: ${ads.length} of ${requested.length}; film segments: ${requested.filter(p => /193_pluto.*ts$/.test(p)).length}`);
  say(`RESULT screenshots: ${shots.length}, film ${film.length}, red ${shots.filter(s => s.seen.startsWith('ad')).length}, none ${shots.filter(s => s.seen.startsWith('none')).length}`);
  say(`RESULT picture against clock, worst ${Math.max(...offBy)} s; over 1 s: ${JSON.stringify(film.filter((_, i) => offBy[i] > 1).slice(0, 20))}`);
  say(`RESULT cues ${cues.length}: worst ${Math.max(...cues.map(([c, n]) => Math.abs(c - n)))} s: ${JSON.stringify(cues.map(([c, n]) => [c, +n.toFixed(1)]))}`);
  say('PICTURES ' + JSON.stringify(film.map(x => x.map(v => +v.toFixed(1)))));
  const pick = shots.find(s => s.seen.startsWith('film') && s.after > 31 && s.after < 35) || shots.at(-1);
  if (pick) say('THUMB ' + readFileSync(join(dir, `thumb-${pick.shot}.jpg`)).toString('base64'));
} else {
  const progress = logs.filter(e => e.event === 'progress');
  say('PROGRESS ' + progress.map(e => `${e.at.toFixed(0)}:${e.now.toFixed(1)}`).join(' '));
}
writeFileSync(result, out.join('\n'));
process.exit(0);
