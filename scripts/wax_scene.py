"""Models the wax, the stylus and the shavings of the landing page in Blender 5.3.

    blender --background --python scripts/wax_scene.py            # builds the scene and saves wax.blend
    blender --background wax.blend --python scripts/wax_bake.py   # bakes the light and writes docs/scene/

The page measures in the same units: x to the right, y up and z towards the reader. Blender has z up, so y and z swap.
"""
import math
import os
import random

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

WIDE, DEEP, HIGH = 4.4, 3.1, 0.6
SUN = Vector((-0.85, 0.42, 0.38)).normalized()
OUT = os.path.abspath(os.environ.get("WAX_BLEND", "wax.blend"))


def clean():
    for block in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.curves, bpy.data.worlds):
        for item in list(block):
            block.remove(item)


def add(name, bm, material=None, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    thing = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(thing)
    if material:
        mesh.materials.append(material)
    for face in mesh.polygons:
        face.use_smooth = smooth
    return thing


def apply(thing):
    bpy.context.view_layer.update()
    done = bpy.data.meshes.new_from_object(thing.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    thing.modifiers.clear()
    thing.data = done


# ---------- Materials ----------
def principled(name, **values):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    node = next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    for key, value in values.items():
        node.inputs[key.replace("_", " ")].default_value = value
    return material


def wax_material(name="wax", depth=0.14):
    wax = principled(name, Base_Color=(0.94, 0.30, 0.012, 1), Roughness=0.36, Subsurface_Weight=1.0, Subsurface_Scale=depth, Subsurface_Radius=(1.0, 0.72, 0.3))
    wax.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0.35
    return wax


# ---------- The block: poured, run over at the edges, and set ----------
def blob(bm, at, size, squash=1.0, detail=3):
    made = bmesh.ops.create_icosphere(bm, subdivisions=detail, radius=size)["verts"]
    for v in made:
        v.co = Vector((v.co.x, v.co.y, v.co.z * squash)) + at


def block(wax):
    rnd = random.Random(11)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * WIDE, v.co.y * DEEP, v.co.z * HIGH + HIGH / 2))
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.15, segments=8, profile=0.5, affect="EDGES")
    # Each run: where it starts on the rim, how far down it goes, and whether it reached the floor and spread
    rim = 2 * (WIDE + DEEP)

    def on_rim(t):
        t %= rim
        for length, start, along, out in ((WIDE, Vector((-WIDE / 2, -DEEP / 2)), Vector((1, 0)), Vector((0, -1))), (DEEP, Vector((WIDE / 2, -DEEP / 2)), Vector((0, 1)), Vector((1, 0))), (WIDE, Vector((WIDE / 2, DEEP / 2)), Vector((-1, 0)), Vector((0, 1))), (DEEP, Vector((-WIDE / 2, DEEP / 2)), Vector((0, -1)), Vector((-1, 0)))):
            if t < length:
                return start + along * t, out
            t -= length

    runs = [(0.42, 1.0, 0.105), (0.74, 0.55, 0.07), (1.30, 0.34, 0.06), (1.95, 1.0, 0.085), (2.62, 0.72, 0.075), (3.02, 1.0, 0.12), (3.30, 0.45, 0.06), (4.05, 0.62, 0.07),
            (5.1, 1.0, 0.1), (5.9, 0.6, 0.07), (6.7, 1.0, 0.09), (8.3, 0.5, 0.07), (9.4, 1.0, 0.1), (10.6, 0.6, 0.07), (12.4, 1.0, 0.1), (13.2, 0.5, 0.07), (14.2, 0.75, 0.08)]
    for t, reach, thick in runs:
        at, out = on_rim(t)
        side = Vector((-out.y, out.x))
        bend, end = rnd.uniform(-0.05, 0.05), HIGH - HIGH * reach
        steps = 26
        for i in range(steps + 1):
            k = i / steps
            z = HIGH - 0.075 - (HIGH - 0.075 - end) * k
            grown = min(1.0, k / 0.45)
            grown = grown * grown * (3 - 2 * grown)
            wide = thick * (0.45 + 0.42 * grown + 0.10 * math.sin(k * 5 + t) + 0.34 * max(0.0, k - 0.80) / 0.20)
            p = at + out * (-0.055 - thick * 0.30 + (0.050 + thick * 0.16) * grown) + side * (bend * math.sin(k * 3.1) + 0.012 * math.sin(k * 11 + t))
            blob(bm, Vector((p.x, p.y, max(z, wide * 0.5))), wide, 1.0, 2)
        if reach == 1.0:
            for _ in range(5):
                spread = thick * rnd.uniform(1.0, 2.3)
                p = at + out * rnd.uniform(0.02, thick * 1.9) + side * rnd.uniform(-thick * 1.6, thick * 1.6)
                blob(bm, Vector((p.x, p.y, 0.0)), spread, 0.10 / spread * rnd.uniform(0.85, 1.3), 3)
    thing = add("block", bm, wax)
    remesh = thing.modifiers.new("one piece", "REMESH")
    remesh.mode, remesh.voxel_size, remesh.adaptivity = "VOXEL", 0.0175, 0.0
    soft = thing.modifiers.new("melt", "CORRECTIVE_SMOOTH")
    soft.factor, soft.iterations, soft.smooth_type = 0.5, 22, "SIMPLE"
    apply(thing)
    # Hand poured, so it's never quite true. The top stays level where the words go
    for v in thing.data.vertices:
        p = v.co
        level = max(0.0, min(1.0, (p.z - HIGH + 0.10) / 0.09))
        n = noise.noise_vector(p * 1.5 + Vector((3, 1, 7))) * 0.020 + noise.noise_vector(p * 5.2) * 0.0065
        n.z *= 1 - level
        v.co = p + n
        if v.co.z < 0.001:
            v.co.z = 0.0
        if level > 0.99:
            v.co.z = HIGH + noise.noise(Vector((p.x * 1.3, p.y * 1.3, 4))) * 0.004
    thing.data.update()
    return thing


