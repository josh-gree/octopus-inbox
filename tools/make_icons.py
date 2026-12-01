#!/usr/bin/env python3
"""Draw the app icons: a green terminal prompt `>_` on near-black. Standard library only.

Artwork stays inside the central 60% so it survives Android's maskable crop (circle, squircle…).
"""

import struct
import zlib
from pathlib import Path

BG = (17, 17, 17)        # --bg (dark)
FG = (143, 191, 106)     # --hi (dark)


def dist_to_segment(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    cx, cy = ax + t * dx, ay + t * dy
    return ((px - cx) ** 2 + (py - cy) ** 2) ** 0.5


def shade(x: float, y: float):
    """Colour at a point in a 1x1 icon."""
    stroke = 0.045  # half-width of the chevron stroke
    # ">" chevron: two strokes meeting at a point
    if (
        dist_to_segment(x, y, 0.30, 0.36, 0.46, 0.50) <= stroke
        or dist_to_segment(x, y, 0.46, 0.50, 0.30, 0.64) <= stroke
    ):
        return FG
    # "_" cursor block
    if 0.52 <= x <= 0.70 and 0.60 <= y <= 0.68:
        return FG
    return BG


def png(size: int, path: Path, ss: int = 4):
    rows = bytearray()
    for py in range(size):
        rows.append(0)
        for px in range(size):
            acc = [0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    c = shade((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size)
                    for k in range(3):
                        acc[k] += c[k]
            rows.extend(round(v / (ss * ss)) for v in acc)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "icons"
    out.mkdir(exist_ok=True)
    for s in (192, 512):
        png(s, out / f"icon-{s}.png")
        print("wrote", out / f"icon-{s}.png")
