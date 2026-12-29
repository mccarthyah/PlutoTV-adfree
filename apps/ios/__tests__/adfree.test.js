// The way from the Play button to AVPlayer, with a made-up film: 60 s, a 30 s ad, 60 s.
import React from 'react';
import {NativeModules, Text} from 'react-native';
import Video from 'react-native-video';
import renderer, {act} from 'react-test-renderer';
import {vodSource} from '../../../packages/core/services/session';
import {readLibrary, writeLibrary} from '../../../packages/core/storage';
import App from '../App';

const mockFilm = {
  id: 'm1', type: 'movie', title: 'Some film', plutoVod: true, expectedSeconds: 120,
  sources: [{uri: 'https://service.example/stitch/hls/episode/m1/master.m3u8'}],
};
const mockSeek = jest.fn();

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('react-native-video', () => {
  const {forwardRef, useImperativeHandle} = require('react');
  return forwardRef(function Video(_, ref) {
    useImperativeHandle(ref, () => ({seek: mockSeek}));
    return null;
  });
});
jest.mock('../../../packages/core/services/provider', () => ({
  getCatalogue: async () => ({items: [mockFilm]}),
  flattenCatalogue: items => items,
}));
jest.mock('../../../packages/core/services/session', () => ({
  probeManifest: async () => 'Manifest HTTP 200 · HLS master',
  vodSource: jest.fn(async () => 'https://service.example/v2/stitch/hls/episode/m1/master.m3u8?jwt=t'),
}));

const run = (count, path) => ['#EXT-X-DISCONTINUITY',
  ...Array.from({length: count}, (_, i) => `#EXTINF:5,\nhttps://cdn.example/${path}/${i}.ts`)];
const MEDIA = ['#EXTM3U', '#EXT-X-TARGETDURATION:5', ...run(12, '193_pluto/clip/f1_film/hls/0-60000'),
  ...run(6, '0_ad/creative/a1_ad/hls'), ...run(12, '193_pluto/clip/f1_film/hls/60000-120000'), '#EXT-X-ENDLIST'].join('\n');
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nvideo.m3u8\n';

let app, published;
const video = () => app.root.findAllByType(Video)[0]?.props;
const shown = () => app.root.findAllByType(Text).map(t => [t.props.children].flat(9).join('')).join('\n');
const settle = () => act(async () => { for (let i = 0; i < 50; i++) await null; });
const press = async title => {
  const button = app.root.findAll(b => b.props.onPress).find(b => b.findAllByType(Text).some(t => t.props.children === title));
  await act(async () => button.props.onPress());
  await settle();
};

beforeEach(async () => {
  published = null;
  mockSeek.mockClear();
  vodSource.mockClear();
  NativeModules.FilmPlaylists = {publish: jest.fn(async texts => { published = texts; })};
  global.fetch = jest.fn(async url => ({ok: true, url, text: async () => (/master/.test(url) ? MASTER : MEDIA)}));
  await writeLibrary({history: {m1: 80}});
  await act(async () => { app = renderer.create(<App />); });
  await settle();
  await press('Some film');
});
afterEach(() => act(async () => app.unmount()));

test('a film plays from the ad-free playlists, and positions are film time', async () => {
  await press('Play');
  const uri = video().source.uri;
  expect(uri).toMatch(/^asset:\/\/film\/\d+\/\d\.m3u8$/);
  const [, media] = /BANDWIDTH=1000000\n(\S+)/.exec(published[uri]);
  expect(published[media].match(/#EXTINF/g)).toHaveLength(24);
  expect(published[media]).not.toContain('_ad');
  expect(shown()).toContain('30 seconds of ads removed');

  await act(async () => video().onLoad({duration: 120}));
  await act(async () => video().onProgress({currentTime: 95}));
  await settle();
  expect((await readLibrary()).history.m1).toBe(95);
});

test('a failure after playing for a while gets fresh addresses', async () => {
  await press('Play');
  const before = video().source.uri;
  await act(async () => video().onLoad({duration: 120}));
  await act(async () => video().onProgress({currentTime: 80}));
  await act(async () => video().onError({error: {localizedDescription: 'Gone'}}));
  await settle();
  expect(vodSource).toHaveBeenLastCalledWith(expect.anything(), true);
  expect(video().source.uri).toMatch(/^asset:/);
  expect(video().source.uri).not.toBe(before);
  await act(async () => video().onLoad({duration: 120}));
  expect(mockSeek).toHaveBeenCalledWith(80);
});

test('a film that will not play ad-free plays with ads, at the same place', async () => {
  await press('Resume');
  await act(async () => video().onError({error: {localizedDescription: 'Cannot open'}}));
  await settle();
  expect(video().source.uri).toMatch(/^https:\/\/service\.example\//);
  expect(shown()).toContain('Playing with ads · Cannot open');
  await act(async () => video().onLoad({duration: 150}));
  expect(mockSeek).toHaveBeenCalledWith(110); // 80 s of film and the 30 s ad before it
  await act(async () => video().onProgress({currentTime: 130}));
  await settle();
  expect((await readLibrary()).history.m1).toBe(100);
});

test('a playlist that cannot be read safely plays with ads', async () => {
  global.fetch = jest.fn(async url => ({ok: true, url, text: async () => (/master/.test(url) ? MASTER : MEDIA.replace('#EXT-X-ENDLIST', ''))}));
  await press('Play');
  expect(video().source.uri).toMatch(/^https:\/\/service\.example\//);
  expect(shown()).toContain('Playing with ads · Playlist is not a complete film');
  expect(NativeModules.FilmPlaylists.publish).not.toHaveBeenCalled();
});
