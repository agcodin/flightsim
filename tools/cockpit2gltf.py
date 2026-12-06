"""Converts a FlightGear cockpit (parts + animations from fg_fetch.py) into a glTF with movable nodes.

Objects driven by a supported property become their own node, so the sim can move them.
Display parts are left out and written as screen rectangles instead; the sim draws its own
glass displays on them.

usage: cockpit2gltf.py tools/cockpits.json <aircraft id>
writes public/models/<id>/cockpit.gltf, cockpit.bin, textures and cockpit.json
"""
import json, re, sys, pathlib
import numpy as np
from PIL import Image
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from ac3d import read_ac

ROOT = pathlib.Path(__file__).resolve().parent.parent
CFG = json.loads(pathlib.Path(sys.argv[1]).read_text())[sys.argv[2]]
SRC = ROOT / CFG['src']
OUT = ROOT / 'public/models' / sys.argv[2]
OUT.mkdir(parents=True, exist_ok=True)
parts = json.loads((SRC / 'manifest.json').read_text())
anims = json.loads((SRC / 'animations.json').read_text()) if (SRC / 'animations.json').exists() else []
anims += CFG.get('extraAnimations', [])
PROPS = re.compile(CFG['props'])
SKIP = re.compile(CFG.get('skip', '^$'), re.I)
SCREENS = [(re.compile(s['part'], re.I), re.compile(s['object'], re.I), s) for s in CFG.get('screens', [])]
SKIP_PARTS = re.compile(CFG.get('skipParts', '^$'), re.I)
MAXTEX = CFG.get('maxTex', 1024)

A = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], float)  # AC3D -> FG axes
FG2GL = np.array([[0, -1, 0], [0, 0, 1], [-1, 0, 0]], float)  # FG (x aft, y right, z up) -> glTF (x left, y up, z fwd)
AC2GL = lambda v: np.stack([v[:, 2], v[:, 1], -v[:, 0]], 1)

def part_matrix(p):
    if 'matrix' in p: return np.array(p['matrix'], float)
    M = np.eye(4); M[:3, 3] = p.get('offset', (0, 0, 0)); return M

# Animations we can drive, keyed by (part index, object name), in file order.
used = [a for a in anims if PROPS.search(a['property'])]
by_obj = {}
for k, a in enumerate(used):
    for pi in a.get('parts', [a['part']]):
        for name in a['objects']:
            by_obj.setdefault((pi, name), []).append(k)

axis_names = {a['axisObject'] for a in used if 'axisObject' in a}
axis_pts = {}  # (part, line object name) -> its vertices in glTF axes
materials, objs, screen_pts = [], [], {}
for pi, p in enumerate(parts):
    if SKIP_PARTS.search(p['ac']): continue
    M = part_matrix(p)
    Mac = np.linalg.inv(A) @ M @ A
    m, o = read_ac(SRC / p['ac'])
    base = len(materials); materials += m
    for ob in o:
        if not len(ob['verts']): continue
        v = ob['verts'] @ Mac[:3, :3].T + Mac[:3, 3]
        if ob['name'] in axis_names: axis_pts[(pi, ob['name'])] = AC2GL(v)
        # A screen's part regex sees "index:path", so two copies of the same display file can be told apart.
        sc = next((s for prx, orx, s in SCREENS if prx.search(f"{pi}:{p['ac']}") and orx.search(ob['name'])), None)
        if sc is not None:
            screen_pts.setdefault(sc['name'], []).append(AC2GL(v)); continue
        if SKIP.search(ob['name']): continue
        ob['verts'] = v
        ob['surfs'] = [(f, mat + base, refs) for f, mat, refs in ob['surfs']]
        ob['node'] = f'{pi}:{ob["name"]}' if (pi, ob['name']) in by_obj else 'static'
        ob['texpath'] = None if not ob['tex'] else SRC / (p.get('tex', {}).get(ob['tex']) or ob['tex'])
        objs.append(ob)

# ---- geometry, grouped per node and material (same approach as ac2gltf.py) ----
buf = bytearray(); views, accessors, gl_mats, images, textures = [], [], [], [], []
tex_index = {}
def add_view(data, target):
    while len(buf) % 4: buf.append(0)
    views.append(dict(buffer=0, byteOffset=len(buf), byteLength=len(data), target=target)); buf.extend(data)
    return len(views) - 1

