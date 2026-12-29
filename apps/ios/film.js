import {NativeModules} from 'react-native';
import {publishFilm} from '../../packages/core/services/adfree';

let count = 0;

// Gives a film's ad-free playlists to AVPlayer and returns the address to play. They stay in the
// app's memory, in ios/DwarfBox/FilmPlaylists.swift.
export async function publishToPlayer(film) {
  const folder = `asset://film/${++count}/`; // new each time, or AVPlayer may keep an earlier film
  const playlists = {};
  const serve = text => {
    const uri = folder + Object.keys(playlists).length + '.m3u8';
    playlists[uri] = text;
    return uri;
  };
  const uri = publishFilm(film, {serve, withSubtitles: true});
  await NativeModules.FilmPlaylists.publish(playlists);
  return uri;
}
