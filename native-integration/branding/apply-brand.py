from pathlib import Path
import shutil,sys
root=Path.cwd(); bundle=Path(__file__).resolve().parent
changes={}
p=root/'App.js'; s=p.read_text(); old='<Text style={S.logo}>PLUTO</Text>\n        <Text style={S.logoSub}>webOS</Text>'
new='<Image source={require(\'./assets/dwarfbox.png\')} style={{width: \'100%\', height: 120, marginBottom: 20}} resizeMode="contain" accessibilityLabel="DwarfBox" />'
if s.count(old)!=1 or '  Image,' not in s: sys.exit('Unexpected App.js header; no changes made')
changes[p]=s.replace(old,new).replace("'Pluto TV'","'DwarfBox'").replace('Opening Pluto session','Opening streaming session').replace('Reload Pluto TV guide','Reload TV guide')
for f,replacements in {'src/Player.js':{'Renewing Pluto session':'Renewing streaming session'},'src/services/provider.js':{'Pluto TV guide':'DwarfBox guide'},'src/services/pluto.js':{'Pluto guide response changed':'TV guide response changed'},'src/services/session.js':{'Pluto boot: missing session token':'Streaming service: missing session token','Invalid Pluto channel ID':'Invalid channel ID'}}.items():
 p=root/f; s=p.read_text();
 for a,b in replacements.items(): s=s.replace(a,b)
 changes[p]=s
for p,s in changes.items(): p.write_text(s)
for f in ['assets/dwarfbox.png','webos/icon.png','webos/largeIcon.png']:
 p=root/f;p.parent.mkdir(exist_ok=True);shutil.copy2(bundle/f,p)
print('Branding applied')
