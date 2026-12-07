"""Builds the airport ground vehicles and jet bridge parts in Blender and exports them as GLB.

usage: blender -b -P tools/blender/gse_models.py        (writes public/models/gse/*.glb)

All geometry is made here from boxes, cylinders and extruded profiles, so these models are our
own work. Each model uses at most three materials: painted body (colour per vertex), glass and an
emissive lamp, which keeps each one to a few draw calls.

Models are built in the sim's vehicle frame (x forward, y left, z up, metres) and rotated to
Blender's front view (forward -Y) before export, so the glTF has +Z forward, +X left, +Y up like
the aircraft models.
"""
import math, pathlib
import bpy, bmesh
from mathutils import Matrix, Vector

OUT = pathlib.Path(__file__).resolve().parents[2] / 'public/models/gse'
OUT.mkdir(parents=True, exist_ok=True)

def lin(c):  # sRGB hex -> linear RGBA
    c = c.lstrip('#')
    v = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4) for x in v) + (1.0,)

YELLOW, BLACK, DARK, GREY, LIGHT, WHITE = '#e8b30f', '#16181b', '#2c3036', '#5d636b', '#aab0b8', '#eef0f2'
RUBBER, STEEL, RED, BLUE, ORANGE = '#1b1c1e', '#8c9299', '#c3262d', '#24578f', '#f28c1a'
BODY, GLASS, LAMP = 0, 1, 2


