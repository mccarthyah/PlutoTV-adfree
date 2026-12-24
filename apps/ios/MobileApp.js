import React, {
  useEffect, useRef, useState, useMemo
} from 'react';

import {
  View, Text, Pressable, TextInput,
  FlatList, Image, StyleSheet,
  ActivityIndicator, StatusBar, ScrollView
} from 'react-native';

import {
  SafeAreaProvider, SafeAreaView
} from 'react-native-safe-area-context';

import Video from 'react-native-video';

import {
  getCatalogue, flattenCatalogue
} from '../../packages/core/services/provider';

import {
  PLUTO, guideText
} from '../../packages/core/services/pluto';

import {
  fetchSeasons
} from '../../packages/core/services/vod';

import {
  resolvePlayback
} from '../../packages/core/services/playback';

import {
  readLibrary, writeLibrary
} from '../../packages/core/storage';

import {
  liveSource, vodSource, probeManifest
} from '../../packages/core/services/session';

const tabs = [
  'Home', 'Live', 'Movies',
  'Series', 'Search', 'Library'
];

const blank = {
  favourites: [],
  history: {},
  recent: [],
  provider: PLUTO
};

function Button({title, onPress, active}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[s.button, active && s.active]}>
      <Text style={s.text}>{title}</Text>
    </Pressable>
  );
}

