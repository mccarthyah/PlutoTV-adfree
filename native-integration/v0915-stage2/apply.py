from pathlib import Path
import hashlib, shutil, time
root=Path.cwd(); patch=Path(__file__).resolve().parent
expected={'native-integration/v0915-stage1/streamer.c': '98a66b353008bc614d267c6e13b7b7c6ceff39bb1450f5c0c9d192e25f68ebed', 'src/services/nativeStreamer.js': '8b3d12f52f7371e38b3f93d2998c0b592face6c7efa009f33e0b9abc9f7f6cb3', 'src/Player.js': '18c6264bbcb4f8b47c492e997e1d1211467b2cae5a56efd6be74594f17abf6c6', 'webos/appinfo.json': 'a9c10e3d82ec3afbe34ebaf000cc34fce3bfb2b2a4e8b3de0629096665953174'}
for name,sha in expected.items():
 p=root/name
 if hashlib.sha256(p.read_bytes()).hexdigest()!=sha: raise SystemExit('Source mismatch: '+name)
backup=root/('native-integration/stage2-backup-'+str(int(time.time())))
for name in expected:
 p=backup/name;p.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(root/name,p)
for name in expected: shutil.copy2(patch/name,root/name)
print('Stage 2 applied; backup:',backup)
