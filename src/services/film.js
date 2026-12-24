// Ad-free playback on the TV: publishes a film's ad-free playlists for LG's player.
import {TurboModuleRegistry} from 'react-native';
import {patchTable, publishFilm, subtitleTracks, withFilmSubtitles} from './adfree';
import {prepareSegments} from './nativeStreamer';

export {openFilm} from '../../packages/core/services/film';

globalThis.fetch = withFilmSubtitles(globalThis.fetch);

// The runtime's own playlist host, which <Video> uses to switch audio tracks.
const serve = text =>
  TurboModuleRegistry.get('WebOSMediaPlayer')?.serveText?.(text, 'm3u8') || '';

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
