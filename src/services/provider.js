import {categoryNames, mergeCatalogue} from './categories';
import {fetchVod} from './vod';
import {PLUTO, fetchPluto} from './pluto';
import {requestJSON} from './network';
import {readCache, writeCache} from './cache';
import {demoItems} from './demo';

function validURL(uri) {
  return typeof uri === 'string' &&
    /^https?:\/\/[^\s]+$/i.test(uri);
}

function normalizeSources(item) {
  const sources = Array.isArray(item.sources)
    ? item.sources
    : item.uri
      ? [{uri: item.uri}]
      : [];

  return sources.filter(source =>
    source && validURL(source.uri)
  ).map(source => ({
    uri: source.uri,
    format: source.format || (
      /m3u8/i.test(source.uri)
        ? 'hls'
        : /\.mpd(\?|$)/i.test(source.uri)
          ? 'dash'
          : 'mp4'
    ),
  }));
}

function normalizeItem(item) {
  if (
    !item ||
    typeof item.id !== 'string' ||
    typeof item.title !== 'string'
  ) return null;

  const type = ['movie', 'series', 'live'].includes(item.type)
    ? item.type
    : 'movie';

  const result = {
    id: item.id,
    type,
    channelNumber: String(item.channelNumber || ''),
    title: item.title,
    genre: String(item.genre || 'Other'),
    categories: categoryNames(item.categories),
    description: String(item.description || ''),
    year: String(item.year || ''),
    runtime: String(item.runtime || ''),
    artwork: validURL(item.artwork) ? item.artwork : '',
    featured: !!item.featured,
    guide: Array.isArray(item.guide) ? item.guide : [],
    sources: normalizeSources(item),
    plutoVod: !!item.plutoVod,
    expectedSeconds: Number(item.expectedSeconds)||0,
  };

  if (type === 'series') {
    result.seasons = (
      Array.isArray(item.seasons) ? item.seasons : []
    ).filter(Boolean).map((season, index) => ({
      number: season.number || index + 1,
      episodes: (
        Array.isArray(season.episodes)
          ? season.episodes : []
      ).map((episode, episodeIndex) => {
        const normalized = normalizeItem({
          ...episode,
          type: 'movie',
        });

        if (!normalized) return null;

        return {
          ...normalized,
          number: episode.number || episodeIndex + 1,
        };
      }).filter(Boolean),
    })).filter(season => season.episodes.length);
  }

  return result;
}

export async function getCatalogue(url) {
  if (!url) {
    return {
      items: demoItems,
      cached: false,
      provider: 'Demonstration',
    };
  }

  if (url !== PLUTO && !validURL(url)) {
    throw new Error('Invalid catalogue URL');
  }

  try {
    let vodWarning='';
    let data;
    if(url===PLUTO){
      const [live,vod]=await Promise.allSettled([fetchPluto(),fetchVod()]);
      data=[...(live.status==='fulfilled'?live.value:[]),...(vod.status==='fulfilled'?vod.value:[])];
      if(live.status==='rejected')vodWarning+=' Live guide unavailable.';
      if(vod.status==='rejected')vodWarning+=' VOD: '+String(vod.reason);
    }else data=await requestJSON(url);

    const raw = Array.isArray(data)
      ? data
      : data.items || data.movies;

    if (!Array.isArray(raw)) {
      throw new Error('Invalid catalogue structure');
    }

    const items = mergeCatalogue(raw.map(normalizeItem).filter(Boolean));

    if (!items.length) {
      throw new Error('Catalogue is empty');
    }

    await writeCache(url, items);

    return {
      items,
      cached: false,
      warning: vodWarning,
      provider: url === PLUTO ? 'DwarfBox guide' : 'Remote catalogue',
    };

  } catch (error) {
    const cached = await readCache(url);

    if (cached?.items?.length) {
      return {
        items: cached.items,
        cached: true,
        provider: 'Cached catalogue',
      };
    }

    throw error;
  }
}

export function flattenCatalogue(items) {
  return items.flatMap(item => [
    item,
    ...(item.seasons || []).flatMap(
      season => season.episodes || []
    ),
  ]);
}