def texture_for(path):
    if path in tex_index: return tex_index[path]
    try: im = Image.open(path).convert('RGBA')
    except Exception: tex_index[path] = None; return None
    if max(im.size) > MAXTEX: im = im.resize((min(MAXTEX, im.size[0]), min(MAXTEX, im.size[1])), Image.LANCZOS)
    alpha = (np.asarray(im)[:, :, 3] < 250).mean() > 0.001
    base = re.sub(r'[^A-Za-z0-9]+', '_', path.stem) + f'_{len(images)}'
    fn = 'ck_' + base + ('.png' if alpha else '.jpg')
    (im.save(OUT / fn, optimize=True) if alpha else im.convert('RGB').save(OUT / fn, quality=85))
    images.append(dict(uri=fn)); textures.append(dict(source=len(images) - 1, sampler=0))
    tex_index[path] = (len(textures) - 1, alpha); return tex_index[path]

# Faces mapped entirely onto transparent texels (window panes in a frame texture) are dropped:
# mipmapping blends those small clear patches with their opaque neighbours and they show up solid.
alpha_maps = {}
def alpha_map(path):
    if path not in alpha_maps:
        try: alpha_maps[path] = np.asarray(Image.open(path).convert('RGBA'))[:, :, 3]
        except Exception: alpha_maps[path] = None
    return alpha_maps[path]

def clear_face(am, uv):
    h, w = am.shape
    pts = np.array(uv + [np.mean(uv, 0)])
    x = (pts[:, 0] % 1 * w).astype(int).clip(0, w - 1); y = ((1 - pts[:, 1]) % 1 * h).astype(int).clip(0, h - 1)
    return (am[y, x] < 64).all()

dropped = 0
groups = {}
for ob in objs:
    V = AC2GL(ob['verts']); rep, off = ob['texrep'], ob['texoff']
    for flags, mat, refs in ob['surfs']:
        if flags & 0xF or len(refs) < 3: continue
        g = groups.setdefault((ob['node'], mat, ob['texpath'], bool(flags & 0x20)), dict(pos=[], uv=[], nrm=[]))
        idx = np.array([r[0] for r in refs]); P = V[idx]
        n = np.sum(np.cross(P, np.roll(P, -1, axis=0)), axis=0); ln = np.linalg.norm(n)
        if ln < 1e-12: continue
        n /= ln
        uv = [[off[0] + r[1] * rep[0], 1 - (off[1] + r[2] * rep[1])] for r in refs]
        am = alpha_map(ob['texpath']) if ob['texpath'] else None
        if am is not None and clear_face(am, [[u, 1 - v] for u, v in uv]): dropped += 1; continue
        for k in range(1, len(refs) - 1):
            for j in (0, k, k + 1): g['pos'].append(P[j]); g['uv'].append(uv[j]); g['nrm'].append(n)

meshes = {}
for (node, mat, tex, two), g in groups.items():
    if not g["pos"]: continue
    pos = np.array(g['pos'], np.float32); nrm = np.array(g['nrm'], np.float32); uv = np.array(g['uv'], np.float32)
    uniq, inv = np.unique(np.concatenate([pos, nrm, uv], 1).round(5), axis=0, return_inverse=True)
    P, N, T = (uniq[:, a:b].astype(np.float32) for a, b in ((0, 3), (3, 6), (6, 8)))
    ind = inv.reshape(-1).astype(np.uint32 if len(uniq) > 65535 else np.uint16)
    at = {}
    for nm, arr, typ in (('POSITION', P, 'VEC3'), ('NORMAL', N, 'VEC3'), ('TEXCOORD_0', T, 'VEC2')):
        if nm == 'TEXCOORD_0' and not tex: continue
        acc = dict(bufferView=add_view(arr.tobytes(), 34962), componentType=5126, count=len(arr), type=typ)
        if nm == 'POSITION': acc.update(min=P.min(0).tolist(), max=P.max(0).tolist())
        accessors.append(acc); at[nm] = len(accessors) - 1
    accessors.append(dict(bufferView=add_view(ind.tobytes(), 34963), componentType=5125 if ind.dtype == np.uint32 else 5123, count=len(ind), type='SCALAR'))
    m = materials[mat]
    pbr = dict(baseColorFactor=[*m['rgb'], 1 - m['trans']], metallicFactor=0.0, roughnessFactor=0.7)
    gm = dict(pbrMetallicRoughness=pbr, doubleSided=True)
    if any(m['emis']): gm['emissiveFactor'] = [min(1, e) for e in m['emis']]
    if tex:
        t = texture_for(tex)
        if t:
            pbr['baseColorTexture'] = dict(index=t[0])
            if t[1]: gm['alphaMode'] = 'BLEND' if m['trans'] > 0 else 'MASK'
    if m['trans'] > 0: gm['alphaMode'] = 'BLEND'
    gl_mats.append(gm)
    meshes.setdefault(node, []).append(dict(attributes=at, indices=len(accessors) - 1, material=len(gl_mats) - 1))

