#!/usr/bin/env python3
"""Draw the app icons (a small white octopus on teal) as PNGs. Standard library only."""

import struct
import zlib
from pathlib import Path

BG = (15, 118, 110)
FG = (255, 255, 255)
EYE = (4, 47, 46)


def shade(x: float, y: float):
    """Colour at a point in a 1x1 icon (artwork kept inside the maskable safe zone)."""
    def circle(cx, cy, r):
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

    for ex in (0.41, 0.59):
        if circle(ex, 0.43, 0.04):
            return EYE
    if circle(0.5, 0.43, 0.25):
        return FG
    if 0.25 <= x <= 0.75 and 0.43 <= y <= 0.66:
        return FG
    for i in range(5):
        if circle(0.29 + i * 0.105, 0.68, 0.06):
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
