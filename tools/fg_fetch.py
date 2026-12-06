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
    return p if p in files else None

def offsets(el):
    o = el.find('offsets')
    if o is None: return (0.0, 0.0, 0.0)
    v = [float((o.findtext(k) or '0').strip() or 0) for k in ('x-m', 'y-m', 'z-m')]
    for k in ('pitch-deg', 'heading-deg', 'roll-deg'):
        if abs(float((o.findtext(k) or '0').strip() or 0)) > 0.01:
            print('  ! rotation offset ignored', k)
    return tuple(v)

parts = []

def walk(xml_path, off, depth=0):
    try:
        root = ET.fromstring(re.sub(rb'<\?xml[^>]*\?>', b'', get(xml_path)))
    except ET.ParseError as e:
        print('  ! cannot parse', xml_path, e); return
    d = posixpath.dirname(xml_path)
    p = root.findtext('path')
    if p and p.strip().endswith('.ac'):
        ac = resolve(p, d)
        if ac and not skip.search(ac):
            parts.append(dict(ac=ac, offset=off)); print('  ' * depth + f'{ac}  {off}')
    for m in root.findall('model'):
        mp = m.findtext('path')
        if not mp: continue
        mp = mp.strip()
        if skip.search(mp) or skip.search(m.findtext('name') or ''): continue
        o = offsets(m)
        tot = tuple(a + b for a, b in zip(off, o))
        r = resolve(mp, d)
        if not r: print('  ' * depth + '  ? missing', mp); continue
        if r.endswith('.ac'):
            parts.append(dict(ac=r, offset=tot)); print('  ' * depth + f'{r}  {tot}')
        else:
            walk(r, tot, depth + 1)

walk(root_xml, (0.0, 0.0, 0.0))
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
print(len(parts), 'parts,', len(texs), 'textures')
