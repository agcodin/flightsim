"""Builds traffic airliners from parameters in Blender and exports them as GLB.

usage: blender -b --factory-startup -P tools/blender/airliner.py -- [b737|a320|wide ...]
       (writes public/models/traffic/<name>.glb; no names builds all)

Everything is generated here: a lofted fuselage, airfoil-section wings with winglets, revolved
engine nacelles, pylons, a wing-body fairing and the landing gear. The livery (windows, cheatline,
belly, tail) is painted per face as vertex colour, so each aircraft is one mesh with one material:
one draw call per traffic aircraft.

Each model is built at true size in the sim frame (x forward, y left, z up) and then normalised
like tools/decimate.py's "align": 74.667 m long, nose at x = 30.863, wheels 5.74 m below the
origin. The traffic renderer scales that frame per type.
"""
import math, pathlib, sys
sys.path.insert(0, str(pathlib.Path(__file__).parent))
import bmesh
from mathutils import Matrix, Vector
from meshkit import Builder, lin, BODY

OUT = pathlib.Path(__file__).resolve().parents[2] / 'public/models/traffic'

WHITE, BELLY, NAVY, SKY, METAL, DARKM, WINDOW, FAN, WING = (
    '#f2f4f6', '#c4c9cf', '#1d3765', '#4f8fd6', '#aab1b9', '#5d636b', '#1a1f26', '#2a2d32', '#d3d7dc')
RUBBER = '#1b1c1e'
# Livery slots: faces painted with these exact linear colours are recoloured per airline by the
# traffic shader (src/traffic/livery.ts). Every other colour is final.
M_BODY, M_BELLY, M_CHEAT1, M_CHEAT2, M_TAIL, M_ENGINE, M_WINDOW = (
    (1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 0), (0, 1, 1), (0.5, 0.5, 0))


class Plane(Builder):
    def paint(self, faces, color):
        c = (*color, 1.0) if isinstance(color, tuple) else lin(color)
        for f in faces:
            f.material_index = BODY
            for l in f.loops:
                l[self.col] = c

    def grid(self, rings, closed=True, smooth=True):
        """Faces between consecutive rings of vertices (each ring a list, all the same length)."""
        out = []
        n = len(rings[0])
        for i in range(len(rings) - 1):
            a, b = rings[i], rings[i + 1]
            row = []
            for k in range(n if closed else n - 1):
                k2 = (k + 1) % n
                f = self.bm.faces.new((a[k], a[k2], b[k2], b[k]))
                f.smooth = smooth
                row.append(f)
            out.append(row)
        return out

    def cap(self, ring, tip=None, smooth=False):
        """Closes a ring with a fan to a tip point, or with one flat face."""
        if tip is None:
            f = self.bm.faces.new(ring)
            f.smooth = smooth
            return [f]
        t = self.bm.verts.new(tip)
        fs = []
        for k in range(len(ring)):
            f = self.bm.faces.new((ring[k], ring[(k + 1) % len(ring)], t))
            f.smooth = smooth
            fs.append(f)
        return fs


