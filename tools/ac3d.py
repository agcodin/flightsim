"""Minimal AC3D (.ac) reader. Returns a flat list of mesh objects in world space."""
import numpy as np

def _rot(vals):
    return np.array(vals, dtype=np.float64).reshape(3, 3)

def read_ac(path):
    lines = open(path, encoding='latin-1').read().split('\n')
    i = 0
    materials = []
    while not lines[i].startswith('OBJECT'):
        if lines[i].startswith('MATERIAL'):
            t = lines[i].split()
            name = lines[i].split('"')[1]
            k = t.index('rgb'); rgb = [float(x) for x in t[k+1:k+4]]
            k = t.index('emis'); emis = [float(x) for x in t[k+1:k+4]]
            k = t.index('trans'); trans = float(t[k+1])
            materials.append(dict(name=name, rgb=rgb, emis=emis, trans=trans))
        i += 1
    out = []

    def parse_object(i, parent_m, parent_t, path):
        # lines[i] == 'OBJECT kind'
        i += 1
        name, tex, loc, rot = '', None, np.zeros(3), np.eye(3)
        texrep, texoff = (1.0, 1.0), (0.0, 0.0)
        verts, surfs = None, []
        while True:
            l = lines[i].strip()
            if l.startswith('name'): name = l.split('"')[1] if '"' in l else l[5:]
            elif l.startswith('texture'): tex = l.split('"')[1]
            elif l.startswith('texrep'): texrep = tuple(map(float, l.split()[1:3]))
            elif l.startswith('texoff'): texoff = tuple(map(float, l.split()[1:3]))
            elif l.startswith('loc'): loc = np.array(list(map(float, l.split()[1:4])))
            elif l.startswith('rot'): rot = _rot(list(map(float, l.split()[1:10])))
            elif l.startswith('numvert'):
                n = int(l.split()[1])
                verts = np.array([list(map(float, lines[i+1+k].split()[:3])) for k in range(n)])
                i += n
            elif l.startswith('numsurf'):
                n = int(l.split()[1]); i += 1
                for _ in range(n):
                    flags = int(lines[i].split()[1], 0); i += 1
                    mat = 0
                    while not lines[i].startswith('refs'):
                        if lines[i].startswith('mat'): mat = int(lines[i].split()[1])
                        i += 1
                    nr = int(lines[i].split()[1]); i += 1
                    refs = [lines[i+k].split() for k in range(nr)]
                    i += nr
                    surfs.append((flags, mat, [(int(r[0]), float(r[1]), float(r[2])) for r in refs]))
                continue
            elif l.startswith('kids'):
                nk = int(l.split()[1])
                # AC3D: child coords are relative to parent loc; rot applies to own verts.
                m = parent_m @ rot
                t = parent_t + parent_m @ loc
                if verts is not None and surfs:
                    out.append(dict(name=name, path=path + [name], tex=tex, texrep=texrep, texoff=texoff,
                                    verts=(verts @ m.T) + t, surfs=surfs))
                i += 1
                for _ in range(nk):
                    i = parse_object(i, m, t, path + [name])
                return i
            i += 1

    parse_object(i, np.eye(3), np.zeros(3), [])
    return materials, out