# ---------- The stylus: a point to write with, and a flat end to smooth the wax again ----------
def stylus(bronze):
    """Lies along x, with its point at the origin"""
    rings, length = [], 2.75
    profile = [(0.0, 0.0035), (0.02, 0.009), (0.10, 0.018), (0.30, 0.031), (0.52, 0.043), (0.60, 0.046), (0.612, 0.060), (0.630, 0.064), (0.648, 0.060), (0.660, 0.049), (0.672, 0.049), (0.684, 0.057), (0.70, 0.060), (0.716, 0.057), (0.728, 0.047),
               (0.80, 0.045), (1.20, 0.041), (1.60, 0.038), (1.72, 0.037), (1.732, 0.049), (1.75, 0.053), (1.768, 0.049), (1.78, 0.037), (1.90, 0.033), (2.00, 0.031)]
    bm = bmesh.new()
    around = 40

    def ring(x, r, turn=0.0, flat=None):
        out = []
        for i in range(around):
            a = i / around * math.tau
            c, s = math.cos(a), math.sin(a)
            if flat:
                y, z = c * flat[0], math.copysign(abs(s) ** 0.8, s) * flat[1]
            else:
                y, z = c * r, s * r
            out.append(bm.verts.new((x, y, z)))
        rings.append(out)

    last = None
    for x, r in profile:
        if last:
            for k in range(1, max(2, int((x - last[0]) / 0.018)) if 0.73 < x < 1.72 else 2):
                n = max(2, int((x - last[0]) / 0.018)) if 0.73 < x < 1.72 else 2
                m = k / n
                xx, rr = last[0] + (x - last[0]) * m, last[1] + (r - last[1]) * m
                # The middle is twisted, for grip
                bump = 0.0
                if 0.86 < xx < 1.60:
                    bump = min(1, (xx - 0.86) / 0.05, (1.60 - xx) / 0.05)
                out = []
                for i in range(around):
                    a = i / around * math.tau
                    q = rr * (1 + 0.085 * bump * math.cos(4 * (a + xx * 9.5)))
                    out.append(bm.verts.new((xx, math.cos(a) * q, math.sin(a) * q)))
                rings.append(out)
        ring(x, r)
        last = (x, r)
    for i in range(1, 25):
        k = i / 24
        x = 2.0 + (length - 2.0) * k
        wide = 0.031 + 0.135 * (math.sin(min(1.0, k * 1.12) * math.pi * 0.5) ** 1.7)
        if k > 0.93:
            wide *= math.sqrt(max(0.0, 1 - ((k - 0.93) / 0.075) ** 2)) * 0.12 + 0.88
        ring(x, 0, flat=(wide, 0.031 * (1 - k) ** 1.4 + 0.006))
    for a, b in zip(rings, rings[1:]):
        for i in range(around):
            j = (i + 1) % around
            bm.faces.new((a[i], b[i], b[j], a[j]))
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    thing = add("stylus", bm, bronze)
    # Old bronze has been dropped a few times
    for v in thing.data.vertices:
        v.co += v.normal * (noise.noise(v.co * 9) * 0.0012 + min(0, noise.noise(v.co * 21 + Vector((5, 5, 5))) + 0.42) * 0.006)
    return thing


