export function summarizeManifest(body){
 const lines=body.split(/\r?\n/);const count=re=>lines.filter(x=>re.test(x)).length;
 const seconds=lines.reduce((n,x)=>n+(x.startsWith('#EXTINF:')?(parseFloat(x.slice(8))||0):0),0);
 return `HLS ${Math.round(seconds)}s · segments ${count(/^#EXTINF:/)} · date ranges ${count(/^#EXT-X-DATERANGE:/)} · cues ${count(/^#EXT-X-CUE-(OUT|IN)/)} · discontinuities ${count(/^#EXT-X-DISCONTINUITY$/)} · end ${count(/^#EXT-X-ENDLIST/)?'yes':'no'}`;
}
export async function inspectVod(uri){
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15000);const trace=[];
 try{for(let i=0;i<4;i++){
 const r=await fetch(uri,{signal:controller.signal,headers:{Accept:'application/vnd.apple.mpegurl, application/x-mpegURL, */*'}});
 trace.push(`L${i+1} HTTP ${r.status}`);
 if(!r.ok){const body=await r.text();const kind=/^\s*</.test(body)?'HTML':/^\s*[{[]/.test(body)?'JSON':'text';return trace.join(' → ')+` · ${kind} error (${body.length} chars)`;}
 const body=await r.text();if(!/^\s*#EXTM3U/.test(body))return trace.join(' → ')+' · Not HLS';
 const lines=body.split(/\r?\n/);const idx=lines.findIndex(x=>x.startsWith('#EXT-X-STREAM-INF:'));
 if(idx<0)return trace.join(' → ')+' · '+summarizeManifest(body);
 const next=lines.slice(idx+1).find(x=>x.trim()&&!x.startsWith('#'));if(!next)return trace.join(' → ')+' · Master has no variant';
 uri=new URL(next.trim(),r.url||uri).href;
 }return trace.join(' → ')+' · Nested master limit';}catch(e){return trace.join(' → ')+' · VOD probe failed: '+(e.name||'Error');}finally{clearTimeout(timer);}
}
