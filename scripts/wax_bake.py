"""Works out the light in the scene that wax_scene.py builds, and writes what the page needs to docs/scene/.

    blender --background wax.blend --python scripts/wax_bake.py

The page can't afford to trace light through wax, so Blender does it once. The block and the shavings get their light
at every corner, once for the sun and once for the sky, so that the page can turn either one down. The floor gets two
pictures. The stylus moves, so it only gets the picture of the room that it reflects.
"""
import gzip
import json
import math
import os
import struct

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "docs", "scene")
os.makedirs(OUT, exist_ok=True)
WIDE, DEEP, HIGH = 4.4, 3.1, 0.6
FLOOR = (-4.5, -4.5, 11.0, 7.5)  # left, near, width and depth of the part of the floor that has a picture
scene = bpy.context.scene
cycles = scene.cycles


def only(sun=True, sky=True):
    bpy.data.objects["sun"].hide_render = not sun
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = 0.56 if sky else 0.0


def light_mesh():
    """A lighter copy of the block, with the smooth normals of the original"""
    if "light block" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["light block"])
    full = bpy.data.objects["block"]
    thing = full.copy()
    thing.data = full.data.copy()
    thing.name = "light block"
    scene.collection.objects.link(thing)
    m = thing.modifiers.new("fewer", "DECIMATE")
    m.ratio, m.use_collapse_triangulate = 0.12, True
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(thing.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    thing.modifiers.clear()
    thing.data = mesh
    # The flat parts are left with few corners, but the light changes there too
    bm = bmesh.new()
    bm.from_mesh(mesh)
    for longest in (0.5, 0.26, 0.17):
        bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if e.calc_length() > longest], cuts=1)
        bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    for f in mesh.polygons:
        f.use_smooth = True
    mesh.materials.clear()
    mesh.materials.append(bpy.data.materials["wax"])
    return thing


def bake_corners(thing, name, samples, **light):
    only(**light)
    mesh = thing.data
    if name in mesh.color_attributes:
        mesh.color_attributes.remove(mesh.color_attributes[name])
    layer = mesh.color_attributes.new(name, "FLOAT_COLOR", "POINT")
    mesh.color_attributes.active_color = layer
    for o in scene.objects:
        o.select_set(o == thing)
    bpy.context.view_layer.objects.active = thing
    cycles.samples = samples
    bpy.ops.object.bake(type="COMBINED", pass_filter={"DIRECT", "INDIRECT", "DIFFUSE", "TRANSMISSION", "EMIT"}, target="VERTEX_COLORS")
    only()


def corners():
    """Step 1: the light on the block and the shavings"""
    low = light_mesh()
    bpy.data.objects["block"].hide_render = True
    bpy.data.objects["stylus"].hide_render = True
    for thing in (low, bpy.data.objects["litter"]):
        bake_corners(thing, "by sun", 320, sun=True, sky=False)
        bake_corners(thing, "by sky", 160, sun=False, sky=True)
    bpy.data.objects["block"].hide_render = False
    bpy.data.objects["stylus"].hide_render = False
    bpy.ops.wm.save_mainfile()
    return {"block": len(low.data.vertices)}


def render_to(path, w, h, samples):
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = w, h, 100
    cycles.samples, cycles.use_denoising = samples, True
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    image = bpy.data.images.load(path, check_existing=False)
    image.colorspace_settings.name = "Non-Color"
    data = np.empty(w * h * 4, np.float32)
    image.pixels.foreach_get(data)
    bpy.data.images.remove(image)
    return data.reshape(h, w, 4)[:, :, :3]


def temp(name):
    return os.path.join(os.path.dirname(bpy.data.filepath), name)


def floor_light(which, samples=128):
    """Step 2: the floor from straight above, as if the things on it were invisible but still in the light"""
    eye = bpy.data.objects.get("above")
    if not eye:
        data = bpy.data.cameras.new("above")
        eye = bpy.data.objects.new("above", data)
        scene.collection.objects.link(eye)
    left, near, w, d = FLOOR
    eye.data.type, eye.data.ortho_scale = "ORTHO", w
    eye.location, eye.rotation_euler = (left + w / 2, near + d / 2, 20), (0, 0, 0)
    before, scene.camera = scene.camera, eye
    things = [bpy.data.objects[n] for n in ("block", "litter")]
    for o in things:
        o.visible_camera = False
    if "light block" in bpy.data.objects:
        bpy.data.objects["light block"].hide_render = True
    bpy.data.objects["stylus"].hide_render = True
    only(sun=which == "sun", sky=which == "sky")
    data = render_to(temp(f"floor-{which}.exr"), 1408, 960, samples)
    np.save(temp(f"floor-{which}.npy"), data)
    for o in things:
        o.visible_camera = True
    bpy.data.objects["stylus"].hide_render = False
    only()
    scene.camera = before
    return {"mean": [float(v) for v in data.mean((0, 1))]}


