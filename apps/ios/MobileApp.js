import React, {
  useEffect, useRef, useState, useMemo
} from 'react';

import {
  View, Text, Pressable, TextInput,
  FlatList, Image, StyleSheet,
  ActivityIndicator, StatusBar, ScrollView, Share
} from 'react-native';

import {
  SafeAreaProvider, SafeAreaView
} from 'react-native-safe-area-context';

import Video from 'react-native-video';
import buildInfo from './buildInfo.json';
import {createPlaybackMetrics} from '../../packages/core/services/playbackMetrics';
import {saveReport, readReports} from './reportHistory';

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

import {openFilm} from '../../packages/core/services/film';
import {toFilmTime, toStreamTime} from '../../packages/core/services/adfree';
import {publishToPlayer} from './film';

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

// resume, and the positions given to save and retry, are in film time: they leave the ads out.
function Player({item, resume, save, close, retry}) {
  const video = useRef(null);
  const withAds = item.film && !item.adFree;
  const start = withAds ? toStreamTime(item.film.parts, resume) : resume;
  const position = useRef(start);
  const last = useRef(start);
  const loaded = useRef(false);
  const ended = useRef(false);
  const started = useRef(Date.now());
  const metrics = useRef(createPlaybackMetrics());
  const [history, setHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const events = useRef([]);
  const [bitrate, setBitrate] = useState(null);
  const [quality, setQuality] = useState(0);
  const [audioTracks, setAudioTracks] = useState([]);
  const [textTracks, setTextTracks] = useState([]);
  const [audioSelection, setAudioSelection] = useState({type: 'system'});
  const [textSelection, setTextSelection] = useState({type: 'system'});
  const [showSettings, setShowSettings] = useState(false);
  function record(name) {
    events.current = [...events.current, new Date().toISOString() + ' | ' + Math.round(position.current || 0) + 's | ' + name].slice(-100);
  }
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

  function filmPosition() {
    return withAds
      ? toFilmTime(item.film.parts, position.current)
      : position.current;
  }

  function safeError(e) {
    return String(e || 'Unknown playback error')
      .replace(/https?:[^\s"<>]+/gi, '[stream URL redacted]')
      .replace(/Bearer\s+[^\s]+/gi, '[redacted]');
  }

  function report() { return [
              'DwarfBox iOS ' + buildInfo.version,
      'Commit: ' + buildInfo.commit,
      'Build: ' + buildInfo.build,
      'Title: ' + item.title,
              'Engine: AVPlayer',
              'Format: ' + item.streamFormat,
              'Manifest: ' + item.manifestStatus,
              ...(item.adStatus ? ['Ads: ' + item.adStatus] : []),
              ...(item.film ? ['Ads found: ' + (Object.entries(item.film.removed)
                .map(([name, seconds]) => name + ' ' + Math.round(seconds) + ' s')
                .slice(0, 12).join(', ') || 'None')] : []),
              'State: ' + (error ? 'Error' :
                buffering ? 'Buffering' :
                loaded.current ? 'Loaded' : 'Opening'),
              'Load time: ' + stats.startup + ' ms',
              'Catalogue duration: ' +
                (item.expectedSeconds || 0) + ' s',
              'Player duration: ' + stats.duration.toFixed(1) + ' s',
              'Position: ' + stats.position.toFixed(1) + ' s',
              'Buffered endpoint: ' + stats.buffered.toFixed(1) + ' s',
              'Seekable: ' + stats.seekable.toFixed(1) + ' s',
              'Initial resolution: ' + stats.width + ' x ' + stats.height,
              ...metrics.current.summary(),
              'Audio tracks: ' + stats.audio,
              'Subtitle tracks: ' + stats.subtitles,
              'Reported bandwidth: ' + (bitrate === null ? 'Unavailable' : Math.round(bitrate / 1000) + ' kbps'),
      'Bitrate limit: ' + (quality || 'Auto'),
      'Error: ' + (error || 'None'),
      '', 'PLAYBACK EVENTS', ...events.current
            ].join('\n'); }
  async function exportReport() {
    try {
      const message = report();
      await saveReport(message);
      await Share.share({message});
    } catch (_) { setDiagnostics('Unable to export report'); }
  }
  function persist() {
    if (
      item.type !== 'live' &&
      loaded.current &&
      !ended.current
    ) {
      save(item.id, filmPosition());
    }
  }

  return (
    <SafeAreaView style={s.root}>
      <StatusBar hidden />

      <View style={{flexDirection:'row', alignItems:'center', gap:8}}>
        <Button title="Back" onPress={() => {
          persist();
          saveReport(report()).catch(() => {});
          close();
        }}/>
        <Text style={[s.heading,{flex:1}]} numberOfLines={2}>{item.title}</Text>
      </View>

      <Video
        ref={video}
        source={{
          uri: item.uri,
          ...(item.streamFormat === 'hls'
            ? {type: 'm3u8'} : {})
        }}
        style={{flex: 1}}
        controls
        maxBitRate={quality}
        selectedAudioTrack={audioSelection}
        selectedTextTrack={textSelection}
        reportBandwidth
        onBandwidthUpdate={e => {
          if (Number.isFinite(e.bitrate)) setBitrate(e.bitrate);
        }}
        resizeMode="contain"
        onLoad={e => {
          loaded.current = true;
          record('Media loaded');
          setAudioTracks(e.audioTracks || []);
          setTextTracks(e.textTracks || []);
          setBuffering(false);
          metrics.current.resetBuffer();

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
            start > 0 &&
            item.type !== 'live' &&
            start < e.duration
          ) {
            video.current?.seek(start);
          }
        }}
        onProgress={e => {
          if (!Number.isFinite(e.currentTime)) return;
          if (metrics.current.progress(e.currentTime, Date.now())) record('Timeline jump');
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
          record('Playback ended');
          if (item.type !== 'live') save(item.id, 0);
        }}
        onLoadStart={() => { record('Load started'); setBuffering(true); }}
        onSeek={e => {
          metrics.current.seek(Date.now());
          record('Seek completed: ' + Math.round(e.currentTime || 0) + 's');
        }}
        onBuffer={e => {
          setBuffering(e.isBuffering);
          if (!loaded.current) return;
          const event = metrics.current.buffer(e.isBuffering, Date.now());
          if (event) record(event);
        }}
        onError={e => {
          setBuffering(false);
          const err = e?.error || {};
          const reason = safeError([
            err.errorDomain,
            err.errorCode,
            err.errorString,
            err.localizedDescription,
            err.localizedFailureReason
          ].filter(Boolean).join(' · '));
          record('Native playback error: ' + reason);
          setError(reason);

          if (item.adFree) {
            persist();
            saveReport(report()).catch(() => {});
            // After it has played for a while, a failure may just mean stale addresses, and retry
            // gets fresh ones. Before that, the ad-free film does not play here at all.
            retry(filmPosition(), position.current > start + 5 ? '' : reason);
          }
        }}
      />

      <View style={s.row}>
        <Button title="Full screen" onPress={() => video.current?.presentFullscreenPlayer()}/>
        <Button title="Settings" onPress={() => {setShowSettings(v => !v); setShowReport(false);}}/>
        <Button title="Diagnostics" onPress={() => {setShowReport(v => !v); setShowSettings(false);}}/>
      </View>
      {showSettings && <ScrollView style={{maxHeight:180}}>
        <Text style={s.muted}>Maximum bitrate</Text>
        <View style={s.row}>{[['Auto',0],['1 Mbps',1000000],['3 Mbps',3000000],['6 Mbps',6000000]].map(([label,value]) => <Button key={label} title={label} active={quality===value} onPress={() => setQuality(value)}/>)}</View>
        <Text style={s.muted}>Audio</Text>
        <View style={s.row}><Button title="Automatic" onPress={() => setAudioSelection({type:'system'})}/>{audioTracks.map((t,i) => <Button key={i} title={t.title || t.language || 'Track '+(i+1)} onPress={() => setAudioSelection({type:'index',value:t.index ?? i})}/>)}</View>
        <Text style={s.muted}>Subtitles</Text>
        <View style={s.row}><Button title="Automatic" onPress={() => setTextSelection({type:'system'})}/><Button title="Off" onPress={() => setTextSelection({type:'disabled'})}/>{textTracks.map((t,i) => <Button key={i} title={t.title || t.language || 'Track '+(i+1)} onPress={() => setTextSelection({type:'index',value:t.index ?? i})}/>)}</View>
      </ScrollView>}

      {buffering && !error && (
        <ActivityIndicator color="#65baff"/>
      )}

      <Text style={s.muted}>{diagnostics}</Text>

      {!!item.adStatus &&
        <Text style={s.muted}>{item.adStatus}</Text>}

      {!!error && (
        <>
          <Text selectable style={s.error}>{error}</Text>
          <Button title="Retry playback" onPress={() => {
            persist();
            retry(filmPosition());
          }}/>
          <Button title="Restart playback" onPress={() => {
            retry(0);
          }}/>
        </>
      )}

      {showReport && (
        <ScrollView style={{maxHeight: 220}}>
          <Button title="Share / Save report" onPress={exportReport}/>
          <Button title="Saved reports" onPress={async () => {
            try { setHistory(await readReports()); setShowHistory(v => !v); }
            catch (_) { setDiagnostics('Unable to read reports'); }
          }}/>
          {showHistory && history.map((entry, i) => (
            <Button key={i} title={entry.time + ' · Share'}
              onPress={() => Share.share({message: entry.message}).catch(() => {})}/>
          ))}
          <Text selectable style={s.muted}>
            {report()}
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

  // Films play without their ads. If that cannot be done, or adFreeError says that it has just
  // failed, they play as the provider sends them.
  async function play(item, pos = 0, force = false, adFreeError = '') {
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
      let film = null;
      let adFree = false;
      let adStatus = '';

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

      if (/\/stitch\/hls\/episode\//i.test(uri)) {
        setMessage('Removing ads...');
        try {
          film = await openFilm(uri, item.expectedSeconds);
          if (adFreeError) throw new Error(adFreeError);
          if (id !== playRequest.current) return;
          uri = await publishToPlayer(film);
          adFree = true;
          adStatus = 'Ad-free · ' + Math.round(film.adSeconds) + ' seconds of ads removed';
        } catch (e) {
          adStatus = 'Playing with ads · ' + String(e.message || e)
            .replace(/https?:[^\s"<>]+/gi, '[redacted]');
        }
      }

      if (id !== playRequest.current) return;

      setResume(item.type === 'live' ? 0 : pos);

      setPlaying({
        ...item,
        uri,
        streamFormat,
        manifestStatus,
        film,
        adFree,
        adStatus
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
        retry={(pos, adFreeError) => {
          const original = playing;
          setPlaying(null);
          play(original, pos, true, adFreeError);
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

      <Text style={{color:"#888",fontSize:10,textAlign:"center"}}>{buildInfo.version} · {buildInfo.commit} · Build {buildInfo.build}</Text>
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