# ---------- What was scraped off ----------
def shaving(rnd, wax):
    bm = bmesh.new()
    turns, wide, start, long_ = rnd.uniform(0.7, 2.1), rnd.uniform(0.05, 0.13), rnd.uniform(0.035, 0.07), 46
    grow, lean, thick = rnd.uniform(0.012, 0.03), rnd.uniform(-0.09, 0.09), 0.0075
    rows = []
    for i in range(long_ + 1):
        k = i / long_
        a = k * turns * math.tau
        r = start + grow * a
        w = wide * (0.35 + 0.65 * math.sin(min(1, k * 1.6 + 0.12) * math.pi * 0.5)) * (1 - 0.5 * max(0, k - 0.82) / 0.18)
        ragged = noise.noise(Vector((k * 9, wide * 90, 1))) * 0.014
        middle = Vector((math.cos(a) * r, lean * k, math.sin(a) * r))
        out = Vector((math.cos(a), 0, math.sin(a)))
        row = []
        for y, t in ((-w / 2, thick), (0, thick * 1.35), (w / 2 + ragged, thick * 0.6), (w / 2 + ragged, -thick * 0.6), (0, -thick * 1.35), (-w / 2, -thick)):
            row.append(bm.verts.new(middle + Vector((0, y, 0)) + out * (t / 2)))
        rows.append(row)
    for a, b in zip(rows, rows[1:]):
        for i in range(6):
            j = (i + 1) % 6
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(rows[0])
    bm.faces.new(list(reversed(rows[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return add("shaving", bm, wax)


def crumb(rnd, wax):
    bm = bmesh.new()
    size = rnd.uniform(0.008, 0.034) * rnd.uniform(0.6, 1)
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=size)
    seed = Vector((rnd.random() * 90, 0, 0))
    for v in bm.verts:
        v.co *= 1 + noise.noise(v.co / size * 0.9 + seed) * 0.6
        v.co.z *= 0.75
    return add("crumb", bm, wax)


def rest(thing, x, y, floor, turn, tip=0.0, roll=0.0):
    thing.data.transform(Matrix.Rotation(turn, 4, "Z") @ Matrix.Rotation(tip, 4, "X") @ Matrix.Rotation(roll, 4, "Y"))
    low = min(v.co.z for v in thing.data.vertices)
    thing.data.transform(Matrix.Translation((x, y, floor - low - 0.001)))
    thing.data.update()


def litter(wax):
    rnd, things = random.Random(5), []
    # In front of the block and to its right, where the hand would push them. None on the words
    for x, y, turn in ((1.18, -1.98, 0.4), (1.50, -2.16, 2.0), (0.72, -2.24, 1.1), (1.86, -1.92, -0.6), (-1.12, -2.02, 0.2), (2.72, -0.72, 1.4), (2.62, 0.52, 0.3), (-0.62, -2.34, 2.7), (2.02, -2.42, 0.9), (0.18, -1.94, -0.4)):
        s = shaving(rnd, wax)
        rest(s, x, y, 0, turn, rnd.uniform(-0.2, 0.2), rnd.uniform(0, 6.28))
        things.append(s)
    for _ in range(74):
        c = crumb(rnd, wax)
        a, far = rnd.gauss(-0.95, 0.75), abs(rnd.gauss(0, 0.42))
        side = Vector((math.cos(a), math.sin(a)))
        edge = min((WIDE / 2 + 0.16) / max(abs(side.x), 1e-3), (DEEP / 2 + 0.16) / max(abs(side.y), 1e-3))
        p = side * (edge + far)
        rest(c, p.x, p.y, 0, rnd.uniform(0, 6))
        things.append(c)
    with bpy.context.temp_override(active_object=things[0], selected_editable_objects=things, selected_objects=things, object=things[0]):
        bpy.ops.object.join()
    things[0].name = "litter"
    return things[0]


# ---------- The room ----------
def room():
    paint = principled("floor", Base_Color=(0.37, 0.27, 0.39, 1), Roughness=0.9)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=60)
    floor = add("floor", bm, paint)
    lamp = bpy.data.lights.new("sun", "SUN")
    lamp.energy, lamp.angle, lamp.color = 3.1 * math.pi, 0.045, (1, 0.88, 0.70)
    sun = bpy.data.objects.new("sun", lamp)
    sun.rotation_euler = SUN.to_track_quat("Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(sun)
    world = bpy.data.worlds.new("sky")
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.60, 0.55, 0.66, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.56
    return floor


def camera(yaw=-12, pitch=52, lens=26, far=10.4, look=(0.0, 0.0, 0.2), name="view"):
    eye = bpy.data.cameras.new(name)
    eye.sensor_fit, eye.angle = "VERTICAL", math.radians(lens)
    thing = bpy.data.objects.new(name, eye)
    a, b = math.radians(yaw), math.radians(pitch)
    way = Vector((math.sin(a) * math.cos(b), -math.cos(a) * math.cos(b), math.sin(b)))
    thing.location = Vector(look) + way * far
    thing.rotation_euler = way.to_track_quat("Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(thing)
    bpy.context.scene.camera = thing
    return thing


def build():
    clean()
    wax, bronze = wax_material(), principled("bronze", Base_Color=(0.72, 0.42, 0.17, 1), Metallic=1.0, Roughness=0.27)
    parts = {"block": block(wax), "litter": litter(wax_material("thin wax", 0.012)), "stylus": stylus(bronze)}
    room()
    camera()
    pen = parts["stylus"]
    pen.rotation_euler, pen.location = (0, 0, math.radians(8)), (-1.9, -2.12, 0.066)
    bpy.context.view_layer.update()
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = -0.75
    bpy.ops.wm.save_as_mainfile(filepath=OUT)
    return {k: len(v.data.vertices) for k, v in parts.items()}


result = build()
print(result)
