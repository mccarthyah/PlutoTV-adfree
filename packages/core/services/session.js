// Anonymous provider session; no account credentials or ad filtering.
import {requestJSON} from './network';
const boot = 'https://boot.pluto.tv/v4/start';
const stitcher = 'https://cfd-v4-service-channel-stitcher-use1-1.prd.pluto.tv';
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return (c==='x'?n:(n&3)|8).toString(16);});
const clientID = uuid();
const query = obj => Object.keys(obj).map(k=>encodeURIComponent(k)+'='+encodeURIComponent(String(obj[k]))).join('&');
let session, expires=0, pending;
async function getSession(force) {
  if (!force && session && Date.now()<expires) return session;
  if (pending) return pending;
  pending = (async()=>{
    const data=await requestJSON(boot+'?'+query({appName:'web',appVersion:'1.0.0',deviceVersion:'145.0.0',deviceModel:'web',deviceMake:'chrome',deviceType:'web',clientID,clientModelNumber:'1.0.0',serverSideAds:true,notificationVersion:1,appLaunchCount:1}),{attempts:2,timeout:12000});
    if(typeof data.sessionToken!=='string'||!data.sessionToken) throw new Error('Streaming service: missing session token');
    session=data; expires=Date.now()+45*60000; return data;
  })();
  try{return await pending;}finally{pending=null;}
}
export async function liveSource(id, force=false) {
  if(!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid channel ID');
  const s=await getSession(force);
  let params={};
  if(typeof s.stitcherParams==='string') {
    for(const part of s.stitcherParams.replace(/^\?/, '').split('&')) {const i=part.indexOf('=');if(i>0) {try{params[decodeURIComponent(part.slice(0,i))]=decodeURIComponent(part.slice(i+1));}catch(_){}}}
  } else if(s.stitcherParams && typeof s.stitcherParams==='object') params={...s.stitcherParams};
  const host=typeof s.servers?.stitcher==='string' && /^https:\/\/[a-z0-9.-]+\.pluto\.tv\/?$/i.test(s.servers.stitcher)?s.servers.stitcher.replace(/\/$/,''):stitcher;
  return host+'/v2/stitch/hls/channel/'+id+'/master.m3u8?'+query({...params,jwt:s.sessionToken,masterJWTPassthrough:true,includeExtendedEvents:true});
}
export async function probeManifest(uri) {
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),10000);
  try {const r=await fetch(uri,{signal:controller.signal}); if(!r.ok)return 'Manifest HTTP '+r.status;const body=await r.text();return /^\s*#EXTM3U/.test(body)?'Manifest HTTP '+r.status+' · HLS '+(body.includes('#EXT-X-STREAM-INF')?'master':'media'):'Manifest HTTP '+r.status+' · not HLS';}catch(_){return 'Manifest probe failed or timed out';}finally{clearTimeout(timer);}
}

export async function vodJSON(uri) {
 const s=await getSession(false);
 return requestJSON(uri,{headers:{Authorization:'Bearer '+s.sessionToken},attempts:1});
}
export async function vodSource(item, force=false) {
 const s=await getSession(force);
 const original=(item.sources||[]).find(x=>/\/stitch\/hls\/episode\//i.test(x.uri));
 if(!original) throw new Error('No provider VOD HLS source');
 const path=original.uri.replace(/^https:\/\/[^/]+/i,'').split('?')[0].replace(/^\/stitch\//,'/v2/stitch/');
 if(!/^\/v2\/stitch\/hls\/episode\/[a-zA-Z0-9_-]+\/master\.m3u8$/.test(path))throw new Error('Unsupported VOD source path');
 const host=typeof s.servers?.stitcher==='string' && /^https:\/\/[a-z0-9.-]+\.pluto\.tv\/?$/i.test(s.servers.stitcher)?s.servers.stitcher.replace(/\/$/,''):stitcher;
 let params={};
 if(typeof s.stitcherParams==='string') {for(const part of s.stitcherParams.replace(/^\?/,'').split('&')){const i=part.indexOf('=');if(i>0){try{params[decodeURIComponent(part.slice(0,i))]=decodeURIComponent(part.slice(i+1));}catch(_){}}}} else if(s.stitcherParams && typeof s.stitcherParams==='object')params={...s.stitcherParams};
 const uri=host+path+'?'+query({...params,jwt:s.sessionToken,masterJWTPassthrough:true,includeExtendedEvents:true});
 const result=await probeManifest(uri);
 if(!/^Manifest HTTP 200 · HLS (master|media)$/.test(result)) throw new Error(result);
 return uri;
}
