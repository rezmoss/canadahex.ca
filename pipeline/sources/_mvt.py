"""A minimal Mapbox Vector Tile (protobuf) reader: layers, features, tags and geometry, enough for the GBIF maps API."""

def varint(b, i):
    r = s = 0
    while True:
        c = b[i]; i += 1
        r |= (c & 0x7F) << s; s += 7
        if c < 0x80: return r, i
def fields(b):
    i = 0
    while i < len(b):
        key, i = varint(b, i); f, t = key >> 3, key & 7
        if t == 0: v, i = varint(b, i)
        elif t == 2:
            n, i = varint(b, i); v = b[i:i+n]; i += n
        elif t == 1: v = b[i:i+8]; i += 8
        elif t == 5: v = b[i:i+4]; i += 4
        else: raise ValueError(t)
        yield f, t, v
import struct
def decode(b):
    out = []
    for f, t, layer in fields(b):
        if f != 3: continue
        name = None; keys = []; vals = []; feats = []; extent = 4096
        for lf, lt, v in fields(layer):
            if lf == 1: name = v.decode()
            elif lf == 3: keys.append(v.decode())
            elif lf == 4:
                val = None
                for vf, vt, vv in fields(v):
                    if vf == 1: val = vv.decode()
                    elif vf == 2: val = struct.unpack('<f', vv)[0]
                    elif vf == 3: val = struct.unpack('<d', vv)[0]
                    elif vf in (4, 5): val = vv
                    elif vf == 6: val = (vv >> 1) ^ -(vv & 1)
                    elif vf == 7: val = bool(vv)
                vals.append(val)
            elif lf == 5: extent = v
            elif lf == 2: feats.append(v)
        for fb in feats:
            tags = []; geom = []; gtype = 0
            for ff, ft, fv in fields(fb):
                if ff == 2:
                    j = 0
                    while j < len(fv): x, j = varint(fv, j); tags.append(x)
                elif ff == 3: gtype = fv
                elif ff == 4:
                    j = 0
                    while j < len(fv): x, j = varint(fv, j); geom.append(x)
            props = {keys[tags[k]]: vals[tags[k+1]] for k in range(0, len(tags), 2)}
            pts = []; x = y = 0; k = 0
            while k < len(geom):
                cmd, cnt = geom[k] & 7, geom[k] >> 3; k += 1
                if cmd in (1, 2):
                    for _ in range(cnt):
                        dx, dy = geom[k], geom[k+1]; k += 2
                        x += (dx >> 1) ^ -(dx & 1); y += (dy >> 1) ^ -(dy & 1); pts.append((x, y))
            out.append((name, extent, gtype, pts, props))
    return out
