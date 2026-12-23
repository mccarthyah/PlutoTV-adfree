import React,{useState,useEffect,useMemo} from 'react';
import {View,Text,Image,Pressable,ScrollView,StyleSheet} from 'react-native';
const HALF=1800000, CELL=210, LABEL=220, SPAN=4*HALF;
const fmt=t=>new Date(t).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});
export default function Guide({channels,onPlay,onDetails,favourites}){
 const [now,setNow]=useState(Date.now());
 const [category,setCategory]=useState('All channels');
 const [offset,setOffset]=useState(0);
 const [focus,setFocus]=useState(null);
 const [limit,setLimit]=useState(30);
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),30000);return()=>clearInterval(timer);},[]);
 const start=Math.floor(now/HALF)*HALF+offset*HALF;
 const cats=['All channels','Favourites',...new Set(channels.map(c=>c.genre).filter(g=>g!=='All channels'&&g!=='Favourites'))];
 const filtered=channels.filter(c=>category==='All channels'||(category==='Favourites'?favourites.includes(c.id):c.genre===category));
 const active=focus?.channel||filtered[0];
 const current=active?.guide?.find(p=>+new Date(p.start)<=now&&+new Date(p.stop)>now);
 const programme=focus?.programme||current;
 const button=(title,action,selected=false)=><Pressable key={title} onPress={action} style={({focused})=>[s.chip,selected&&s.selected,focused&&s.focus]}><Text style={s.white}>{title}</Text></Pressable>;
 return <View>
 <View style={s.preview}><View style={{flex:1}}><Text style={s.yellow}>LIVE TV  /  {active?.genre||'GUIDE'}</Text><Text style={s.title} numberOfLines={2}>{programme?.title||active?.title||'Live TV'}</Text><Text style={s.muted}>{active?.title||''}{programme?`  •  ${fmt(programme.start)} – ${fmt(programme.stop)}`:''}</Text><Text style={s.muted} numberOfLines={2}>{active?.description||''}</Text><View style={s.row}>{active&&button('Watch live',()=>onPlay(active))}{active&&button('Channel info',()=>onDetails(active))}</View></View>{!!active?.artwork&&<Image source={{uri:active.artwork}} resizeMode="contain" style={s.previewLogo}/>}</View>
 <ScrollView horizontal showsHorizontalScrollIndicator={false}>{cats.map(c=>button(c,()=>{setCategory(c);setFocus(null);setLimit(30);},category===c))}</ScrollView>
 <View style={s.row}>{button('Earlier',()=>setOffset(x=>Math.max(0,x-2)))}{button('Now',()=>setOffset(0),offset===0)}{button('Later',()=>setOffset(x=>Math.min(6,x+2)))}</View>
 <ScrollView horizontal showsHorizontalScrollIndicator={false}><View style={{width:LABEL+4*CELL}}>
 <View style={s.row}><View style={{width:LABEL,padding:12}}><Text style={s.yellow}>CHANNEL</Text></View>{Array.from({length:4},(_,i)=><View key={i} style={{width:CELL,padding:12}}><Text style={s.muted}>{fmt(start+i*HALF)}</Text></View>)}</View>
 {filtered.slice(0,limit).map(c=>{const slots=(c.guide||[]).map(p=>({...p,a:Math.max(start,+new Date(p.start)),b:Math.min(start+SPAN,+new Date(p.stop))})).filter(p=>p.b>p.a).sort((a,b)=>a.a-b.a);return <View key={c.id} style={s.line}><Pressable onFocus={()=>setFocus({channel:c})} onPress={()=>onPlay(c)} style={({focused})=>[s.channel,focused&&s.focus]}>{!!c.artwork&&<Image source={{uri:c.artwork}} style={s.logo} resizeMode="contain"/>}<Text style={[s.white,{flex:1}]} numberOfLines={2}>{c.channelNumber?c.channelNumber+'  ':''}{c.title}</Text></Pressable><View style={{width:4*CELL,height:78,backgroundColor:'#171717'}}>{slots.length?slots.map((p,i)=><Pressable key={i} onFocus={()=>setFocus({channel:c,programme:p})} onPress={()=>onPlay(c)} style={({focused})=>[s.slot,{left:(p.a-start)/HALF*CELL,width:(p.b-p.a)/HALF*CELL},+new Date(p.start)<=now&&+new Date(p.stop)>now&&s.current,focused&&s.focus]}><Text style={s.white} numberOfLines={2}>{p.title}</Text></Pressable>):<Pressable onFocus={()=>setFocus({channel:c})} onPress={()=>onPlay(c)} style={({focused})=>[s.empty,focused&&s.focus]}><Text style={s.muted}>Watch live · Schedule unavailable</Text></Pressable>}</View></View>})}
 {now>=start&&now<start+SPAN&&<View pointerEvents="none" style={{position:'absolute',top:43,bottom:0,left:LABEL+(now-start)/HALF*CELL,width:2,backgroundColor:'#FFD400'}}/>}
 </View></ScrollView>
 {filtered.length>limit&&button('More channels',()=>setLimit(x=>x+30))}{!filtered.length&&<Text style={s.muted}>No channels in this category.</Text>}
 <Text style={s.muted}>Select a programme to tune to its live channel. Future listings are informational.</Text>
 </View>;
}
const s=StyleSheet.create({preview:{flexDirection:'row',minHeight:220,padding:20,backgroundColor:'#191919',marginBottom:12},previewLogo:{width:260,height:180},title:{color:'white',fontSize:38,fontWeight:'bold',marginVertical:8},yellow:{color:'#FFD400',fontSize:19,fontWeight:'bold'},white:{color:'white',fontSize:20,fontWeight:'600'},muted:{color:'#BDBDBD',fontSize:19,marginVertical:5},row:{flexDirection:'row'},chip:{padding:12,margin:4,borderWidth:2,borderColor:'#333',borderRadius:5,backgroundColor:'#202020'},selected:{borderColor:'#FFD400'},focus:{borderColor:'#FFD400',backgroundColor:'#565019'},line:{flexDirection:'row',height:80,marginBottom:2},channel:{width:LABEL,flexDirection:'row',alignItems:'center',padding:8,backgroundColor:'#242424',borderWidth:2,borderColor:'#333'},logo:{width:60,height:52,marginRight:8},slot:{position:'absolute',height:78,padding:9,justifyContent:'center',backgroundColor:'#252525',borderWidth:2,borderColor:'#101010'},current:{backgroundColor:'#373737'},empty:{height:78,padding:12,borderWidth:2,borderColor:'#333',justifyContent:'center'}});