class Builder:
    def __init__(self):
        self.bm = bmesh.new()
        self.col = self.bm.loops.layers.float_color.new('Col')

    def _new(self, before):
        return [f for f in self.bm.faces if f not in before]

    def _finish(self, faces, color, mat, smooth=False):
        c = lin(color)
        for f in faces:
            f.material_index = mat
            f.smooth = smooth
            for l in f.loops:
                l[self.col] = c
        return faces

    def box(self, size, at, color, mat=BODY, bevel=0.04, rot=None):
        before = set(self.bm.faces)
        r = bmesh.ops.create_cube(self.bm, size=1.0)
        vs = r['verts']
        bmesh.ops.scale(self.bm, vec=Vector(size), verts=vs)
        if bevel > 0:
            es = list({e for v in vs for e in v.link_edges})
            bmesh.ops.bevel(self.bm, geom=vs + es, offset=min(bevel, min(size) * 0.45), segments=2, affect='EDGES', profile=0.5)
        faces = self._new(before)
        vs = list({v for f in faces for v in f.verts})
        if rot is not None:
            bmesh.ops.rotate(self.bm, verts=vs, cent=Vector((0, 0, 0)), matrix=rot)
        bmesh.ops.translate(self.bm, vec=Vector(at), verts=vs)
        return self._finish(faces, color, mat)

    def cyl(self, r, length, at, color, axis='z', mat=BODY, seg=20, r2=None, scale=(1, 1, 1), bevel=0.0, smooth=True):
        before = set(self.bm.faces)
        res = bmesh.ops.create_cone(self.bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=length)
        vs = res['verts']
        bmesh.ops.scale(self.bm, vec=Vector(scale), verts=vs)
        if bevel > 0:
            es = [e for e in {e for v in vs for e in v.link_edges} if len(e.link_faces) == 2 and e.calc_face_angle(0) > 0.9]
            bmesh.ops.bevel(self.bm, geom=es, offset=bevel, segments=2, affect='EDGES', profile=0.5)
        faces = self._new(before)
        vs = list({v for f in faces for v in f.verts})
        if axis == 'x':
            bmesh.ops.rotate(self.bm, verts=vs, cent=Vector(), matrix=Matrix.Rotation(math.pi / 2, 3, 'Y'))
        elif axis == 'y':
            bmesh.ops.rotate(self.bm, verts=vs, cent=Vector(), matrix=Matrix.Rotation(math.pi / 2, 3, 'X'))
        bmesh.ops.translate(self.bm, vec=Vector(at), verts=vs)
        self._finish(faces, color, mat)
        # Smooth the curved sides only; caps stay flat.
        ax = {'x': Vector((1, 0, 0)), 'y': Vector((0, 1, 0)), 'z': Vector((0, 0, 1))}[axis]
        for f in faces:
            f.smooth = smooth and abs(f.normal.dot(ax)) < 0.7
        return faces

    def prism(self, profile, width, color, y=0.0, mat=BODY):
        """Extrudes a side profile [(x, z), ...] (counter-clockwise seen from the left) across y."""
        before = set(self.bm.faces)
        hw = width / 2
        left = [self.bm.verts.new((x, y + hw, z)) for x, z in profile]
        right = [self.bm.verts.new((x, y - hw, z)) for x, z in profile]
        self.bm.faces.new(left)
        self.bm.faces.new(list(reversed(right)))
        n = len(profile)
        for i in range(n):
            j = (i + 1) % n
            self.bm.faces.new((left[j], left[i], right[i], right[j]))
        faces = self._new(before)
        bmesh.ops.recalc_face_normals(self.bm, faces=faces)
        return self._finish(faces, color, mat)

    def wheel(self, x, y, r, w, hub=GREY):
        """Tyre with a rounded shoulder and a hub on the outer face."""
        self.cyl(r, w, (x, y, r), RUBBER, axis='y', seg=22, bevel=min(0.08, r * 0.2))
        side = 1 if y > 0 else -1
        self.cyl(r * 0.55, 0.04, (x, y + side * (w / 2 + 0.005), r), hub, axis='y', seg=16, smooth=False)
        self.cyl(r * 0.18, 0.06, (x, y + side * (w / 2 + 0.03), r), STEEL, axis='y', seg=10, smooth=False)

    def stripes(self, x0, x1, y, z, h, n, axis='x', depth=0.02):
        """Black and yellow hazard stripes along x (or y) on a face at y (or x)."""
        step = (x1 - x0) / n
        for i in range(n):
            c = YELLOW if i % 2 == 0 else BLACK
            mid = x0 + step * (i + 0.5)
            if axis == 'x':
                self.box((step, depth, h), (mid, y, z), c, bevel=0)
            else:
                self.box((depth, step, h), (y, mid, z), c, bevel=0)

    def export(self, name):
        # Sim frame (x fwd, y left) -> Blender front view (forward -Y, left +X).
        bmesh.ops.rotate(self.bm, verts=self.bm.verts, cent=Vector(), matrix=Matrix.Rotation(-math.pi / 2, 3, 'Z'))
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=0.0005)
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        ob = bpy.data.objects.new(name, me)
        for m in materials():
            me.materials.append(m)
        bpy.context.scene.collection.objects.link(ob)
        for o in bpy.context.scene.objects:
            o.select_set(o == ob)
        bpy.context.view_layer.objects.active = ob
        # Drop materials no face uses, so the GLB has no empty primitives.
        used = {p.material_index for p in me.polygons}
        bpy.ops.export_scene.gltf(filepath=str(OUT / f'{name}.glb'), export_format='GLB', use_selection=True, export_yup=True,
                                  export_apply=True, export_vertex_color='MATERIAL', export_all_vertex_colors=False)
        print(f'{name}: {len(me.polygons)} faces, materials {sorted(used)}')
        bpy.data.objects.remove(ob)


_mats = None
def materials():
    global _mats
    if _mats:
        return _mats
    def make(name, base=None, rough=0.55, metal=0.0, emit=None, vcol=False):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        p = nt.nodes.get('Principled BSDF')
        p.inputs['Roughness'].default_value = rough
        p.inputs['Metallic'].default_value = metal
        if base:
            p.inputs['Base Color'].default_value = base
        if vcol:
            a = nt.nodes.new('ShaderNodeVertexColor')
            a.layer_name = 'Col'
            nt.links.new(a.outputs['Color'], p.inputs['Base Color'])
        if emit:
            p.inputs['Emission Color'].default_value = emit
            p.inputs['Emission Strength'].default_value = 1.0
        return m
    _mats = [make('Body', rough=0.5, metal=0.05, vcol=True),
             make('Glass', base=(0.03, 0.05, 0.07, 1), rough=0.08, metal=0.7),
             make('Lamp', base=(1, 0.75, 0.3, 1), rough=0.3, emit=(1, 0.55, 0.12, 1))]
    return _mats


