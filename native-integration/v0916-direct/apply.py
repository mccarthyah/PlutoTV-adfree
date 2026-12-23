from pathlib import Path
import hashlib, shutil, time
root=Path.cwd(); patch=Path(__file__).resolve().parent
expected={'src/Player.js': '3d859a5b3e27105fbeb4487e3decb9ae42d13f05c260254f3a6ed008939d7f45', 'webos/appinfo.json': 'a9c10e3d82ec3afbe34ebaf000cc34fce3bfb2b2a4e8b3de0629096665953174'}
for name,sha in expected.items():
    if hashlib.sha256((root/name).read_bytes()).hexdigest()!=sha: raise SystemExit('Source mismatch: '+name)
backup=root/('native-integration/direct-backup-'+str(time.time_ns()))
for name in expected:
    p=backup/name; p.parent.mkdir(parents=True,exist_ok=True); shutil.copy2(root/name,p)
for name in expected: shutil.copy2(patch/name,root/name)
print('Applied; backup:',backup)
