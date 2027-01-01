# blender -b -P ao.py -- model.glb out.exr : how much open sky each texture pixel sees
import bpy, sys
a = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=a[0])
o = next(o for o in bpy.data.objects if o.type == 'MESH' and o.vertex_groups)
for m in list(o.modifiers): o.modifiers.remove(m)
S = bpy.context.scene; S.render.engine = 'CYCLES'; S.cycles.device = 'CPU'; S.cycles.samples = 48; S.render.threads_mode = 'FIXED'; S.render.threads = 12
w = bpy.data.worlds.new('w'); S.world = w; w.light_settings.distance = .09
im = bpy.data.images.new('ao', 1024, 1024, float_buffer=True); m = o.data.materials[0]; m.use_nodes = True; n = m.node_tree.nodes.new('ShaderNodeTexImage'); n.image = im; m.node_tree.nodes.active = n
m.use_backface_culling = False
for q in bpy.data.objects: q.select_set(False)
bpy.context.view_layer.objects.active = o; o.select_set(True); S.render.bake.margin = 3; bpy.ops.object.bake(type='AO')
im.filepath_raw = a[1]; im.file_format = 'PNG'; im.save()
