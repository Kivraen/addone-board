#!/usr/bin/env python3
"""Rebuild every file in ../print, ../cad and ../front from the STEP model.

    pip install -r requirements.txt
    python3 build_print_files.py [model.step]

Without an argument it reads ../cad/addone.step, so a changed model can be
turned back into print files. Units are millimetres. In the model, X runs left
to right as you face the board, Z is up, and Y runs from the front to the back.

You can change the size of the case, the button hole, the power hole and the
front without touching this script: it finds the parts by name and measures
them. The numbers below are what the model does not tell.
"""

import re
import sys
import zipfile
from pathlib import Path

import cadquery as cq
import ezdxf
import trimesh
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps

HERE = Path(__file__).resolve().parent.parent
PRINT, CAD, FRONT = HERE / "print", HERE / "cad", HERE / "front"

# LED grid, as in the model: 21 columns by 8 rows, 10 mm apart, centred.
COLS, ROWS, PITCH = 21, 8, 10.0
CELL = 7.0
WINDOW_T = 0.4  # white squares in the front of the light grid

# Corner radius of the acrylic front. Its width and height come from the model.
FRONT_R = 10.0

# Printed front: this much smaller than the acrylic, so it drops into the case.
PF_GAP, PF_T = 0.4, 3.0
PF_SKIN = 0.6

# Pocket and skin of the case you drill.
POCKET_D, POCKET_SKIN = 25.0, 2.4

# Each part: its names in cad/addone.step and in a STEP file from Fusion, and
# its size (X, Y, Z) in the original, used only when the names are gone.
PARTS = {
    "case": (("case", "enclosure"), (249.0, 63.0, 103.0)),
    "light-grid": (("light-grid", "diffuser"), (232.8, 10.5, 87.8)),
    "electronics-tray": (("electronics-tray", "carrier"), (206.0, 8.0, 80.8)),
    "front-acrylic": (("front-acrylic", "acrylic lens"), (237.0, 3.0, 91.0)),
    "wire-clip": (("wire-clip", "slide clip"), (6.6, 37.3, 10.9)),  # six the same; one is enough
}
# The clip to print is newer than the one in the model: its foot is a little wider.
# It takes the place of the model's clip as long as that one has this volume (mm3).
FIRM_CLIP = Path(__file__).resolve().parent / "wire-clip-firm-fit.stl"
MODEL_CLIP = 1018.6
SIZE_LIMIT = 15.0  # how far a part without a name may be from its original size

# Module plate: size, the tray posts it screws to, and the centre and width of
# the space for each board.
PLATE_X, PLATE_H, PLATE_T = (-20.0, 68.0), 60.0, 2.4
PLATE_POSTS = [(-15.0, -23.25), (-15.0, 23.25), (34.24, -9.95), (34.24, 17.25)]
ESP32_BAY, CLOCK_BAY = (9.6, 29.0), (51.5, 23.0)


def size(shape):
    b = shape.BoundingBox()
    return b.xlen, b.ylen, b.zlen


def read_solids(path):
    """Every solid in the STEP file, with the name of the part it belongs to."""
    try:
        parts = [(name, shape.moved(loc)) for shape, name, loc, _ in cq.Assembly.importStep(str(path))]
    except ValueError:  # one shape, no assembly, so no names
        parts = [("", v) for v in cq.importers.importStep(str(path)).vals()]
    # "AddOne Master/01  Enclosure:1" becomes "enclosure".
    clean = lambda name: re.sub(r"^[\d\s]+|:\d+$", "", name.split("/")[-1]).strip().lower()
    return [(clean(name), solid) for name, shape in parts for solid in shape.Solids()]


def load_parts(path):
    """Pick the printed parts out of the model: by name, or else by size."""
    solids = read_solids(path)
    found = {}
    for part, (names, _) in PARTS.items():
        named = [solid for name, solid in solids if name in names]
        if named:
            found[part] = max(named, key=lambda v: v.Volume())

    # No name: take the solid closest to the original size, best match first.
    def off(part, solid):
        return max(abs(a - b) for a, b in zip(size(solid), PARTS[part][1]))

    rest = [solid for _, solid in solids if not any(solid is v for v in found.values())]
    pairs = sorted(((off(p, v), i, p) for p in PARTS if p not in found for i, v in enumerate(rest)))
    used = set()
    for gap, i, part in pairs:
        if gap <= SIZE_LIMIT and part not in found and i not in used:
            found[part] = rest[i]
            used.add(i)
            print(f"note: {part} has no name in the file. Took the solid of "
                  f"{' x '.join(f'{v:.1f}' for v in size(rest[i]))} mm by its size.")

    missing = [p for p in PARTS if p not in found]
    if missing:
        lines = [f"Not found in {path}:"]
        lines += [f"  {p}: no part named {' or '.join(map(repr, PARTS[p][0]))}, and no solid within "
                  f"{SIZE_LIMIT:g} mm of {' x '.join(f'{v:g}' for v in PARTS[p][1])} mm (X, Y, Z)" for p in missing]
        lines += ["Name the parts like that in the STEP file, or change PARTS in this script.",
                  "Export the whole model, not one part."]
        sys.exit("\n".join(lines))
    return found


