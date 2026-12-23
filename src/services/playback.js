export function resolvePlayback(item) {
  const sources = Array.isArray(item.sources)
    ? item.sources
    : item.uri
      ? [{uri: item.uri}]
      : [];

  const valid = sources.filter(source =>
    source &&
    typeof source.uri === 'string' &&
    /^https?:\/\/[^\s]+$/i.test(source.uri)
  );

  const priority = {
    hls: 0,
    dash: 1,
    mp4: 2,
  };

  valid.sort((a, b) =>
    (priority[a.format] ?? 3) -
    (priority[b.format] ?? 3)
  );

  if (!valid.length) {
    throw new Error('No playable source is available');
  }

  return {
    ...item,
    uri: valid[0].uri,
    availableSources: valid,
  };
}
