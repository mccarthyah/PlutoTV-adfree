import React, {
  useEffect, useRef, useState, useMemo
} from 'react';

import {
  View, Text, Pressable, TextInput,
  FlatList, Image, StyleSheet,
  ActivityIndicator, StatusBar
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

function Player({item, resume, save, close}) {
  const video = useRef(null);
  const position = useRef(resume);
  const last = useRef(resume);
  const loaded = useRef(false);
  const ended = useRef(false);
  const [error, setError] = useState('');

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
        source={{uri: item.uri}}
        style={{flex: 1}}
        controls
        resizeMode="contain"
        onLoad={e => {
          loaded.current = true;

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
        onError={() => {
          setError('Playback failed. Return and try again.');
        }}
      />

      <Button
        title="Full screen"
        onPress={() => video.current?.presentFullscreenPlayer()}
      />

      {!!error && <Text style={s.text}>{error}</Text>}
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

  function play(item, pos = 0) {
    try {
      const sources = (item.sources || []).filter(x =>
        x.format !== 'dash' &&
        !/\.mpd(?:\?|$)/i.test(x.uri)
      );

      const resolved = resolvePlayback({
        ...item,
        sources
      });

      setResume(item.type === 'live' ? 0 : pos);
      setPlaying(resolved);

      setLibrary(v => ({
        ...v,
        recent: [
          item.id,
          ...v.recent.filter(x => x !== item.id)
        ].slice(0, 50)
      }));

      setMessage('');
    } catch (e) {
      setMessage(String(e));
    }
  }

  if (playing) {
    return (
      <Player
        item={playing}
        resume={resume}
        save={save}
        close={() => setPlaying(null)}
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
            style={s.art}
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

      <Text style={s.brand}>DwarfBox</Text>

      {(!ready || busy) &&
        <ActivityIndicator color="#65baff"/>}

      {!!message &&
        <Text style={s.muted}>{message}</Text>}

      {selected ? (
        <>
          <Button title="Back" onPress={() => {
            detail.current++;
            setSelected(null);
            setMessage('');
          }}/>

          <Text style={s.heading}>{selected.title}</Text>

          <Text style={s.muted}>
            {selected.description}
          </Text>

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
              <FlatList
                horizontal
                style={{flexGrow: 0}}
                data={selected.seasons || []}
                keyExtractor={(_, i) => String(i)}
                renderItem={({item, index}) => (
                  <Button
                    title={'Season ' + item.number}
                    active={season === index}
                    onPress={() => setSeason(index)}
                  />
                )}
              />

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
          <View style={s.row}>
            {tabs.map(t => (
              <Button
                key={t}
                title={t}
                active={tab === t}
                onPress={() => {
                  setTab(t);
                  setCategory('All');
                }}
              />
            ))}
          </View>

          {tab === 'Search' && (
            <TextInput
              style={s.input}
              placeholder="Search titles"
              placeholderTextColor="#aaa"
              value={query}
              onChangeText={setQuery}
            />
          )}

          <FlatList
            horizontal
            style={{flexGrow: 0}}
            data={categories}
            keyExtractor={x => x}
            renderItem={({item}) => (
              <Button
                title={item}
                active={category === item}
                onPress={() => setCategory(item)}
              />
            )}
          />

          <FlatList
            data={list}
            keyExtractor={(x, i) => x.id + ':' + i}
            renderItem={card}
            refreshing={busy}
            onRefresh={() => refresh()}
          />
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
    fontSize: 17,
    fontWeight: 'bold',
    color: 'white'
  },
  text: {
    color: 'white',
    fontSize: 15
  },
  muted: {
    color: '#bbb',
    marginVertical: 4
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap'
  },
  button: {
    padding: 10,
    margin: 3,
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
  input: {
    color: 'white',
    backgroundColor: '#252525',
    padding: 12,
    borderRadius: 8
  }
});