def round_hole(shape, axis, smallest, largest):
    """The widest full round hole along an axis ('X', 'Y' or 'Z'), or None.

    Returns its diameter and its box in the model.
    """
    best = None
    for face in shape.Faces():
        if face.geomType() != "CYLINDER":
            continue
        cylinder = face._geomAdaptor().Cylinder()
        direction = cylinder.Axis().Direction()
        d, b = 2 * cylinder.Radius(), face.BoundingBox()
        along = {"X": direction.X(), "Y": direction.Y(), "Z": direction.Z()}[axis]
        across = [n for a, n in (("X", b.xlen), ("Y", b.ylen), ("Z", b.zlen)) if a != axis]
        if abs(along) > 0.999 and smallest <= d <= largest and all(abs(n - d) < 0.05 for n in across):
            if best is None or d > best[0]:
                best = (d, b)
    return best


def button_hole(case):
    """The open button hole in the top of the case, or None if it is closed."""
    hole = round_hole(case, "Z", 8, 40)
    open_outside = hole and abs(hole[1].zmax - case.BoundingBox().zmax) < 1.5
    return hole if open_outside else None


def fit_test(parts):
    """Small pieces cut out of the real parts, to try the fits before the long prints.

    Each is a box (x, y, z ranges) in the model. They print the same way down as
    the part they come from, so a hole comes out the same as in the real part.
    """
    grid, tray = parts["light-grid"].BoundingBox(), parts["electronics-tray"].BoundingBox()
    gx, gz, tz = round(grid.xmax, 1), round(grid.zmax, 1), round(tray.zmax, 1)
    pieces = {
        "nut-slot": ("light-grid", "front", (gx - 20.4, gx + 0.6), (-1, 11), (gz - 25.9, gz + 0.1)),
        "clip-slot-and-post": ("electronics-tray", "front", (-22, 12), (4, 14), (tz - 26.4, tz + 0.6)),
    }
    if button := button_hole(parts["case"]):
        d, b = button
        x, y, top = round(b.center.x, 1), round(b.center.y, 1), round(b.zmax, 1)
        half = d / 2 + 6
        box = (x - max(18, half), x + max(18, half)), (y - 17, y + 17), (top - 15.5, top + 0.5)
        pieces["button-hole"] = ("case", "back", *box)
        if "case-drill" in parts:
            pieces["button-drill"] = ("case-drill", "back", *box)
    if power := round_hole(parts["case"], "Y", 8, 20):
        b = power[1]
        x, z, back = round(b.center.x, 1), round(b.center.z, 1), round(parts["case"].BoundingBox().ymax, 1)
        pieces["power-hole"] = ("case", "back", (x - 12, x + 12), (back - 9.8, back + 0.2), (z - 11, z + 11))
    else:
        print("warning: no round power hole of 8 to 20 mm in the back of the case. power-hole was not written.")
    out = {}
    for name, (part, side, x, y, z) in pieces.items():
        box = cq.Workplane("XY").box(x[1] - x[0], y[1] - y[0], z[1] - z[0], centered=False)
        box = box.translate((x[0], y[0], z[0])).val()
        # Only the largest piece: a box can also catch crumbs of a neighbour.
        out[name] = lay(max(parts[part].intersect(box).Solids(), key=lambda v: v.Volume()), side)
    return out


def drill_case(case):
    """The second case: closed outside, for a button hole you drill yourself.

    The model holds the case with the open hole. This closes that hole, leaves a
    round pocket behind a thin skin, and marks the centre, as in the original.
    Returns None if the model has no open button hole.
    """
    hole = button_hole(case)
    if hole is None:
        print("warning: no open round button hole of 8 to 40 mm in the top of the case. The files case-drill, "
              "button-hole and button-drill were not written, so the ones you have are old.\n"
              "         In Fusion, set DrillLater to 0 before you export the STEP file.")
        return None
    d, b = hole
    x, y, inside, top = b.center.x, b.center.y, b.zmin, case.BoundingBox().zmax
    if POCKET_D < d:
        print(f"note: the button hole is {d:.1f} mm, wider than the pocket of the drill case ({POCKET_D:g} mm). "
              "Change POCKET_D if your button needs more room.")
    up = cq.Vector(0, 0, 1)
    plug = cq.Solid.makeCylinder(d / 2, top - inside, cq.Vector(x, y, inside), up)
    pocket = cq.Solid.makeCylinder(POCKET_D / 2, top - POCKET_SKIN - inside, cq.Vector(x, y, inside), up)
    mark = cq.Solid.makeCone(0, 1, 0.5, cq.Vector(x, y, top - 0.5), up)
    return case.fuse(plug).clean().cut(pocket, mark)


