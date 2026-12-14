#!/usr/bin/env python3
"""Add flight graphics for throw items (投掷道具) to the client's resource/taskIcon.swf.

ThrowPropsController draws the thrown item with TaskIconManager.getIcon("item_<id>"),
a class in resource/taskIcon.swf. Reseer's copy only defines item_600002 and
item_600003, so throwing any other item stops on a null MovieClip. The original
flight graphics are no longer on Taomee's CDN; the item icons
(resource/item/throw/icon/<id>.swf) are. For every icon whose item_<id> class is
missing, this adds item_<id>: a one-frame MovieClip showing that icon, centred
on its registration point like the two originals.

600001 (烟花) is drawn by ThrowController from ui_Beacon and is skipped.

usage: build-throw-props.py --taskicon <Reseer resource/taskIcon.swf>
                            --icons <dir of <id>.swf> --out <taskIcon.swf>
"""
import argparse, os, re, struct, sys, zlib

# ---------------------------------------------------------------- SWF tags

def read_swf(path):
    data = open(path, 'rb').read()
    if data[:3] == b'CWS':
        body = zlib.decompress(data[8:])
    elif data[:3] == b'FWS':
        body = data[8:]
    else:
        raise ValueError('%s: unsupported SWF signature %r' % (path, data[:3]))
    nbits = body[0] >> 3
    head = (5 + nbits * 4 + 7) // 8 + 4
    return data[3], body[:head], body[head:]


def iter_tags(buf):
    p = 0
    while p < len(buf):
        hdr, = struct.unpack_from('<H', buf, p)
        code, ln, hl = hdr >> 6, hdr & 0x3f, 2
        if ln == 0x3f:
            ln, = struct.unpack_from('<I', buf, p + 2)
            hl = 6
        yield code, buf[p + hl:p + hl + ln], buf[p:p + hl + ln]
        p += hl + ln
        if code == 0:
            break


def tag(code, data):
    if len(data) < 0x3f:
        return struct.pack('<H', code << 6 | len(data)) + data
    return struct.pack('<HI', code << 6 | 0x3f, len(data)) + data


def write_swf(path, version, head, tags_bytes):
    body = head + tags_bytes
    out = b'CWS' + bytes([version]) + struct.pack('<I', 8 + len(body)) + zlib.compress(body, 9)
    open(path, 'wb').write(out)

# ---------------------------------------------------------------- bit fields

class Bits:
    def __init__(self, data, pos):
        self.d, self.p = data, pos * 8

    def u(self, n):
        v = 0
        for _ in range(n):
            v = v << 1 | (self.d[self.p >> 3] >> (7 - (self.p & 7))) & 1
            self.p += 1
        return v

    def s(self, n):
        v = self.u(n)
        return v - (1 << n) if n and v & (1 << (n - 1)) else v

    def end(self):
        return (self.p + 7) // 8


def read_rect(data, pos):
    b = Bits(data, pos)
    n = b.u(5)
    return [b.s(n) for _ in range(4)], b.end()       # xmin xmax ymin ymax, twips


def read_matrix(data, pos):
    b = Bits(data, pos)
    a = d = 1.0
    c1 = c2 = 0.0
    if b.u(1):
        n = b.u(5); a = b.s(n) / 65536; d = b.s(n) / 65536
    if b.u(1):
        n = b.u(5); c1 = b.s(n) / 65536; c2 = b.s(n) / 65536
    n = b.u(5)
    tx, ty = b.s(n), b.s(n)
    return (a, c1, c2, d, tx, ty), b.end()


def skip_cxform(data, pos, alpha):
    b = Bits(data, pos)
    add, mul, n = b.u(1), b.u(1), b.u(4)
    k = 4 if alpha else 3
    b.u(n * k * (add + mul))
    return b.end()


