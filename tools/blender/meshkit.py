"""Mesh helpers shared by the Blender model scripts: vertex-coloured boxes, cylinders, profiles
and lofts in the sim frame (x forward, y left, z up), exported as GLB with up to three materials
(painted body, glass, lamp)."""
import math, pathlib
import bpy, bmesh
from mathutils import Matrix, Vector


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

    def export(self, path, pre=None):
        """Writes the GLB. `pre(bm)` may transform the mesh in the sim frame first."""
        if pre:
            pre(self.bm)
        name = pathlib.Path(path).stem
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
        bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True, export_yup=True,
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


