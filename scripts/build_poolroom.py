#!/usr/bin/env python3
"""
Blender 4.0 Headless Modeling Script for Liminal Poolroom Demo.
Builds a monumental 110m x 240m multi-zone Poolrooms architectural complex inspired by
classic Blender dreamcore / Poolrooms renders:
  1. 228m Endless Semicircular Rounded-Arch Tiled Arcade & Cloister (Images 1 & 2)
  2. 45-degree Beveled White-Tiled Catwalk Bridges over Deep Dark-Teal Water (Image 3)
  3. Soaring 13.6m Sloped-Buttress Tiled Citadel Wall with Recessed Water-Level Doorways (Image 4)
  4. Unobstructed 110m x 230m Recessed Square-Panel Glowing Ceiling Grid (Images 2 & 3)

Exports:
  - public/models/poolroom.glb
  - src/scene/poolroomMeta.json
"""

import json
import math
import os
import bpy
import bmesh
from mathutils import Vector

TILE_WORLD_SIZE = 0.40  # 0.40m x 0.40m square porcelain tiles
TILES_PER_TEX = 8.0     # 8x8 tiles per UV unit
UV_SCALE = 1.0 / (TILE_WORLD_SIZE * TILES_PER_TEX)  # 1 UV = 3.20m

WATER_Y = 0.0
DECK_Y = 0.32
SHALLOW_Y = -0.26
DEEP_Y = -2.40
CEILING_Y = 9.40
SANCTUM_CEILING_Y = 13.80


def t2b(tx: float, ty: float, tz: float) -> Vector:
    """Convert Three.js world coordinates (x, y_up, z) to Blender (x, y_forward, z_up)."""
    return Vector((tx, -tz, ty))


def dir_t2b(dx: float, dy: float, dz: float) -> Vector:
    """Convert a Three.js outward normal direction to Blender space."""
    v = Vector((dx, -dz, dy))
    if v.length > 1e-6:
        v.normalize()
    return v