# ------------------------------------------------------------------ geometry pieces
def fuselage(p, P):
    """Rings along x. Returns the faces with their station index and angle for painting."""
    L, R, H = P['length'], P['radius'], P['height_ratio']
    ln, lt = P['nose_len'], P['tail_len']
    N = 32                       # around: 11.25 degrees per segment
    pitch = P['window_pitch']
    xs = [0.0]
    # Dense at the nose, one station per window pitch over the cabin, coarser over the tail cone.
    for i in range(1, 18):
        xs.append(ln * (1 - math.cos(i / 17 * math.pi / 2)) ** 1.0)
    # Fine stations over the cockpit so the window frames land on face edges.
    cx0, cx1 = P['cockpit_x']
    xs += [cx0 - 0.3 + 0.12 * i for i in range(int((cx1 - cx0 + 0.6) / 0.12) + 1)]
    x = ln
    while x < L - lt:
        x += pitch
        xs.append(min(x, L - lt))
    for i in range(1, 15):
        xs.append(L - lt + lt * i / 14)
    xs = sorted(set(round(v, 4) for v in xs))

    def section(x):
        if x < ln:
            t = x / ln
            r = R * (1 - (1 - t) ** 2.3) ** 0.5
            zc = -R * P['nose_droop'] * (1 - t) ** 2
        elif x > L - lt:
            s = (x - (L - lt)) / lt
            r = R * (1 - (1 - P['tail_end']) * s ** 1.25)
            zc = R * P['upsweep'] * s ** 1.6
        else:
            r, zc = R, 0.0
        return r, zc

    rings = []
    for x in xs[1:]:
        r, zc = section(x)
        ring = []
        for k in range(N):
            th = 2 * math.pi * k / N
            ring.append(p.bm.verts.new((-x, r * math.sin(th), zc + r * H * math.cos(th))))
        rings.append(ring)
    rows = p.grid(rings)
    nose = p.cap(rings[0], (0.0, 0.0, -R * P['nose_droop']), smooth=True)
    tail = p.cap(rings[-1], None)
    p.paint(nose, M_BODY)
    p.paint(tail, DARKM)
    # Livery per face from its station (x) and angle round the fuselage (0 = top, 180 = bottom).
    win_lo, win_hi = P['window_band']
    for i, row in enumerate(rows):
        x0, x1 = xs[i + 1], xs[i + 2]
        xm = (x0 + x1) / 2
        cabin_i = int((xm - ln) / pitch)
        for k, f in enumerate(row):
            ang = abs(((k + 0.5) * 360 / N + 180) % 360 - 180)
            c = M_BODY
            if ang > 123.75:
                c = M_BELLY
            elif P['cheat'][0] <= ang < P['cheat'][1] and xm > ln * 0.45:
                c = M_CHEAT1
            elif P['cheat2'][0] <= ang < P['cheat2'][1] and xm > ln * 0.6:
                c = M_CHEAT2
            # Cabin windows: every other station in one row of segments.
            if win_lo <= ang < win_hi and P['win_from'] < xm < L - P['win_to_end'] and cabin_i % 2 == 0 \
                    and not any(a <= xm <= b for a, b in P['doors']):
                c = M_WINDOW
            # Cockpit windows: a band over the top of the nose, split by posts.
            # Cockpit: windshield panels (a row higher), then two side windows, with frames between.
            u = (xm - cx0) / (cx1 - cx0)
            if 0 <= u <= 1 and 33.75 <= ang < 56.25 and not (0.36 < u < 0.44 or 0.78 < u < 0.86):
                c = WINDOW
            if 0 <= u <= 0.36 and 22.5 <= ang < 33.75:
                c = WINDOW
            p.paint([f], c)
    return section


def airfoil(n=9):
    """Chordwise points (u from 0 at the leading edge to 1 at the trailing edge) with thickness factors."""
    us = [0.5 * (1 - math.cos(math.pi * i / n)) for i in range(n + 1)]
    th = lambda u: 5 * (0.2969 * math.sqrt(u) - 0.126 * u - 0.3516 * u ** 2 + 0.2843 * u ** 3 - 0.1036 * u ** 4)
    upper = [(u, th(u) + 0.25 * math.sin(math.pi * u) * 0.12) for u in us]
    lower = [(u, -th(u) + 0.25 * math.sin(math.pi * u) * 0.12) for u in reversed(us[1:-1])]
    return upper + lower      # loop: LE -> TE over the top, back under to just behind the LE


def loft(p, sections, color_fn, close_tip=True, close_root=True):
    """
    sections: [(le (x,y,z), chord, thickness, chord_dir, up)], chord_dir pointing from LE to TE and
    `up` the profile's thickness direction. color_fn(u, s) gives the colour of a face at chord
    position u (0..1) and span fraction s.
    """
    prof = airfoil()
    rings = []
    for le, c, t, cd, up in sections:
        le, cd, up = Vector(le), Vector(cd).normalized(), Vector(up).normalized()
        rings.append([p.bm.verts.new(le + cd * (u * c) + up * (z * t * c)) for u, z in prof])
    rows = p.grid(rings)
    n = len(prof)
    for i, row in enumerate(rows):
        for k, f in enumerate(row):
            u = (prof[k][0] + prof[(k + 1) % n][0]) / 2
            p.paint([f], color_fn(u, (i + 0.5) / len(rows)))
        # Sharp trailing edge and leading edge read better unsmoothed at this resolution.
    if close_tip:
        p.paint(p.cap(rings[-1]), color_fn(0.5, 1))
    if close_root:
        p.paint(p.cap(list(reversed(rings[0]))), color_fn(0.5, 0))
    return rings


