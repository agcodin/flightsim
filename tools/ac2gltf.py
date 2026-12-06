"""Converts a FlightGear aircraft (AC3D parts) into a glTF that Cesium can load.

usage: ac2gltf.py tools/aircraft_models.json <id>   (writes public/models/<id>/)

Cabin interior and FlightGear light-effect objects are dropped. Geometry is merged
per material, except landing gear, which stays a separate node so it can be hidden
when retracted. Output axes follow glTF (+Y up, +Z forward, +X left).
"""
import json, struct, sys, pathlib, re
import numpy as np
from PIL import Image
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from ac3d import read_ac

CFG = json.loads(pathlib.Path(sys.argv[1]).read_text())[sys.argv[2]]
SRC = pathlib.Path(__file__).resolve().parent.parent / CFG['src']
out_dir = pathlib.Path(__file__).resolve().parent.parent / 'public/models' / sys.argv[2]
out_dir.mkdir(parents=True, exist_ok=True)
materials, objs = [], []
for part_i, part in enumerate(CFG.get('parts') or json.loads((SRC / CFG.get('manifest', 'manifest.json')).read_text())):  # each part: AC file, offset in FG metres (x aft, y right, z up), texture lookup
    m, o = read_ac(SRC / part['ac'])
    base = len(materials); materials += m
    # Part transform in the FlightGear frame (x aft, y right, z up), applied in AC3D axes (x aft, y up, z left).
    if 'matrix' in part:
        Mfg = np.array(part['matrix'])
    else:
        dx, dy, dz = part.get('offset', (0, 0, 0)); Mfg = np.eye(4); Mfg[:3, 3] = (dx, dy, dz)
    A = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], float)  # AC3D -> FG
    Mac = np.linalg.inv(A) @ Mfg @ A
    for ob in o:
        ob['part'] = part_i
        ob['verts'] = ob['verts'] @ Mac[:3, :3].T + Mac[:3, 3]
        ob['surfs'] = [(f, mat + base, refs) for f, mat, refs in ob['surfs']]
        t = ob['tex']
        ob['texpath'] = None if not t else SRC / CFG.get('texDir', '') / CFG.get('texOverride', {}).get(t, part.get('tex', {}).get(t) or t)
    objs += o

INTERIOR_TEX = set(CFG.get('skipTex', []))
SKIP_NAME = re.compile(CFG.get('skip', '^$'), re.I)
GEAR = re.compile(CFG['gear'], re.I)
MAXTEX = CFG.get('maxTex', 2048)

def to_gltf(v):  # AC3D (x aft, y up, z left) -> glTF (x left, y up, z forward)
    return np.stack([v[:, 2], v[:, 1], -v[:, 0]], axis=1)

groups = {}  # (node, mat, tex, twosided) -> lists
kept = dropped = 0
for o in objs:
    if (o['tex'] in INTERIOR_TEX) or SKIP_NAME.match(o['name']):
        dropped += 1; continue
    kept += 1
    node = 'gear' if GEAR.match(o['name']) else 'body'
    V = to_gltf(o['verts'])
    rep, off = o['texrep'], o['texoff']
    for flags, mat, refs in o['surfs']:
        if flags & 0xF or len(refs) < 3:  # lines / closed lines
            continue
        smooth, two = bool(flags & 0x10), bool(flags & 0x20)
        key = (node, mat, o['texpath'], two)
        g = groups.setdefault(key, dict(pos=[], uv=[], nrm=[], smooth=[], vid=[]))
        idx = np.array([r[0] for r in refs])
        uv = np.array([[off[0] + r[1] * rep[0], 1 - (off[1] + r[2] * rep[1])] for r in refs])
        P = V[idx]
        n = np.cross(P[1] - P[0], P[2] - P[0])
        # Newell normal is robust for quads and n-gons.
        n = np.sum(np.cross(P, np.roll(P, -1, axis=0)), axis=0)
        ln = np.linalg.norm(n)
        if ln < 1e-12: continue
        n = n / ln
        for k in range(1, len(refs) - 1):  # fan triangulation
            for j in (0, k, k + 1):
                g['pos'].append(P[j]); g['uv'].append(uv[j]); g['nrm'].append(n)
                g['smooth'].append(smooth); g['vid'].append((id(o), int(idx[j])))

# AC3D winding is CCW, same as glTF after a proper rotation, so no flip is needed.
buf = bytearray(); views = []; accessors = []; meshes_by_node = {'body': [], 'gear': []}
gl_mats = []; images = []; textures = []; tex_index = {}

def add_view(data, target):
    while len(buf) % 4: buf.append(0)
    views.append(dict(buffer=0, byteOffset=len(buf), byteLength=len(data), target=target))
    buf.extend(data); return len(views) - 1