def light_windows():
    """The thin white squares that close the front of the light grid.

    Same size and place as in the model. They are printed together with the
    grid, in the first two layers. Modelled lying face down, like the grid.
    """
    return (
        cq.Workplane("XY").rarray(PITCH, PITCH, COLS, ROWS).rect(CELL, CELL).extrude(WINDOW_T)
        .edges("|Z").fillet(1)
    )


def flat_front(width, height):
    """The acrylic front as a flat piece, for printing it from a clear filament."""
    return cq.Workplane("XY").rect(width, height).extrude(3.0).edges("|Z").fillet(FRONT_R).val()


def printed_front(width, height):
    """Return (skin, body): a thin face and the light-blocking grid behind it.

    Modelled lying face down, so the face you see is the first layer.
    """
    outline = cq.Workplane("XY").rect(width - PF_GAP, height - PF_GAP).extrude(PF_T).edges("|Z").fillet(FRONT_R - 0.2)
    cells = (
        cq.Workplane("XY").workplane(offset=PF_SKIN)
        .rarray(PITCH, PITCH, COLS, ROWS).rect(CELL, CELL).extrude(PF_T)
    )
    skin = outline.intersect(cq.Workplane("XY").rect(400, 200).extrude(PF_SKIN))
    body = outline.cut(cq.Workplane("XY").rect(400, 200).extrude(PF_SKIN)).cut(cells)
    return skin.val(), body.val()


def front_test_strip():
    """Four cells with face thickness 0.4, 0.6, 0.8 and 1.0 mm, left to right."""
    strip = cq.Workplane("XY").rect(44, 14).extrude(PF_T)
    for i, skin in enumerate((0.4, 0.6, 0.8, 1.0)):
        # Mirrored: the strip is read from the face, which is on the bed.
        x = 15 - i * PITCH
        strip = strip.cut(cq.Workplane("XY").workplane(offset=skin).center(x, 0).rect(CELL, CELL).extrude(PF_T))
    # A notch in the left end marks the 0.4 mm side.
    return strip.cut(cq.Workplane("XY").center(22, 0).rect(3, 3).extrude(PF_T)).val()


def module_plate():
    """Optional plate that holds any ESP32 board and clock on the tray.

    It screws to four of the tray posts. The boards are held with foam tape and
    cable ties, so their hole pattern does not matter. Modelled lying flat, with
    the tray side down and the same X as the model; Y here is the model's Z.
    """
    x0, x1 = PLATE_X
    plate = (
        cq.Workplane("XY").center((x0 + x1) / 2, 0).rect(x1 - x0, PLATE_H).extrude(PLATE_T)
        .edges("|Z").fillet(3)
    )
    plate = plate.cut(cq.Workplane("XY").pushPoints(PLATE_POSTS).circle(1.2).extrude(PLATE_T))
    # Pairs of slots for 2.5 mm cable ties, on both sides of each board.
    for (centre, width), rows in ((ESP32_BAY, (-16, 16)), (CLOCK_BAY, (-9, 9))):
        half = width / 2 + 1.75
        slots = [(centre + side * half, y) for side in (-1, 1) for y in rows]
        plate = plate.cut(cq.Workplane("XY").pushPoints(slots).rect(2, 5).extrude(PLATE_T))
    # Room for the plug of a USB cable at the lower end of the ESP32.
    plate = plate.cut(cq.Workplane("XY").center(ESP32_BAY[0], -PLATE_H / 2).rect(16, 12).extrude(PLATE_T))
    return plate.val()


def lay(shape, turn):
    """Turn a part onto the bed: 'front', 'back' or 'side' names what is down."""
    if turn:
        axis = cq.Vector(0, 1, 0) if turn == "side" else cq.Vector(1, 0, 0)
        shape = shape.rotate(cq.Vector(), axis, {"front": 90, "back": -90, "side": 90}[turn])
    b = shape.BoundingBox()
    return shape.translate(cq.Vector(-(b.xmin + b.xmax) / 2, -(b.ymin + b.ymax) / 2, -b.zmin))