def translate_matrix(tx, ty):
    n = max(abs(tx).bit_length(), abs(ty).bit_length()) + 1
    bits = '00' + format(n, '05b')
    for v in (tx, ty):
        bits += format(v & ((1 << n) - 1), '0%db' % n)
    bits += '0' * (-len(bits) % 8)
    return int(bits, 2).to_bytes(len(bits) // 8, 'big')

# ---------------------------------------------------------------- characters

SHAPES = {2, 22, 32, 83}
DEFINES = SHAPES | {39, 34, 37, 11, 33, 46, 84, 20, 21, 35, 36, 6, 10, 48, 75, 14, 7, 60, 87}


def place_char_offset(code, data):
    """Offset of the character id in a PlaceObject2/3 body, or None."""
    flags = data[0]
    if not flags & 0x02:
        return None
    p = 3 if code == 26 else 4
    if code == 70 and (data[1] & 0x08 or (data[1] & 0x10 and flags & 0x02)):
        p = data.index(b'\0', p) + 1
    return p


def button_records(data):
    """(char offset, matrix) for each record of a DefineButton2 body."""
    p, out = 5, []
    while data[p]:
        fl = data[p]
        if fl & 0x10:
            raise ValueError('button filter lists are not handled')
        off = p + 1
        m, p = read_matrix(data, p + 5)
        p = skip_cxform(data, p, True)
        if fl & 0x20:
            p += 1
        out.append((off, m, fl))
    return out


class Icon:
    def __init__(self, path):
        _, _, tags = read_swf(path)
        self.defs, self.item = [], None
        for code, data, _ in iter_tags(tags):
            if code in DEFINES:
                if code not in SHAPES | {39, 34}:
                    raise ValueError('%s: unexpected definition tag %d' % (path, code))
                self.defs.append((code, bytearray(data)))
            elif code == 76:
                n, = struct.unpack_from('<H', data, 0)
                p = 2
                for _ in range(n):
                    cid, = struct.unpack_from('<H', data, p)
                    e = data.index(b'\0', p + 2)
                    if data[p + 2:e] == b'item':
                        self.item = cid
                    p = e + 1
        if self.item is None:
            raise ValueError('%s: no "item" symbol' % path)
        self.by_id = {struct.unpack_from('<H', d, 0)[0]: (c, d) for c, d in self.defs}

    def bounds(self, cid, m=(1, 0, 0, 1, 0, 0)):
        code, data = self.by_id[cid]
        pts = []
        if code in SHAPES:
            (x0, x1, y0, y1), _ = read_rect(data, 2)
            for x, y in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
                pts.append((m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]))
            return pts
        if code == 34:
            for off, cm, fl in button_records(data):
                if fl & 0x01:                                   # up state
                    pts += self.bounds(struct.unpack_from('<H', data, off)[0], compose(m, cm))
            return pts
        placed = {}                                             # sprite: first frame
        for c2, d2, _ in iter_tags(bytes(data[4:])):
            if c2 == 1:
                break
            if c2 in (26, 70):
                off = place_char_offset(c2, d2)
                depth, = struct.unpack_from('<H', d2, 1 if c2 == 26 else 2)
                ch = struct.unpack_from('<H', d2, off)[0] if off is not None else placed.get(depth, (None,))[0]
                mm = placed.get(depth, (None, (1, 0, 0, 1, 0, 0)))[1]
                if d2[0] & 0x04:
                    mm, _ = read_matrix(d2, (off + 2) if off is not None else (3 if c2 == 26 else 4))
                placed[depth] = (ch, mm)
        for ch, mm in placed.values():
            if ch is not None:
                pts += self.bounds(ch, compose(m, mm))
        return pts

    def remapped(self, next_id):
        """Definition tags with fresh character ids; returns (tags, new item id, next id)."""
        ids = {}
        for code, data in self.defs:
            ids[struct.unpack_from('<H', data, 0)[0]] = next_id
            next_id += 1
        out = []
        for code, data in self.defs:
            data = bytearray(data)
            struct.pack_into('<H', data, 0, ids[struct.unpack_from('<H', data, 0)[0]])
            if code == 39:
                p = 4
                while p < len(data):
                    hdr, = struct.unpack_from('<H', data, p)
                    c2, ln, hl = hdr >> 6, hdr & 0x3f, 2
                    if ln == 0x3f:
                        ln, = struct.unpack_from('<I', data, p + 2); hl = 6
                    if c2 in (26, 70):
                        off = place_char_offset(c2, bytes(data[p + hl:p + hl + ln]))
                        if off is not None:
                            q = p + hl + off
                            struct.pack_into('<H', data, q, ids[struct.unpack_from('<H', data, q)[0]])
                    elif c2 not in (0, 1, 28, 43):
                        raise ValueError('unexpected sprite tag %d' % c2)
                    p += hl + ln
                    if c2 == 0:
                        break
            elif code == 34:
                for off, _, _ in button_records(bytes(data)):
                    struct.pack_into('<H', data, off, ids[struct.unpack_from('<H', data, off)[0]])
            out.append(tag(code, bytes(data)))
        return out, ids[self.item], next_id


def compose(outer, inner):
    a, b, c, d, tx, ty = outer
    a2, b2, c2, d2, tx2, ty2 = inner
    return (a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2,
            a * tx2 + c * ty2 + tx, b * tx2 + d * ty2 + ty)

# ---------------------------------------------------------------- ABC