class ArchBuilder:
    def __init__(self):
        self.bm_above = bmesh.new()
        self.bm_sub = bmesh.new()
        self.bm_ceil = bmesh.new()
        self.bm_lights = bmesh.new()
        self.colliders = []
        self.floor_zones = []

    def add_collider(self, min_x: float, max_x: float, min_z: float, max_z: float):
        self.colliders.append({
            "minX": round(min(min_x, max_x), 3),
            "maxX": round(max(min_x, max_x), 3),
            "minZ": round(min(min_z, max_z), 3),
            "maxZ": round(max(min_z, max_z), 3),
        })

    def add_floor_zone(
        self,
        min_x: float,
        max_x: float,
        min_z: float,
        max_z: float,
        y0: float,
        y1: float = None,
        ramp_axis: str = "none",
        priority: int = 1,
    ):
        self.floor_zones.append({
            "minX": round(min(min_x, max_x), 3),
            "maxX": round(max(min_x, max_x), 3),
            "minZ": round(min(min_z, max_z), 3),
            "maxZ": round(max(min_z, max_z), 3),
            "y0": round(y0, 3),
            "y1": round(y0 if y1 is None else y1, 3),
            "rampAxis": ramp_axis,
            "priority": priority,
        })

    def add_quad(
        self,
        bm: bmesh.types.BMesh,
        p0: Vector,
        p1: Vector,
        p2: Vector,
        p3: Vector,
        outward_three: tuple = None,
    ):
        """
        Create a quad and, if outward_three=(nx,ny,nz) is supplied, analytically verify
        and orient its face normal so backface culling NEVER hides a visible surface.
        """
        if (p0 - p1).length < 1e-5 or (p1 - p2).length < 1e-5 or (p2 - p3).length < 1e-5 or (p3 - p0).length < 1e-5:
            return None
        v0 = bm.verts.new(p0)
        v1 = bm.verts.new(p1)
        v2 = bm.verts.new(p2)
        v3 = bm.verts.new(p3)
        try:
            face = bm.faces.new((v0, v1, v2, v3))
            face.normal_update()
            if outward_three is not None:
                expected = dir_t2b(*outward_three)
                if face.normal.dot(expected) < 0.0:
                    face.normal_flip()
                    face.normal_update()
            return face
        except ValueError:
            return None

    def add_box(
        self,
        bm: bmesh.types.BMesh,
        x0: float,
        x1: float,
        y0: float,
        y1: float,
        z0: float,
        z1: float,
        top=True,
        bottom=True,
        front=True,
        back=True,
        left=True,
        right=True,
    ):
        ax, bx = min(x0, x1), max(x0, x1)
        ay, by = min(y0, y1), max(y0, y1)
        az, bz = min(z0, z1), max(z0, z1)
        if bx - ax < 1e-4 or by - ay < 1e-4 or bz - az < 1e-4:
            return

        p_n_bl = t2b(ax, ay, az)
        p_n_br = t2b(bx, ay, az)
        p_n_tr = t2b(bx, by, az)
        p_n_tl = t2b(ax, by, az)

        p_s_bl = t2b(ax, ay, bz)
        p_s_br = t2b(bx, ay, bz)
        p_s_tr = t2b(bx, by, bz)
        p_s_tl = t2b(ax, by, bz)

        if top:
            self.add_quad(bm, p_s_tl, p_s_tr, p_n_tr, p_n_tl, (0, 1, 0))
        if bottom:
            self.add_quad(bm, p_n_bl, p_n_br, p_s_br, p_s_bl, (0, -1, 0))
        if front:   # +Z (South)
            self.add_quad(bm, p_s_bl, p_s_br, p_s_tr, p_s_tl, (0, 0, 1))
        if back:    # -Z (North)
            self.add_quad(bm, p_n_br, p_n_bl, p_n_tl, p_n_tr, (0, 0, -1))
        if right:   # +X (East)
            self.add_quad(bm, p_s_br, p_n_br, p_n_tr, p_s_tr, (1, 0, 0))
        if left:    # -X (West)
            self.add_quad(bm, p_n_bl, p_s_bl, p_s_tl, p_n_tl, (-1, 0, 0))

    def add_beveled_walkway(
        self,
        x0: float,
        x1: float,
        z0: float,
        z1: float,
        top_y: float = DECK_Y,
        sub_bottom_y: float = DEEP_Y,
        bevel: float = 0.18,
        bevel_left=False,
        bevel_right=False,
        bevel_front=False,
        bevel_back=False,
    ):
        ax, bx = min(x0, x1), max(x0, x1)
        az, bz = min(z0, z1), max(z0, z1)

        ix0 = ax + (bevel if bevel_left else 0.0)
        ix1 = bx - (bevel if bevel_right else 0.0)
        iz0 = az + (bevel if bevel_back else 0.0)
        iz1 = bz - (bevel if bevel_front else 0.0)
        mid_y = top_y - bevel

        # Top deck
        self.add_quad(
            self.bm_above,
            t2b(ix0, top_y, iz1),
            t2b(ix1, top_y, iz1),
            t2b(ix1, top_y, iz0),
            t2b(ix0, top_y, iz0),
            (0, 1, 0),
        )

        # 45-degree beveled coping strips
        if bevel_right:
            self.add_quad(
                self.bm_above,
                t2b(bx, mid_y, bz if bevel_front else iz1),
                t2b(bx, mid_y, az if bevel_back else iz0),
                t2b(ix1, top_y, iz0),
                t2b(ix1, top_y, iz1),
                (1, 1, 0),
            )
        if bevel_left:
            self.add_quad(
                self.bm_above,
                t2b(ax, mid_y, az if bevel_back else iz0),
                t2b(ax, mid_y, bz if bevel_front else iz1),
                t2b(ix0, top_y, iz1),
                t2b(ix0, top_y, iz0),
                (-1, 1, 0),
            )
        if bevel_front:
            self.add_quad(
                self.bm_above,
                t2b(ax if bevel_left else ix0, mid_y, bz),
                t2b(bx if bevel_right else ix1, mid_y, bz),
                t2b(ix1, top_y, iz1),
                t2b(ix0, top_y, iz1),
                (0, 1, 1),
            )
        if bevel_back:
            self.add_quad(
                self.bm_above,
                t2b(bx if bevel_right else ix1, mid_y, az),
                t2b(ax if bevel_left else ix0, mid_y, az),
                t2b(ix0, top_y, iz0),
                t2b(ix1, top_y, iz0),
                (0, 1, -1),
            )

        y_side_east = mid_y if bevel_right else top_y
        y_side_west = mid_y if bevel_left else top_y
        y_side_south = mid_y if bevel_front else top_y
        y_side_north = mid_y if bevel_back else top_y

        if y_side_east > WATER_Y:
            self.add_quad(
                self.bm_above,
                t2b(bx, WATER_Y, bz),
                t2b(bx, WATER_Y, az),
                t2b(bx, y_side_east, az),
                t2b(bx, y_side_east, bz),
                (1, 0, 0),
            )
        if y_side_west > WATER_Y:
            self.add_quad(
                self.bm_above,
                t2b(ax, WATER_Y, az),
                t2b(ax, WATER_Y, bz),
                t2b(ax, y_side_west, bz),
                t2b(ax, y_side_west, az),
                (-1, 0, 0),
            )
        if y_side_south > WATER_Y:
            self.add_quad(
                self.bm_above,
                t2b(ax, WATER_Y, bz),
                t2b(bx, WATER_Y, bz),
                t2b(bx, y_side_south, bz),
                t2b(ax, y_side_south, bz),
                (0, 0, 1),
            )
        if y_side_north > WATER_Y:
            self.add_quad(
                self.bm_above,
                t2b(bx, WATER_Y, az),
                t2b(ax, WATER_Y, az),
                t2b(ax, y_side_north, az),
                t2b(bx, y_side_north, az),
                (0, 0, -1),
            )

        if sub_bottom_y < WATER_Y:
            self.add_box(
                self.bm_sub,
                ax,
                bx,
                sub_bottom_y,
                WATER_Y,
                az,
                bz,
                top=False,
                bottom=False,
            )

    def add_rounded_arch_bay(
        self,
        x_west: float,
        x_east: float,
        z_south: float,
        z_north: float,
        open_z_south: float,
        open_z_north: float,
        floor_y: float,
        spring_y: float,
        top_y: float,
        segments: int = 16,
    ):
        """
        True 3D semicircular rounded arch bay with verified outward normals on East spandrel,
        West spandrel, piers, and inner curved barrel-vault soffit (Reference Images 1 & 2).
        """
        z_mid = 0.5 * (open_z_south + open_z_north)
        radius = 0.5 * abs(open_z_south - open_z_north)
        crown_y = spring_y + radius

        # 1. South and North Piers up to spring_y (hide adjacent bay seam faces front/back)
        # South pier: z in [open_z_south, z_south]; inner reveal faces -Z (into arch opening)
        above_low = max(WATER_Y, floor_y)
        self.add_box(
            self.bm_above,
            x_west,
            x_east,
            above_low,
            spring_y,
            open_z_south,
            z_south,
            top=False,
            bottom=False,
            front=False,
            back=True,   # Inner arch reveal at open_z_south facing -Z!
        )
        # North pier: z in [z_north, open_z_north]; inner reveal faces +Z (into arch opening)
        self.add_box(
            self.bm_above,
            x_west,
            x_east,
            above_low,
            spring_y,
            z_north,
            open_z_north,
            top=False,
            bottom=False,
            front=True,  # Inner arch reveal at open_z_north facing +Z!
            back=False,
        )

        if floor_y < WATER_Y:
            self.add_box(
                self.bm_sub,
                x_west,
                x_east,
                floor_y,
                WATER_Y,
                open_z_south,
                z_south,
                top=False,
                bottom=False,
                front=False,
                back=True,
            )
            self.add_box(
                self.bm_sub,
                x_west,
                x_east,
                floor_y,
                WATER_Y,
                z_north,
                open_z_north,
                top=False,
                bottom=False,
                front=True,
                back=False,
            )

        # 2. Continuous upper wall above crown_y up to top_y
        if top_y > crown_y + 0.01:
            self.add_box(
                self.bm_above,
                x_west,
                x_east,
                crown_y,
                top_y,
                z_north,
                z_south,
                top=False,
                bottom=False,
                front=False,
                back=False,
            )

        # 3. Side pier flanks beside the semicircle (spring_y .. crown_y)
        self.add_box(
            self.bm_above,
            x_west,
            x_east,
            spring_y,
            crown_y,
            open_z_south,
            z_south,
            top=False,
            bottom=False,
            front=False,
            back=False,
        )
        self.add_box(
            self.bm_above,
            x_west,
            x_east,
            spring_y,
            crown_y,
            z_north,
            open_z_north,
            top=False,
            bottom=False,
            front=False,
            back=False,
        )

        # 4. Semicircular Arch Spandrels & Curved Inner Barrel Vault Soffit
        ring_pts = []
        for i in range(segments + 1):
            theta = (math.pi * i) / segments
            az = z_mid + math.cos(theta) * radius
            ay = spring_y + math.sin(theta) * radius
            ring_pts.append((az, ay, theta))

        for i in range(segments):
            z0, y0, th0 = ring_pts[i]
            z1, y1, th1 = ring_pts[i + 1]
            th_mid = 0.5 * (th0 + th1)
            # Inward radial normal toward arch center (z_mid, spring_y)
            inward_ny = -math.sin(th_mid)
            inward_nz = -math.cos(th_mid)

            # Curved inner barrel soffit (verified inward/downward normal!)
            self.add_quad(
                self.bm_above,
                t2b(x_east, y0, z0),
                t2b(x_west, y0, z0),
                t2b(x_west, y1, z1),
                t2b(x_east, y1, z1),
                (0.0, inward_ny, inward_nz),
            )

            # East (+X) spandrel face up to crown_y (verified +X outward normal!)
            self.add_quad(
                self.bm_above,
                t2b(x_east, y0, z0),
                t2b(x_east, y1, z1),
                t2b(x_east, crown_y, z1),
                t2b(x_east, crown_y, z0),
                (1.0, 0.0, 0.0),
            )

            # West (-X) spandrel face up to crown_y (verified -X outward normal!)
            self.add_quad(
                self.bm_above,
                t2b(x_west, y1, z1),
                t2b(x_west, y0, z0),
                t2b(x_west, crown_y, z0),
                t2b(x_west, crown_y, z1),
                (-1.0, 0.0, 0.0),
            )

        self.add_collider(x_west, x_east, open_z_south, z_south)
        self.add_collider(x_west, x_east, z_north, open_z_north)

    def add_battered_buttress_x(
        self,
        wall_x: float,
        project_dir: float,  # -1 projects West (-X); +1 projects East (+X)
        z_center: float,
        width_z: float,
        base_proj: float,
        top_proj: float,
        base_y: float,
        top_y: float,
    ):
        z0 = z_center - width_z * 0.5
        z1 = z_center + width_z * 0.5

        def x_at(y_val: float) -> float:
            t = max(0.0, min(1.0, (y_val - base_y) / max(0.01, top_y - base_y)))
            proj = base_proj + (top_proj - base_proj) * t
            return wall_x + project_dir * proj

        x_w = x_at(WATER_Y)
        x_t = x_at(top_y)

        # Sloped front face (outward along project_dir, slightly upward)
        self.add_quad(
            self.bm_above,
            t2b(x_w, WATER_Y, z0),
            t2b(x_w, WATER_Y, z1),
            t2b(x_t, top_y, z1),
            t2b(x_t, top_y, z0),
            (project_dir, 0.15, 0.0),
        )
        # South (+Z) trapezoid face
        self.add_quad(
            self.bm_above,
            t2b(x_w, WATER_Y, z1),
            t2b(wall_x, WATER_Y, z1),
            t2b(wall_x, top_y, z1),
            t2b(x_t, top_y, z1),
            (0.0, 0.0, 1.0),
        )
        # North (-Z) trapezoid face
        self.add_quad(
            self.bm_above,
            t2b(wall_x, WATER_Y, z0),
            t2b(x_w, WATER_Y, z0),
            t2b(x_t, top_y, z0),
            t2b(wall_x, top_y, z0),
            (0.0, 0.0, -1.0),
        )

        if base_y < WATER_Y:
            x_b = x_at(base_y)
            self.add_quad(
                self.bm_sub,
                t2b(x_b, base_y, z0),
                t2b(x_b, base_y, z1),
                t2b(x_w, WATER_Y, z1),
                t2b(x_w, WATER_Y, z0),
                (project_dir, 0.15, 0.0),
            )
            self.add_quad(
                self.bm_sub,
                t2b(x_b, base_y, z1),
                t2b(wall_x, base_y, z1),
                t2b(wall_x, WATER_Y, z1),
                t2b(x_w, WATER_Y, z1),
                (0.0, 0.0, 1.0),
            )
            self.add_quad(
                self.bm_sub,
                t2b(wall_x, base_y, z0),
                t2b(x_b, base_y, z0),
                t2b(x_w, WATER_Y, z0),
                t2b(wall_x, WATER_Y, z0),
                (0.0, 0.0, -1.0),
            )

        self.add_collider(wall_x, wall_x + project_dir * base_proj, z0, z1)

    def add_stairs_z(
        self,
        x0: float,
        x1: float,
        z_high: float,
        z_low: float,
        y_high: float,
        y_low: float,
        steps: int = 4,
    ):
        dz = (z_low - z_high) / steps
        dy = (y_low - y_high) / steps
        for i in range(steps):
            sz0 = z_high + dz * i
            sz1 = z_high + dz * (i + 1)
            sy_top = y_high + dy * (i + 0.5)
            if sy_top > WATER_Y + 0.005:
                self.add_box(self.bm_above, x0, x1, WATER_Y, sy_top, sz0, sz1, bottom=False)
                self.add_box(self.bm_sub, x0, x1, y_low - 0.15, WATER_Y, sz0, sz1, top=False, bottom=False)
            else:
                self.add_box(self.bm_sub, x0, x1, y_low - 0.15, sy_top, sz0, sz1, bottom=False)

        if z_low < z_high:
            self.add_floor_zone(x0, x1, z_low, z_high, y_low, y_high, ramp_axis="z", priority=10)
        else:
            self.add_floor_zone(x0, x1, z_high, z_low, y_high, y_low, ramp_axis="z", priority=10)