def volume(shape):
    """The exact volume. The quick one (shape.Volume()) is 3% off for the wire clip."""
    exact = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape.wrapped, exact, 1e-4)
    return exact.Mass()


def mesh(shape, name):
    points, faces = shape.tessellate(0.02, 0.15)
    m = trimesh.Trimesh([p.toTuple() for p in points], faces)
    m.merge_vertices(digits_vertex=5)
    m.update_faces(m.nondegenerate_faces())
    m.remove_unreferenced_vertices()
    if not m.is_watertight or m.volume <= 0:
        sys.exit(f"{name}: the mesh is not closed")
    exact = volume(shape)
    if abs(m.volume - exact) > 0.005 * exact:
        sys.exit(f"{name}: mesh volume does not match the model")
    return m


def write_3mf(path, parts):
    """Write a plain 3MF: millimetres, one object, no author or program name."""
    objects, components = [], []
    for i, (name, m) in enumerate(parts, 1):
        vs = "".join(f'<vertex x="{x:.4f}" y="{y:.4f}" z="{z:.4f}"/>' for x, y, z in m.vertices)
        ts = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in m.faces)
        objects.append(f'<object id="{i}" name="{name}" type="model"><mesh><vertices>{vs}</vertices>'
                       f'<triangles>{ts}</triangles></mesh></object>')
        components.append(f'<component objectid="{i}"/>')
    top = 1
    if len(parts) > 1:
        top = len(parts) + 1
        objects.append(f'<object id="{top}" name="{path.stem}" type="model"><components>'
                       f'{"".join(components)}</components></object>')
    model = ('<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
             f'<resources>{"".join(objects)}</resources><build><item objectid="{top}"/></build></model>')
    types = ('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
             '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
             '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, text in (("[Content_Types].xml", types), ("_rels/.rels", rels), ("3D/3dmodel.model", model)):
            z.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), text, zipfile.ZIP_DEFLATED)


def write_front_dxf(path, w, h, window=None):
    """Cutting outline for the acrylic, seen from the front. `window` is an optional (x, y, w, h) hole."""
    doc = ezdxf.new("R2010", units=ezdxf.units.MM)
    msp = doc.modelspace()
    r, k = FRONT_R, 0.41421356
    msp.add_lwpolyline([(r, 0, 0), (w - r, 0, k), (w, r, 0), (w, h - r, k), (w - r, h, 0),
                        (r, h, k), (0, h - r, 0), (0, r, k)], format="xyb", close=True)
    if window:
        x, y, ww, wh = window
        msp.add_lwpolyline([(x, y), (x + ww, y), (x + ww, y + wh), (x, y + wh)], close=True)
    doc.saveas(path)