function Player({item, resume, save, close, retry}) {
  const video = useRef(null);
  const position = useRef(resume);
  const last = useRef(resume);
  const loaded = useRef(false);
  const ended = useRef(false);
  const started = useRef(Date.now());
  const bufferStarted = useRef(Date.now());
  const [showReport, setShowReport] = useState(false);
  const [stats, setStats] = useState({
    startup: 0,
    duration: 0,
    position: 0,
    buffered: 0,
    seekable: 0,
    buffers: 0,
    bufferMs: 0,
    width: 0,
    height: 0,
    audio: 0,
    subtitles: 0
  });
  const [error, setError] = useState('');
  const [buffering, setBuffering] = useState(true);
  const [diagnostics, setDiagnostics] = useState(
    item.manifestStatus || 'Preparing playback'
  );

  function safeError(e) {
    return String(e || 'Unknown playback error')
      .replace(/https?:[^\s"<>]+/gi, '[stream URL redacted]')
      .replace(/Bearer\s+[^\s]+/gi, '[redacted]');
  }

  function persist() {
    if (
      item.type !== 'live' &&
      loaded.current &&
      !ended.current
    ) {
      save(item.id, position.current);
    }
  }

  return (
    <SafeAreaView style={s.root}>
      <StatusBar hidden />

      <Button title="Back" onPress={() => {
        persist();
        close();
      }}/>

      <Text style={s.heading}>{item.title}</Text>

      <Video
        ref={video}
        source={{
          uri: item.uri,
          ...(item.streamFormat === 'hls'
            ? {type: 'm3u8'} : {})
        }}
        style={{flex: 1}}
        controls
        resizeMode="contain"
        onLoad={e => {
          loaded.current = true;
          setBuffering(false);
          bufferStarted.current = 0;

          setStats(v => ({
            ...v,
            startup: Date.now() - started.current,
            duration: e.duration || 0,
            width: e.naturalSize?.width || 0,
            height: e.naturalSize?.height || 0,
            audio: e.audioTracks?.length || 0,
            subtitles: e.textTracks?.length || 0
          }));
          setDiagnostics(
            'Loaded · ' +
            Math.round(e.duration || 0) +
            ' seconds'
          );

          if (
            resume > 0 &&
            item.type !== 'live' &&
            resume < e.duration
          ) {
            video.current?.seek(resume);
          }
        }}
        onProgress={e => {
          position.current = e.currentTime;
          setStats(v => ({
            ...v,
            position: e.currentTime || 0,
            buffered: e.playableDuration || 0,
            seekable: e.seekableDuration || 0
          }));

          if (
            Math.abs(position.current - last.current) >= 10
          ) {
            last.current = position.current;
            persist();
          }
        }}
        onEnd={() => {
          ended.current = true;
          if (item.type !== 'live') save(item.id, 0);
        }}
        onLoadStart={() => setBuffering(true)}
        onBuffer={e => {
          setBuffering(e.isBuffering);

          if (e.isBuffering && !bufferStarted.current) {
            bufferStarted.current = Date.now();
            setStats(v => ({
              ...v, buffers: v.buffers + 1
            }));
          } else if (!e.isBuffering && bufferStarted.current) {
            const elapsed = Date.now() - bufferStarted.current;
            bufferStarted.current = 0;
            setStats(v => ({
              ...v, bufferMs: v.bufferMs + elapsed
            }));
          }
        }}
        onError={e => {
          setBuffering(false);
          const err = e?.error || {};
          setError(safeError([
            err.errorDomain,
            err.errorCode,
            err.errorString,
            err.localizedDescription,
            err.localizedFailureReason
          ].filter(Boolean).join(' · ')));
        }}
      />

      <Button
        title="Full screen"
        onPress={() => video.current?.presentFullscreenPlayer()}
      />

      {buffering && !error && (
        <ActivityIndicator color="#65baff"/>
      )}

      <Text style={s.muted}>{diagnostics}</Text>

      {!!error && (
        <>
          <Text selectable style={s.error}>{error}</Text>
          <Button title="Retry playback" onPress={() => {
            persist();
            retry(position.current);
          }}/>
          <Button title="Restart playback" onPress={() => {
            retry(0);
          }}/>
        </>
      )}

      <Button
        title={showReport ? "Hide diagnostics" : "Playback diagnostics"}
        onPress={() => setShowReport(v => !v)}
      />

      {showReport && (
        <ScrollView style={{maxHeight: 220}}>
          <Text selectable style={s.muted}>
            {[
              'DwarfBox iOS v0.1.2',
              'Engine: AVPlayer',
              'Format: ' + item.streamFormat,
              'Manifest: ' + item.manifestStatus,
              'State: ' + (error ? 'Error' :
                buffering ? 'Buffering' :
                loaded.current ? 'Loaded' : 'Opening'),
              'Load time: ' + stats.startup + ' ms',
              'Catalogue duration: ' +
                (item.expectedSeconds || 0) + ' s',
              'Player duration: ' + stats.duration.toFixed(1) + ' s',
              'Position: ' + stats.position.toFixed(1) + ' s',
              'Buffered: ' + stats.buffered.toFixed(1) + ' s',
              'Seekable: ' + stats.seekable.toFixed(1) + ' s',
              'Resolution: ' + stats.width + ' x ' + stats.height,
              'Buffer events: ' + stats.buffers,
              'Buffer time: ' + stats.bufferMs + ' ms',
              'Audio tracks: ' + stats.audio,
              'Subtitle tracks: ' + stats.subtitles,
              'Error: ' + (error || 'None')
            ].join('\\n')}
          </Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Mobile() {
  const [tab, setTab] = useState('Home');
  const [items, setItems] = useState([]);
  const [library, setLibrary] = useState(blank);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [selected, setSelected] = useState(null);
  const [season, setSeason] = useState(0);
  const [playing, setPlaying] = useState(null);
  const [resume, setResume] = useState(0);
  const [opening, setOpening] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const playRequest = useRef(0);

  const request = useRef(0);
  const detail = useRef(0);

  async function refresh(provider = PLUTO) {
    const id = ++request.current;
    setBusy(true);
    setMessage('');

    try {
      const result = await getCatalogue(provider);

      if (id !== request.current) return;

      setItems(result.items);
      setMessage(
        `${result.items.length} titles loaded` +
        (result.cached ? ' (cached)' : '') +
        (result.warning || '')
      );
    } catch (e) {
      if (id === request.current) {
        setMessage(String(e));
      }
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;

    readLibrary().then(v => {
      if (!active) return;

      setLibrary({
        ...blank,
        ...v,
        provider: PLUTO,
        favourites: Array.isArray(v?.favourites)
          ? v.favourites : [],
        recent: Array.isArray(v?.recent)
          ? v.recent : [],
        history: v?.history || {}
      });

      setReady(true);
      refresh();
    });

    return () => {
      active = false;
      playRequest.current++;
      request.current++;
      detail.current++;
    };
  }, []);

  useEffect(() => {
    if (ready) writeLibrary(library);
  }, [ready, library]);

  const all = useMemo(
    () => flattenCatalogue(items),
    [items]
  );

  function save(id, pos) {
    if (!Number.isFinite(pos)) return;

    setLibrary(v => {
      const history = {...v.history};

      if (pos > 0) history[id] = pos;
      else delete history[id];

      return {...v, history};
    });
  }

  function favourite(item) {
    setLibrary(v => ({
      ...v,
      favourites: v.favourites.includes(item.id)
        ? v.favourites.filter(x => x !== item.id)
        : [...v.favourites, item.id]
    }));
  }

  async function select(item) {
    const id = ++detail.current;

    playRequest.current++;
    setOpening(false);
    setExpanded(false);
    setSelected(item);
    setSeason(0);
    setMessage('');

    if (
      item.type === 'series' &&
      item.plutoVod &&
      !item.seasons?.length
    ) {
      setMessage('Loading episodes...');

      try {
        const seasons = await fetchSeasons(item);

        if (id !== detail.current) return;

        setSelected({...item, seasons});

        setItems(v => v.map(x =>
          x.id === item.id ? {...x, seasons} : x
        ));

        setMessage('');
      } catch (e) {
        if (id === detail.current) {
          setMessage(String(e));
        }
      }
    }
  }

  async function play(item, pos = 0, force = false) {
    const id = ++playRequest.current;
    setOpening(true);
    setMessage('Preparing playback...');

    try {
      const sources = (item.sources || []).filter(x =>
        x && typeof x.uri === 'string' &&
        x.format !== 'dash' &&
        !/\.mpd(?:\?|$)/i.test(x.uri)
      );

      let uri;
      let streamFormat;
      let manifestStatus = '';

      if (item.type === 'live') {
        setMessage('Initializing live session...');
        uri = await liveSource(item.id, force);
        streamFormat = 'hls';

      } else if (
        item.plutoVod ||
        sources.some(x =>
          /\/stitch\/hls\/episode\//i.test(x.uri)
        )
      ) {
        setMessage('Initializing on-demand session...');
        uri = await vodSource(item, force);
        streamFormat = 'hls';

      } else {
        const resolved = resolvePlayback({
          ...item, sources
        });

        uri = resolved.uri;
        streamFormat =
          /\.m3u8(?:\?|$)/i.test(uri)
            ? 'hls' : 'mp4';
      }

      if (streamFormat === 'hls') {
        setMessage('Checking HLS stream...');
        manifestStatus = await probeManifest(uri);

        if (!/^Manifest HTTP 200 · HLS (master|media)$/
          .test(manifestStatus)) {
          throw new Error(manifestStatus);
        }
      }

      if (id !== playRequest.current) return;

      setResume(item.type === 'live' ? 0 : pos);

      setPlaying({
        ...item,
        uri,
        streamFormat,
        manifestStatus
      });

      setLibrary(v => ({
        ...v,
        recent: [
          item.id,
          ...v.recent.filter(x => x !== item.id)
        ].slice(0, 50)
      }));

      setMessage('');

    } catch (e) {
      if (id === playRequest.current) {
        setMessage(
          'Playback setup: ' +
          String(e.message || e)
            .replace(/https?:[^\s"<>]+/gi, '[redacted]')
        );
      }
    } finally {
      if (id === playRequest.current) {
        setOpening(false);
      }
    }
  }

  if (playing) {
    return (
      <Player
        item={playing}
        resume={resume}
        save={save}
        close={() => {
          playRequest.current++;
          setOpening(false);
          setPlaying(null);
        }}
        retry={pos => {
          const original = playing;
          setPlaying(null);
          play(original, pos, true);
        }}
      />
    );
  }

  let list =
    tab === 'Live'
      ? items.filter(x => x.type === 'live')
    : tab === 'Movies'
      ? items.filter(x => x.type === 'movie')
    : tab === 'Series'
      ? items.filter(x => x.type === 'series')
    : tab === 'Library'
      ? all.filter(x =>
          library.favourites.includes(x.id) ||
          library.history[x.id] > 5 ||
          library.recent.includes(x.id)
        )
    : tab === 'Search'
      ? all.filter(x =>
          [x.title, x.genre, x.description]
            .join(' ')
            .toLowerCase()
            .includes(query.toLowerCase())
        )
    : items;

  const categories = [
    'All',
    ...new Set(list.flatMap(x => x.categories || []))
  ];

  if (category !== 'All') {
    list = list.filter(x =>
      x.categories?.includes(category)
    );
  }

  function card({item}) {
    return (
      <Pressable
        style={s.card}
        onPress={() => select(item)}>

        {!!item.artwork && (
          <Image
            source={{uri: item.artwork}}
            resizeMode={item.type === 'live'
              ? 'contain' : 'cover'}
            style={[
              s.art,
              item.type === 'live' && s.channelArt
            ]}
          />
        )}

        <View style={{flex: 1}}>
          <Text style={s.heading}>{item.title}</Text>

          <Text style={s.muted}>
            {item.channelNumber || item.genre}
            {' '}{item.runtime || ''}
          </Text>

          {tab === 'Library' &&
            library.history[item.id] > 5 && (
              <Text style={s.muted}>
                Resume at {
                  Math.floor(library.history[item.id] / 60)
                } min
              </Text>
          )}
        </View>
      </Pressable>
    );
  }

  return (
    <SafeAreaView style={s.root}>
      <StatusBar barStyle="light-content"/>

      <View style={s.header}>
        <Image
          source={require('./assets/dwarfbox.png')}
          style={s.logo}
          resizeMode="contain"
        />
      </View>

      {(!ready || busy || opening) &&
        <ActivityIndicator color="#65baff"/>}

      {!!message &&
        <Text style={s.muted}>{message}</Text>}

      {selected ? (
        <>
          <Button title="Back" onPress={() => {
            detail.current++;
            playRequest.current++;
            setOpening(false);
            setSelected(null);
            setMessage('');
          }}/>

          <Text style={s.heading}>{selected.title}</Text>

          <Text
            style={s.muted}
            numberOfLines={expanded ? undefined : 3}>
            {selected.description}
          </Text>

          {!!selected.description && (
            <Pressable onPress={() => setExpanded(v => !v)}>
              <Text style={s.link}>
                {expanded ? 'Show less' : 'Read more'}
              </Text>
            </Pressable>
          )}

          <Button
            title={
              library.favourites.includes(selected.id)
                ? 'Remove favourite'
                : 'Add favourite'
            }
            onPress={() => favourite(selected)}
          />

          {selected.type === 'series' ? (
            <>
              <View style={s.selector}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={s.selectorContent}>
                  {(selected.seasons || []).map((item, index) => (
                    <Button
                      key={String(index)}
                      title={'Season ' + (item.number || index + 1)}
                      active={season === index}
                      onPress={() => setSeason(index)}
                    />
                  ))}
                </ScrollView>
              </View>

              <FlatList
                data={
                  selected.seasons?.[season]?.episodes || []
                }
                keyExtractor={x => x.id}
                renderItem={({item}) => (
                  <View style={s.card}>
                    <Text style={[s.text, {flex: 1}]}>
                      {item.number}. {item.title}
                    </Text>

                    <Button
                      title={
                        library.history[item.id] > 5
                          ? 'Resume' : 'Play'
                      }
                      onPress={() => play(
                        item,
                        library.history[item.id] || 0
                      )}
                    />
                  </View>
                )}
              />
            </>
          ) : (
            <>
              <Button
                title="Play"
                onPress={() => play(selected)}
              />

              {library.history[selected.id] > 5 && (
                <Button
                  title="Resume"
                  onPress={() => play(
                    selected,
                    library.history[selected.id]
                  )}
                />
              )}

              <Text style={s.text}>
                {guideText(selected)}
              </Text>
            </>
          )}
        </>
      ) : (
        <>
          {tab === 'Search' && (
            <TextInput
              style={s.input}
              placeholder="Search titles"
              placeholderTextColor="#aaa"
              value={query}
              onChangeText={setQuery}
            />
          )}

          <View style={s.selector}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={s.selectorContent}>
              {categories.map(item => (
                <Button
                  key={item}
                  title={item}
                  active={category === item}
                  onPress={() => setCategory(item)}
                />
              ))}
            </ScrollView>
          </View>

          <FlatList
            data={list}
            keyExtractor={(x, i) => x.id + ':' + i}
            renderItem={card}
            style={{flex: 1}}
            refreshing={busy}
            onRefresh={() => refresh()}
          />

          <View style={s.navigation}>
            {tabs.map(t => (
              <Pressable
                key={t}
                accessibilityRole="tab"
                accessibilityState={{selected: tab === t}}
                style={s.navItem}
                onPress={() => {
                  setTab(t);
                  setCategory('All');
                  setMessage('');
                }}>
                <Text style={[
                  s.navText,
                  tab === t && s.navActive
                ]}>{t}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Mobile/>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#101010',
    padding: 10
  },
  brand: {
    fontSize: 30,
    fontWeight: 'bold',
    color: '#65baff',
    marginBottom: 8
  },
  heading: {
    fontSize: 16,
    fontWeight: 'bold',
    color: 'white'
  },
  text: {
    color: 'white',
    fontSize: 14
  },
  muted: {
    color: '#bbb',
    fontSize: 13,
    marginVertical: 4
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap'
  },
  button: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    minHeight: 40,
    justifyContent: 'center',
    margin: 2,
    backgroundColor: '#252525',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#444'
  },
  active: {
    borderColor: '#65baff'
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 8,
    borderBottomWidth: 1,
    borderColor: '#333',
    gap: 10
  },
  art: {
    width: 65,
    height: 85,
    borderRadius: 5
  },
  header: {
    height: 58,
    justifyContent: 'center',
    alignItems: 'center'
  },
  logo: {
    width: 170,
    height: 54
  },
  selector: {
    height: 54,
    flexShrink: 0
  },
  selectorContent: {
    alignItems: 'center',
    paddingHorizontal: 2
  },
  channelArt: {
    width: 72,
    height: 48
  },
  navigation: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderColor: '#333',
    backgroundColor: '#181818',
    minHeight: 52
  },
  navItem: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center'
  },
  navText: {
    color: '#999',
    fontSize: 11,
    fontWeight: '600'
  },
  navActive: {
    color: '#65baff'
  },
  link: {
    color: '#65baff',
    fontSize: 13,
    paddingVertical: 5
  },
  error: {
    color: '#ff7777',
    fontSize: 13,
    padding: 8
  },
  input: {
    color: 'white',
    backgroundColor: '#252525',
    padding: 12,
    borderRadius: 8
  }
});
