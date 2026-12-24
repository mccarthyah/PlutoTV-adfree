import {requestJSON} from './network';

// Public legacy guide endpoint; availability and region depend on provider.
export const PLUTO = 'pluto://auto';
const GUIDE = 'https://api.pluto.tv/v2/channels';
const url = v => typeof v === 'string' && /^https?:\/\//i.test(v) ? v : '';
const date = v => { const d = new Date(v); return Number.isFinite(+d) ? d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : ''; };
export async function fetchPluto() {
  const now = new Date();
  const end = new Date(+now + 4 * 3600000);
  const data = await requestJSON(GUIDE + '?start=' + encodeURIComponent(now.toISOString()) + '&stop=' + encodeURIComponent(end.toISOString()));
  const channels = Array.isArray(data) ? data : data.channels;
  if (!Array.isArray(channels)) throw new Error('TV guide response changed');
  return channels.map(c => {
    const sources = (c.stitched?.urls || []).map(s => ({uri:url(s.url || s.uri),format:'hls'})).filter(s => s.uri);
    const guide = (c.timelines || []).map(t => ({title:t.title || t.episode?.name || 'Programme',start:t.start,stop:t.stop}));
    return {id:String(c._id || c.id || ''), title:c.name || c.title, type:'live', channelNumber:c.number || c.channelNumber || '', genre:c.category || 'Live TV', artwork:url(c.colorLogoPNG?.path || c.logo?.path || c.thumbnail?.path), description:c.description || '', sources, guide};
  }).filter(c => c.id && c.title);
}
export function guideText(item) {
  return (item.guide || []).filter(t => !t.stop || +new Date(t.stop) > Date.now()).slice(0,5).map(t => `${date(t.start)}  ${t.title}`).join('\n');
}
