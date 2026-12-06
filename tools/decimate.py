# blender -b -P tools/decimate.py -- <in.gltf> <out.glb> <target_tris> [align]
# With "align", the result is scaled and moved to the frame of the 777 traffic model (nose at y=-30.863,
# 74.667 m long, wheels 5.74 m below the origin), so the renderer can swap models without other changes.
# Low-poly single-material copy of an aircraft for AI/ADS-B traffic.
import bpy, sys
args = sys.argv[sys.argv.index('--') + 1:]
src, dst, target = args[0], args[1], int(args[2])
align = len(args) > 3 and args[3] == 'align'
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
bpy.ops.object.select_all(action='DESELECT')
for o in meshes: o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.remove_doubles(threshold=0.02)
bpy.ops.object.mode_set(mode='OBJECT')
# Drop small loose parts (brake lines, hinges, valves): invisible at traffic distances and they stop collapse.
import bmesh
from mathutils import Vector
bm = bmesh.new(); bm.from_mesh(ob.data)
bm.verts.ensure_lookup_table()
seen = set(); kill = []
for v in bm.verts:
    if v.index in seen: continue
    stack = [v]; part = []
    seen.add(v.index)
    while stack:
        x = stack.pop(); part.append(x)
        for e in x.link_edges:
            o = e.other_vert(x)
            if o.index not in seen: seen.add(o.index); stack.append(o)
    lo = Vector((min(p.co.x for p in part), min(p.co.y for p in part), min(p.co.z for p in part)))
    hi = Vector((max(p.co.x for p in part), max(p.co.y for p in part), max(p.co.z for p in part)))
    if (hi - lo).length < 1.2: kill.extend(part)
bmesh.ops.delete(bm, geom=kill, context='VERTS')
bm.to_mesh(ob.data); bm.free()
count = lambda: sum(len(p.vertices) - 2 for p in ob.data.polygons)
tris = count()
# Planar dissolve first: big flat areas (fuselage sides, wing skins) carry most of the triangles.
m = ob.modifiers.new('dis', 'DECIMATE'); m.decimate_type = 'DISSOLVE'; m.angle_limit = 0.14
bpy.ops.object.modifier_apply(modifier='dis')
m = ob.modifiers.new('tri', 'TRIANGULATE'); bpy.ops.object.modifier_apply(modifier='tri')
print('after dissolve', count())
# Collapse stalls on small disconnected parts, so repeat until the target is reached.
for _ in range(6):
    if count() <= target * 1.1: break
    m = ob.modifiers.new('dec', 'DECIMATE'); m.ratio = max(0.1, target / count()); m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='dec'); print('iter', count())
# One plain painted-white material so every operator's aircraft shares it.
mat = bpy.data.materials.new('paint'); mat.use_nodes = True
bsdf = mat.node_tree.nodes['Principled BSDF']
bsdf.inputs['Base Color'].default_value = (0.86, 0.87, 0.9, 1); bsdf.inputs['Roughness'].default_value = 0.45
bsdf.inputs['Metallic'].default_value = 0.1
ob.data.materials.clear(); ob.data.materials.append(mat)
ob.data.uv_layers and [ob.data.uv_layers.remove(l) for l in list(ob.data.uv_layers)]
bpy.ops.object.shade_smooth()
print('tris', tris, '->', sum(len(p.vertices) - 2 for p in ob.data.polygons))
if align:
    from mathutils import Matrix
    used = [ob.data.vertices[i].co for p in ob.data.polygons for i in p.vertices]  # loose vertices don't count
    lo = Vector([min(c[i] for c in used) for i in range(3)])
    hi = Vector([max(c[i] for c in used) for i in range(3)])
    k = 74.667 / (hi.y - lo.y)
    ob.data.transform(Matrix.Translation((-(lo.x + hi.x) / 2, -lo.y, -lo.z)))
    ob.data.transform(Matrix.Scale(k, 4))
    ob.data.transform(Matrix.Translation((0, -30.863, -5.74)))
    print('aligned, scale', round(k, 3))
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', use_selection=False, export_texcoords=False, export_yup=True)
