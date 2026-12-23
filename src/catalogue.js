const base =
  'https://storage.googleapis.com/gtv-videos-bucket/sample/';

function movie(id, title, file, genre, year, runtime, description) {
  return {
    id,
    title,
    genre,
    year,
    runtime,
    description,
    artwork: base + 'images/' + file + '.jpg',
    uri: base + file + '.mp4',
  };
}

export const demoCatalogue = [
  movie(
    'bunny', 'Big Buck Bunny', 'BigBuckBunny',
    'Animation', 2008, '10 min',
    'A gentle giant rabbit encounters three mischievous woodland creatures.'
  ),
  movie(
    'sintel', 'Sintel', 'Sintel',
    'Fantasy', 2010, '15 min',
    'A young warrior searches for a lost dragon.'
  ),
  movie(
    'elephants', 'Elephants Dream', 'ElephantsDream',
    'Science Fiction', 2006, '11 min',
    'Two characters explore a mysterious mechanical world.'
  ),
  movie(
    'tears', 'Tears of Steel', 'TearsOfSteel',
    'Science Fiction', 2012, '12 min',
    'Scientists and warriors confront destructive machines.'
  ),
  {
    id: 'hls',
    title: 'Adaptive Streaming Test',
    genre: 'Diagnostics',
    year: 2026,
    runtime: 'Test stream',
    description: 'Native HLS adaptive playback test.',
    artwork: base + 'images/BigBuckBunny.jpg',
    uri: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  },
];

export async function loadCatalogue(url) {
  if (!url) return demoCatalogue;

  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Invalid catalogue URL');
  }

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error('HTTP ' + response.status);
  }

  const data = await response.json();
  const items = Array.isArray(data) ? data : data.movies;

  if (!Array.isArray(items)) {
    throw new Error('Catalogue must contain a movies array');
  }

  const seen = new Set();

  const valid = items.filter(item => {
    if (
      !item ||
      typeof item.id !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.uri !== 'string' ||
      !/^https?:\/\//i.test(item.uri) ||
      seen.has(item.id)
    ) return false;

    seen.add(item.id);
    return true;
  }).map(item => ({
    ...item,
    genre: String(item.genre || 'Other'),
    description: String(item.description || ''),
    year: String(item.year || ''),
    runtime: String(item.runtime || ''),
  }));

  if (!valid.length) {
    throw new Error('No valid titles found');
  }

  return valid;
}

demoCatalogue.push(
  {
    id: 'test-apple-hls',
    title: 'Apple HLS Test',
    genre: 'Playback Tests',
    runtime: 'HLS',
    description: 'Independent Apple adaptive streaming test.',
    uri: 'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_ts/master.m3u8',
  },
  {
    id: 'test-w3c-mp4',
    title: 'W3C MP4 Test',
    genre: 'Playback Tests',
    runtime: 'MP4',
    description: 'Independent progressive MP4 playback test.',
    uri: 'https://media.w3.org/2010/05/bunny/trailer.mp4',
  },
  {
    id: 'test-mdn-mp4',
    title: 'MDN MP4 Test',
    genre: 'Playback Tests',
    runtime: 'MP4',
    description: 'Short progressive MP4 test from another host.',
    uri: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
  },
  {
    id: 'test-google-http',
    title: 'Google HTTP MP4 Test',
    genre: 'Playback Tests',
    runtime: 'MP4',
    description: 'Tests whether HTTPS compatibility is involved.',
    uri: 'http://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
  },
  {
    id: 'test-bunny-hls',
    title: 'Big Buck Bunny HLS',
    genre: 'Playback Tests',
    runtime: 'HLS',
    description: 'Big Buck Bunny delivered through adaptive streaming.',
    uri: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  }
);
