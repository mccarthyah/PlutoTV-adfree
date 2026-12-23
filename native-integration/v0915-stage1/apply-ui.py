from pathlib import Path
import hashlib, shutil, json, datetime
root=Path.cwd(); patch=Path(__file__).resolve().parent
p=root/'src/Player.js'
assert hashlib.sha256(p.read_bytes()).hexdigest()=='b9c28308fab1e9892c7c81594cd92c8585fe878d2ad9a133946dd621874fbd98', 'Player source changed; stop before editing'
assert (root/'assets/dwarfbox.png').is_file(), 'Missing logo'
backup=root/'native-integration'/('pre-ui-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S')); backup.mkdir(parents=True)
for name in ['src/Player.js','webos/appinfo.json']:
    shutil.copy(root/name,backup/Path(name).name)
shutil.copy(patch/'Player.js',p)
a=root/'webos/appinfo.json'; d=json.loads(a.read_text()); d['version']='0.9.15'; a.write_text(json.dumps(d,indent=2)+'\n')
print('UI patch applied; existing native service unchanged. Backup:',backup)