names = sorted(meshes, key=lambda n: (n != 'static', n))
nodes = [dict(name=n, mesh=i) for i, n in enumerate(names)]
gltf = dict(asset=dict(version='2.0', generator='flightsim cockpit2gltf', copyright=CFG['copyright']),
            scene=0, scenes=[dict(nodes=list(range(len(nodes))))], nodes=nodes,
            meshes=[dict(name=n, primitives=meshes[n]) for n in names], materials=gl_mats, images=images, textures=textures,
            samplers=[dict(magFilter=9729, minFilter=9987, wrapS=10497, wrapT=10497)],
            accessors=accessors, bufferViews=views, buffers=[dict(uri='cockpit.bin', byteLength=len(buf))])
(OUT / 'cockpit.bin').write_bytes(buf)
(OUT / 'cockpit.gltf').write_text(json.dumps(gltf))

# ---- animations in glTF axes ----
out_anims = []
for a in used:
    M = np.array(a['matrix'], float) if 'matrix' in a else part_matrix(parts[a['part']])
    if 'axisObject' in a:
        P = next((axis_pts[(pi, a['axisObject'])] for pi in a.get('parts', [a['part']]) if (pi, a['axisObject']) in axis_pts), None)
        if P is None: continue
        c, ax = P[0], P[-1] - P[0]
    else:
        c = FG2GL @ (M @ np.array([*a['center'], 1.0]))[:3]
        ax = FG2GL @ (M[:3, :3] @ np.array(a['axis'], float))
    if np.linalg.norm(ax) < 1e-9: continue
    targets = [f"{pi}:{n}" for pi in a.get('parts', [a['part']]) for n in a['objects'] if f"{pi}:{n}" in meshes]
    if not targets: continue
    d = dict(type=a['type'], nodes=targets, property=a['property'], factor=a['factor'], offset=a['offset'],
             center=c.round(5).tolist(), axis=(ax / np.linalg.norm(ax)).round(6).tolist())
    for k in ('min', 'max', 'table'):
        if k in a: d[k] = a[k]
    out_anims.append(d)

# ---- screens: plane through the display part's points, oriented toward the pilot ----
screens = []
for name, pts in screen_pts.items():
    s = next(s for _, _, s in SCREENS if s['name'] == name)
    P = np.concatenate(pts); c = P.mean(0)
    _, _, vt = np.linalg.svd(P - c); u, v, n = vt
    if n @ np.array([0, 0, -1.0]) < 0: n = -n            # face aft, toward the crew
    # Screens are near square, so the fit's in-plane axes are arbitrary: take "up" from the airframe's vertical.
    up = np.array([0, 1.0, 0]) - n[1] * n; up /= np.linalg.norm(up)
    right = np.cross(up, n); right /= np.linalg.norm(right); up = np.cross(n, right)
    w = np.ptp((P - c) @ right) * s.get('scale', 0.9); h = np.ptp((P - c) @ up) * s.get('scale', 0.9)
    if s.get('square'): w = h = min(w, h)
    screens.append(dict(name=name, kind=s['kind'], center=(c + n * 0.004).round(5).tolist(), right=right.round(5).tolist(),
                        up=up.round(5).tolist(), width=round(float(w), 4), height=round(float(h), 4)))

(OUT / 'cockpit.json').write_text(json.dumps(dict(animations=out_anims, screens=screens), indent=1))
tri = sum(accessors[p['indices']]['count'] for ms in meshes.values() for p in ms) // 3
print(f'{dropped} fully transparent faces dropped')
print(f'{len(objs)} objects, {tri} triangles, {len(names) - 1} moving nodes, {len(out_anims)} animations, '
      f'{len(screens)} screens, {len(images)} images, bin {len(buf) / 1e6:.1f} MB')
for s in screens: print('  screen', s['name'], s['kind'], 'w %.3f h %.3f' % (s['width'], s['height']), 'at', s['center'])
