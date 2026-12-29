// Opens a film: loads its playlists from the provider and finds the ads in them. Each platform then
// publishes the ad-free playlists its own way (publishFilm in adfree.js).
import {loadFilm} from './adfree';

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
