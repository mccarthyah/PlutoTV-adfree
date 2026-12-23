export function categoryNames(value) {
  return [...new Set((Array.isArray(value) ? value : [value])
    .map(v => typeof v === 'string' ? v.trim() : String(v?.name || v?.title || '').trim())
    .filter(Boolean))];
}

export function mergeCatalogue(items) {
  const unique = new Map();
  for (const item of items) {
    const key = item.type + ':' + item.id;
    const previous = unique.get(key);
    if (!previous) unique.set(key, item);
    else unique.set(key, {...previous,
      categories: categoryNames([...(previous.categories || []), ...(item.categories || [])]),
      featured: previous.featured || item.featured,
    });
  }
  return [...unique.values()];
}

export function categoryRows(items) {
  const rows = new Map();
  for (const item of items) {
    const categories = categoryNames(item.categories);
    for (const name of categories.length ? categories : categoryNames(item.genre || 'Other')) {
      if (!rows.has(name)) rows.set(name, []);
      rows.get(name).push(item);
    }
  }
  return [...rows].map(([title, items]) => ({title, items}));
}
