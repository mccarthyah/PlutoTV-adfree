import { TurboModuleRegistry } from 'react-native';

const base = 'http://127.0.0.1:18097';

export const localPlaylist = base + '/hls/index.m3u8';

const sleep = ms => new Promise(r => setTimeout(r, ms));

const expectedServiceVersion = '0.9.18';
const expectedModuleVersion = '0.9.12';

let generation = 0;
let queue = Promise.resolve();

function getModule() {
  return TurboModuleRegistry.get('DwarfBoxStreamer');
}

function serialize(operation) {
  const pending = queue.then(operation, operation);
  queue = pending.catch(() => {});
  return pending;
}

async function call(
  path,
  method = 'GET',
  body,
  timeout = 8000
) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    timeout
  );

  try {
    const r = await fetch(base + path, {
      method,
      signal: controller.signal,
      ...(body !== undefined
        ? {
            headers: {'Content-Type': 'text/plain'},
            body
          }
        : {})
    });

    if (!r.ok) {
      throw new Error(
        'Native service HTTP ' + r.status
      );
    }

    return await r.json();

  } finally {
    clearTimeout(timer);
  }
}

export function nativeModuleDiagnostics() {
  try {
    const module = getModule();

    if (!module) {
      return {
        available: false,
        error: 'DwarfBox native module unavailable'
      };
    }

    return {
      available: true,
      version: module.getVersion(),
      ...module.getStatus()
    };

  } catch (error) {
    return {
      available: false,
      error: String(error)
    };
  }
}

export async function nativeStatus() {
  const module = getModule();

  if (!module || !module.getStatus().running) {
    return {
      state: 'idle',
      segments: 0,
      buffered_seconds: 0,
      native: nativeModuleDiagnostics()
    };
  }

  return call('/status');
}

async function shutdownService() {
  const module = getModule();

  if (!module) return;

  if (module.getStatus().running) {
    try {
      await call('/stop', 'POST', undefined, 3000);
    } catch (_) {}

    for (let i = 0; i < 8; i++) {
      if (module.stopService()) return;
      await sleep(250);
    }

    throw new Error(
      'Native service shutdown pending'
    );
  }

  module.stopService();
}

export function stopNative() {
  generation++;
  return serialize(shutdownService);
}

async function ensureService(cancelled) {
  const module = getModule();

  if (!module) {
    throw new Error(
      'DwarfBox native module not loaded'
    );
  }

  if (module.getVersion() !== expectedModuleVersion) {
    throw new Error(
      'Unexpected DwarfBox module version'
    );
  }

  if (cancelled()) {
    throw new Error('Cancelled');
  }

  if (!module.startService()) {
    throw new Error(
      'Service startup failed: ' +
      JSON.stringify(nativeModuleDiagnostics())
    );
  }

  const deadline = Date.now() + 15000;

  while (Date.now() < deadline) {
    if (cancelled()) {
      throw new Error('Cancelled');
    }

    const status = module.getStatus();

    if (!status.running) {
      throw new Error(
        'Service exited: ' +
        JSON.stringify(status)
      );
    }

    let health = null;

    try {
      health = await call(
        '/health',
        'GET',
        undefined,
        1000
      );
    } catch (_) {}

    if (health) {
      if (health.version !== expectedServiceVersion) {
        throw new Error(
          'Unexpected native service version'
        );
      }

      return;
    }

    await sleep(250);
  }

  throw new Error(
    'Native service readiness timeout'
  );
}

export function prepareNative(
  uri,
  cancelled,
  update, options = {}
) {
  const ticket = ++generation;

  const isCancelled = () =>
    ticket !== generation || cancelled();

  return serialize(async () => {

    if (!/^https:\/\/[a-z0-9.-]+\.pluto\.tv\/v2\/stitch\/hls\/episode\/[\w-]+\/master\.m3u8\?/i.test(uri)) {
      throw new Error(
        'Unsupported native VOD source'
      );
    }

    try {
      await ensureService(isCancelled);

      if (isCancelled()) {
        throw new Error('Cancelled');
      }

      let choices = options.choices || [];
      let selected = null;
      if (options.quality !== 'Compatibility') {
        if (!choices.length) {
          try {
            const probe = await call('/qualities', 'POST', uri, 30000);
            choices = (probe.programs || []).flatMap(p => {
              const a = (p.streams || []).find(t => t.codec_type === 'audio');
              return a ? (p.streams || []).filter(t => t.codec_type === 'video' && t.height > 0).map(v => ({height:v.height, video:v.index, audio:a.index})) : [];
            }).sort((a,b)=>b.height-a.height).filter((v,i,all)=>all.findIndex(x=>x.height===v.height)===i);
          } catch (_) { choices = []; }
        }
        selected = options.quality === 'Maximum' ? choices[0] :
          choices.find(v=>v.height===Number(options.quality)) || choices.find(v=>v.height<=720) || choices[choices.length-1];
      }
      if (isCancelled()) throw new Error('Cancelled');
      const offset = Math.max(0, Math.min(86400, Number(options.position)||0));
      await call(selected ? `/experimental/${offset.toFixed(3)}/${selected.video}/${selected.audio}` : '/start', 'POST', uri);
      const decorate = s => ({...s, choices, experimental:!!selected, selected});

      for (let i = 0; i < 90; i++) {

        if (isCancelled()) {
          throw new Error('Cancelled');
        }

        const s = await nativeStatus();

        update(decorate(s));

        if (
          s.state === 'complete' &&
          s.segments > 0
        ) {
          return decorate(s);
        }

        if (
          s.state === 'processing' &&
          s.buffered_seconds >= 15 &&
          s.segments >= 3
        ) {
          return decorate(s);
        }

        if (s.state !== 'processing') {
          throw new Error(
            'Native processing stopped: ' +
            s.state
          );
        }

        await sleep(1000);
      }

      throw new Error(
        'Native buffering timed out'
      );

    } catch (error) {
      await shutdownService().catch(() => {});
      throw error;
    }
  });
}

export function reportNativePosition(position) { return call(`/position/${Math.max(0,position).toFixed(3)}`, "POST"); }

// Ad-free (patched): hands the service the film's segments, which it then fetches, decrypts and
// re-times one at a time as the player asks for them. Resolves to segment number -> address.
export function prepareSegments(table, cancelled) {
  const ticket = ++generation;
  const isCancelled = () => ticket !== generation || cancelled();

  return serialize(async () => {
    try {
      await ensureService(isCancelled);
      const {session} = await call('/segments', 'POST', table, 20000);
      if (isCancelled()) throw new Error('Cancelled');
      return number => `${base}/seg/${session}/${number}.ts`;
    } catch (error) {
      await shutdownService().catch(() => {});
      throw error;
    }
  });
}