def revolve(p, axis_pt, profile, color_fn, n=24, flip=False):
    """Surface of revolution about an axis along x: profile [(dx, r)], dx measured aft (negative x)."""
    ax = Vector(axis_pt)
    rings = []
    for dx, r in profile:
        rings.append([p.bm.verts.new(ax + Vector((-dx, r * math.sin(2 * math.pi * k / n), r * math.cos(2 * math.pi * k / n)))) for k in range(n)])
    if flip:
        rings = [list(reversed(r)) for r in rings]
    rows = p.grid(rings)
    for i, row in enumerate(rows):
        p.paint(row, color_fn(i, len(rows)))
    return rings


def engine(p, P, side):
    e = P['engine']
    x, y, z = e['x'], side * e['y'], e['z']
    rmax, length = e['radius'], e['length']
    # Outer cowl from the inlet lip back to the nozzle, then the core and exhaust plug.
    outer = [(0, rmax * 0.86), (0.08, rmax * 0.97), (0.3, rmax), (length * 0.55, rmax * 0.98), (length * 0.78, rmax * 0.82), (length * 0.8, rmax * 0.7)]
    revolve(p, (x, y, z), outer, lambda i, n: METAL if i == 0 else M_ENGINE)
    inner = [(0, rmax * 0.86), (0.25, rmax * 0.8)]
    revolve(p, (x, y, z), inner, lambda i, n: DARKM, flip=True)
    fan = p.cap([p.bm.verts.new(Vector((x - 0.25, y, z)) + Vector((0, rmax * 0.8 * math.sin(2 * math.pi * k / 24), rmax * 0.8 * math.cos(2 * math.pi * k / 24)))) for k in range(24)])
    for f in fan:
        f.normal_flip()
    p.paint(fan, FAN)
    p.paint(p.cap([p.bm.verts.new(Vector((x - 0.27, y, z)) + Vector((0, 0.22 * rmax * math.sin(2 * math.pi * k / 12), 0.22 * rmax * math.cos(2 * math.pi * k / 12)))) for k in range(12)],
                  (x - 0.05, y, z)), METAL)                                                    # spinner
    core = [(length * 0.8, rmax * 0.62), (length * 0.95, rmax * 0.5), (length * 1.05, rmax * 0.3)]
    revolve(p, (x, y, z), core, lambda i, n: DARKM)
    plug_r = revolve(p, (x, y, z), [(length * 1.05, rmax * 0.3), (length * 1.2, rmax * 0.08)], lambda i, n: METAL)
    p.paint(p.cap(plug_r[-1], (x - length * 1.25, y, z)), METAL)
    # Pylon: a thin airfoil from the nacelle top up and back into the wing underside.
    wy = side * e['y']
    wing_z, wing_le = P['wing_z_at'](abs(wy)), P['wing_le_at'](abs(wy))
    top = z + rmax * 0.9
    secs = []
    for frac in (0.0, 1.0):
        zz = top + (wing_z - top + 0.1) * frac
        le_x = x - 0.6 - frac * (x - 0.6 - wing_le)
        chord = length * 0.85 - frac * 0.4 * length
        secs.append(((le_x, wy, zz), chord, 0.1, (-1, 0, 0), (0, 1, 0)))
    loft(p, secs, lambda u, s: WHITE)