def cab(b, x0, x1, y0, y1, z0, z1, roof=YELLOW, frame=DARK, post=0.09):
    """Enclosed cab: dark frame, glass all round, painted roof."""
    cx, cy, w, d = (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0
    b.box((w - 0.06, d - 0.06, z1 - z0 - 0.1), (cx, cy, (z0 + z1) / 2 - 0.05), '#000000', mat=GLASS, bevel=0.02)
    for px in (x0 + post / 2, x1 - post / 2):
        for py in (y0 + post / 2, y1 - post / 2):
            b.box((post, post, z1 - z0), (px, py, (z0 + z1) / 2), frame, bevel=0.01)
    b.box((w + 0.12, d + 0.12, 0.12), (cx, cy, z1 + 0.04), roof, bevel=0.04)
    b.box((w + 0.02, d + 0.02, 0.22), (cx, cy, z0 + 0.11), frame, bevel=0.02)


def beacon(b, x, y, z):
    b.cyl(0.07, 0.06, (x, y, z + 0.03), BLACK, seg=12, smooth=False)
    b.cyl(0.09, 0.14, (x, y, z + 0.13), '#000000', mat=LAMP, seg=14)


# ------------------------------------------------------------------ pushback tug
def tug():
    b = Builder()
    # Low wedge-shaped body, 7.5 m x 3.2 m.
    b.prism([(-3.75, 0.45), (3.55, 0.45), (3.75, 0.7), (3.75, 1.05), (3.2, 1.45), (-3.35, 1.45), (-3.75, 1.15)], 3.2, YELLOW)
    b.box((7.3, 3.1, 0.3), (0, 0, 0.42), DARK, bevel=0.03)
    # Front push bumper with hazard stripes and the tow pin.
    b.box((0.35, 3.0, 0.45), (3.9, 0, 0.8), BLACK, bevel=0.05)
    b.stripes(-1.4, 1.4, 4.08, 0.8, 0.3, 9, axis='y')
    b.box((0.5, 0.35, 0.25), (4.25, 0, 0.75), STEEL, bevel=0.03)
    b.box((0.35, 3.0, 0.4), (-3.9, 0, 0.8), BLACK, bevel=0.05)
    # Wheel arches and big tyres.
    for x in (2.35, -2.35):
        for y in (1.3, -1.3):
            b.wheel(x, y * 1.02, 0.6, 0.5)
            b.box((1.5, 0.55, 0.12), (x, y * 1.08, 1.28), BLACK, bevel=0.03)
    # Engine deck grille and exhaust.
    for i in range(6):
        b.box((0.08, 1.6, 0.03), (-2.9 + i * 0.22, -0.6, 1.46), DARK, bevel=0)
    b.cyl(0.07, 0.9, (-3.0, -1.35, 1.85), GREY, seg=10)
    # Raised cab on the left, glass all round.
    b.box((2.0, 1.6, 0.35), (-0.9, 0.6, 1.62), YELLOW, bevel=0.05)
    cab(b, -1.85, 0.05, -0.15, 1.35, 1.8, 2.95)
    beacon(b, -0.9, 0.6, 3.05)
    # Headlights and steps.
    for y in (1.2, -1.2):
        b.box((0.06, 0.32, 0.16), (3.73, y, 1.0), '#fff8e0', bevel=0.02)
        b.box((0.06, 0.22, 0.12), (-3.73, y, 1.0), RED, bevel=0.02)
    b.box((0.5, 0.25, 0.06), (-0.9, 1.6, 0.95), STEEL, bevel=0.01)
    b.export('tug')


# ------------------------------------------------------------------ fuel truck
def fuel_truck():
    b = Builder()
    b.box((10.0, 1.1, 0.35), (0, 0, 0.95), DARK, bevel=0.03)          # frame
    # Cab with a raked windscreen.
    b.prism([(2.7, 0.85), (5.0, 0.85), (5.05, 1.9), (4.75, 2.25), (4.35, 3.05), (2.7, 3.05)], 2.45, WHITE)
    b.box((0.06, 2.1, 0.75), (4.7, 0, 2.62), '#000000', mat=GLASS, bevel=0, rot=Matrix.Rotation(math.radians(-27), 3, 'Y'))
    for y in (1.23, -1.23):
        b.box((1.2, 0.04, 0.7), (3.7, y, 2.55), '#000000', mat=GLASS, bevel=0)
        b.box((0.08, 0.08, 0.35), (4.85, y * 1.06, 2.4), BLACK, bevel=0.01)   # mirrors
    b.box((0.25, 2.5, 0.35), (5.12, 0, 0.95), BLACK, bevel=0.05)
    b.box((0.05, 1.6, 0.5), (5.06, 0, 1.45), DARK, bevel=0)                  # grille
    for y in (0.95, -0.95):
        b.box((0.05, 0.3, 0.15), (5.07, y, 1.35), '#fff8e0', bevel=0.02)
    b.box((2.3, 2.5, 0.06), (3.85, 0, 3.08), RED, bevel=0.02)
    # Tank: elliptical, with end caps, a red band, catwalk rails and a ladder.
    b.cyl(1.2, 7.0, (-1.2, 0, 2.3), LIGHT, axis='x', seg=28, scale=(1.05, 1, 0.92))
    for x in (2.3, -4.7):
        b.cyl(1.16, 0.12, (x, 0, 2.3), STEEL, axis='x', seg=28, scale=(1.05, 1, 0.92))
    for y in (1.27, -1.27):
        b.box((7.0, 0.03, 0.22), (-1.2, y, 2.15), RED, bevel=0)
    for y in (0.45, -0.45):
        b.box((6.2, 0.05, 0.05), (-1.2, y, 3.65), YELLOW, bevel=0)
        for x in (-4.0, -1.2, 1.6):
            b.box((0.05, 0.05, 0.42), (x, y, 3.45), YELLOW, bevel=0)
    for z in (1.4, 1.8, 2.2, 2.6, 3.0):
        b.box((0.05, 0.5, 0.04), (-4.95, 0, z), STEEL, bevel=0)
    for y in (0.25, -0.25):
        b.box((0.05, 0.05, 2.2), (-4.95, y, 2.25), STEEL, bevel=0)
    # Hose reel cabinet at the rear right, wheels and fenders.
    b.box((1.2, 0.9, 1.0), (-4.2, -0.9, 1.35), WHITE, bevel=0.04)
    b.cyl(0.38, 0.6, (-4.2, -0.9, 1.4), RED, axis='y', seg=16)
    for x in (3.8, -2.4, -3.6):
        for y in (1.0, -1.0):
            b.wheel(x, y, 0.5, 0.36)
            b.box((1.1 if x > 0 else 2.4, 0.42, 0.06), (x if x > 0 else -3.0, y * 1.02, 1.08), BLACK, bevel=0.02)
    beacon(b, 3.4, 0, 3.12)
    b.box((0.06, 2.2, 0.15), (-5.02, 0, 1.0), RED, bevel=0)
    b.export('fuel_truck')


# ------------------------------------------------------------------ belt loader (chassis; the belt is separate)
def belt_loader():
    b = Builder()
    b.prism([(-3.5, 0.4), (3.4, 0.4), (3.5, 0.6), (3.5, 0.9), (-3.5, 0.9)], 2.2, YELLOW)
    b.box((6.8, 2.0, 0.2), (0, 0, 0.38), DARK, bevel=0.02)
    for x in (2.4, -2.4):
        for y in (0.95, -0.95):
            b.wheel(x, y, 0.36, 0.28)
    # Open driver's station at the rear left with a canopy.
    b.box((1.1, 0.9, 0.5), (-2.75, 0.55, 1.15), DARK, bevel=0.04)                   # seat base
    b.box((0.5, 0.6, 0.12), (-2.85, 0.55, 1.45), BLACK, bevel=0.04)                  # seat
    b.box((0.1, 0.6, 0.6), (-3.1, 0.55, 1.75), BLACK, bevel=0.04)                    # backrest
    b.cyl(0.18, 0.04, (-2.35, 0.55, 1.75), BLACK, seg=14, smooth=False)               # wheel
    for px in (-3.25, -2.15):
        for py in (0.1, 1.0):
            b.box((0.06, 0.06, 1.35), (px, py, 1.8), DARK, bevel=0)
    b.box((1.3, 1.1, 0.06), (-2.7, 0.55, 2.5), YELLOW, bevel=0.02)
    beacon(b, -2.7, 0.55, 2.53)
    # Lift arms the belt rests on.
    for y in (0.6, -0.6):
        b.box((0.12, 0.12, 0.9), (1.6, y, 1.3), STEEL, bevel=0)
        b.box((0.12, 0.12, 0.6), (-0.8, y, 1.15), STEEL, bevel=0)
    b.stripes(-1.0, 1.0, 3.52, 0.65, 0.22, 7, axis='y')
    b.export('belt_loader')


def belt():
    """The conveyor, 8 m long, centred on its middle so the sim can tilt it."""
    b = Builder()
    L, W = 8.0, 0.9
    b.box((L, W - 0.1, 0.1), (0, 0, 0.0), RUBBER, bevel=0)
    for i in range(int(L / 0.25)):
        b.box((0.04, W - 0.14, 0.03), (-L / 2 + 0.12 + i * 0.25, 0, 0.065), BLACK, bevel=0)
    for y in (W / 2, -W / 2):
        b.box((L, 0.08, 0.3), (0, y, -0.02), YELLOW, bevel=0.02)
        # Handrails on posts.
        for x in (-3.5, -1.5, 0.5, 2.5):
            b.box((0.04, 0.04, 0.7), (x, y, 0.45), YELLOW, bevel=0)
        b.box((7.2, 0.05, 0.05), (-0.5, y, 0.8), YELLOW, bevel=0)
    for x in (L / 2, -L / 2):
        b.cyl(0.12, W, (x, 0, 0), STEEL, axis='y', seg=12)
    b.export('belt')


# ------------------------------------------------------------------ baggage tractor and carts
def tractor():
    b = Builder()
    b.prism([(-1.5, 0.35), (1.45, 0.35), (1.5, 0.55), (1.5, 0.95), (1.1, 1.15), (-1.5, 1.15)], 1.6, WHITE)
    b.box((3.0, 1.5, 0.15), (0, 0, 0.33), DARK, bevel=0.02)
    b.box((0.15, 1.6, 0.25), (1.55, 0, 0.55), BLACK, bevel=0.04)
    for x in (0.95, -0.95):
        for y in (0.72, -0.72):
            b.wheel(x, y, 0.34, 0.24)
    b.box((0.55, 0.7, 0.12), (-0.7, 0, 1.3), BLACK, bevel=0.04)
    b.box((0.1, 0.7, 0.55), (-1.0, 0, 1.6), BLACK, bevel=0.04)
    b.cyl(0.17, 0.04, (-0.15, 0, 1.55), BLACK, seg=14, smooth=False)
    for px in (-1.35, 0.35):
        for py in (0.72, -0.72):
            b.box((0.06, 0.06, 1.2), (px, py, 1.75), DARK, bevel=0)
    b.box((1.9, 1.62, 0.08), (-0.5, 0, 2.38), ORANGE, bevel=0.03)
    b.box((0.05, 1.3, 0.55), (0.37, 0, 1.75), '#000000', mat=GLASS, bevel=0)
    b.box((0.25, 0.12, 0.12), (-1.6, 0, 0.5), STEEL, bevel=0.01)                       # hitch
    for y in (0.6, -0.6):
        b.box((0.04, 0.2, 0.12), (1.52, y, 0.85), '#fff8e0', bevel=0.01)
    beacon(b, -0.5, 0, 2.42)
    b.export('tractor')


def cart():
    b = Builder()
    b.box((2.9, 1.5, 0.12), (0, 0, 0.55), GREY, bevel=0.02)
    b.box((2.8, 1.4, 0.2), (0, 0, 0.42), DARK, bevel=0.02)
    for x in (0.95, -0.95):
        for y in (0.68, -0.68):
            b.wheel(x, y, 0.22, 0.16)
    for px in (-1.4, 1.4):
        for py in (0.72, -0.72):
            b.box((0.06, 0.06, 1.5), (px, py, 1.35), GREY, bevel=0)
    b.box((3.0, 1.6, 0.08), (0, 0, 2.12), GREY, bevel=0.03)
    # Curtains on the sides and a solid back, with the bags showing at the open front.
    for y in (0.75, -0.75):
        b.box((2.7, 0.03, 1.3), (0, y, 1.38), BLUE, bevel=0)
    b.box((0.03, 1.4, 1.4), (-1.45, 0, 1.35), BLUE, bevel=0)
    bags = ['#3b2f2a', '#6b2730', '#22303f', '#565b52', '#283a2b', '#7a6a4f']
    for i, (x, y, z) in enumerate([(0.9, 0.35, 0.82), (0.9, -0.3, 0.8), (0.3, 0.3, 0.85), (0.3, -0.35, 0.78), (0.9, 0.0, 1.25), (0.3, 0.05, 1.22)]):
        b.box((0.5, 0.55, 0.42 - (i % 3) * 0.05), (x, y, z + 0.08), bags[i], bevel=0.05)
    b.box((1.1, 0.06, 0.06), (2.0, 0, 0.45), STEEL, bevel=0)                              # tow bar
    b.export('cart')


# ------------------------------------------------------------------ jet bridge
W, H = 2.7, 2.9

def tunnel(name, w, h, glass_band=True, color=LIGHT):
    """One telescoping tunnel section: 1 m long along x, centred, scaled to length by the sim."""
    b = Builder()
    b.box((1.0, w, 0.18), (0, 0, -h / 2 + 0.09), DARK, bevel=0)                         # floor beam
    b.box((1.0, w, 0.16), (0, 0, h / 2 - 0.08), color, bevel=0)                          # roof
    b.box((1.0, w - 0.4, 0.1), (0, 0, h / 2 + 0.03), GREY, bevel=0)                      # roof ridge
    for y in (w / 2 - 0.04, -w / 2 + 0.04):
        b.box((1.0, 0.08, h - 0.34), (0, y, 0), color, bevel=0)
        if glass_band:
            b.box((1.0, 0.1, 0.75), (0, y, 0.25), '#000000', mat=GLASS, bevel=0)
        b.box((1.0, 0.1, 0.12), (0, y, -h / 2 + 0.35), GREY, bevel=0)
    b.export(name)


def rotunda():
    b = Builder()
    FLOOR = 4.2
    b.cyl(0.55, FLOOR, (0, 0, FLOOR / 2), GREY, seg=18)                                  # column
    b.cyl(0.9, 0.3, (0, 0, 0.15), DARK, seg=18)                                          # footing
    b.cyl(2.3, H + 0.4, (0, 0, FLOOR + (H + 0.4) / 2), LIGHT, seg=28)
    b.cyl(2.32, 0.8, (0, 0, FLOOR + 1.55), '#000000', mat=GLASS, seg=28)
    b.cyl(2.45, 0.2, (0, 0, FLOOR + H + 0.45), GREY, seg=28)
    b.cyl(2.4, 0.25, (0, 0, FLOOR - 0.1), DARK, seg=28)
    b.export('jb_rotunda')


def leg_posts():
    """Twin lift columns, 1 m tall (scaled by the sim to reach the tunnel)."""
    b = Builder()
    for y in (1.05, -1.05):
        b.box((0.35, 0.35, 1.0), (0, y, 0.5), GREY, bevel=0)
        b.box((0.26, 0.26, 1.0), (0, y, 0.5), STEEL, bevel=0)
    b.box((0.5, 2.6, 0.3), (0, 0, 0.98), DARK, bevel=0)
    b.export('jb_posts')


def bogie():
    b = Builder()
    b.box((1.2, 2.9, 0.35), (0, 0, 0.75), DARK, bevel=0.04)
    for y in (1.15, -1.15):
        for x in (0.32, -0.32):
            b.wheel(x, y * 1.12, 0.42, 0.3)
    b.stripes(-1.2, 1.2, 0.61, 0.75, 0.18, 8, axis='y')
    b.box((0.7, 0.9, 0.5), (0, 0, 1.15), YELLOW, bevel=0.04)                              # drive motor
    b.export('jb_bogie')


def jb_cab():
    """The cab at the end of the tunnel, with its canopy (bellows) facing +x toward the aircraft."""
    b = Builder()
    w, h = W + 0.8, H + 0.3
    b.box((2.2, w, 0.2), (0, 0, -h / 2 + 0.1), DARK, bevel=0)
    b.box((2.3, w + 0.1, 0.18), (0, 0, h / 2 - 0.05), LIGHT, bevel=0.03)
    for y in (w / 2 - 0.05, -w / 2 + 0.05):
        b.box((2.2, 0.1, h - 0.3), (0, y, 0), LIGHT, bevel=0)
        b.box((1.6, 0.12, 0.9), (-0.1, y, 0.35), '#000000', mat=GLASS, bevel=0)
    # Control panel window on the left, bellows around the door opening.
    b.box((0.1, 1.2, 0.8), (-1.05, w / 2 - 0.7, 0.4), '#000000', mat=GLASS, bevel=0)
    for i in range(5):
        s = 1.0 + 0.03 * (i % 2)
        b.box((0.16, (W + 0.3) * s, 0.14), (1.15 + i * 0.16, 0, h / 2 - 0.15), DARK, bevel=0.03)
        for y in (1, -1):
            b.box((0.16, 0.14, (h - 0.3) * s), (1.15 + i * 0.16, y * (W + 0.3) * s / 2, 0), DARK, bevel=0.03)
    b.box((0.6, 1.3, 0.08), (1.4, 0, -h / 2 + 0.05), STEEL, bevel=0)                      # bumper sill
    b.box((0.25, 0.25, 0.12), (0.3, 0, h / 2 + 0.06), '#000000', mat=LAMP, bevel=0.03)
    b.export('jb_cab')


for f in (tug, fuel_truck, belt_loader, belt, tractor, cart, rotunda, leg_posts, bogie, jb_cab):
    f()
tunnel('jb_tunnel_a', W, H)
tunnel('jb_tunnel_b', W - 0.22, H - 0.2)


# ------------------------------------------------------------------ control tower (44 m to the mast tip, cab roof at 39 m)
def tower():
    b = Builder()
    CONC, PANEL = '#c9c5bc', '#8d939b'
    b.box((16, 16, 6), (0, 0, 3), CONC, bevel=0.2)                                         # base building
    b.box((16.2, 16.2, 0.4), (0, 0, 6.1), GREY, bevel=0.05)
    for y in (8.02, -8.02):
        b.box((12, 0.1, 1.6), (0, y, 3.5), '#000000', mat=GLASS, bevel=0)
    b.box((0.1, 4, 2.6), (8.02, 0, 1.3), '#000000', mat=GLASS, bevel=0)                 # entrance
    b.cyl(3.6, 25, (0, 0, 6 + 12.5), CONC, seg=24, r2=3.1)                                # shaft
    for z in (12, 18, 24):
        b.cyl(3.65 - (z - 6) * 0.02, 0.3, (0, 0, z), PANEL, seg=24)
    b.box((0.6, 0.15, 22), (0, 3.4, 18), '#000000', mat=GLASS, bevel=0)                  # stair windows
    b.cyl(5.2, 3.2, (0, 0, 32.6), PANEL, seg=8, r2=6.2, smooth=False)                    # equipment floors
    b.cyl(6.3, 0.4, (0, 0, 34.4), DARK, seg=8, smooth=False)
    b.cyl(6.4, 4.2, (0, 0, 36.7), '#000000', mat=GLASS, seg=8, r2=7.1, smooth=False)     # cab, sloped glass
    for k in range(8):
        a = (k + 0.5) * math.pi / 4
        b.box((0.18, 0.18, 4.3), (6.75 * math.cos(a), 6.75 * math.sin(a), 36.7), DARK, bevel=0,
              rot=Matrix.Rotation(a, 3, 'Z') @ Matrix.Rotation(math.radians(-5), 3, 'Y'))
    b.cyl(7.5, 0.6, (0, 0, 39.1), WHITE, seg=8, smooth=False)                             # roof
    b.cyl(4.0, 0.8, (0, 0, 39.8), GREY, seg=8, smooth=False)
    b.cyl(0.12, 4.0, (0, 0, 42.0), STEEL, seg=8)                                          # mast
    b.box((1.6, 0.08, 0.08), (0, 0, 43.0), STEEL, bevel=0)
    b.cyl(0.2, 0.35, (0, 0, 44.1), '#000000', mat=LAMP, seg=10)
    b.cyl(0.8, 0.7, (2.2, 1.2, 40.5), WHITE, seg=14)                                      # radar dome
    b.export('tower')

tower()