def u30(v):
    out = bytearray()
    while True:
        b = v & 0x7f
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def abc_for(names):
    """One script per class, each `public dynamic class <name> extends MovieClip`,
    with the method bodies the Flash IDE emits for empty symbol classes."""
    strings = ['', 'flash.display', 'flash.events', 'Object', 'EventDispatcher', 'DisplayObject',
               'InteractiveObject', 'DisplayObjectContainer', 'Sprite', 'MovieClip'] + names
    s = {v: i + 1 for i, v in enumerate(strings)}
    nss = [(0x16, s['']), (0x16, s['flash.display']), (0x16, s['flash.events'])]
    PUB, DISP, EVT = 1, 2, 3
    mns = [(PUB, 'Object'), (EVT, 'EventDispatcher'), (DISP, 'DisplayObject'), (DISP, 'InteractiveObject'),
           (DISP, 'DisplayObjectContainer'), (DISP, 'Sprite'), (DISP, 'MovieClip')] + [(PUB, n) for n in names]
    m = {v[1]: i + 1 for i, v in enumerate(mns)}
    out = bytearray(struct.pack('<HH', 16, 46))
    out += u30(0) + u30(0) + u30(0)
    out += u30(len(strings) + 1)
    for v in strings:
        b = v.encode('utf-8'); out += u30(len(b)) + b
    out += u30(len(nss) + 1)
    for k, n in nss:
        out += bytes([k]) + u30(n)
    out += u30(0)
    out += u30(len(mns) + 1)
    for ns, n in mns:
        out += b'\x07' + u30(ns) + u30(s[n])
    count = len(names)
    out += u30(3 * count)                                       # iinit, cinit, script init per class
    out += (u30(0) + u30(0) + u30(0) + b'\x00') * (3 * count)
    out += u30(0)                                               # metadata
    out += u30(count)
    for i, n in enumerate(names):                              # dynamic: no ClassSealed flag
        out += u30(m[n]) + u30(m['MovieClip']) + b'\x00' + u30(0) + u30(3 * i) + u30(0)
    for i in range(count):
        out += u30(3 * i + 1) + u30(0)
    out += u30(count)
    for i, n in enumerate(names):
        out += u30(3 * i + 2) + u30(1) + u30(m[n]) + b'\x04' + u30(1) + u30(i)
    getlex = lambda name: b'\x60' + u30(m[name])
    out += u30(3 * count)
    for i, n in enumerate(names):
        iinit = b'\xd0\x30\xd0\x49\x00\x47'
        cinit = b'\xd0\x30\x47'
        script = b'\xd0\x30\x65\x00'
        for sup in ('Object', 'EventDispatcher', 'DisplayObject', 'InteractiveObject',
                    'DisplayObjectContainer', 'Sprite', 'MovieClip'):
            script += getlex(sup) + b'\x30'
        script += getlex('MovieClip') + b'\x58' + u30(i) + b'\x1d' * 7 + b'\x68' + u30(m[n]) + b'\x47'
        for meth, (st, loc, ini, mx), code in ((3 * i, (1, 1, 10, 11), iinit), (3 * i + 1, (1, 1, 9, 10), cinit),
                                                (3 * i + 2, (2, 1, 1, 9), script)):
            out += u30(meth) + u30(st) + u30(loc) + u30(ini) + u30(mx) + u30(len(code)) + code + u30(0) + u30(0)
    return bytes(out)

# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--taskicon', required=True)
    ap.add_argument('--icons', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()

    version, head, tags = read_swf(a.taskicon)
    parsed = list(iter_tags(tags))
    existing, max_id = set(), 0
    for code, data, _ in parsed:
        if code in DEFINES:
            max_id = max(max_id, struct.unpack_from('<H', data, 0)[0])
        if code == 76:
            existing |= set(re.findall(rb'(item_\d+)\0', data))
    ids = sorted(int(f[:-4]) for f in os.listdir(a.icons) if re.fullmatch(r'6\d{5}\.swf', f))
    todo = [i for i in ids if i != 600001 and b'item_%d' % i not in existing]

    new_defs, symbols, next_id = [], [], max_id + 1
    for item_id in todo:
        icon = Icon(os.path.join(a.icons, '%d.swf' % item_id))
        pts = icon.bounds(icon.item)
        cx = round((min(x for x, _ in pts) + max(x for x, _ in pts)) / 2)
        cy = round((min(y for _, y in pts) + max(y for _, y in pts)) / 2)
        defs, inner, next_id = icon.remapped(next_id)
        sprite_id, next_id = next_id, next_id + 1
        body = (tag(26, b'\x06' + struct.pack('<HH', 1, inner) + translate_matrix(-cx, -cy))
                + tag(1, b'') + tag(0, b''))
        new_defs += defs + [tag(39, struct.pack('<HH', sprite_id, 1) + body)]
        symbols.append((sprite_id, 'item_%d' % item_id))
    if next_id > 0xffff:
        raise ValueError('character ids exhausted')

    out = bytearray()
    for code, data, raw in parsed:
        if code == 82:
            out += b''.join(new_defs) + raw
            out += tag(82, struct.pack('<I', 1) + b'\0' + abc_for([n for _, n in symbols]))
        elif code == 76:
            n, = struct.unpack_from('<H', data, 0)
            extra = b''.join(struct.pack('<H', cid) + name.encode() + b'\0' for cid, name in symbols)
            out += tag(76, struct.pack('<H', n + len(symbols)) + data[2:] + extra)
        else:
            out += raw
    write_swf(a.out, version, head, bytes(out))
    print('added %d classes: %s' % (len(symbols), ' '.join(n for _, n in symbols)))


if __name__ == '__main__':
    main()