def reflections():
    """Step 3: the room, as the bronze sees it"""
    eye = bpy.data.objects.get("round")
    if not eye:
        data = bpy.data.cameras.new("round")
        eye = bpy.data.objects.new("round", data)
        scene.collection.objects.link(eye)
    eye.data.type = "PANO"
    eye.data.panorama_type = "EQUIRECTANGULAR"
    eye.location, eye.rotation_euler = (0.2, -0.9, 1.15), (math.pi / 2, 0, 0)
    lamps = []
    for at, size, power, colour in (((-6, 3.2, 3.6), (4.2, 2.4), 16, (1, 0.84, 0.62)), ((3.5, -5, 6), (6, 1.0), 6, (0.86, 0.80, 1)), ((0, 5.5, 5), (9, 0.5), 5, (1, 0.7, 0.62))):
        mesh = bpy.data.meshes.new("softbox")
        w, h = size[0] / 2, size[1] / 2
        mesh.from_pydata([(-w, -h, 0), (w, -h, 0), (w, h, 0), (-w, h, 0)], [], [(0, 1, 2, 3)])
        glow = bpy.data.materials.new("softbox")
        glow.use_nodes = True
        nodes = glow.node_tree.nodes
        nodes.clear()
        shine, end = nodes.new("ShaderNodeEmission"), nodes.new("ShaderNodeOutputMaterial")
        shine.inputs[0].default_value, shine.inputs[1].default_value = (*colour, 1), power
        glow.node_tree.links.new(shine.outputs[0], end.inputs[0])
        mesh.materials.append(glow)
        lamp = bpy.data.objects.new("softbox", mesh)
        lamp.location = at
        lamp.rotation_euler = (Vector((0, -0.5, 0.5)) - Vector(at)).to_track_quat("Z", "Y").to_euler()
        scene.collection.objects.link(lamp)
        lamps.append(lamp)
    before, scene.camera = scene.camera, eye
    bpy.data.objects["stylus"].hide_render = True
    bpy.data.objects["light block"].hide_render = True
    data = render_to(temp("room.exr"), 512, 256, 256)
    np.save(temp("room.npy"), data)
    for lamp in lamps:
        bpy.data.objects.remove(lamp)
    bpy.data.objects["stylus"].hide_render = False
    scene.camera = before
    return {"max": float(data.max())}