def texture_for(name):
    if name in tex_index: return tex_index[name]
    im = Image.open(name)
    im = im.convert('RGBA')
    if max(im.size) > MAXTEX: im = im.resize((min(MAXTEX, im.size[0]), min(MAXTEX, im.size[1])), Image.LANCZOS)
    a = np.asarray(im)[:, :, 3]
    has_alpha = (a < 250).mean() > 0.001
    base = re.sub(r'[^A-Za-z0-9]+', '_', pathlib.Path(name).stem)
    while (base + '.png') in [i['uri'] for i in images] or (base + '.jpg') in [i['uri'] for i in images]: base += '_'
    if has_alpha:
        fn = base + '.png'; im.save(out_dir / fn, optimize=True)
    else:
        fn = base + '.jpg'; im.convert('RGB').save(out_dir / fn, quality=88)
    images.append(dict(uri=fn)); textures.append(dict(source=len(images) - 1, sampler=0))
    tex_index[name] = (len(textures) - 1, has_alpha)
    return tex_index[name]

for (node, mat, tex, two), g in sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1], str(kv[0][2]), kv[0][3])):
    pos = np.array(g['pos'], dtype=np.float32); uv = np.array(g['uv'], dtype=np.float32)
    nrm = np.array(g['nrm'], dtype=np.float64); smooth = np.array(g['smooth'])
    # Smooth shading: average face normals per source vertex, but keep the face normal across sharp creases.
    vid = {}
    keys = np.array([vid.setdefault(k, len(vid)) for k in g['vid']])
    acc = np.zeros((len(vid), 3)); np.add.at(acc, keys[smooth], nrm[smooth])
    avg = acc[keys]; ln = np.linalg.norm(avg, axis=1, keepdims=True); avg = np.divide(avg, ln, out=np.zeros_like(avg), where=ln > 0)
    use = smooth & (np.sum(avg * nrm, axis=1) > np.cos(np.radians(50)))
    nrm[use] = avg[use]
    nrm = nrm.astype(np.float32)
    # Deduplicate identical vertices to build an index buffer.
    stacked = np.concatenate([pos, nrm, uv], axis=1)
    uniq, inv = np.unique(stacked.round(5), axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    P, N, T = uniq[:, :3].astype(np.float32), uniq[:, 3:6].astype(np.float32), uniq[:, 6:8].astype(np.float32)
    ind = inv.astype(np.uint32 if len(uniq) > 65535 else np.uint16)
    a = {}
    for nm, arr, typ in (('POSITION', P, 'VEC3'), ('NORMAL', N, 'VEC3'), ('TEXCOORD_0', T, 'VEC2')):
        if nm == 'TEXCOORD_0' and not tex: continue
        v = add_view(arr.tobytes(), 34962)
        acc_ = dict(bufferView=v, componentType=5126, count=len(arr), type=typ)
        if nm == 'POSITION': acc_.update(min=P.min(0).tolist(), max=P.max(0).tolist())
        accessors.append(acc_); a[nm] = len(accessors) - 1
    v = add_view(ind.tobytes(), 34963)
    accessors.append(dict(bufferView=v, componentType=5125 if ind.dtype == np.uint32 else 5123, count=len(ind), type='SCALAR'))
    m = materials[mat]
    pbr = dict(baseColorFactor=[*m['rgb'], 1 - m['trans']], metallicFactor=0.1, roughnessFactor=0.45)
    gm = dict(pbrMetallicRoughness=pbr, doubleSided=two)
    if tex:
        ti, alpha = texture_for(tex)
        pbr['baseColorTexture'] = dict(index=ti)
        if alpha: gm['alphaMode'] = 'BLEND' if m['trans'] > 0 or 'verre' in m['name'] or 'glass' in m['name'].lower() else 'MASK'
    if m['trans'] > 0: gm['alphaMode'] = 'BLEND'
    gl_mats.append(gm)
    meshes_by_node[node].append(dict(attributes=a, indices=len(accessors) - 1, material=len(gl_mats) - 1))

nodes = [dict(name='body', mesh=0), dict(name='gear', mesh=1)]
gltf = dict(asset=dict(version='2.0', generator='flightsim ac2gltf',
                       copyright=CFG['copyright']),
            scene=0, scenes=[dict(nodes=[0, 1])], nodes=nodes,
            meshes=[dict(name='body', primitives=meshes_by_node['body']), dict(name='gear', primitives=meshes_by_node['gear'])],
            materials=gl_mats, images=images, textures=textures,
            samplers=[dict(magFilter=9729, minFilter=9987, wrapS=10497, wrapT=10497)],
            accessors=accessors, bufferViews=views, buffers=[dict(uri='model.bin', byteLength=len(buf))])
(out_dir / 'model.bin').write_bytes(buf)
(out_dir / 'model.gltf').write_text(json.dumps(gltf))
gv = np.concatenate([to_gltf(o['verts']) for o in objs if GEAR.match(o['name']) and not SKIP_NAME.match(o['name']) and len(o['verts'])] or [np.zeros((1, 3))])
print('gear bottom y %.2f, gear z range %.2f..%.2f (glTF, m)' % (gv[:, 1].min(), gv[:, 2].min(), gv[:, 2].max()))
tri = sum(accessors[p['indices']]['count'] for ms in meshes_by_node.values() for p in ms) // 3
print(f'kept {kept} objects, dropped {dropped}, {tri} triangles, {len(gl_mats)} primitives, bin {len(buf)/1e6:.1f} MB, {len(images)} images')
