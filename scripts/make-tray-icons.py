#!/usr/bin/env python3
"""Draw the macOS menu bar icons (src-tauri/icons/tray/*.png) from the branch glyph of src-tauri/icons/icon.svg.

Template images: black on transparent, 36 px tall (macOS shows them 18 pt tall, so they stay sharp on Retina and the
system recolours them for light and dark menu bars). The working and attention variants add a hollow or a filled dot
to the right of the glyph, which stays where it is. Pure Python (standard library only); run it again after changing
the shapes:

    python3 scripts/make-tray-icons.py
"""
import math
import os
import struct
import zlib

HEIGHT = 36
# The glyph in icon.svg units: a trunk, two branches, four ringed tips and a filled centre
TRUNK = ((400, 300), (400, 724))
BRANCHES = (
    ((400, 512), (470, 440), (560, 360), (640, 300)),
    ((400, 512), (470, 584), (560, 664), (640, 724)),
)
LINE_W = 60
TIPS = ((400, 300), (640, 300), (640, 724), (400, 724))
TIP_R, TIP_STROKE = 54, 40
CENTRE_R = 74
GLYPH_BOX = (326, 226, 714, 798)  # x0, y0, x1, y1 including the rings

PAD = 2.0
SCALE = (HEIGHT - 2 * PAD) / (GLYPH_BOX[3] - GLYPH_BOX[1])
GLYPH_W = (GLYPH_BOX[2] - GLYPH_BOX[0]) * SCALE
PLAIN_W = math.ceil(GLYPH_W + 2 * PAD)
DOT_R = 5.0
DOT_GAP = 3.0
DOT_CX = PAD + GLYPH_W + DOT_GAP + DOT_R
BADGE_W = math.ceil(DOT_CX + DOT_R + 1)
SAMPLES = 4  # per axis, per pixel


def px(p):
    return ((p[0] - GLYPH_BOX[0]) * SCALE + PAD, (p[1] - GLYPH_BOX[1]) * SCALE + PAD)


def bezier(p0, p1, p2, p3, n=24):
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        pts.append(tuple(u**3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t**3 * d for a, b, c, d in zip(p0, p1, p2, p3)))
    return pts


def seg_dist(p, a, b):
    ax, ay = a
    bx, by = b
    dx, dy = bx - ax, by - ay
    t = 0.0 if dx == dy == 0 else max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy)


SEGMENTS = [tuple(px(p) for p in TRUNK)]
for b in BRANCHES:
    pts = [px(p) for p in bezier(*b)]
    SEGMENTS += list(zip(pts, pts[1:]))
HALF_LINE = LINE_W / 2 * SCALE
TIP_OUT = (TIP_R + TIP_STROKE / 2) * SCALE
TIP_IN = (TIP_R - TIP_STROKE / 2) * SCALE
TIPS_PX = [px(t) for t in TIPS]
CENTRE_PX = px((400, 512))
CENTRE_PX_R = CENTRE_R * SCALE


def glyph(p):
    for t in TIPS_PX:
        d = math.dist(p, t)
        if d <= TIP_IN:
            return False  # the hollow of a tip ring hides the lines under it
        if d <= TIP_OUT:
            return True
    if math.dist(p, CENTRE_PX) <= CENTRE_PX_R:
        return True
    return any(seg_dist(p, a, b) <= HALF_LINE for a, b in SEGMENTS)


def dot(p, hollow):
    d = math.dist(p, (DOT_CX, HEIGHT / 2))
    return d <= DOT_R and not (hollow and d < DOT_R - 2.0)


def render(width, inside):
    rows = []
    for y in range(HEIGHT):
        row = bytearray([0])  # PNG filter: none
        for x in range(width):
            hits = sum(
                inside(((x + (i + 0.5) / SAMPLES), (y + (j + 0.5) / SAMPLES)))
                for i in range(SAMPLES)
                for j in range(SAMPLES)
            )
            row += bytes((0, 0, 0, round(255 * hits / SAMPLES**2)))
        rows.append(bytes(row))
    return png(width, HEIGHT, b"".join(rows))


def png(w, h, raw):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main():
    out = os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons", "tray")
    os.makedirs(out, exist_ok=True)
    icons = {
        "idle.png": render(PLAIN_W, glyph),
        "working.png": render(BADGE_W, lambda p: glyph(p) or dot(p, True)),
        "attention.png": render(BADGE_W, lambda p: glyph(p) or dot(p, False)),
    }
    for name, data in icons.items():
        with open(os.path.join(out, name), "wb") as f:
            f.write(data)
        print(f"src-tauri/icons/tray/{name}")


if __name__ == "__main__":
    main()
