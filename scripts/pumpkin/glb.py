"""Packs the islands into one square texture and writes one skinned mesh with one material as a GLB."""
import json, struct
import numpy as np
from shape import BONES, PARENT, PIVOT


def pack(parts, size=2048, pad=7):
    """Gives every patch its place: `p.tex` are pixels. Patches with one key lie on top of each other."""
    first, cells = {}, []
    for k, p in enumerate(parts):
        key = p.key or f'#{k}'
        if key in first and not (p.info.get('joined') and p.mat == 'lid inside'): p.info['copy'] = True; continue
        first.setdefault(key, []).append(p)
    boxes = []
    for key, ps in first.items():
        lo = np.min([p.UV.min(0) for p in ps], 0); hi = np.max([p.UV.max(0) for p in ps], 0); boxes.append([key, lo, hi, ps[0].dens])

    def place(px):
        todo = []
        for key, lo, hi, dens in boxes:
            w, h = (hi - lo) * px * dens + 2 * pad; turn = h > w; todo.append((key, lo, dens, turn, *((h, w) if turn else (w, h))))
        todo.sort(key=lambda t: (-max(t[4], t[5]), -t[5])); free = [(0, 0, size, size)]; out = {}
        for key, lo, dens, turn, w, h in todo:       # the free rectangle it fits best, either way round
            best = None
            for f in free:
                for swap in (0, 1):
                    a, b = (h, w) if swap else (w, h)
                    if a <= f[2] and b <= f[3]:
                        s = (min(f[2] - a, f[3] - b), max(f[2] - a, f[3] - b))
                        if best is None or s < best[0]: best = (s, f[0], f[1], a, b, swap)
            if best is None: return None
            _, x, y, a, b, swap = best; out[key] = (x + pad, y + pad, lo, dens, turn ^ bool(swap)); new = []
            for fx, fy, fw, fh in free:
                if x >= fx + fw or x + a <= fx or y >= fy + fh or y + b <= fy: new.append((fx, fy, fw, fh)); continue
                if x > fx: new.append((fx, fy, x - fx, fh))
                if x + a < fx + fw: new.append((x + a, fy, fx + fw - x - a, fh))
                if y > fy: new.append((fx, fy, fw, y - fy))
                if y + b < fy + fh: new.append((fx, y + b, fw, fy + fh - y - b))
            new = [f for f in new if f[2] > 4 and f[3] > 4]
            free = [f for i, f in enumerate(new) if not any(i != j and g[0] <= f[0] and g[1] <= f[1] and g[0] + g[2] >= f[0] + f[2] and g[1] + g[3] >= f[1] + f[3] and (g != f or j < i) for j, g in enumerate(new))]
        return out

    lo, hi = 200., 6000.
    for _ in range(14):
        mid = (lo + hi) / 2
        if place(mid): lo = mid
        else: hi = mid
    at = place(lo)
    for k, p in enumerate(parts):
        x, y, o, dens, turn = at[p.key or f'#{k}']; q = (p.UV - o) * lo * dens
        # Turned, not mirrored, so that the relief keeps its direction.
        if turn: h = (next(b for b in boxes if b[0] == (p.key or f'#{k}'))[2] - o) * lo * dens; q = np.column_stack([q[:, 1], h[0] - q[:, 0]])
        p.tex = q + [x, y]; p.info['scale'] = lo * dens; p.info['turned'] = turn
    return lo


