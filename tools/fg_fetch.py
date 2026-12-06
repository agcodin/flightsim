"""Downloads the exterior parts of a FlightGear aircraft from GitHub without cloning the repo.

Starting at a model XML it follows nested <model><path> entries, adds up their
<offsets> and writes a manifest of AC3D files plus the textures they use.

usage: fg_fetch.py owner/repo Aircraft/Name Models/root.xml out_dir [skip_regex] [--dry]
"""
import json, os, re, sys, pathlib, urllib.request, posixpath
import xml.etree.ElementTree as ET

repo, fg_prefix, root_xml, out = sys.argv[1:5]
skip = re.compile(sys.argv[5] if len(sys.argv) > 5 and not sys.argv[5].startswith('--') else r'^$', re.I)
dry = '--dry' in sys.argv
out = pathlib.Path(out); out.mkdir(parents=True, exist_ok=True)
RAW = f'https://raw.githubusercontent.com/{repo}/HEAD/'
tree = json.load(urllib.request.urlopen(f'https://api.github.com/repos/{repo}/git/trees/HEAD?recursive=1'))
files = {x['path'] for x in tree['tree'] if x['type'] == 'blob'}
by_base = {}
for f in files: by_base.setdefault(posixpath.basename(f).lower(), []).append(f)

def get(path):
    return urllib.request.urlopen(RAW + urllib.parse.quote(path)).read()

def resolve(path, base_dir):
    path = path.strip()
    if path.startswith('Aircraft/'):
        p = os.environ.get('FG_SUBDIR', '') + path.split('/', 2)[2]
    else:
        p = posixpath.normpath(posixpath.join(base_dir, path))
        if p not in files:  # FlightGear also resolves model paths from the aircraft's root folder
            p = os.environ.get('FG_SUBDIR', '') + posixpath.normpath(path)
    return p if p in files else None

import math
def num(el, k, d=0.0):
    t = el.findtext(k) if el is not None else None
    try: return float(t.strip()) if t and t.strip() else d
    except ValueError: return d

def rot(axis, deg):
    c, s_ = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    x, y, z = axis
    return [[c + x*x*(1-c), x*y*(1-c) - z*s_, x*z*(1-c) + y*s_, 0],
            [y*x*(1-c) + z*s_, c + y*y*(1-c), y*z*(1-c) - x*s_, 0],
            [z*x*(1-c) - y*s_, z*y*(1-c) + x*s_, c + z*z*(1-c), 0], [0, 0, 0, 1]]

def mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]

I4 = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]

def offsets(el):
    # FlightGear: v' = T * Rz(heading) * Rx(roll) * Ry(pitch) * v  (column vectors, FG frame x aft, y right, z up)
    o = el.find('offsets')
    if o is None: return I4
    T = [[1, 0, 0, num(o, 'x-m')], [0, 1, 0, num(o, 'y-m')], [0, 0, 1, num(o, 'z-m')], [0, 0, 0, 1]]
    R = mul(rot((0, 0, 1), num(o, 'heading-deg')), mul(rot((1, 0, 0), num(o, 'roll-deg')), rot((0, 1, 0), num(o, 'pitch-deg'))))
    return mul(T, R)

def anims(root):
    out = []
    for a in root.findall('animation'):
        t = (a.findtext('type') or '').strip()
        if t not in ('rotate', 'translate', 'knob', 'slider'): continue
        names = [n.text.strip() for n in a.findall('object-name') if n.text]
        pe = a.find('property')
        prop = (pe.text or '').strip() if pe is not None and pe.text else ''
        if pe is not None and pe.get('alias'):  # <property alias="/params/x"/> points into the file's <params>
            prop = (root.findtext(pe.get('alias').strip('/')) or '').strip()
        if not names or not prop: continue
        ax = a.find('axis'); c = a.find('center')
        d = dict(type='translate' if t in ('translate', 'slider') else 'rotate', objects=names, property=prop.lstrip('/'),
                 factor=num(a, 'factor', 1.0), offset=num(a, 'offset-deg', num(a, 'offset-m', 0.0)))
        for k in ('min-deg', 'max-deg', 'min-m', 'max-m', 'min', 'max'):
            if a.find(k) is not None: d[k.split('-')[0]] = num(a, k)
        if ax is not None and ax.findtext('object-name'):  # axis given by a two-point line object in the model
            d['axisObject'] = ax.findtext('object-name').strip(); d['center'] = [0, 0, 0]; d['axis'] = [0, 0, 0]
        elif ax is not None and ax.find('x1-m') is not None:
            p1 = [num(ax, 'x1-m'), num(ax, 'y1-m'), num(ax, 'z1-m')]; p2 = [num(ax, 'x2-m'), num(ax, 'y2-m'), num(ax, 'z2-m')]
            d['center'] = p1; d['axis'] = [p2[i] - p1[i] for i in range(3)]
        else:
            d['center'] = [num(c, 'x-m'), num(c, 'y-m'), num(c, 'z-m')]
            d['axis'] = [num(ax, 'x'), num(ax, 'y'), num(ax, 'z')] if ax is not None else [0, 0, 1]
        interp = a.find('interpolation')
        if interp is not None:
            d['table'] = [[num(e, 'ind'), num(e, 'dep')] for e in interp.findall('entry')]
        out.append(d)
    return out

parts = []
animations = []

def walk(xml_path, off, depth=0):
    try:
        root = ET.fromstring(re.sub(rb'<\?xml[^>]*\?>', b'', get(xml_path)))
    except ET.ParseError as e:
        print('  ! cannot parse', xml_path, e); return
    d = posixpath.dirname(xml_path)
    off = mul(off, offsets(root))  # a model file's own top-level <offsets> apply to everything in it
    first = len(parts)
    p = root.findtext('path')
    if p and p.strip().endswith('.ac'):
        ac = resolve(p, d)
        if ac and not skip.search(ac):
            parts.append(dict(ac=ac, matrix=off)); print('  ' * depth + f'{ac}')
    for m in root.findall('model'):
        mp = m.findtext('path')
        if not mp: continue
        mp = mp.strip()
        if skip.search(mp) or skip.search(m.findtext('name') or ''): continue
        tot = mul(off, offsets(m))
        r = resolve(mp, d)
        if not r: print('  ' * depth + '  ? missing', mp); continue
        if r.endswith('.ac'):
            parts.append(dict(ac=r, matrix=tot)); print('  ' * depth + f'{r}')
        else:
            walk(r, tot, depth + 1)
    # A file's animations can name objects in its own .ac or in any model it includes.
    if len(parts) > first:
        for a in anims(root):
            a['part'] = first; a['parts'] = list(range(first, len(parts))); a['matrix'] = off; animations.append(a)

walk(root_xml, I4)
if dry: sys.exit()

texs = set()
for part in parts:
    dst = out / part['ac']
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.exists(): dst.write_bytes(get(part['ac']))
    d = posixpath.dirname(part['ac'])
    for t in set(re.findall(rb'^texture "([^"]+)"', dst.read_bytes(), re.M)):
        t = t.decode('latin-1')
        cand = posixpath.normpath(posixpath.join(d, t))
        if cand not in files:
            alts = by_base.get(posixpath.basename(t).lower(), [])
            cand = alts[0] if alts else None
        part.setdefault('tex', {})[t] = cand
        if cand: texs.add(cand)
for t in sorted(texs):
    dst = out / t
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.exists(): dst.write_bytes(get(t))
(out / 'manifest.json').write_text(json.dumps(parts, indent=1))
(out / 'animations.json').write_text(json.dumps(animations, indent=1))
print(len(parts), 'parts,', len(texs), 'textures')
