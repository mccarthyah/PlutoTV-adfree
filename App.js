import {categoryRows} from './src/services/categories';
import Guide from './src/Guide';
import {fetchSeasons} from './src/services/vod';
import {liveSource, vodSource} from './src/services/session';
import {PLUTO, guideText} from './src/services/pluto';
import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
} from 'react';

import {
  View,
  Text,
  Image,
  Pressable,
  ScrollView,
  TextInput,
  StyleSheet,
  BackHandler,
} from 'react-native';

import {
  TVFocusGuideView,
} from 'react-native-webos-core';

import Player from './src/Player';

import {
  readLibrary,
  writeLibrary,
} from './src/storage';

import {
  getCatalogue,
  flattenCatalogue,
} from './src/services/provider';

import {
  resolvePlayback,
} from './src/services/playback';

import {
  demoItems,
} from './src/services/demo';

import {
  clearCache,
} from './src/services/cache';

const VERSION = '0.9.23';
const PAGE_SIZE = 20;

const C = {
  bg: '#101010',
  sidebar: '#151515',
  panel: '#222222',
  accent: '#FFD400',
  text: '#FFFFFF',
  muted: '#BDBDBD',
};

function Button({title, onPress, preferred = false, active = false}) {
  return (
    <Pressable
      hasTVPreferredFocus={preferred}
      onPress={onPress}
      style={({focused}) => [
        S.button,
        active && {borderColor:C.accent},
        focused && S.focused,
      ]}>
      {({focused}) => (
        <Text style={[
          S.buttonText,
          focused && {color: '#101010'},
        ]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

function Artwork({item, style}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [item.artwork]);

  if (!item.artwork || failed) {
    return (
      <View style={[style, S.placeholder]}>
        <Text style={S.muted} numberOfLines={2}>
          {item.title}
        </Text>
      </View>
    );
  }

  return (
    <Image
      source={{uri: item.artwork}}
      style={style}
      resizeMode="cover"
      onError={() => setFailed(true)}
    />
  );
}

function Card({item, onPress}) {
  return (
    <Pressable
      onPress={onPress}
      style={({focused}) => [
        S.card,
        focused && S.cardFocused,
      ]}>
      <Artwork item={item} style={[S.cardImage, item.type !== 'live' && {height:260}]} />

      <Text style={S.cardTitle} numberOfLines={1}>
        {item.title}
      </Text>

      <Text style={S.cardMeta} numberOfLines={1}>
        {item.genre || item.runtime || ''}
      </Text>
    </Pressable>
  );
}

function Row({title, items, onSelect, onViewAll}) {
  const [limit, setLimit] = useState(PAGE_SIZE);

  if (!items.length) return null;

  return (
    <View style={S.section}>
      <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
        <Text style={S.rowTitle}>{title}</Text>
        {onViewAll && <Button title="View all" onPress={onViewAll} />}
      </View>

      <TVFocusGuideView autoFocus>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}>

          {items.slice(0, limit).map(item => (
            <Card
              key={item.id}
              item={item}
              onPress={() => onSelect(item)}
            />
          ))}

          {items.length > limit && (
            <Button
              title="Load more"
              onPress={() =>
                setLimit(value => value + PAGE_SIZE)
              }
            />
          )}
        </ScrollView>
      </TVFocusGuideView>
    </View>
  );
}

function timeLabel(seconds) {
  const n = Math.max(0, Math.floor(seconds || 0));

  return Math.floor(n / 60) + ':' +
    String(n % 60).padStart(2, '0');
}

export default function App() {
  const [screen, setScreen] = useState('live');
  const [category, setCategory] = useState(null);
  const [origin, setOrigin] = useState('home');

  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState(null);
  const [playing, setPlaying] = useState(null);

  const [seasonIndex, setSeasonIndex] = useState(0);
  const [resume, setResume] = useState(0);
  const [playerReturn, setPlayerReturn] = useState('details');

  const [query, setQuery] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [providerUrl, setProviderUrl] = useState('');
  const [testHost, setTestHost] = useState('');

  const [providerName, setProviderName] =
    useState('DwarfBox');

  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);

  const [library, setLibrary] = useState({
    favourites: [],
    history: {},
    recent: [],
    provider: '',
    testHost: '',
  });

  const requestId = useRef(0);

  const allItems = useMemo(
    () => flattenCatalogue(items),
    [items]
  );

  useEffect(() => {
    let active = true;

    readLibrary().then(saved => {
      if (!active) return;

      saved = saved || {};

      const restored = {
        favourites: Array.isArray(saved.favourites)
          ? saved.favourites : [],
        history: saved.history || {},
        recent: Array.isArray(saved.recent)
          ? saved.recent : [],
        provider: saved.provider || PLUTO,
        testHost: saved.testHost || '',
      };

      setLibrary(restored);
      setProviderUrl(restored.provider);
      setTestHost(restored.testHost);
      setReady(true);

      if (restored.provider) {
        refresh(restored.provider);
      }
    });

    return () => {
      active = false;
      requestId.current++;
    };
  }, []);

  useEffect(() => {
    if (ready) writeLibrary(library);
  }, [library, ready]);

  useEffect(() => {
    if (screen === 'player') return;

    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (screen === 'home') return false;

        setScreen(
          screen === 'details' ? origin : screen === 'category' ? (category?.screen || 'home') : 'home'
        );

        return true;
      }
    );

    return () => subscription.remove();
  }, [screen, origin, category]);

  async function refresh(url) {
    const id = ++requestId.current;

    setLoading(true);
    setMessage('Loading catalogue...');

    try {
      const result = await getCatalogue(url);

      if (id !== requestId.current) return;

      setItems(result.items);
      setProviderName(result.provider);

      setLibrary(previous => ({
        ...previous,
        provider: url,
      }));

      setMessage(
        result.items.length + ' titles loaded' +
        (result.cached ? ' from local cache' : '') + (result.warning || '')
      );

    } catch (error) {
      if (id !== requestId.current) return;

      setMessage('Catalogue error: ' + String(error));

    } finally {
      if (id === requestId.current) {
        setLoading(false);
      }
    }
  }

  async function select(item) {
    setOrigin(screen);
    setSelected(item);
    setSeasonIndex(0);
    setMessage('');
    setScreen('details');
    if(item.plutoVod && item.type==='series' && !item.seasons?.length){
      setMessage('Loading episodes…');
      try {const seasons=await fetchSeasons(item);setSelected(old=>old?.id===item.id?{...old,seasons}:old);setItems(old=>old.map(x=>x.id===item.id?{...x,seasons}:x));setMessage('Episodes loaded');}catch(e){setMessage(String(e));}
    }
  }

  async function play(item, position = 0, returnTo = screen) {
    try {
      const isPluto = item.type === 'live' && providerUrl === PLUTO && !item.id.startsWith('__');
      if (isPluto || item.plutoVod) setMessage('Opening streaming session…');
      const resolved = isPluto ? {...item, uri: await liveSource(item.id), plutoLive: true} : item.plutoVod ? {...item,uri:await vodSource(item,true)} : resolvePlayback(item);

      setPlaying(resolved);
      setResume(item.type === 'live' ? 0 : position);
      setPlayerReturn(returnTo);
      setMessage('');

      if (!item.id.startsWith('__')) {
        setLibrary(previous => ({
          ...previous,
          recent: [
            item.id,
            ...previous.recent.filter(id => id !== item.id),
          ].slice(0, 50),
        }));
      }

      setScreen('player');

    } catch (error) {
      setMessage(String(error));
    }
  }

  function save(id, position) {
    if (
      id.startsWith('__') ||
      !Number.isFinite(position)
    ) return;

    setLibrary(previous => {
      const history = {...previous.history};

      if (position <= 0) {
        delete history[id];
      } else {
        history[id] = position;
      }

      return {...previous, history};
    });
  }

  function favourite(item) {
    setLibrary(previous => ({
      ...previous,
      favourites: previous.favourites.includes(item.id)
        ? previous.favourites.filter(id => id !== item.id)
        : [...previous.favourites, item.id],
    }));
  }

  function playTest(path, format, title) {
    const host = testHost.trim().replace(/\/+$/, '');

    if (!/^https?:\/\/[^\s]+$/i.test(host)) {
      setMessage(
        'Enter the test server address including port.'
      );
      return;
    }

    setLibrary(previous => ({
      ...previous,
      testHost: host,
    }));

    play({
      id: '__test__',
      title,
      sources: [{
        uri: host + '/' + path,
        format,
      }],
    }, 0, 'tests');
  }

  if (!ready) {
    return (
      <View style={S.loading}>
        <Text style={S.heading}>
          Loading your library...
        </Text>
      </View>
    );
  }

  if (screen === 'player' && playing) {
    return (
      <Player
        key={playing.id}
        movie={playing}
        resume={resume}
        save={save}
        exit={() => setScreen(playerReturn)}
      />
    );
  }

  const movies = items.filter(i => i.type === 'movie');
  const series = items.filter(i => i.type === 'series');
  const channels = items.filter(i => i.type === 'live');

  const featured =
    movies.find(i => i.featured) || movies[0] || series[0] || channels[0];

  const favourites = allItems.filter(i =>
    library.favourites.includes(i.id)
  );

  const continuing = allItems.filter(i =>
    (library.history[i.id] || 0) > 5
  );

  const recent = library.recent.map(id =>
    allItems.find(i => i.id === id)
  ).filter(Boolean);

  const results = allItems.filter(i =>
    [
      i.title,
      i.genre,
      i.description,
    ].join(' ').toLowerCase()
      .includes(query.trim().toLowerCase())
  );

  const movieRows = categoryRows(movies);
  const seriesRows = categoryRows(series);
  const featuredSeries = series.filter(i => i.featured);
  const openCategory = (type, title) => {
    setCategory({type, title, screen});
    setScreen('category');
  };
  const renderRows = (rows, type) => rows.map(row => (
    <Row key={type + ':' + row.title} title={row.title} items={row.items}
      onSelect={select} onViewAll={() => openCategory(type, row.title)} />
  ));
  const categoryItems = category ? ((category.type === 'series' ? seriesRows : movieRows)
    .find(row => row.title === category.title)?.items || []) : [];

  const navigation = [
    ['live', 'Live TV'],
    ['home', 'On Demand'],
    ['movies', 'Movies'],
    ['series', 'TV Shows'],
    ['search', 'Search'],
    ['favourites', 'Favourites'],
    ['continue', 'Continue watching'],
    ['tests', 'Playback tests'],
    ['settings', 'Settings'],
  ];

  return (
    <View style={S.root}>
      <View style={S.sidebar}>
        <Image source={require('./assets/dwarfbox.png')} style={{width: '100%', height: 120, marginBottom: 20}} resizeMode="contain" accessibilityLabel="DwarfBox" />

        <View style={{flex: 1}}>
          {navigation.map(([id, title]) => (
            <Button
              key={id}
              title={title}
              active={id === screen}
              preferred={
                id === screen
              }
              onPress={() => {
                setMessage('');
                setScreen(id);
              }}
            />
          ))}
        </View>

        <Text style={S.muted}>
          Native v{VERSION}
        </Text>

        <Text style={S.small}>
          {providerName}
        </Text>
      </View>

      <ScrollView
        key={screen}
        style={S.content}
        contentContainerStyle={{paddingBottom: 40}}>

        {screen === 'home' && featured && (
          <>
            <View style={S.hero}>
              <Artwork
                item={featured}
                style={S.heroImage}
              />

              <View style={S.heroText}>
                <Text style={S.accent}>
                  FEATURED
                </Text>

                <Text style={S.heading}>
                  {featured.title}
                </Text>

                <Text
                  style={S.description}
                  numberOfLines={4}>
                  {featured.description}
                </Text>

                <Button
                  title="Watch now"
                  onPress={() => featured.type === 'series' ? select(featured) : play(featured,0,'home')}
                />
              </View>
            </View>

            <Row
              title="Continue watching"
              items={continuing}
              onSelect={select}
            />

            <Row
              title="Featured movies"
              items={movies}
              onSelect={select}
            />

            <Row
              title="TV shows"
              items={series}
              onSelect={select}
            />

            <Row
              title="Recently watched"
              items={recent}
              onSelect={select}
            />

            {renderRows(movieRows, 'movie')}
            {renderRows(seriesRows, 'series')}
          </>
        )}

        {screen === 'movies' && (
          <>
            <Text style={S.heading}>Movies</Text>

            {renderRows(movieRows, 'movie')}
          </>
        )}

        {screen === 'series' && (
          <>
            <Text style={S.heading}>TV Shows</Text>

            <Row title="Featured TV shows" items={featuredSeries.length ? featuredSeries : series.slice(0, 8)} onSelect={select} />
            {renderRows(seriesRows, 'series')}
            {!series.length && <Text style={S.muted}>No TV shows available.</Text>}
          </>
        )}

        {screen === 'category' && category && (
          <>
            <Text style={S.heading}>{category.title}</Text>
            <Button title="Back to categories" onPress={() => setScreen(category.screen)} />
            <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
              {categoryItems.map(item => <Card key={item.id} item={item} onPress={() => select(item)} />)}
            </View>
          </>
        )}

        {screen === 'live' && (
          <Guide channels={channels} favourites={library.favourites} onPlay={item=>play(item,0,'live')} onDetails={select}/>
        )}

        {screen === 'search' && (
          <>
            <Text style={S.heading}>Search</Text>

            <TextInput
              style={S.input}
              value={query}
              onChangeText={setQuery}
              placeholder="Movies, shows and channels"
              placeholderTextColor={C.muted}
            />

            <Row
              title={results.length + ' results'}
              items={results}
              onSelect={select}
            />
          </>
        )}

        {screen === 'favourites' && (
          <>
            <Text style={S.heading}>Favourites</Text>

            <Row
              title="Your collection"
              items={favourites}
              onSelect={select}
            />

            {!favourites.length && (
              <Text style={S.muted}>
                No favourites yet.
              </Text>
            )}
          </>
        )}

        {screen === 'continue' && (
          <>
            <Text style={S.heading}>
              Continue watching
            </Text>

            <Row
              title="Resume playback"
              items={continuing}
              onSelect={select}
            />

            <Row
              title="Recently watched"
              items={recent}
              onSelect={select}
            />
          </>
        )}

        {screen === 'details' && selected && (
          <>
            <Artwork
              item={selected}
              style={S.detailsImage}
            />

            <Text style={S.heading}>
              {selected.title}
            </Text>

            <Text style={S.muted}>
              {selected.year || ''}
              {'  '}{selected.runtime || ''}
              {'  '}{selected.genre || ''}
            </Text>

            <Text style={S.description}>
              {selected.description}
            </Text>
            {selected.type === 'live' && <Text style={S.description}>{guideText(selected) || 'Programme schedule unavailable'}</Text>}

            <View style={S.buttons}>
              {selected.type !== 'series' && (
                <Button
                  title="Watch now"
                  preferred
                  onPress={() => play(selected)}
                />
              )}

              {selected.type !== 'live' && (library.history[selected.id] || 0) > 5 && (
                <Button
                  title={
                    'Resume ' +
                    timeLabel(library.history[selected.id])
                  }
                  onPress={() => play(
                    selected,
                    library.history[selected.id]
                  )}
                />
              )}

              <Button
                title={
                  library.favourites.includes(selected.id)
                    ? 'Remove favourite'
                    : 'Add favourite'
                }
                onPress={() => favourite(selected)}
              />

              <Button
                title="Back"
                onPress={() => setScreen(origin)}
              />
            </View>

            {selected.type === 'series' && (
              <>
                <Text style={S.rowTitle}>Seasons</Text>

                <View style={S.buttons}>
                  {(selected.seasons || []).map(
                    (season, index) => (
                      <Button
                        key={index}
                        title={
                          (seasonIndex === index ? '* ' : '') +
                          'Season ' + season.number
                        }
                        onPress={() => setSeasonIndex(index)}
                      />
                    )
                  )}
                </View>

                <Text style={S.rowTitle}>Episodes</Text>

                {(selected.seasons?.[seasonIndex]?.episodes || [])
                  .map(episode => (
                    <View
                      key={episode.id}
                      style={S.episode}>

                      <Artwork
                        item={episode}
                        style={S.episodeImage}
                      />

                      <View style={{flex: 1, padding: 20}}>
                        <Text style={S.rowTitle}>
                          {episode.number}. {episode.title}
                        </Text>

                        <View style={S.buttons}>
                          <Button
                            title="Play episode"
                            onPress={() => play(
                              episode,
                              0,
                              'details'
                            )}
                          />

                          {(library.history[episode.id] || 0) > 5 && (
                            <Button
                              title="Resume episode"
                              onPress={() => play(
                                episode,
                                library.history[episode.id],
                                'details'
                              )}
                            />
                          )}
                        </View>
                      </View>
                    </View>
                  ))}
              </>
            )}
          </>
        )}

        {screen === 'tests' && (
          <>
            <Text style={S.heading}>
              Playback tests
            </Text>

            <Text style={S.description}>
              Local regression testing
            </Text>

            <TextInput
              style={S.input}
              value={testHost}
              onChangeText={setTestHost}
              placeholder="http://192.168.1.100:8090"
              placeholderTextColor={C.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />

            {[
              ['test.mp4', 'mp4', 'Local MP4'],
              ['hls-ts/master.m3u8', 'hls', 'HLS MPEG-TS'],
              ['hls-fmp4/master.m3u8', 'hls', 'HLS fMP4'],
              ['dash/manifest.mpd', 'dash', 'MPEG-DASH'],
            ].map(([path, format, title]) => (
              <Button
                key={path}
                title={title}
                onPress={() => playTest(path, format, title)}
              />
            ))}

            <Button
              title="Internet HLS test"
              onPress={() => play({
                id: '__internet__',
                title: 'Internet HLS test',
                uri: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
              }, 0, 'tests')}
            />

            <Text style={S.rowTitle}>
              Custom stream
            </Text>

            <TextInput
              style={S.input}
              value={customUrl}
              onChangeText={setCustomUrl}
              placeholder="Authorized media URL"
              placeholderTextColor={C.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Button
              title="Play custom stream"
              onPress={() => play({
                id: '__custom__',
                title: 'Custom stream',
                uri: customUrl.trim(),
              }, 0, 'tests')}
            />
          </>
        )}

        {screen === 'settings' && (
          <>
            <Text style={S.heading}>Settings</Text>

            <Text style={S.description}>
              Native streaming platform v{VERSION}
            </Text>

            <Text style={S.rowTitle}>
              Catalogue provider
            </Text>

            <Text style={S.muted}>
              Current: {providerName}
            </Text>

            <TextInput
              style={S.input}
              value={providerUrl}
              onChangeText={setProviderUrl}
              placeholder="Authorized JSON catalogue URL"
              placeholderTextColor={C.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Button
              title={loading ? 'Loading...' : 'Load catalogue'}
              onPress={() => refresh(providerUrl.trim())}
            />

            <Button
              title="Reload TV guide"
              onPress={() => {
                setProviderUrl(PLUTO);
                refresh(PLUTO);
              }}
            />

            <Button
              title="Clear metadata cache"
              onPress={async () => {
                await clearCache();
                setMessage('Metadata cache cleared');
              }}
            />

            <Text style={S.rowTitle}>Local library</Text>

            <Button
              title="Clear watch history"
              onPress={() => setLibrary(previous => ({
                ...previous,
                history: {},
                recent: [],
              }))}
            />

            <Button
              title="Clear favourites"
              onPress={() => setLibrary(previous => ({
                ...previous,
                favourites: [],
              }))}
            />
          </>
        )}

        {!!message && (
          <Text style={S.description}>
            {message}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

const S = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: C.bg,
  },
  loading: {
    flex: 1,
    backgroundColor: C.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sidebar: {
    width: 240,
    padding: 22,
    backgroundColor: C.sidebar,
  },
  logo: {
    color: C.accent,
    fontSize: 48,
    fontWeight: 'bold',
  },
  logoSub: {
    color: C.text,
    fontSize: 24,
    marginBottom: 25,
  },
  content: {
    flex: 1,
    padding: 22,
  },
  heading: {
    color: C.text,
    fontSize: 46,
    fontWeight: 'bold',
    marginVertical: 15,
  },
  rowTitle: {
    color: C.text,
    fontSize: 30,
    fontWeight: 'bold',
    marginVertical: 15,
  },
  description: {
    color: C.muted,
    fontSize: 25,
    lineHeight: 35,
    marginVertical: 16,
  },
  muted: {
    color: C.muted,
    fontSize: 20,
    marginVertical: 5,
  },
  small: {
    color: C.muted,
    fontSize: 16,
  },
  accent: {
    color: C.accent,
    fontSize: 20,
    fontWeight: 'bold',
  },
  button: {
    paddingVertical: 13,
    paddingHorizontal: 20,
    backgroundColor: C.panel,
    borderWidth: 3,
    borderColor: 'transparent',
    borderRadius: 5,
    margin: 5,
  },
  buttonText: {
    color: C.text,
    fontSize: 22,
    fontWeight: '600',
  },
  focused: {
    backgroundColor: C.accent,
    borderColor: C.text,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  hero: {
    height: 390,
    flexDirection: 'row',
    backgroundColor: C.panel,
    borderRadius: 4,
    overflow: 'hidden',
    marginBottom: 30,
  },
  heroImage: {
    width: '50%',
    height: '100%',
  },
  heroText: {
    flex: 1,
    padding: 25,
    justifyContent: 'center',
  },
  section: {
    marginBottom: 28,
  },
  card: {
    width: 190,
    marginRight: 18,
    backgroundColor: C.panel,
    borderWidth: 4,
    borderColor: 'transparent',
    borderRadius: 4,
    overflow: 'hidden',
  },
  cardFocused: {
    borderColor: C.accent,
  },
  cardImage: {
    width: '100%',
    height: 158,
  },
  cardTitle: {
    color: C.text,
    fontSize: 22,
    fontWeight: 'bold',
    padding: 12,
  },
  cardMeta: {
    color: C.muted,
    fontSize: 18,
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  placeholder: {
    backgroundColor: C.panel,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 15,
  },
  detailsImage: {
    width: '100%',
    height: 350,
    borderRadius: 14,
  },
  input: {
    color: C.text,
    backgroundColor: C.panel,
    borderWidth: 2,
    borderColor: C.muted,
    borderRadius: 5,
    padding: 18,
    fontSize: 25,
    marginVertical: 15,
  },
  episode: {
    flexDirection: 'row',
    backgroundColor: C.panel,
    borderRadius: 4,
    overflow: 'hidden',
    marginBottom: 15,
  },
  episodeImage: {
    width: 280,
    height: 158,
  },
});