def apply_world_tile_uvs(bm: bmesh.types.BMesh, scale: float = UV_SCALE, per_quad_unit_uv: bool = False):
    uv_layer = bm.loops.layers.uv.verify()
    bm.faces.ensure_lookup_table()

    if per_quad_unit_uv:
        unit_coords = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
        for face in bm.faces:
            for idx, loop in enumerate(face.loops):
                loop[uv_layer].uv = unit_coords[idx % 4]
        return

    for face in bm.faces:
        face.normal_update()
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)

        if az >= 0.85:
            for loop in face.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * scale, co.y * scale)
        elif ax >= 0.85 and az < 0.25:
            for loop in face.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.y * scale, co.z * scale)
        elif ay >= 0.85 and az < 0.25:
            for loop in face.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * scale, co.z * scale)
        else:
            up = Vector((0.0, 0.0, 1.0))
            horiz = up.cross(n)
            if horiz.length < 1e-4:
                horiz = Vector((1.0, 0.0, 0.0))
            else:
                horiz.normalize()
            tangent_v = n.cross(horiz).normalized()

            for loop in face.loops:
                co = loop.vert.co
                u = co.dot(horiz) * scale
                v = co.dot(tangent_v) * scale
                loop[uv_layer].uv = (u, v)


def build_mesh_object(
    name: str,
    bm: bmesh.types.BMesh,
    mat: bpy.types.Material,
    uv_scale: float = UV_SCALE,
    per_quad_unit_uv: bool = False,
):
    if not per_quad_unit_uv:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
    bm.normal_update()
    apply_world_tile_uvs(bm, uv_scale, per_quad_unit_uv=per_quad_unit_uv)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    for poly in mesh.polygons:
        poly.use_smooth = False

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def make_pbr_material(name: str, base_color=(0.95, 0.97, 0.98, 1.0), roughness=0.16, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = base_color
        bsdf.inputs["Roughness"].default_value = roughness
        if emission_strength > 0.0 and "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (1.0, 1.0, 1.0, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    builder = ArchBuilder()

    Z_SOUTH_END = 56.0
    Z_NORTH_END = -172.0
    X_WEST_CLOISTER = -23.2
    X_EAST_HORIZON = 58.0

    # =========================================================================
    # 1. 228m ENDLESS SEMICIRCULAR ROUNDED-ARCH ARCADE (Reference Images 1 & 2)
    # =========================================================================
    ARC_X_W = -15.2
    ARC_X_E = -13.6
    bay_len = 4.0
    num_arches = 56

    for k in range(num_arches):
        bz_south = 54.4 - k * bay_len
        bz_north = bz_south - bay_len
        z_mid = 0.5 * (bz_south + bz_north)
        open_half = 1.15

        arch_floor = DECK_Y if z_mid > 23.0 else (SHALLOW_Y if z_mid > -52.0 else DECK_Y)

        builder.add_rounded_arch_bay(
            x_west=ARC_X_W,
            x_east=ARC_X_E,
            z_south=bz_south,
            z_north=bz_north,
            open_z_south=z_mid + open_half,
            open_z_north=z_mid - open_half,
            floor_y=arch_floor,
            spring_y=4.0,
            top_y=CEILING_Y,
            segments=16,
        )

    builder.add_box(builder.bm_above, ARC_X_W, ARC_X_E, WATER_Y, CEILING_Y, 54.4, Z_SOUTH_END)
    builder.add_collider(ARC_X_W, ARC_X_E, 54.4, Z_SOUTH_END)

    # West Cloister Enclosure Wall & Floor
    builder.add_box(builder.bm_above, X_WEST_CLOISTER - 0.8, X_WEST_CLOISTER, WATER_Y, CEILING_Y, Z_NORTH_END, Z_SOUTH_END)
    builder.add_box(builder.bm_sub, X_WEST_CLOISTER - 0.8, X_WEST_CLOISTER, SHALLOW_Y - 0.2, WATER_Y, Z_NORTH_END, Z_SOUTH_END)
    builder.add_collider(X_WEST_CLOISTER - 0.8, X_WEST_CLOISTER, Z_NORTH_END, Z_SOUTH_END)

    builder.add_beveled_walkway(X_WEST_CLOISTER, ARC_X_W, 24.0, Z_SOUTH_END, top_y=DECK_Y, sub_bottom_y=SHALLOW_Y)
    builder.add_floor_zone(X_WEST_CLOISTER, ARC_X_E, 24.0, Z_SOUTH_END, DECK_Y, priority=3)
    builder.add_stairs_z(X_WEST_CLOISTER, ARC_X_W, 24.0, 20.8, DECK_Y, SHALLOW_Y, steps=4)

    # =========================================================================
    # 2. GRAND PROMENADE & SHALLOW WADING BASIN (Unobstructed 220m Horizon!)
    # =========================================================================
    builder.add_beveled_walkway(
        -13.6,
        -8.4,
        24.0,
        Z_SOUTH_END,
        top_y=DECK_Y,
        sub_bottom_y=DEEP_Y,
        bevel=0.18,
        bevel_right=True,
        bevel_back=True,
    )
    builder.add_floor_zone(-13.6, -8.4, 24.0, Z_SOUTH_END, DECK_Y, priority=4)

    builder.add_collider(-8.35, -8.05, 30.1, Z_SOUTH_END)
    builder.add_collider(-8.35, -8.05, 24.0, 27.5)

    # Grand 4-step tiled stairs into the Shallow Wading Basin
    builder.add_stairs_z(-13.6, -8.4, 24.0, 20.8, DECK_Y, SHALLOW_Y, steps=4)

    # Shallow Wading Basin (x = -23.2 .. +18.0, z = -48.0 .. +20.8)
    builder.add_box(
        builder.bm_sub,
        X_WEST_CLOISTER,
        18.0,
        DEEP_Y,
        SHALLOW_Y,
        -48.0,
        20.8,
        top=True,
        bottom=False,
    )
    builder.add_floor_zone(X_WEST_CLOISTER, 17.6, -47.6, 20.8, SHALLOW_Y, priority=2)

    builder.add_collider(17.7, 18.2, -48.2, 20.8)
    builder.add_collider(-8.2, 18.2, -48.2, -47.7)

    # Far-North Endless Horizon Promenade (z = -48.0 .. -172.0) keeping center horizon 100% open!
    builder.add_stairs_z(-13.6, -8.4, -51.2, -48.0, DECK_Y, SHALLOW_Y, steps=4)
    builder.add_beveled_walkway(
        -13.6,
        -8.4,
        Z_NORTH_END,
        -51.2,
        top_y=DECK_Y,
        sub_bottom_y=DEEP_Y,
        bevel=0.18,
        bevel_right=True,
    )
    builder.add_floor_zone(-13.6, -8.4, -165.0, -51.2, DECK_Y, priority=4)
    builder.add_collider(-8.35, -8.05, -168.0, -51.2)

    # =========================================================================
    # 3. IMAGE-3 WINDING 45-DEGREE BEVELED CATWALKS OVER DEEP DARK WATER
    # =========================================================================
    builder.add_beveled_walkway(
        -8.4,
        3.2,
        27.6,
        30.0,
        top_y=DECK_Y,
        sub_bottom_y=DEEP_Y,
        bevel=0.20,
        bevel_front=True,
        bevel_back=True,
        bevel_right=True,
    )
    builder.add_floor_zone(-8.6, 3.2, 27.6, 30.0, DECK_Y, priority=5)
    builder.add_collider(-8.1, 3.3, 30.05, 30.35)
    builder.add_collider(-8.1, 0.7, 27.25, 27.55)

    builder.add_beveled_walkway(
        0.8,
        3.2,
        18.0,
        27.6,
        top_y=DECK_Y,
        sub_bottom_y=DEEP_Y,
        bevel=0.20,
        bevel_left=True,
        bevel_right=True,
    )
    builder.add_floor_zone(0.8, 3.2, 18.0, 27.8, DECK_Y, priority=5)
    builder.add_collider(0.45, 0.75, 20.8, 27.3)
    builder.add_collider(3.25, 3.55, 20.8, 30.2)

    # Layered beveled pool walls receding across the Deep Dark-Teal Sea (exact Image 3 depth!)
    builder.add_beveled_walkway(3.2, 26.0, 22.0, 24.2, top_y=DECK_Y, sub_bottom_y=DEEP_Y, bevel=0.20, bevel_front=True, bevel_back=True, bevel_right=True)
    builder.add_beveled_walkway(23.8, 26.0, -90.0, 22.0, top_y=0.56, sub_bottom_y=DEEP_Y, bevel=0.20, bevel_left=True, bevel_right=True)
    builder.add_beveled_walkway(26.0, 44.0, -18.0, -15.6, top_y=0.68, sub_bottom_y=DEEP_Y, bevel=0.20, bevel_front=True, bevel_back=True)
    builder.add_beveled_walkway(36.0, 38.4, -140.0, -18.0, top_y=0.68, sub_bottom_y=DEEP_Y, bevel=0.20, bevel_left=True, bevel_right=True)

    builder.add_stairs_z(0.8, 3.2, 18.0, 14.8, DECK_Y, SHALLOW_Y, steps=4)

    # =========================================================================
    # 4. IMAGE-4 MONUMENTAL SLOPED-BUTTRESS CITADEL WALL & WATER DOORWAYS
    # Positioned along x = 5.6 .. 8.8 (z = -42.0 .. +13.6) so the central corridor
    # (-13.6 .. +5.6) stays completely open all the way to the -172m vanishing point!
    # =========================================================================
    CIT_X0 = 5.6
    CIT_X1 = 8.8  # 3.2m deep monumental recessed tunnel doorways!
    DOOR_TOP_Y = 2.50
    doors_east = [(-26.5, -23.9), (-11.3, -8.7), (3.9, 6.5)]

    z_cursor = -42.0
    for dz0, dz1 in doors_east:
        if dz0 > z_cursor:
            builder.add_box(builder.bm_above, CIT_X0, CIT_X1, WATER_Y, CEILING_Y, z_cursor, dz0, top=False, bottom=False)
            builder.add_box(builder.bm_sub, CIT_X0, CIT_X1, SHALLOW_Y, WATER_Y, z_cursor, dz0, top=False, bottom=False)
            builder.add_collider(CIT_X0, CIT_X1, z_cursor, dz0)

        # Deep 3.2m rectangular doorway lintel & ceiling soffit
        builder.add_box(
            builder.bm_above,
            CIT_X0,
            CIT_X1,
            DOOR_TOP_Y,
            CEILING_Y,
            dz0,
            dz1,
            top=False,
            bottom=True,
        )
        z_cursor = dz1

    if z_cursor < 13.6:
        builder.add_box(builder.bm_above, CIT_X0, CIT_X1, WATER_Y, CEILING_Y, z_cursor, 13.6, top=False, bottom=False)
        builder.add_box(builder.bm_sub, CIT_X0, CIT_X1, SHALLOW_Y, WATER_Y, z_cursor, 13.6, top=False, bottom=False)
        builder.add_collider(CIT_X0, CIT_X1, z_cursor, 13.6)

    # Sloped/Battered White-Tiled Buttresses projecting out into the shallow water (Image 4!)
    buttress_z_list = [10.4, 0.2, -4.4, -15.0, -20.0, -30.4, -36.8]
    for bz in buttress_z_list:
        builder.add_battered_buttress_x(
            wall_x=CIT_X0,
            project_dir=-1.0,
            z_center=bz,
            width_z=1.20,
            base_proj=1.35,
            top_proj=0.30,
            base_y=SHALLOW_Y,
            top_y=CEILING_Y,
        )

    # Soaring 13.8m Sky-Lit Inner Sanctum East of the Citadel Doorways (x = 8.8 .. 17.4)
    builder.add_box(builder.bm_above, 17.0, 18.0, WATER_Y, SANCTUM_CEILING_Y, -34.0, 13.6, top=False, bottom=False)
    builder.add_box(builder.bm_sub, 17.0, 18.0, SHALLOW_Y, WATER_Y, -34.0, 13.6, top=False, bottom=False)
    builder.add_collider(17.0, 18.0, -34.0, 13.6)

    # =========================================================================
    # 5. DEEP POOL FLOOR & SOUTH WALL
    # =========================================================================
    builder.add_quad(
        builder.bm_sub,
        t2b(X_WEST_CLOISTER, DEEP_Y, Z_SOUTH_END),
        t2b(X_EAST_HORIZON, DEEP_Y, Z_SOUTH_END),
        t2b(X_EAST_HORIZON, DEEP_Y, Z_NORTH_END),
        t2b(X_WEST_CLOISTER, DEEP_Y, Z_NORTH_END),
        (0, 1, 0),
    )

    builder.add_box(builder.bm_above, X_WEST_CLOISTER, X_EAST_HORIZON, WATER_Y, CEILING_Y, Z_SOUTH_END, Z_SOUTH_END + 1.0)
    builder.add_collider(X_WEST_CLOISTER, X_EAST_HORIZON, Z_SOUTH_END - 0.2, Z_SOUTH_END + 1.0)

    # =========================================================================
    # 6. MASSIVE 110m x 230m CEILING GRID & SOFT-GLOWING SQUARE LIGHT PANELS
    # =========================================================================
    builder.add_quad(
        builder.bm_ceil,
        t2b(X_WEST_CLOISTER, CEILING_Y, Z_NORTH_END),
        t2b(X_EAST_HORIZON, CEILING_Y, Z_NORTH_END),
        t2b(X_EAST_HORIZON, CEILING_Y, Z_SOUTH_END),
        t2b(X_WEST_CLOISTER, CEILING_Y, Z_SOUTH_END),
        (0, -1, 0),
    )

    # 2.1m x 2.1m square light quads with 0..1 unit UVs so each panel renders a soft halo rim!
    panel_half = 1.05
    panel_y = CEILING_Y - 0.025
    x_curr = -20.8
    while x_curr <= 52.0:
        z_curr = 52.0
        while z_curr >= -166.0:
            builder.add_quad(
                builder.bm_lights,
                t2b(x_curr - panel_half, panel_y, z_curr + panel_half),
                t2b(x_curr + panel_half, panel_y, z_curr + panel_half),
                t2b(x_curr + panel_half, panel_y, z_curr - panel_half),
                t2b(x_curr - panel_half, panel_y, z_curr - panel_half),
                (0, -1, 0),
            )
            z_curr -= 4.8
        x_curr += 4.8

    # =========================================================================
    # 7. EXPORT GLB & METADATA
    # =========================================================================
    mat_above = make_pbr_material("Mat_PorcelainAbove", (0.96, 0.98, 0.99, 1.0), roughness=0.14)
    mat_sub = make_pbr_material("Mat_PorcelainSubmerged", (0.92, 0.96, 0.97, 1.0), roughness=0.20)
    mat_ceil = make_pbr_material("Mat_CeilingGrid", (0.90, 0.93, 0.95, 1.0), roughness=0.75)
    mat_lights = make_pbr_material("Mat_LightPanel", (1.0, 1.0, 1.0, 1.0), roughness=0.1, emission_strength=3.0)

    obj_above = build_mesh_object("Poolroom_AboveTiles", builder.bm_above, mat_above, UV_SCALE)
    obj_sub = build_mesh_object("Poolroom_SubmergedTiles", builder.bm_sub, mat_sub, UV_SCALE)
    obj_ceil = build_mesh_object("Poolroom_CeilingGrid", builder.bm_ceil, mat_ceil, 1.0 / 4.8)
    obj_lights = build_mesh_object("Poolroom_LightPanels", builder.bm_lights, mat_lights, 1.0, per_quad_unit_uv=True)

    total_tris = sum(len(o.data.polygons) * 2 for o in [obj_above, obj_sub, obj_ceil, obj_lights])
    print(f"[Poolroom Blender Build] Total approx triangles: {total_tris}")

    project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    glb_dir = os.path.join(project_root, "public", "models")
    os.makedirs(glb_dir, exist_ok=True)
    glb_path = os.path.join(glb_dir, "poolroom.glb")

    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    print(f"[Poolroom Blender Build] Exported GLB -> {glb_path} ({os.path.getsize(glb_path)} bytes)")

    # Scenic Auto-Roam Loop:
    # Promenade alongside Rounded Arches -> Grand Steps into Shallow Wading Basin ->
    # Glides diagonally across shallow water facing the Image-4 Sloped-Buttress Citadel ->
    # Wades right through Recessed Water Doorway (-10.0) into the 13.8m Sky-Lit Inner Sanctum ->
    # Wades back out through Water Doorway (+5.2) -> returns along Arched Colonnade!
    auto_roam_waypoints = [
        [-10.8, 24.5],
        [-10.2, 18.5],
        [-5.0, 9.5],
        [0.5, -2.5],
        [2.5, -9.8],
        [12.4, -10.0],
        [12.6, 5.2],
        [1.5, 5.2],
        [-8.5, -6.0],
        [-9.5, -25.0],
        [2.5, -25.2],
        [12.4, -25.2],
        [12.4, -10.0],
        [1.0, -10.0],
        [-9.8, 12.0],
    ]

    meta = {
        "waterY": WATER_Y,
        "deckY": DECK_Y,
        "shallowY": SHALLOW_Y,
        "deepY": DEEP_Y,
        "ceilingY": CEILING_Y,
        "spawn": {
            "x": -11.0,
            "y": DECK_Y,
            "z": 28.4,
            "yaw": -0.22,
            "pitch": -0.02,
        },
        "bounds": {
            "minX": X_WEST_CLOISTER + 0.5,
            "maxX": 16.8,
            "minZ": -162.0,
            "maxZ": Z_SOUTH_END - 0.8,
        },
        "waterPlane": {
            "centerX": 17.0,
            "centerZ": -58.0,
            "width": 84.0,
            "length": 232.0,
        },
        "colliders": builder.colliders,
        "floorZones": builder.floor_zones,
        "autoRoamWaypoints": auto_roam_waypoints,
    }

    meta_path = os.path.join(project_root, "src", "scene", "poolroomMeta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"[Poolroom Blender Build] Exported Metadata -> {meta_path}")


if __name__ == "__main__":
    main()
