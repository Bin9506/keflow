#!/usr/bin/env python3
"""Write .br and .gz siblings for the text files in a public dir (run at package time, after the last edit).
The server sends a sibling only when it is not older than the original, so a forgotten run just means no compression."""
import sys, os, gzip, brotli
root = sys.argv[1] if len(sys.argv) > 1 else 'public'
EXT = ('.html', '.js', '.css', '.json', '.svg', '.txt', '.webmanifest')
for dp, _, fs in os.walk(root):
    for f in fs:
        p = os.path.join(dp, f)
        if f.endswith(('.br', '.gz')): os.remove(p); continue
    for f in fs:
        p = os.path.join(dp, f)
        if not f.endswith(EXT) or not os.path.exists(p): continue
        raw = open(p, 'rb').read()
        if len(raw) < 512: continue
        br = brotli.compress(raw, quality=11)
        gz = gzip.compress(raw, 9, mtime=0)
        assert brotli.decompress(br) == raw and gzip.decompress(gz) == raw
        st = os.stat(p)
        for suf, data in (('.br', br), ('.gz', gz)):
            open(p + suf, 'wb').write(data); os.utime(p + suf, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))
        print(f'{p}: {len(raw)} -> br {len(br)} / gz {len(gz)}')
