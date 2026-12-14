#!/usr/bin/env python3
"""Check the client overlay's resource/taskIcon.swf against build-throw-props.py.

usage: test-throw-props.py <Reseer gameres/root>
Rebuilds taskIcon.swf from Reseer's copy and the throw icons, requires the
result to be byte-identical to deploy/baseline/client/overlay/resource/taskIcon.swf,
and checks that every throw icon except 600001 has an item_<id> class bound to
a character, defined by exactly one DoABC block.
"""
import os, re, struct, subprocess, sys, tempfile

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
build = __import__('build-throw-props')

root = sys.argv[1]
overlay = os.path.join(here, '..', 'deploy/baseline/client/overlay/resource/taskIcon.swf')
icons = os.path.join(root, 'resource/item/throw/icon')
with tempfile.TemporaryDirectory() as tmp:
    out = os.path.join(tmp, 'taskIcon.swf')
    subprocess.run([sys.executable, os.path.join(here, 'build-throw-props.py'), '--taskicon',
                    os.path.join(root, 'resource/taskIcon.swf'), '--icons', icons, '--out', out],
                   check=True, stdout=subprocess.DEVNULL)
    assert open(out, 'rb').read() == open(overlay, 'rb').read(), 'overlay taskIcon.swf is not the build output'

_, _, tags = build.read_swf(overlay)
symbols, abc_names, defined = {}, [], set()
for code, data, _ in build.iter_tags(tags):
    if code in build.DEFINES:
        defined.add(struct.unpack_from('<H', data, 0)[0])
    elif code == 76:
        n, = struct.unpack_from('<H', data, 0)
        p = 2
        for _ in range(n):
            cid, = struct.unpack_from('<H', data, p)
            e = data.index(b'\0', p + 2)
            symbols[data[p + 2:e].decode()] = cid
            p = e + 1
    elif code == 82:
        abc_names.append(set(re.findall(rb'item_\d{6}', data)))
ids = sorted(int(f[:-4]) for f in os.listdir(icons) if re.fullmatch(r'6\d{5}\.swf', f))
for item_id in ids:
    if item_id == 600001:
        continue
    name = 'item_%d' % item_id
    assert symbols.get(name) in defined, name + ' is not bound to a character'
    assert sum(name.encode() in names for names in abc_names) == 1, name + ' class count'
print('taskIcon.swf: %d throw items have a flight graphic' % (len(ids) - 1))