def write_front_pdf(path, w, h, window=None):
    """The same outline as a drawing at real size. The page fits Letter and A4 paper, both sideways,
    and grows when the front is too large for them."""
    y0, r = 75.0, FRONT_R
    page_w, page_h = max(279.4, w + 40), max(210.0, y0 + h + 28)
    if (page_w, page_h) != (279.4, 210.0):
        print(f"{path.name}: too large for Letter or A4 paper, so its page is {page_w:.0f} x {page_h:.0f} mm. "
              "Print it at a copy shop, or cut from the DXF.")
    x0 = (page_w - w) / 2
    c = r * 0.5522848  # makes a Bezier curve follow a quarter circle

    def text(x, y, size, words):
        return f"BT /F1 {size} Tf {x:.3f} {y:.3f} Td ({words}) Tj ET"

    draw = [f"{72 / 25.4:.8f} 0 0 {72 / 25.4:.8f} 0 0 cm", "0.1 w",
            f"1 0 0 1 {x0:.3f} {y0:.3f} cm",
            f"{r} 0 m {w - r} 0 l {w - r + c:.4f} 0 {w} {r - c:.4f} {w} {r} c",
            f"{w} {h - r} l {w} {h - r + c:.4f} {w - r + c:.4f} {h} {w - r} {h} c",
            f"{r} {h} l {r - c:.4f} {h} 0 {h - r + c:.4f} 0 {h - r} c",
            f"0 {r} l 0 {r - c:.4f} {r - c:.4f} 0 {r} 0 c s"]
    notes = [f"{w:g} x {h:g} mm, corner radius {r:g} mm. Transparent gray cast acrylic, 3 mm \\(1/8 in\\) thick.",
             "Seen from the front. Cut on the line. Quantity: 1."]
    if window:
        x, y, ww, wh = window
        draw.append(f"{x} {y} {ww} {wh} re s")
        notes.append(f"Window for the light sensor: {ww:g} x {wh:g} mm, {x:g} mm from the left edge, "
                     f"{y:g} mm from the bottom edge. Cut it through.")
    title = "AddOne front, with light sensor window" if window else "AddOne front"
    draw.append(text(0, h + 12, 6, title))
    draw += [text(0, -12 - 6 * i, 4, line) for i, line in enumerate(notes)]
    draw += ["0 -42 m 100 -42 l 0 -44 m 0 -40 l 100 -44 m 100 -40 l S",
             text(0, -50, 4, "This line is 100 mm long. If yours is not, print again at 100%, not \"fit to page\".")]
    stream = "\n".join(draw)
    objects = ["<< /Type /Catalog /Pages 2 0 R >>",
               "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page_w * 72 / 25.4:.3f} {page_h * 72 / 25.4:.3f}] "
               "/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
               f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream",
               "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = "%PDF-1.4\n", []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{obj}\nendobj\n"
    table = "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += (f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n{table}"
            f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{len(out)}\n%%EOF\n")
    path.write_bytes(out.encode("ascii"))


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else CAD / "addone.step"
    parts = load_parts(source)
    for folder in (PRINT, CAD, FRONT):
        folder.mkdir(exist_ok=True)

    model_parts = dict(parts)
    if drill := drill_case(parts["case"]):
        parts["case-drill"] = drill

    front_w, _, front_h = (round(v, 2) for v in size(parts["front-acrylic"]))
    skin, body = printed_front(front_w, front_h)
    jobs = [(PRINT / name, lay(parts[name], "back")) for name in ("case", "case-drill") if name in parts]
    jobs += [
        (PRINT / "light-grid", lay(parts["light-grid"], "front")),
        (PRINT / "electronics-tray", lay(parts["electronics-tray"], "front")),
        (PRINT / "module-plate", module_plate()),
        (FRONT / "front-clear", flat_front(front_w, front_h)),
        (FRONT / "front-printed-one-colour", skin.fuse(body).clean()),
        (FRONT / "front-test-strip", front_test_strip()),
    ]
    jobs += [(PRINT / "fit-test" / name, shape) for name, shape in fit_test(parts).items()]
    (PRINT / "fit-test").mkdir(exist_ok=True)
    if abs(volume(parts["wire-clip"]) - MODEL_CLIP) > 0.5:
        jobs.append((PRINT / "wire-clip", lay(parts["wire-clip"], "side")))
    else:
        clip = trimesh.load(FIRM_CLIP)
        clip.export(PRINT / "wire-clip.stl")
        write_3mf(PRINT / "wire-clip.3mf", [("wire-clip", clip)])
        print("wire-clip: the clip in the model is unchanged, so this is the firm-fit clip")
    for path, shape in jobs:
        m = mesh(shape, path.name)
        m.export(path.with_suffix(".stl"))
        if path.parent != PRINT / "fit-test" and path.name != "front-clear":
            write_3mf(path.with_suffix(".3mf"), [(path.name, m)])
        x, y, z = m.extents
        print(f"{path.name}: {x:.1f} x {y:.1f} x {z:.1f} mm, {m.volume / 1000:.1f} cm3 solid")
    write_3mf(FRONT / "front-printed-two-colour.3mf",
              [("face", mesh(skin, "face")), ("light-block", mesh(body, "light-block"))])
    windows = cq.Compound.makeCompound(light_windows().solids().vals())
    write_3mf(PRINT / "light-grid-two-colour.3mf",
              [("grid", mesh(lay(parts["light-grid"], "front"), "grid")), ("white-squares", mesh(windows, "white-squares"))])
    # The original front had a 3 x 2 mm window for a light sensor, halfway up and 7.5 mm from the left edge.
    sensor = (6, front_h / 2 - 1, 3, 2)
    for name, window in (("front-acrylic", None), ("front-acrylic-sensor", sensor)):
        write_front_dxf(FRONT / f"{name}.dxf", front_w, front_h, window)
        write_front_pdf(FRONT / f"{name}.pdf", front_w, front_h, window)

    if source.resolve() != (CAD / "addone.step").resolve():
        model = cq.Assembly(name="AddOne")
        for name, shape in model_parts.items():
            model.add(shape, name=name)
        model.add(windows.rotate(cq.Vector(), cq.Vector(1, 0, 0), -90), name="white-squares")
        out = CAD / "addone.step"
        model.export(str(out))
        text = re.sub(r"FILE_NAME\(.*?\);", "FILE_NAME('addone.step','2026-01-01T00:00:00',(''),(''),'','','');",
                      out.read_text(), count=1, flags=re.S)
        out.write_text(text)


if __name__ == "__main__":
    main()