def gear(p, P):
    g = P['gear']
    gz = -g['center_h']                     # ground, below the fuselage centreline
    wr = g['wheel_r']
    # Main gear: strut, axle, two wheels each side.
    for side in (1, -1):
        y = side * g['main_y']
        top = P['wing_z_at'](g['main_y']) - 0.1
        p.cyl(0.13, top - (gz + wr), (-g['main_x'], y, (top + gz + wr) / 2), METAL, seg=10)
        axles = g.get('axles', 1)
        xs = [g['main_x'] + (a - (axles - 1) / 2) * wr * 2.15 for a in range(axles)]
        if axles > 1:   # bogie beam
            p.box((xs[-1] - xs[0] + 0.4, 0.25, 0.25), (-g['main_x'], y, gz + wr), DARKM, bevel=0.05)
        for ax in xs:
            p.cyl(0.08, g['wheel_gap'] + 0.2, (-ax, y, gz + wr), DARKM, axis='y', seg=8)
            for k in (1, -1):
                wy = y + k * g['wheel_gap'] / 2
                p.cyl(wr, g['wheel_w'], (-ax, wy, gz + wr), RUBBER, axis='y', seg=16, bevel=0.05)
                p.cyl(wr * 0.55, g['wheel_w'] + 0.02, (-ax, wy, gz + wr), METAL, axis='y', seg=12, smooth=False)
    # Nose gear.
    r, zc = P['section'](g['nose_x'])
    nz = zc - r * P['height_ratio'] * 0.9
    nr = g['nose_r']
    p.cyl(0.09, nz - (gz + nr), (-g['nose_x'], 0, (nz + gz + nr) / 2), METAL, seg=10)
    for k in (1, -1):
        p.cyl(nr, 0.22, (-g['nose_x'], k * 0.2, gz + nr), RUBBER, axis='y', seg=14, bevel=0.03)


def fairing(p, P):
    """Wing-body fairing: a stretched half-ellipsoid under the wing root."""
    f = P['fairing']
    before = set(p.bm.faces)
    res = bmesh.ops.create_uvsphere(p.bm, u_segments=24, v_segments=12, radius=1.0)
    bmesh.ops.scale(p.bm, vec=Vector((f['len'] / 2, P['radius'] * f['width'], f['depth'])), verts=res['verts'])
    bmesh.ops.translate(p.bm, vec=Vector((-f['x'], 0, f['z'])), verts=res['verts'])
    faces = [x for x in p.bm.faces if x not in before]
    for x in faces:
        x.smooth = True
    p.paint(faces, M_BELLY)


