"""Generate assets/icon.png + assets/icon.ico (document + pencil).

Run:  python make_icon.py
Drawn at 512x512 with Pillow (supersampled, then downscaled) so the .ico
sizes (16..256) stay crisp. No font dependency.
"""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent / "assets"
S = 512  # supersample size


def _lerp(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def draw_icon(size: int = S) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = size / 512.0  # unit scale

    def P(x, y):
        return (x * u, y * u)

    # Background: blue rounded square with a subtle vertical gradient.
    top, bottom = (37, 99, 235), (29, 78, 216)  # #2563EB -> #1D4ED8
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bg)
    for y in range(size):
        t = y / max(size - 1, 1)
        c = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
        bd.line([(0, y), (size, y)], fill=c)
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([8 * u, 8 * u, size - 8 * u, size - 8 * u], radius=96 * u, fill=255)
    img.paste(bg, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # Document (white page, folded top-right corner).
    doc = [128 * u, 72 * u, 352 * u, 440 * u]
    d.rounded_rectangle(doc, radius=24 * u, fill=(255, 255, 255, 255))
    fold = 62 * u
    d.polygon([P(352, 72), P(352 - 62, 72), P(352, 72 + 58)], fill=(219, 234, 254, 255))
    d.line([P(352 - 62, 72), P(352, 72 + 58)], fill=(191, 219, 254, 255), width=max(1, int(5 * u)))

    # Ruled lines on the page.
    for i, (y, x_end) in enumerate([(185, 312), (245, 312), (305, 262)]):
        color = (37, 99, 235, 255) if i == 0 else (147, 197, 253, 255)
        d.rounded_rectangle([168 * u, y * u, x_end * u, (y + 24) * u], radius=12 * u, fill=color)

    # Pencil, diagonal (tip towards bottom-left), overlapping the page corner.
    a_pt, b_pt = P(424, 176), P(248, 352)      # eraser-end centre -> tip-base centre
    tip = P(248 - 58, 352 + 58)
    dx, dy = b_pt[0] - a_pt[0], b_pt[1] - a_pt[1]
    length = math.hypot(dx, dy)
    px, py = -dy / length, dx / length        # perpendicular
    w = 30 * u

    def corners(c, half):
        return [(c[0] + px * half, c[1] + py * half), (c[0] - px * half, c[1] - py * half)]

    eraser_end = (a_pt[0] - dx / length * 34 * u, a_pt[1] - dy / length * 34 * u)
    # body
    body = corners(a_pt, w) + corners(b_pt, w)[::-1]
    d.polygon(body, fill=(245, 158, 11, 255))                      # amber body
    # ferrule (metal band) + eraser
    f1 = _lerp(a_pt, b_pt, 0.10)
    ferrule = corners(a_pt, w) + corners(f1, w)[::-1]
    d.polygon(ferrule, fill=(156, 163, 175, 255))
    eraser = corners(eraser_end, w) + corners(a_pt, w)[::-1]
    d.polygon(eraser, fill=(249, 168, 212, 255))                   # pink eraser
    # sharpened wood tip + graphite point
    d.polygon(corners(b_pt, w) + [tip], fill=(253, 224, 171, 255))
    g_base = _lerp(b_pt, tip, 0.55)
    d.polygon(corners(g_base, w * 0.58) + [tip], fill=(55, 65, 81, 255))
    # outline for definition at small sizes
    d.line(body + [body[0]], fill=(180, 83, 9, 255), width=max(1, int(4 * u)))

    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    master = draw_icon(S)
    png = master.resize((256, 256), Image.LANCZOS)
    png.save(OUT_DIR / "icon.png")
    master.save(
        OUT_DIR / "icon.ico",
        format="ICO",
        sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"wrote {OUT_DIR / 'icon.png'} and {OUT_DIR / 'icon.ico'}")


if __name__ == "__main__":
    main()
