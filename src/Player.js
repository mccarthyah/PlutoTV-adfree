import {
  localPlaylist,
  nativeStatus,
  stopNative,
  prepareNative, reportNativePosition
} from './services/nativeStreamer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {inspectVod} from './services/vodProbe';
import {adSignal} from './services/adEvents';
import {toFilmTime, toStreamTime} from './services/adfree';
import {openFilm, playFilm} from './services/film';
import {liveSource, vodSource, probeManifest} from './services/session';
import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
} from 'react';

import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  BackHandler,
} from 'react-native';

import {
  Video,
  useTVEventHandler,
} from 'react-native-webos-core';

function Button({title, onPress, preferred = false}) {
  return (
    <Pressable
      hasTVPreferredFocus={preferred}
      onPress={onPress}
      style={({focused}) => [
        S.button,
        focused && S.focused,
      ]}>
      {({focused}) => (
        <Text style={[
          S.buttonText,
          focused && {color: '#111111'},
        ]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

// Ways to play a Pluto film, best first. If one fails, the next one takes over.
const WAYS = ['adfree', 'adfreeDirect', 'withAds'];
const WAY_NAMES = {
  adfree: 'Ad-free',
  adfreeDirect: 'Ad-free Direct',
  withAds: 'Direct (with ads)',
};

function clock(seconds) {
  const value = Number.isFinite(seconds)
    ? Math.max(0, Math.floor(seconds))
    : 0;

  const hours = Math.floor(value / 3600);
  const minutes = Math.floor(value / 60) % 60;
  const secs = value % 60;

  return (hours ? hours + ':' : '') +
    String(minutes).padStart(2, '0') + ':' +
    String(secs).padStart(2, '0');
}

function filmSummary(film) {
  const removed = Object.entries(film.removed)
    .map(([name, seconds]) => `${name} ${Math.round(seconds)}s`);
  return `Film ${clock(film.seconds)} in ${film.parts.length} parts, ` +
    `${clock(film.adSeconds)} of ads removed: ${removed.slice(0, 12).join(', ') || 'none found'}`;
}

function formatOf(uri) {
  if (/m3u8/i.test(uri)) return 'HLS';
  if (/\.mpd(\?|$)|format=mpd/i.test(uri)) return 'DASH';
  if (/\.mp4(\?|$)/i.test(uri)) return 'MP4';
  if (/\.mkv(\?|$)/i.test(uri)) return 'MKV';
  return 'Automatic';
}

function describeError(data) {
  const error = data?.error || data || {};
  const code = error.errorCode;
  const text = error.errorText || 'Unknown playback error';

  switch (String(code)) {
    case '100':
      return '100: LG media playback failed.';

    case '104':
      return '104: LG media player could not load the source.';

    case '300':
      return '300: Native playback failed. Check manifest diagnostics below.';

    case '203':
      return '203: LG could not identify or initialize the AV format.';

    case 'timeout':
      return 'The media source did not load within 30 seconds.';

    default:
      return String(code || '') + ': ' + text;
  }
}

export default function Player({
  movie,
  resume,
  save,
  exit,
}) {
  const video = useRef(null);
  const positionRef = useRef(resume || 0);
  const lastSave = useRef(Date.now());
  const lastBuffer = useRef(null);

  const [position, setPosition] = useState(resume || 0);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState('Loading');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [uri, setUri] = useState(movie.uri);

  const [nativeMode, setNativeMode] = useState(false);
  const [nativeBusy, setNativeBusy] = useState(!!movie.plutoVod);
  const [buffered, setBuffered] = useState(0);
  const [nativeComplete, setNativeComplete] = useState(false);
  const [barFocused, setBarFocused] = useState(false);
  const [barWidth, setBarWidth] = useState(0);
  const progressRef = useRef(null);
  const progressBounds = useRef(null);
  const pointerDown = useRef(null);
  const lastAdvance = useRef(Date.now());
  const recoveryCount = useRef(0);
  const autoStarted = useRef(false);
  const [nativeInfo, setNativeInfo] = useState('');

  const [quality, setQuality] = useState('Auto');
  const [playbackMode, setPlaybackMode] = useState(movie.plutoVod ? WAY_NAMES.adfree : 'Direct');
  const [choices, setChoices] = useState([]);
  const [qualityMenu, setQualityMenu] = useState(false);
  const [experimental, setExperimental] = useState(false);
  const originRef = useRef(0);
  const windowRef = useRef({start:0,end:0});
  const busyRef = useRef(false);
  const nativeGeneration = useRef(0);
  const nativeOwned = useRef(false);
  const nativePending = useRef(null);

  // The film without its ads, and which of WAYS is playing it ('' for the native modes).
  const film = useRef(null);
  const sourceUri = useRef(movie.uri);
  const wayRef = useRef('');
  const startedAt = useRef(0);
  const [way, setWay] = useState('');
  const [filmTracks, setFilmTracks] = useState([]);
  const adFree = way === 'adfree' || way === 'adfreeDirect';

  // Positions are saved and carried between modes in film time, which leaves the ads out.
  const filmPosition = () => wayRef.current === 'withAds'
    ? toFilmTime(film.current?.parts, positionRef.current)
    : positionRef.current;

  useEffect(() => () => {
    nativeGeneration.current++;

    if (nativeOwned.current) {
      Promise.resolve(nativePending.current)
        .catch(() => {})
        .then(() => stopNative())
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!nativeMode || nativeBusy) return;

    let active = true;

    const timer = setInterval(() => {
      (experimental ? reportNativePosition(positionRef.current).catch(()=>nativeStatus()) : nativeStatus()).then(s => {
        if (active) {
          windowRef.current = {start:s.window_start||0,end:s.window_end||0};
          setBuffered(experimental ? Number(s.window_end)||0 : Number(s.buffered_seconds)||0);
          setNativeComplete(s.state === 'complete');
          setNativeInfo(
            `${s.state} · ${Math.round(s.buffered_seconds)}s · ${s.cache_mib} MiB`
          );
        }
      }).catch(() => {
        if (active) {
          setNativeInfo('Native service unavailable');
        }
      });
    }, 2000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [nativeMode, nativeBusy, experimental]);

  async function switchNative(automatic = false, restart = null) {

    if (busyRef.current || (nativeBusy && automatic !== true)) return;
    busyRef.current = true;

    const generation = ++nativeGeneration.current;

    const cancelled = () =>
      generation !== nativeGeneration.current;

    setNativeBusy(true);
    setPaused(true);
    setError('');
    setLoaded(false);

    setStatus('Preparing native stream');

    const savedPosition = restart?.position ?? filmPosition();
    let failed = false;
    const preference = restart?.quality ?? quality;

    setBuffered(0);
    setNativeComplete(false);
    recoveryCount.current = 0;

    const reset = (nextUri, offset = 0) => {
      originRef.current = offset;
      setUri(nextUri);
      setStart(Math.max(0,savedPosition-offset));
      setPosition(savedPosition);
      positionRef.current = savedPosition;
      lastAdvance.current = Date.now();
      setDuration(0);
      setAttempt(n => n + 1);
      setPaused(false);
    };

    try {
      if (nativeOwned.current) await stopNative();
      if (cancelled()) return;
      nativeOwned.current = true;

      const pending = prepareNative(
        sourceUri.current,
        cancelled,
        s => {
          if (!cancelled()) {
            setBuffered(Number(s.buffered_seconds) || 0);
            setNativeComplete(s.state === 'complete');
            setNativeInfo(
              `${s.state} · ${Math.round(s.buffered_seconds)}s · ${s.cache_mib} MiB`
            );
          }
        }, {quality:preference, position:savedPosition, choices}
      );

      nativePending.current = pending;

      let ready = await pending;
      const deadline = Date.now() + 180000;

      while (
        !cancelled() && !ready.experimental &&
        ready.state === 'processing' &&
        ready.buffered_seconds < savedPosition + 15
      ) {
        if (Date.now() > deadline) {
          throw new Error('Resume buffering timed out');
        }

        await new Promise(r => setTimeout(r, 1000));

        if (cancelled()) return;

        ready = await nativeStatus();
      }

      if (cancelled()) return;

      if (!['processing', 'complete'].includes(ready.state)) {
        throw new Error('Native preparation stopped');
      }

      setChoices(ready.choices || choices);
      setExperimental(!!ready.experimental);
      windowRef.current = {start:ready.window_start||0,end:ready.window_end||0};
      setBuffered(ready.experimental ? ready.window_end : Number(ready.buffered_seconds) || 0);
      setNativeComplete(ready.state === 'complete');

      if (!cancelled()) {
        setNativeMode(true);
        wayRef.current = '';
        setWay('');
        setFilmTracks([]);
        setPlaybackMode(ready.experimental ? 'Experimental Rolling' : 'Native Compatibility');
        reset(localPlaylist, ready.experimental ? savedPosition : 0);
        setStatus('Loading native stream');
      }
    } catch (e) {

      if (!cancelled()) {

        if (nativeOwned.current) {
          await stopNative().catch(() => {});
        }

        nativeOwned.current = false;
        failed = String(e);
      }

    } finally {

      busyRef.current = false;
      if (!cancelled() && !failed) setNativeBusy(false);

    }

    if (failed && !cancelled()) {
      await playWay('adfree', {position: savedPosition, notice: failed});
    }
  }

  // After it has played for a while, a failure may just mean stale addresses: get fresh ones.
  // A failure before that means this way does not work here: take the next.
  function recover(notice) {
    const played = positionRef.current > startedAt.current + 5;
    return playWay(played ? way : WAYS[WAYS.indexOf(way) + 1], {renew: played, notice});
  }

  // Plays the film one of WAYS. position is in film time; renew asks Pluto for fresh addresses.
  async function playWay(wanted, {position: at = filmPosition(), quality: wish = quality, renew = false, notice = ''} = {}) {
    if (busyRef.current) return;
    busyRef.current = true;

    const generation = ++nativeGeneration.current;
    const cancelled = () => generation !== nativeGeneration.current;
    const preference = wish === 'Compatibility' ? 'Auto' : wish;
    let next = wanted;
    let playable = null;

    setNativeBusy(true);
    setError('');
    setLoaded(false);
    setQuality(preference);
    setStatus(wanted === 'withAds' ? 'Loading direct stream' : 'Removing ads');

    const problem = e => {
      notice = String(e?.message || e);
      logEvent('AD REMOVAL', {way: next, message: notice});
    };

    try {
      if (renew) sourceUri.current = await vodSource(movie, true);

      if (renew || !film.current) {
        try {
          film.current = await openFilm(sourceUri.current, movie.expectedSeconds);
        } catch (e) {
          if (next !== 'withAds') problem(e);
          next = 'withAds';
        }
      }

      while (!cancelled() && !playable) {
        if (next !== 'adfree' && nativeOwned.current) {
          await stopNative().catch(() => {});
          nativeOwned.current = false;
        }
        if (next === 'withAds') {
          playable = {uri: sourceUri.current, textTracks: []};
          break;
        }
        try {
          if (next === 'adfree') nativeOwned.current = true;
          const pending = playFilm(film.current, {patched: next === 'adfree', quality: preference, cancelled});
          nativePending.current = pending;
          playable = await pending;
        } catch (e) {
          problem(e);
          next = WAYS[WAYS.indexOf(next) + 1];
        }
      }
      if (cancelled()) return;

      const from = next === 'withAds' ? toStreamTime(film.current?.parts, at) : at;
      wayRef.current = next;
      startedAt.current = from;
      originRef.current = 0;
      positionRef.current = from;
      recoveryCount.current = 0;
      lastAdvance.current = Date.now();
      setWay(next);
      setPlaybackMode(WAY_NAMES[next]);
      setNativeInfo(notice && `${next === 'withAds' ? 'Ads not removed' : 'Restarted'}: ${notice}`);
      setNativeMode(false);
      setExperimental(false);
      setBuffered(0);
      setFilmTracks(playable.textTracks);
      setUri(playable.uri);
      setStart(from);
      setPosition(from);
      setDuration(0);
      setPaused(false);
      setAttempt(n => n + 1);
      setStatus('Loading');
    } catch (e) {
      if (!cancelled()) {
        setUri('');
        setError('Session renewal failed: ' + String(e));
        setStatus('Playback failed');
        setControls(true);
      }
    } finally {
      busyRef.current = false;
      if (!cancelled()) setNativeBusy(false);
    }
  }

  const [probe, setProbe] = useState('');
  const recovering = useRef(false);
  const autoRetried = useRef(false);
  useEffect(() => {let active=true; setProbe('Checking manifest…'); if(movie.plutoLive) probeManifest(uri).then(v=>{if(active)setProbe(v);}); else if(nativeBusy) setProbe(''); else if(adFree) setProbe(filmSummary(film.current)); else if(movie.plutoVod && uri === localPlaylist) setProbe('Native normalized HLS'); else if(movie.plutoVod) inspectVod(uri).then(v=>{if(active)setProbe(v);}); else setProbe(''); return ()=>{active=false;};}, [uri, attempt, nativeBusy]);
  const [start, setStart] = useState(resume || 0);
  const [controls, setControls] = useState(true);
  const [diagnostics, setDiagnostics] = useState(false);
  const [events, setEvents] = useState([]);
  const [marks, setMarks] = useState([]);
  const [signature, setSignature] = useState('Unknown');
  const [reportStatus, setReportStatus] = useState('');
  const signatureRef = useRef('');
  const history = useRef([]);
  const reportKey = '@pluto-webos/vod-diagnostics';
  function mark(kind) {
    const entry = {kind, position: Math.round(positionRef.current), signature: signatureRef.current || 'Unknown'};
    setMarks(previous => [...previous, entry]);
    logEvent(kind, entry);
  }
  async function storeReport() {
    const report = {title: movie.title, id: movie.id, catalogueSeconds: movie.expectedSeconds, playerSeconds: duration, probe, marks, events: history.current};
    try {await AsyncStorage.setItem(reportKey, JSON.stringify(report)); setReportStatus('Report saved locally'); console.log('VOD_REPORT', JSON.stringify(report));}
    catch (_) {setReportStatus('Report save failed');}
  }

  const [resolution, setResolution] = useState(null);
  const [buffering, setBuffering] = useState(false);
  const [bufferCount, setBufferCount] = useState(0);

  const displayDuration = nativeMode
    ? nativeComplete
      ? buffered
      : Math.max(
          Number(movie.expectedSeconds) || 0,
          buffered,
          position
        )
    : adFree ? film.current?.seconds || 0
    : duration > 0 ? duration : 0;

  const seekLimit = nativeMode && !experimental
    ? Math.max(0, buffered - (nativeComplete ? 0 : 2))
    : displayDuration;

  useEffect(() => {
    if (movie.plutoVod && !autoStarted.current) {
      autoStarted.current = true;
      AsyncStorage.getItem("@dwarfbox/quality").catch(()=>null).then(q=>{
        if(nativeGeneration.current) return;
        return playWay('adfree', {position: resume || 0, quality: q || 'Auto'});
      });
    }
  }, []);

  useEffect(() => {
    if (!(nativeMode || adFree) || nativeBusy || paused || !loaded || error) {
      return;
    }

    lastAdvance.current = Date.now();

    const timer = setInterval(() => {
      if (recoveryCount.current >= 1) return;
      if (Date.now() - lastAdvance.current < 25000) return;
      if (nativeMode && buffered < positionRef.current + 15) return;

      recoveryCount.current++;
      lastAdvance.current = Date.now();

      logEvent('WATCHDOG', {
        position: positionRef.current
      });

      if (nativeMode) retry(false);
      else recover('Playback stopped moving');
    }, 3000);

    return () => clearInterval(timer);
  }, [nativeMode, way, nativeBusy, paused, loaded, error, buffered]);

  const [audioTracks, setAudioTracks] = useState([]);
  const [textTracks, setTextTracks] = useState([]);

  const [audioIndex, setAudioIndex] = useState(-1);
  const [textIndex, setTextIndex] = useState(-1);

  const [rate, setRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [autoAds, setAutoAds] = useState(false);
  const [adActive, setAdActive] = useState(false);
  const [manualMask, setManualMask] = useState(false);
  const [adCount, setAdCount] = useState(0);
  const adRef = useRef(false);
  const adTimer = useRef(null);
  const masked = movie.plutoLive && (manualMask || (autoAds && adActive));
  function clearAd() {
    clearTimeout(adTimer.current);
    adRef.current = false;
    setAdActive(false);
  }
  function handleAd(data) {
    if (!movie.plutoLive) return;
    const signal = adSignal(data);
    if (signal === null) return;
    if (!signal) { clearAd(); return; }
    if (adRef.current) return;
    adRef.current = true;
    setAdActive(true);
    setAdCount(n => n + 1);
    adTimer.current = setTimeout(clearAd, 180000);
  }
  useEffect(() => () => clearTimeout(adTimer.current), []);
  useEffect(() => { clearAd(); setManualMask(false); }, [uri, attempt]);

  const source = useMemo(() => ({
    uri,
    ...(start > 0
      ? {startPosition: Math.round(start * 1000)}
      : {}),
  }), [uri, start]);

  function logEvent(name, data) {
    let detail = '';

    try {
      detail = JSON.stringify(data || {});
    } catch (_) {
      detail = String(data);
    }

    const entry = {
      time: new Date().toISOString().slice(11, 19),
      name,
      position: Math.round(positionRef.current),
      detail: detail.slice(0, 500),
    };

    history.current = [...history.current.slice(-299), entry];
    console.log('PLAYER', name, entry.detail);

    setEvents(previous => [
      ...previous.slice(-39),
      entry,
    ]);
  }

  function leave() {
    save(movie.id, filmPosition());
    exit();
  }

  function toggle() {
    if (!loaded || error) return;

    setPaused(value => !value);
    setControls(true);
  }

  async function seek(delta) {
    if (nativeBusy || movie.type === 'live' || !loaded || error || !video.current?.seek) return;

    const requested = positionRef.current + delta;

    const next = Math.max(
      0,
      seekLimit > 0
        ? Math.min(seekLimit, requested)
        : nativeMode ? 0 : requested
    );

    lastAdvance.current = Date.now();

    if (experimental) {
      // Restart even cached seeks until LG rolling timeline semantics are verified.
      return switchNative(true,{position:next,quality});
    }
    try {
      await video.current.seek(next);
      logEvent('SEEK REQUEST', {position: next});
    } catch (e) {
      logEvent('SEEK ERROR', {message: String(e)});
    }
  }

  async function retry(fromBeginning = false) {
    if(recovering.current || nativeBusy) return;
    if(movie.plutoLive) {
      recovering.current=true;
      setStatus('Renewing streaming session');
      try {setUri(await liveSource(movie.id,true));} catch(e) {setError('Session renewal failed: '+String(e));setStatus('Playback failed');return;} finally {recovering.current=false;}
    }
    if(movie.plutoVod && !nativeMode) {
      return playWay('adfree', {position: fromBeginning ? 0 : filmPosition(), renew: true});
    }
    const next = fromBeginning
      ? 0
      : positionRef.current;

    if (experimental) return switchNative(true,{position:next,quality});
    setStart(next);
    setPosition(next);
    positionRef.current = next;

    setError('');
    setLoaded(false);
    setDuration(0);
    setResolution(null);
    setBuffering(false);
    lastBuffer.current = null;

    setAudioTracks([]);
    setTextTracks([]);
    setAudioIndex(-1);
    setTextIndex(-1);

    setStatus('Retrying');
    setPaused(false);
    setAttempt(value => value + 1);

    logEvent('RETRY', {position: next});
  }

  function cycleAudio() {
    if (!audioTracks.length) return;

    setAudioIndex(value =>
      (value + 1) % audioTracks.length
    );
  }

  function cycleSubtitles() {
    if (!textTracks.length) return;

    setTextIndex(value =>
      value + 1 >= textTracks.length
        ? -1
        : value + 1
    );
  }

  function cycleRate() {
    const rates = [0.75, 1, 1.25, 1.5, 2];

    setRate(value =>
      rates[(rates.indexOf(value) + 1) % rates.length]
    );
  }

  useEffect(() => {
    logEvent('SOURCE', {
      title: movie.title,
      format: formatOf(movie.uri),
      startPosition: resume || 0,
    });

    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        leave();
        return true;
      }
    );

    return () => subscription.remove();
  }, []);

  useTVEventHandler(event => {
    if (!event || event.eventKeyAction !== 0) return;

    if (event.eventType === 'playPause') toggle();

    if (!diagnostics && (barFocused || !controls)) {
      if (event.eventType === 'left') seek(-10);
      if (event.eventType === 'right') seek(10);
    }

    if (event.eventType === 'play' && loaded && !error) {
      setPaused(false);
    }

    if (event.eventType === 'pause') {
      setPaused(true);
    }
  });

  const selectedAudio = audioIndex >= 0
    ? {type: 'index', value: audioTracks[audioIndex]?.index ?? audioIndex}
    : undefined;

  const selectedText = textIndex >= 0
    ? {type: 'index', value: textTracks[textIndex]?.index ?? textIndex}
    : {type: 'disabled'};

  return (
    <View style={S.root}>
      {!nativeBusy && !!uri && <Video
        key={attempt}
        ref={video}
        source={source}
        paused={paused}
        rate={rate}
        volume={masked ? 0 : volume}
        resizeMode="contain"
        loadTimeout={30000}
        textTracks={filmTracks}
        selectedAudioTrack={selectedAudio}
        selectedTextTrack={selectedText}
        style={StyleSheet.absoluteFill}

        onLoad={data => {
          setLoaded(true);
          setDuration(Number.isFinite(data.duration) && data.duration > 0 ? data.duration : 0);
          setResolution(data.naturalSize || null);
          setAudioTracks(data.audioTracks || []);
          setStatus('Ready');
          logEvent('LOAD', data);
        }}

        onProgress={data => {
          const time = Number(data.currentTime) + originRef.current;

          if (!Number.isFinite(time)) return;

          if (Math.abs(time - positionRef.current) > 0.05) {
            lastAdvance.current = Date.now();
          }

          positionRef.current = time;
          setPosition(time);

          if (Number.isFinite(data.duration) && data.duration > 0) {
            setDuration(data.duration);
          }

          if (Date.now() - lastSave.current >= 10000) {
            lastSave.current = Date.now();
            save(movie.id, filmPosition());
          }
        }}

        onSeek={data => {
          logEvent('SEEK COMPLETE', data);
        }}

        onTextTracks={data => {
          setTextTracks(data.textTracks || []);
          logEvent('SUBTITLE TRACKS', data);
        }}

        onBuffer={data => {
          const active = !!data.isBuffering;

          setBuffering(active);

          if (active && lastBuffer.current !== true) {
            setBufferCount(value => value + 1);
          }

          lastBuffer.current = active;
          setStatus(active ? 'Buffering' : 'Ready');

          logEvent('BUFFER', data);
        }}

        onMediaEvent={data => {
          if (!data) return;
          handleAd(data);

          // Avoid filling the diagnostic log with time updates.
          const keys = Object.keys(data);

          if (keys.length && keys.every(key =>
            ['currentTime', 'playTime'].includes(key)
          )) return;

          if (movie.plutoVod && data.videoInfo) {
            const v = data.videoInfo.VUI || {};
            const sig = [v.matrixCoeffs, v.colorPrimaries, v.transferCharacteristics].map(x => x ?? '?').join('/');
            if (sig !== signatureRef.current) {
              signatureRef.current = sig; setSignature(sig);
              logEvent('VIDEO CHANGE', {signature: sig});
            }
            return;
          }
          logEvent('NATIVE', data);
        }}

        onError={data => {
          clearAd();
          setManualMask(false);
          setError(describeError(data));
          setStatus('Playback failed');
          setLoaded(false);
          setPaused(true);
          setBuffering(false);
          setControls(true);

          logEvent('ERROR', data);
          if (nativeMode && !nativeBusy) {
            if (experimental) switchNative(true,{position:positionRef.current,quality:"Compatibility"});
            else playWay('adfree', {notice: describeError(data)});
            return;
          }

          if (adFree) return recover(describeError(data));

          if(movie.plutoLive && !autoRetried.current) {autoRetried.current=true; retry(true);}
        }}

        onEnd={() => {
          positionRef.current = 0;
          save(movie.id, 0);
          exit();
        }}
      />}

      {masked && <View pointerEvents="none" style={S.adMask}><Text style={S.title}>Commercial break</Text><Text style={S.info}>Playback continues in the background</Text></View>}
      {masked && !controls && <View style={{position:'absolute',left:20,bottom:20}}><Button title="Restore picture" onPress={() => {setManualMask(false);setAutoAds(false);clearAd();}} /></View>}
      {controls && (
        <>
          <View style={S.header}>
            <Text style={S.title}>{movie.title}</Text>

            <Text style={S.info}>
              {formatOf(movie.uri)} · {status}
              {resolution
                ? ' · ' + resolution.width + 'x' + resolution.height
                : ''}
            </Text>
          </View>

          <View style={S.overlay}>
            <Pressable
              focusable={movie.type !== 'live'}
              onFocus={() => setBarFocused(true)}
              onBlur={() => setBarFocused(false)}
              ref={progressRef}
              onLayout={e => {
                setBarWidth(e.nativeEvent.layout.width);
                progressRef.current?.measureInWindow?.((x, y, width, height) => {
                  progressBounds.current = {x, y, width, height};
                });
              }}
              onPressIn={e => {
                const {pageX, pageY, locationX} = e.nativeEvent;
                pointerDown.current = {pageX, pageY, locationX, time: Date.now()};
              }}
              onPress={e => {
                const down = pointerDown.current;
                pointerDown.current = null;
                const event = down && Date.now()-down.time < 1500 ? down : e.nativeEvent;
                const bounds = progressBounds.current;
                const x = bounds && Number.isFinite(event.pageX) && Number.isFinite(event.pageY) &&
                  event.pageY >= bounds.y && event.pageY <= bounds.y+bounds.height
                  ? event.pageX-bounds.x : event.locationX;
                logEvent('PROGRESS PRESS', {x, width: barWidth, pageX: event.pageX});
                if (movie.type !== 'live' && barWidth > 0 && displayDuration > 0 &&
                    Number.isFinite(x) && x >= 0 && x <= barWidth) {
                  seek(x/barWidth*displayDuration-positionRef.current);
                }
              }}
              style={[
                S.progress,
                barFocused && S.progressFocused,
              ]}>
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <View style={[
                  S.bufferFill,
                  {
                    width: (
                      displayDuration > 0
                        ? Math.min(100, buffered / displayDuration * 100)
                        : 0
                    ) + '%',
                  },
                ]} />

                <View style={[
                  S.fill,
                  {
                    width: (
                      displayDuration > 0
                        ? Math.min(100, position / displayDuration * 100)
                        : 0
                    ) + '%',
                  },
                ]} />
              </View>
            </Pressable>

            <Text style={S.timestamps}>
              {clock(position)} / {
                displayDuration > 0
                  ? clock(displayDuration)
                  : '--:--'
              }
              {nativeMode && !nativeComplete ? ' ~' : ''}
              {buffering ? ' · Buffering' : ''}
            </Text>

            <View style={S.row}>
              {movie.type !== 'live' && <Button title="-30 sec" onPress={() => seek(-30)} />}

              <Button
                title={error ? 'Unavailable' : paused ? 'Play' : 'Pause'}
                preferred={!error}
                onPress={toggle}
              />

              {movie.type !== 'live' && <Button title="+30 sec" onPress={() => seek(30)} />}

              <Button
                title="Audio"
                onPress={cycleAudio}
              />

              <Button
                title="Subtitles"
                onPress={cycleSubtitles}
              />

              <Button
                title={rate + 'x'}
                onPress={cycleRate}
              />

              <Button
                title={volume === 0 ? 'Unmute' : 'Mute'}
                onPress={() => setVolume(v => v === 0 ? 1 : 0)}
              />

              {movie.plutoLive && <Button title={autoAds ? 'Auto mask: On' : 'Auto mask: Off'} onPress={() => setAutoAds(v => !v)} />}
              {movie.plutoLive && <Button title={masked ? 'Restore picture' : 'Mask break'} onPress={() => {if(masked){setManualMask(false);setAutoAds(false);clearAd();}else setManualMask(true);}} />}
              <Button
                title="Diagnostics"
                onPress={() => setDiagnostics(value => !value)}
              />

              <Button
                title="Hide"
                onPress={() => {
                  setControls(false);
                  setDiagnostics(false);
                }}
              />

              <Button title="Back" onPress={leave} />
            </View>

            {movie.plutoVod && <View style={S.row}>
              <Text style={S.info}>{playbackMode}</Text>
              {WAYS.map(w => <Button key={w} title={WAY_NAMES[w]} onPress={() => playWay(w)} />)}
              <Button title="Native Compatibility" onPress={() => {setQuality('Compatibility'); switchNative(true,{quality:'Compatibility'});}} />
              <Button title="Experimental Rolling" onPress={() => {setQuality('Auto'); switchNative(true,{quality:'Auto'});}} />
              {(nativeMode || adFree) && <Button title={'Quality: '+quality} onPress={()=>setQualityMenu(v=>!v)} />}
              <Text style={S.info}>{nativeInfo}</Text>
            </View>}

            {qualityMenu && (nativeMode || adFree) && <View style={S.row}>
              {['Auto','Maximum',...(adFree ? (film.current?.heights || []).map(String) : [...choices.map(v=>String(v.height)),'Compatibility'])].map(q=><Button key={q} title={/^\d+$/.test(q)?q+'p':q} onPress={()=>{
                if(busyRef.current) return;
                setQuality(q); setQualityMenu(false); AsyncStorage.setItem('@dwarfbox/quality',q).catch(()=>{});
                if (adFree) playWay(way,{quality:q});
                else switchNative(true,{position:positionRef.current,quality:q});
              }} />)}
            </View>}
            <Text style={S.info}>
              Audio: {
                audioIndex >= 0
                  ? audioTracks[audioIndex]?.language || audioIndex
                  : 'Default'
              }
              {' · Subtitles: '}
              {
                textIndex >= 0
                  ? textTracks[textIndex]?.language || textIndex
                  : 'Off'
              }
            </Text>

            {!!error && (
              <>
                <Text style={S.error}>{error}</Text>
                <Text style={S.info}>{probe}</Text>

                <View style={S.row}>
                  <Button
                    title="Retry playback"
                    preferred
                    onPress={() => retry(false)}
                  />

                  <Button
                    title="Restart from beginning"
                    onPress={() => retry(true)}
                  />
                </View>
              </>
            )}
          </View>
        </>
      )}

      {!controls && (
        <View style={S.restore}>
          <Button
            title="Show controls"
            preferred
            onPress={() => setControls(true)}
          />
        </View>
      )}

      {diagnostics && (
        <View style={S.diagnostics}>
          <Text style={S.title}>Playback diagnostics</Text>

          <Text style={S.info}>
            Format: {formatOf(uri)} · {probe}
          </Text>

          <Text style={S.info}>
            Loaded: {loaded ? 'Yes' : 'No'}
            {' · Buffers: '}{bufferCount}
            {' · Retries: '}{attempt}
          </Text>

          <Text style={S.info}>Catalogue duration: {movie.expectedSeconds || 0}s · Player duration: {Math.round(duration)}s</Text>
          <Text style={S.info}>
            Audio tracks: {audioTracks.length}
            {' · Subtitle tracks: '}{textTracks.length}
          </Text>

          {movie.plutoLive && <Text style={S.info}>Ad starts detected: {adCount} · {adActive ? 'Break active' : 'No active break'} · Auto mask {autoAds ? 'on' : 'off'}</Text>}
          {movie.plutoVod && <>
            <Text style={S.info}>Position {clock(position)} · Video {signature} · Marks {marks.length}</Text>
            <View style={S.row}>
              <Button title="Mark Ad Start" onPress={() => mark('AD START')} />
              <Button title="Mark Ad End" onPress={() => mark('AD END')} />
              <Button title="Save report" onPress={storeReport} />
            </View>
            {!!reportStatus && <Text style={S.info}>{reportStatus}</Text>}
            {marks.slice(-4).map((m,i) => <Text key={i} style={S.log}>{m.kind} {clock(m.position)} · {m.signature}</Text>)}
          </>}
          <ScrollView style={{flex: 1}}>
            {events.slice().reverse().map((event, index) => (
              <Text key={index} style={S.log}>
                {event.time} · {clock(event.position)} {event.name}
                {'\n'}{event.detail}
              </Text>
            ))}
          </ScrollView>

          <Button
            title="Close diagnostics"
            onPress={() => setDiagnostics(false)}
          />
        </View>
      )}
    </View>
  );
}

const S = StyleSheet.create({
  adMask: { ...StyleSheet.absoluteFillObject, backgroundColor: "#000000", alignItems: "center", justifyContent: "center" },
  root: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  header: {
    position: 'absolute',
    top: 25,
    left: 35,
    padding: 18,
    backgroundColor: '#000000BB',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 36,
    fontWeight: 'bold',
  },
  info: {
    color: '#CCCCDD',
    fontSize: 20,
    marginVertical: 7,
  },
  overlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: '#000000DD',
    padding: 25,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  button: {
    paddingVertical: 13,
    paddingHorizontal: 19,
    backgroundColor: '#242424',
    borderWidth: 3,
    borderColor: 'transparent',
    borderRadius: 8,
    margin: 5,
  },
  focused: {
    backgroundColor: '#FFD400',
    borderColor: '#FFFFFF',
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 21,
    fontWeight: '600',
  },
  progress: {
    height: 20,
    backgroundColor: '#333333',
    borderRadius: 8,
    overflow: 'hidden',
  },
  progressFocused: {
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  bufferFill: {
    position: 'absolute',
    height: '100%',
    backgroundColor: '#888888',
  },
  fill: {
    position: 'absolute',
    height: '100%',
    backgroundColor: '#168CFF',
  },
  timestamps: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '600',
    marginVertical: 9,
  },
  error: {
    color: '#FF7777',
    fontSize: 25,
    marginVertical: 10,
  },
  restore: {
    position: 'absolute',
    right: 20,
    bottom: 20,
  },
  diagnostics: {
    position: 'absolute',
    top: 20,
    right: 20,
    width: 900,
    height: 850,
    padding: 25,
    backgroundColor: '#111111F5',
    borderWidth: 2,
    borderColor: '#FFD400',
    borderRadius: 12,
  },
  log: {
    color: '#AADDFF',
    fontSize: 17,
    marginBottom: 10,
  },
});
