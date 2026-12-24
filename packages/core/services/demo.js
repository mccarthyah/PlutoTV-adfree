const BASE =
  'https://storage.googleapis.com/gtv-videos-bucket/sample/';

const HLS =
  'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

export const demoItems = [
  {
    id: 'bunny',
    type: 'movie',
    title: 'Big Buck Bunny',
    year: 2008,
    genre: 'Animation',
    runtime: '10 min',
    description:
      'A gentle giant rabbit encounters three mischievous woodland creatures.',
    artwork: BASE + 'images/BigBuckBunny.jpg',
    sources: [
      {uri: HLS, format: 'hls'},
      {
        uri: BASE + 'BigBuckBunny.mp4',
        format: 'mp4',
      },
    ],
    featured: true,
  },
  {
    id: 'sintel',
    type: 'movie',
    title: 'Sintel',
    year: 2010,
    genre: 'Fantasy',
    runtime: '15 min',
    description:
      'A young warrior searches for a lost dragon.',
    artwork: BASE + 'images/Sintel.jpg',
    sources: [
      {
        uri: BASE + 'Sintel.mp4',
        format: 'mp4',
      },
    ],
  },
  {
    id: 'elephants',
    type: 'movie',
    title: 'Elephants Dream',
    year: 2006,
    genre: 'Science Fiction',
    runtime: '11 min',
    description:
      'Two characters explore a mysterious mechanical world.',
    artwork: BASE + 'images/ElephantsDream.jpg',
    sources: [
      {
        uri: BASE + 'ElephantsDream.mp4',
        format: 'mp4',
      },
    ],
  },
  {
    id: 'tears',
    type: 'movie',
    title: 'Tears of Steel',
    year: 2012,
    genre: 'Science Fiction',
    runtime: '12 min',
    description:
      'Scientists and warriors confront destructive machines.',
    artwork: BASE + 'images/TearsOfSteel.jpg',
    sources: [
      {
        uri: BASE + 'TearsOfSteel.mp4',
        format: 'mp4',
      },
    ],
  },
  {
    id: 'animation-collection',
    type: 'series',
    title: 'Animation Showcase',
    genre: 'Animation',
    description:
      'A demonstration of season and episode navigation using independent short films.',
    artwork: BASE + 'images/BigBuckBunny.jpg',
    seasons: [
      {
        number: 1,
        episodes: [
          {
            id: 'showcase-s1e1',
            title: 'Big Buck Bunny',
            number: 1,
            runtime: '10 min',
            artwork: BASE + 'images/BigBuckBunny.jpg',
            sources: [{uri: HLS, format: 'hls'}],
          },
          {
            id: 'showcase-s1e2',
            title: 'Sintel',
            number: 2,
            runtime: '15 min',
            artwork: BASE + 'images/Sintel.jpg',
            sources: [{
              uri: BASE + 'Sintel.mp4',
              format: 'mp4',
            }],
          },
        ],
      },
      {
        number: 2,
        episodes: [
          {
            id: 'showcase-s2e1',
            title: 'Elephants Dream',
            number: 1,
            artwork: BASE + 'images/ElephantsDream.jpg',
            sources: [{
              uri: BASE + 'ElephantsDream.mp4',
              format: 'mp4',
            }],
          },
        ],
      },
    ],
  },
];
