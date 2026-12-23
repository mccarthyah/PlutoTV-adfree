// Only explicit ad lifecycle events are accepted. Unknown metadata is ignored.
export function adSignal(data) {
  if (!data || typeof data !== 'object') return null;
  for (const value of [data, data.detail, data.data]) {
    if (!value || typeof value !== 'object') continue;
    if (typeof value.isAdPlaying === 'boolean') return value.isAdPlaying;
    for (const key of ['event','eventType','type','name']) {
      const name = typeof value[key] === 'string' ? value[key].toLowerCase().replace(/[^a-z]/g,'') : '';
      if (['adbreakstart','adbreakstarted','adstart','adstarted'].includes(name)) return true;
      if (['adbreakend','adbreakended','adend','adended','adcomplete','adcompleted'].includes(name)) return false;
    }
  }
  return null;
}
