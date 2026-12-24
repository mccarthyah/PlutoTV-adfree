// Ad-free playback for the app: loads a film's playlists and publishes the ad-free ones.
import {TurboModuleRegistry} from 'react-native';
import {loadFilm, patchTable, publishFilm, subtitleTracks, withFilmSubtitles} from './adfree';
import {prepareSegments} from './nativeStreamer';

globalThis.fetch = withFilmSubtitles(globalThis.fetch);

// The runtime's own playlist host, which <Video> uses to switch audio tracks.
const serve = text =>
  TurboModuleRegistry.get('WebOSMediaPlayer')?.serveText?.(text, 'm3u8') || '';

async function get(uri) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(uri, {signal: controller.signal});
    if (!r.ok) throw new Error('Playlist HTTP ' + r.status);
    return {text: await r.text(), url: r.url || uri};
  } finally {
    clearTimeout(timer);
  }
}

export const openFilm = (uri, expectedSeconds) => loadFilm(uri, {get, expectedSeconds});

// patched: through the local service, which puts all of the film on one clock. Otherwise the TV
// fetches the film's segments from the provider itself.
export async function playFilm(film, {patched, quality, cancelled}) {
  let segmentUrl;
  if (patched) {
    const {table, numberOf} = patchTable(film, quality);
    const address = await prepareSegments(table, cancelled);
    segmentUrl = (track, i) => address(numberOf(track, i));
  }
  return {uri: publishFilm(film, {quality, serve, segmentUrl}), textTracks: subtitleTracks(film, serve)};
}