# ------------------------------------------------------------------ the aircraft
def build(name, P):
    p = Plane()
    P['section'] = section = fuselage(p, P)
    W = P['wing']
    sweep, dih = math.radians(W['sweep']), math.radians(W['dihedral'])
    root_le_x, root_z = W['root_x'], W['root_z']
    half = W['span'] / 2

    def wing_le_at(y):
        return -(root_le_x + y * math.tan(sweep))

    def wing_z_at(y):
        return root_z + y * math.tan(dih)
    P['wing_le_at'], P['wing_z_at'] = wing_le_at, wing_z_at

    def chord_at(y):
        # Straight trailing edge inboard of the kink (the yehudi), tapering outboard.
        k = W['kink'] * half
        if y <= k:
            te_root = root_le_x + W['root_chord']
            te_kink = root_le_x + k * math.tan(sweep) + W['kink_chord']
            te = te_root + (te_kink - te_root) * (y / k)
            return te - (root_le_x + y * math.tan(sweep))
        s = (y - k) / (half - k)
        return W['kink_chord'] + (W['tip_chord'] - W['kink_chord']) * s

    def wing_color(u, s):
        if u < 0.12:
            return METAL
        if u > 0.8:
            return '#bfc4ca'
        return WING
    for side in (1, -1):
        secs = []
        for y in [0, W['kink'] * half * 0.5, W['kink'] * half, half * 0.7, half * 0.9, half]:
            t = W['t_root'] + (W['t_tip'] - W['t_root']) * (y / half)
            secs.append(((wing_le_at(y), side * y, wing_z_at(y)), chord_at(y), t, (-1, 0, 0), (0, 0, 1)))
        # Winglet: the tip section turned upward in a few steps.
        tip_le, tip_c = Vector(secs[-1][0]), chord_at(half)
        wl = W['winglet']
        if wl:
            for i, ang in enumerate((25, 60, 82), 1):
                a = math.radians(ang)
                le = tip_le + Vector((-wl['sweep_x'] * i / 3, side * 0.35 * math.cos(a) * i / 1.5, wl['height'] * (i / 3) * math.sin(a) / math.sin(math.radians(82))))
                c = tip_c * (1 - (1 - wl['tip_chord_ratio']) * i / 3)
                secs.append((tuple(le), c, 0.09, (-1, 0, 0), (0, -side * math.sin(a), math.cos(a))))
        loft(p, secs, lambda u, s: wing_color(u, s) if s < 0.83 or not wl else M_TAIL)
        engine(p, P, side)

    # Horizontal stabiliser.
    T = P['htail']
    for side in (1, -1):
        hs, hsw = T['span'] / 2, math.radians(T['sweep'])
        secs = []
        for y in (0, hs):
            c = T['root_chord'] + (T['tip_chord'] - T['root_chord']) * (y / hs)
            secs.append(((-(T['x'] + y * math.tan(hsw)), side * y, T['z'] + y * math.tan(math.radians(T['dihedral']))), c, 0.1, (-1, 0, 0), (0, 0, 1)))
        loft(p, secs, lambda u, s: METAL if u < 0.1 else WING)
    # Fin: sections stacked upward, thickness across y.
    F = P['fin']
    fsw = math.radians(F['sweep'])
    secs = []
    for h in (0, F['height'] * 0.5, F['height']):
        c = F['root_chord'] + (F['tip_chord'] - F['root_chord']) * (h / F['height'])
        secs.append(((-(F['x'] + h * math.tan(fsw)), 0, F['z'] + h), c, 0.1, (-1, 0, 0), (0, 1, 0)))
    loft(p, secs, lambda u, s: M_TAIL)
    # Dorsal fillet ahead of the fin.
    df = F['dorsal']
    loft(p, [((-(F['x'] - df), 0, F['z'] - 0.05), df + 0.5, 0.25, (-1, 0, 0.0), (0, 1, 0)),
             ((-(F['x'] - 0.3), 0, F['z'] + F['height'] * 0.18), 1.2, 0.2, (-1, 0, 0), (0, 1, 0))], lambda u, s: M_TAIL)

    fairing(p, P)
    gear(p, P)

    # Normalise to the shared traffic frame (see tools/decimate.py align).
    def align(bm):
        lo = Vector((min(v.co.x for v in bm.verts), min(v.co.y for v in bm.verts), min(v.co.z for v in bm.verts)))
        hi = Vector((max(v.co.x for v in bm.verts), max(v.co.y for v in bm.verts), max(v.co.z for v in bm.verts)))
        k = 74.667 / (hi.x - lo.x)
        for v in bm.verts:
            v.co = Vector(((v.co.x - hi.x) * k + 30.863, v.co.y * k, (v.co.z - lo.z) * k - 5.74))
        tip = max(bm.verts, key=lambda v: v.co.y).co
        # Fin box in glTF axes (y up = frame z, z forward = frame x), for the shader's tail patterns.
        fx = lambda x: (x - hi.x) * k + 30.863
        fz = lambda z: (z - lo.z) * k - 5.74
        print(f'{name}: fin y {fz(F["z"]):.2f} {fz(F["z"] + F["height"]):.2f} z {fx(-F["x"]):.2f} {fx(-(F["x"] + F["root_chord"] + F["height"] * math.tan(fsw))):.2f}')
        print(f'{name}: scale {k:.3f}, real length {hi.x - lo.x:.2f} m, left wingtip at x {tip.x:.1f} y {tip.y:.1f} z {tip.z:.1f}')
    p.export(OUT / f'{name}.glb', pre=align)