def write(path, parts, size=2048, images=None, clips=None):
    P, N, UV = (np.vstack([getattr(p, a) for p in parts]).astype('<f4') for a in ('P', 'N', 'tex')); UV = (UV / size).astype('<f4'); UV[:, 1] = UV[:, 1]
    o, F = 0, []
    for p in parts: F.append(p.F + o); o += len(p.P)
    F = np.vstack(F).astype('<u2'); W = np.vstack([p.W for p in parts]); order = np.argsort(-W, axis=1, kind='stable')[:, :4]
    w4 = np.take_along_axis(W, order, 1); w4 = (w4 / w4.sum(1, keepdims=True)).astype('<f4'); order = np.where(w4 > 0, order, 0).astype('u1')
    blob, views, acc = bytearray(), [], []
    def add(a, kind, comp, target=None, span=False):
        while len(blob) % 4: blob.append(0)
        d = a.tobytes(); v = {'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(d)}
        if target: v['target'] = target
        views.append(v); blob.extend(d); x = {'bufferView': len(views) - 1, 'componentType': comp, 'count': len(a) if kind != 'SCALAR' else a.size, 'type': kind}
        if span: x['min'], x['max'] = a.min(0).tolist(), a.max(0).tolist()
        acc.append(x); return len(acc) - 1
    at = {'POSITION': add(P, 'VEC3', 5126, 34962, True), 'NORMAL': add(N, 'VEC3', 5126, 34962), 'TEXCOORD_0': add(UV, 'VEC2', 5126, 34962), 'JOINTS_0': add(order, 'VEC4', 5121, 34962), 'WEIGHTS_0': add(w4, 'VEC4', 5126, 34962)}
    tri = add(F.reshape(-1), 'SCALAR', 5123, 34963)
    piv = np.array([PIVOT[b] for b in BONES], float); inv = np.tile(np.eye(4), (len(BONES), 1, 1)); inv[:, 3, :3] = -piv; ib = add(inv.astype('<f4').reshape(-1, 16), 'MAT4', 5126)
    nodes = [{'name': b, 'translation': (piv[k] - (piv[PARENT[k]] if PARENT[k] >= 0 else 0)).tolist()} for k, b in enumerate(BONES)]
    for k, q in enumerate(PARENT):
        if q >= 0: nodes[q].setdefault('children', []).append(k)
    n = len(BONES); nodes += [{'name': 'Jack-o-lantern', 'mesh': 0, 'skin': 0}, {'name': 'Pumpkin pop', 'children': [0, n]}]
    mat = {'name': 'Pumpkin pop', 'pbrMetallicRoughness': {'metallicFactor': 1 if images else 0, 'roughnessFactor': 1 if images else .7}}
    js = {'asset': {'version': '2.0', 'generator': 'Neko Animator scripts/pumpkin'}, 'scene': 0, 'scenes': [{'nodes': [n + 1]}], 'nodes': nodes, 'materials': [mat],
          'meshes': [{'name': 'Jack-o-lantern', 'primitives': [{'attributes': at, 'indices': tri, 'material': 0}]}], 'skins': [{'joints': list(range(n)), 'inverseBindMatrices': ib, 'skeleton': 0}]}
    if images:
        js['images'], js['textures'], js['samplers'] = [], [], [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}]
        for k, (name, (data, mime)) in enumerate(images.items()):
            while len(blob) % 4: blob.append(0)
            views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(data)}); blob.extend(data)
            js['images'].append({'name': name, 'bufferView': len(views) - 1, 'mimeType': mime}); js['textures'].append({'source': k, 'sampler': 0})
            i = {'index': k}
            if name == 'colour': mat['pbrMetallicRoughness']['baseColorTexture'] = i
            if name == 'metal': mat['pbrMetallicRoughness']['metallicRoughnessTexture'] = i
            if name == 'normal': mat['normalTexture'] = i
            if name == 'glow': mat['emissiveTexture'] = i; mat['emissiveFactor'] = [1, 1, 1]
    while len(blob) % 4: blob.append(0)
    js['bufferViews'], js['accessors'], js['buffers'] = views, acc, [{'byteLength': len(blob)}]
    j = json.dumps(js, separators=(',', ':')).encode(); j += b' ' * (-len(j) % 4)
    with open(path, 'wb') as f: f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(j) + len(blob)) + struct.pack('<I4s', len(j), b'JSON') + j + struct.pack('<I4s', len(blob), b'BIN\0') + blob)
    return len(F), len(P)
