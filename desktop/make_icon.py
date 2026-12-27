"""Draws kanban.ico, the Windows app and tray icon."""
import os, struct

HERE = os.path.dirname(os.path.abspath(__file__))
BLUE = (31, 95, 191)
# Fractions of the icon: the rounded tile, then three card columns (left, top, right, bottom).
COLUMNS = [(.19, .22, .35, .80), (.42, .22, .58, .60), (.65, .22, .81, .45)]


def rounded(x, y, box, r):
    l, t, rr, b = box
    if not (l <= x <= rr and t <= y <= b):
        return False
    cx, cy = min(max(x, l + r), rr - r), min(max(y, t + r), b - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def bitmap(n):
    s, rows = 4, []
    for y in range(n):
        row = b""
        for x in range(n):
            tile = white = 0
            for a in range(s * s):
                px, py = (x + (a % s + .5) / s) / n, (y + (a // s + .5) / s) / n
                tile += rounded(px, py, (.03, .03, .97, .97), .18)
                white += any(rounded(px, py, c, .03) for c in COLUMNS)
            w = white / max(tile, 1)
            r, g, b = (round(c + (255 - c) * w) for c in BLUE)
            row += bytes((b, g, r, round(255 * tile / (s * s))))
        rows.append(row)
    mask = b"\0" * (((n + 31) // 32 * 4) * n)
    return struct.pack("<IiiHHIIiiII", 40, n, n * 2, 1, 32, 0, 0, 0, 0, 0, 0) + b"".join(reversed(rows)) + mask


sizes = [16, 20, 24, 32, 40, 48, 64, 128]
images = [bitmap(n) for n in sizes]
at, head = 6 + 16 * len(sizes), struct.pack("<HHH", 0, 1, len(sizes))
for n, im in zip(sizes, images):
    head += struct.pack("<BBBBHHII", n, n, 0, 0, 1, 32, len(im), at)
    at += len(im)
with open(os.path.join(HERE, "kanban.ico"), "wb") as f:
    f.write(head + b"".join(images))
