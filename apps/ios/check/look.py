# TEMPORARY. Prints what the video on a simulator screenshot shows: "ad", a film time, or "none".
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
w, h = im.size
best = (0, None)
for x in (w // 5, w // 3):
    run, prev = 0, None
    for y in range(h):
        p = im.getpixel((x, y))
        same = prev is not None and max(abs(a - b) for a, b in zip(p, prev)) <= 2
        run = run + 1 if same else 1
        prev = p
        if run > best[0] and p not in ((0, 0, 0), (16, 16, 16)) and sum(p) > 6: best = (run, p)
run, p = best
if run < w * 0.3: print('none', run, p)
elif p[0] > p[1] + 60: print('ad', run, p)
else: print('film', round((sum(p) / 3 * 219 / 255) / 2, 1), run, p)
if len(sys.argv) > 2:
    im.resize((w * 420 // h, 420)).save(sys.argv[2], quality=35)
