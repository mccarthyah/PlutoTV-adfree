import {vodJSON} from './session';
const base='https://api.pluto.tv/v3/vod/';
const arr=x=>Array.isArray(x)?x:[];
const id=x=>String(x._id||x.id||'');
function item(x,genre,type='movie') {
 const sources=arr(x.stitched?.urls).map(s=>({uri:s.url||s.uri,format:'hls'})).filter(s=>typeof s.uri==='string'&&/^https:\/\//i.test(s.uri));
 // duration is the broadcast slot (film + ad load, rounded up to a grid); expectedSeconds must be the film's own runtime
 const runtimes=[x.originalContentDuration,x.duration].map(Number).filter(v=>v>0);
 const expectedSeconds=runtimes.length?Math.min(...runtimes)/1000:0;
 return {id:id(x),title:x.name||x.title||'',type,genre:x.genre||genre,categories:[genre],featured:!!x.featured,description:x.description||x.summary||'',year:x.year||'',runtime:x.duration?Math.round(Number(x.duration)/60000)+' min':'',expectedSeconds,artwork:x.poster?.path||x.covers?.[0]?.url||x.thumbnail?.path||'',sources,plutoVod:true,number:x.number||x.episodeNumber};
}
export async function fetchVod(){
 const d=await vodJSON(base+'categories?includeItems=true&deviceType=web');
 const categories=Array.isArray(d)?d:arr(d.categories);
 const result=categories.flatMap(c=>arr(c.items).map(x=>item(x,c.name||c.title||'On demand',x.type==='series'||x.type==='tv'||arr(x.seasonsNumbers).length?'series':'movie'))).filter(x=>x.id&&x.title);
 if(!result.length)throw new Error('VOD catalogue empty or schema changed');
 return result;
}
export async function fetchSeasons(series){
 const d=await vodJSON(base+'series/'+encodeURIComponent(series.id)+'/seasons?includeItems=true&deviceType=web');
 const seasons=(Array.isArray(d)?d:arr(d.seasons)).map((s,i)=>({number:s.number||s.seasonNumber||i+1,episodes:arr(s.episodes||s.items).map((e,j)=>({...item(e,series.genre),number:e.number||e.episodeNumber||j+1})).filter(e=>e.id&&e.title)})).filter(s=>s.episodes.length);
 if(!seasons.length)throw new Error('No episodes returned');
 return seasons;
}