B737 = dict(
    length=39.5, radius=1.88, height_ratio=1.06, nose_len=6.2, tail_len=9.5, nose_droop=0.32, upsweep=0.62, tail_end=0.12,
    window_pitch=0.508, window_band=(67.5, 78.75), win_from=7.8, win_to_end=10.0, doors=[(5.6, 7.3), (17.3, 18.2), (31.4, 32.4)],
    cheat=(90, 101.25), cheat2=(101.25, 112.5), cockpit_x=(3.0, 4.5),
    wing=dict(span=34.3, sweep=25, dihedral=6, root_x=13.0, root_z=-1.25, root_chord=7.6, kink=0.33, kink_chord=4.6, tip_chord=1.25,
              t_root=0.15, t_tip=0.1, winglet=dict(height=2.4, sweep_x=1.2, tip_chord_ratio=0.45)),
    engine=dict(x=-11.3, y=4.9, z=-2.05, radius=1.03, length=3.6),
    htail=dict(span=14.4, sweep=30, dihedral=7, x=34.2, z=0.75, root_chord=3.9, tip_chord=1.1),
    fin=dict(x=31.0, z=1.75, height=6.4, sweep=35, root_chord=6.2, tip_chord=1.8, band=(0.25, 0.4), dorsal=4.5),
    fairing=dict(x=16.6, z=-1.35, len=12.5, width=1.0, depth=0.95),
    gear=dict(main_x=19.8, main_y=2.86, wheel_r=0.56, wheel_w=0.36, wheel_gap=0.85, nose_x=4.8, nose_r=0.34, center_h=3.45),
)

A320 = dict(
    B737, length=37.57, radius=1.98, height_ratio=1.03, nose_len=6.0, tail_len=9.0, nose_droop=0.28, upsweep=0.58,
    doors=[(5.3, 6.9), (31.0, 32.0)], cockpit_x=(2.9, 4.4), win_from=7.4,
    wing=dict(span=34.1, sweep=25, dihedral=5.1, root_x=12.6, root_z=-1.4, root_chord=7.2, kink=0.34, kink_chord=4.3, tip_chord=1.5,
              t_root=0.15, t_tip=0.1, winglet=dict(height=2.4, sweep_x=1.4, tip_chord_ratio=0.4)),
    engine=dict(x=-10.6, y=5.75, z=-2.35, radius=1.12, length=4.1),
    htail=dict(span=12.45, sweep=29, dihedral=6, x=32.4, z=0.8, root_chord=3.9, tip_chord=1.3),
    fin=dict(x=29.0, z=1.85, height=5.9, sweep=34, root_chord=6.0, tip_chord=2.1, band=(0.25, 0.4), dorsal=2.5),
    fairing=dict(x=15.8, z=-1.5, len=12.0, width=1.0, depth=0.95),
    gear=dict(main_x=18.4, main_y=3.8, wheel_r=0.59, wheel_w=0.38, wheel_gap=0.9, nose_x=5.1, nose_r=0.38, center_h=4.05),
)

WIDE = dict(
    B737, length=73.9, radius=3.1, height_ratio=1.04, nose_len=10.5, tail_len=17.0, nose_droop=0.3, upsweep=0.52, tail_end=0.1,
    window_pitch=0.533, window_band=(67.5, 75.0), win_from=11.5, win_to_end=17.5, doors=[(9.5, 11.0), (21, 22.2), (33.5, 34.7), (50.5, 51.7), (62.5, 63.7)],
    cockpit_x=(5.0, 7.2),
    wing=dict(span=64.8, sweep=31.6, dihedral=6, root_x=25.0, root_z=-2.1, root_chord=13.5, kink=0.3, kink_chord=8.2, tip_chord=2.0,
              t_root=0.14, t_tip=0.09, winglet=None),
    engine=dict(x=-21.0, y=9.7, z=-3.5, radius=1.85, length=7.3),
    htail=dict(span=21.5, sweep=35, dihedral=7, x=64.0, z=1.2, root_chord=6.8, tip_chord=2.2),
    fin=dict(x=58.6, z=2.8, height=9.4, sweep=40, root_chord=10.0, tip_chord=3.0, band=(0.25, 0.4), dorsal=6.0),
    fairing=dict(x=31.5, z=-2.4, len=24.0, width=1.0, depth=1.5),
    gear=dict(main_x=38.0, main_y=5.5, wheel_r=0.72, wheel_w=0.5, wheel_gap=1.4, nose_x=8.0, nose_r=0.5, center_h=6.2, axles=3),
)

MODELS = {'b737': B737, 'a320': A320, 'airliner': WIDE}
names = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
for n in (names or MODELS):
    build(n, dict(MODELS[n]))