# ---------- Writing it all down ----------
def picture(name, data, quality):
    """data: rows from the bottom up, 0 to 1"""
    h, w = data.shape[:2]
    image = bpy.data.images.new(name, w, h, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    flat = np.ones((h, w, 4), np.float32)
    flat[:, :, :3] = np.clip(data, 0, 1)
    image.pixels.foreach_set(flat.ravel())
    image.file_format = "WEBP"
    image.save(filepath=os.path.join(OUT, name + ".webp"), quality=quality)
    bpy.data.images.remove(image)
    return os.path.getsize(os.path.join(OUT, name + ".webp"))


def skin():
    """The top of the block close up: scraped level with a blade, then handled. Red and green are the slope, blue is how cloudy the wax is"""
    w, h, rnd = 1536, 1082, np.random.default_rng(4)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)

    def cloud(cells, seed, stretch=(1, 1)):
        g = np.random.default_rng(seed).random((int(cells * h / w * stretch[1]) + 3, int(cells * stretch[0]) + 3)).astype(np.float32)
        u, v = x / w * (g.shape[1] - 2.01), y / h * (g.shape[0] - 2.01)
        i, j = u.astype(int), v.astype(int)
        a, b = u - i, v - j
        a, b = a * a * (3 - 2 * a), b * b * (3 - 2 * b)
        return (g[j, i] * (1 - a) + g[j, i + 1] * a) * (1 - b) + (g[j + 1, i] * (1 - a) + g[j + 1, i + 1] * a) * b

    high = (cloud(5, 1) * 3.2 + cloud(11, 2) * 1.5) * 1.6
    bend = (cloud(2, 3) - 0.5) * 60
    rows = np.clip((y + bend).astype(int), 0, h - 1)
    blade = np.convolve(np.random.default_rng(6).standard_normal(h + 40), np.ones(5) / 5, "same")[: h + 40]
    fine = np.random.default_rng(7).standard_normal(h + 40)
    high += (blade[rows] * 0.55 + fine[rows] * 0.10) * (0.35 + cloud(3, 8, (1, 5)))
    # Single scratches, and the pits that air left
    for _ in range(150):
        x0, y0, a, n = rnd.random() * w, rnd.random() * h, rnd.normal(0, 0.35), int(rnd.uniform(30, 420))
        t = np.arange(n)
        px, py = x0 + t * math.cos(a), y0 + t * math.sin(a) + np.sin(t / n * 3) * rnd.normal(0, 9)
        ok = (px > 1) & (px < w - 2) & (py > 1) & (py < h - 2)
        depth = np.sin(t / n * math.pi)[ok] * rnd.uniform(0.25, 1.1)
        np.subtract.at(high, (py[ok].astype(int), px[ok].astype(int)), depth)
        np.add.at(high, (py[ok].astype(int) + 1, px[ok].astype(int)), depth * 0.45)
    for _ in range(420):
        cx, cy, r = rnd.random() * (w - 20) + 10, rnd.random() * (h - 20) + 10, rnd.uniform(0.7, 2.6)
        a, b = slice(int(cy) - 6, int(cy) + 7), slice(int(cx) - 6, int(cx) + 7)
        high[a, b] -= np.exp(-((x[a, b] - cx) ** 2 + (y[a, b] - cy) ** 2) / (r * r)) * r * 0.9
    k = np.array([1, 2, 1], np.float32) / 4
    for axis in (0, 1):
        high = np.apply_along_axis(lambda v: np.convolve(v, k, "same"), axis, high)
    dy, dx = np.gradient(high)
    data = np.dstack([0.5 + dx * 0.42, 0.5 + dy * 0.42, 0.55 * cloud(4, 21) + 0.30 * cloud(9, 22) + 0.15 * cloud(26, 23)])
    data[[0, -1]] = data[:, [0, -1]] = 0.5
    return picture("skin", data[::-1], 88)


def layer(mesh, name, passes):
    n = len(mesh.vertices)
    data = np.empty(n * 4, np.float32)
    mesh.color_attributes[name].data.foreach_get("color", data)
    data = data.reshape(n, 4)[:, :3]
    edges = np.empty(len(mesh.edges) * 2, np.int64)
    mesh.edges.foreach_get("vertices", edges)
    a, b = edges.reshape(-1, 2).T
    count = np.bincount(np.concatenate([a, b]), minlength=n)[:, None]
    for _ in range(passes):  # takes the grain out
        near = np.zeros_like(data)
        np.add.at(near, a, data[b])
        np.add.at(near, b, data[a])
        data = data * 0.4 + near / np.maximum(count, 1) * 0.6
    return data


def packed(thing, normals_from=None, light=True, passes=2):
    """Every corner in 20 bytes: where it is, which way it faces, and its light"""
    mesh = thing.data
    n = len(mesh.vertices)
    at, facing = np.empty(n * 3, np.float32), np.empty(n * 3, np.float32)
    mesh.vertices.foreach_get("co", at)
    mesh.vertices.foreach_get("normal", facing)
    at, facing = at.reshape(n, 3), facing.reshape(n, 3)
    if normals_from:
        full = normals_from.data
        tree = BVHTree.FromPolygons([v.co for v in full.vertices], [p.vertices for p in full.polygons])
        for i, p in enumerate(at):
            _, _, face, _ = tree.find_nearest(Vector(p))
            facing[i] = sum((full.vertices[k].normal for k in full.polygons[face].vertices), Vector()).normalized()
    mesh.calc_loop_triangles()
    tri = np.empty(len(mesh.loop_triangles) * 3, np.int64)
    mesh.loop_triangles.foreach_get("vertices", tri)
    turned = lambda v: np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1)  # to the page's axes
    out = np.zeros(n, np.dtype([("p", "<i2", 4), ("n", "i1", 4), ("sun", "u1", 4), ("sky", "u1", 4)]))
    out["p"][:, :3] = np.round(turned(at) / 4 * 32767)
    out["n"][:, :3] = np.round(turned(facing) * 127)
    if light:
        for key, name, most in (("sun", "by sun", 3.0), ("sky", "by sky", 1.0)):
            c = layer(mesh, name, passes)
            most_green = np.where(at[:, 2] < 0.14, 0.40, 0.50) if thing.name != "litter" else 0.40  # thin wax would turn green
            c[:, 1] = np.minimum(c[:, 1], c[:, 0] * most_green)
            c[:, 2] = np.minimum(c[:, 2], c[:, 0] * 0.08)
            out[key][:, :3] = np.round(np.sqrt(np.clip(c / most, 0, 1)) * 255)
    # In the order that the triangles use them, which packs better
    order = np.full(n, -1)
    seen, first = np.unique(tri, return_index=True)
    order[seen[np.argsort(first)]] = np.arange(len(seen))
    used = np.zeros(len(seen), np.int64)
    used[order[seen]] = seen
    return out[used], order[tri]


