"""FlightGear model XML helpers: <offsets> matrices and the animations we can reproduce.

As a script, writes the animations of one local model XML for a single-part model:
  fg_anims.py <model.xml> <out animations.json>
"""
import json, re, sys
import xml.etree.ElementTree as ET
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

def groups(root):
    """Any <animation> with a <name> makes a named group of its objects that later animations can target."""
    g = {}
    for a in root.findall('animation'):
        n = (a.findtext('name') or '').strip()
        objs = [o.text.strip() for o in a.findall('object-name') if o.text]
        if n and objs: g.setdefault(n, []).extend(o for o in objs if o != n)
    return g

def expand(names, g):
    """Leaf objects under the given names, with how many group levels each was reached through."""
    out = {}
    def go(n, d, seen):
        if n in seen: return
        if n not in out or out[n] > d: out[n] = d
        for c in g.get(n, []): go(c, d + 1, seen | {n})
    for n in names: go(n, 0, frozenset())
    return out

def anims(root):
    out = []
    G = groups(root)
    for a in root.findall('animation'):
        t = (a.findtext('type') or '').strip()
        if t not in ('rotate', 'translate', 'knob', 'slider', 'spin'): continue
        names = [n.text.strip() for n in a.findall('object-name') if n.text]
        pe = a.find('property')
        prop = (pe.text or '').strip() if pe is not None and pe.text else ''
        if pe is not None and pe.get('alias'):  # <property alias="/params/x"/> points into the file's <params>
            prop = (root.findtext(pe.get('alias').strip('/')) or '').strip()
        if not names or not prop: continue
        ax = a.find('axis'); c = a.find('center')
        depth = expand(names, G)
        d = dict(type='translate' if t in ('translate', 'slider') else 'spin' if t == 'spin' else 'rotate', objects=list(depth), depth=depth, property=prop.lstrip('/'),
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


if __name__ == '__main__':
    root = ET.fromstring(re.sub(rb'<\?xml[^>]*\?>', b'', open(sys.argv[1], 'rb').read()))
    out = anims(root)
    for a in out: a.update(part=0, parts=[0], matrix=offsets(root))
    json.dump(out, open(sys.argv[2], 'w'), indent=1)
    print(len(out), 'animations')