def write():
    """Step 4: everything that the page loads"""
    sizes = {}
    # What the sun and the sky do to the floor, next to what they'd do to an empty one. The glow is what comes through the wax
    for which, most in (("sun", 1.5), ("sky", 1.25)):
        data = np.load(temp(f"floor-{which}.npy"))
        edge = np.concatenate([data[:40].reshape(-1, 3), data[-40:].reshape(-1, 3), data[:, :40].reshape(-1, 3)])
        part = data / np.median(edge, 0)
        if which == "sun":
            h, w = part.shape[:2]
            left, near, wide, deep = FLOOR
            gy, gx = np.mgrid[0:h, 0:w].astype(np.float32)
            px, py = left + (gx + 0.5) / w * wide, near + (gy + 0.5) / h * deep
            sun = Vector((-0.85, 0.42, 0.38)).normalized()
            enter, leave = np.full_like(px, -9), np.full_like(px, 9)
            for p, s, half, mid in ((px, sun.x, WIDE / 2, 0), (py, sun.y, DEEP / 2, 0), (np.zeros_like(px), sun.z, HIGH / 2, HIGH / 2)):
                a, b = (mid - half - p) / s, (mid + half - p) / s
                enter, leave = np.maximum(enter, np.minimum(a, b)), np.minimum(leave, np.maximum(a, b))
            through = np.maximum(0, leave - np.maximum(enter, 0))[:, :, None]
            dark = np.clip(1 - part.mean(2, keepdims=True), 0, 1)
            part = part + dark * np.exp(-through * np.array([0.95, 2.6, 7.0])) * np.array([1.15, 0.36, 0.10])
        part = np.minimum(part, 1.12 if which == "sun" else 1.02)
        # Fades to nothing at the border, so that no edge shows
        h, w = part.shape[:2]
        gy, gx = np.mgrid[0:h, 0:w]
        rim = np.clip(np.minimum.reduce([gx, w - 1 - gx, gy, h - 1 - gy]) / 90, 0, 1)[:, :, None]
        part = 1 + (part - 1) * rim * rim * (3 - 2 * rim)
        sizes[which] = picture(f"floor-{which}", np.sqrt(np.clip(part / most, 0, 1)), 90)
    room = np.load(temp("room.npy"))
    sizes["room"] = picture("room", np.sqrt(room / (room + 1)), 90)
    sizes["skin"] = skin()
    parts, blob, at = {}, b"", 0
    for name, thing, args in (("block", "light block", {"normals_from": bpy.data.objects["block"], "passes": 3}), ("litter", "litter", {"passes": 1}), ("stylus", "stylus", {"light": False})):
        points, faces = packed(bpy.data.objects[thing], **args)
        assert len(points) < 65536, f"{name} has too many corners"
        a, b = points.tobytes(), faces.astype("<u2").tobytes()
        b += b"\0" * (-len(b) % 4)
        parts[name] = {"points": [at, len(points)], "faces": [at + len(a), len(faces)]}
        blob += a + b
        at += len(a) + len(b)
    head = json.dumps({"parts": parts, "floor": FLOOR}).encode()
    head += b" " * (-len(head) % 4)
    data = gzip.compress(struct.pack("<I", len(head)) + head + blob, 9, mtime=0)
    # Not .bin: download managers take those away from the browser
    with open(os.path.join(OUT, "wax.mesh"), "wb") as f:
        f.write(data)
    sizes["wax.mesh"] = len(data)
    return {**sizes, **{k: [v["points"][1], v["faces"][1] // 3] for k, v in parts.items()}}


if __name__ == "__main__":
    print(corners(), floor_light("sun"), floor_light("sky"), reflections(), write())
