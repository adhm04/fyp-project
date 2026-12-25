"""
Make the app icons (PNG) for the installable app from the Fynex logo (static/img/icon.svg).

The logo is a blue rounded square (#1E4FD8) with three bars: two white, the tallest green (#34D399).
It is drawn here from the same shapes as the SVG (a 40 x 40 box), with 4 x 4 supersampling for smooth
edges, so no image library is needed (numpy only).

  static/img/icons/icon-192.png, icon-512.png    "any": the rounded logo on a transparent background
  static/img/icons/maskable-192.png, -512.png    "maskable": full blue square, bars inside the 80 % safe zone
                                                 (Android cuts it to a circle or squircle)
  static/img/icons/apple-touch-icon.png (180)    iPhone home screen: full blue square, no transparency
                                                 (iOS rounds the corners itself)

Run:  python tools/make_icons.py
"""

import struct
import zlib
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parent.parent / "static/img/icons"
BLUE, WHITE, GREEN = (0x1E, 0x4F, 0xD8), (0xFF, 0xFF, 0xFF), (0x34, 0xD3, 0x99)
# the logo in its 40 x 40 box: (x, y, width, height, corner radius, colour) - same as icon.svg
SQUARE = (0, 0, 40, 40, 11, BLUE)
BARS = [(9, 23, 5, 9, 1.5, WHITE), (17.5, 17, 5, 15, 1.5, WHITE), (26, 9, 5, 23, 1.5, GREEN)]
SS = 4  # samples per pixel along each axis


def coverage(size, shape, scale, offset):
    """Fraction (0..1) of each pixel covered by a rounded rectangle given in logo units."""
    x, y, w, h, r, _ = shape
    x0, y0, x1, y1, r = (offset + x * scale, offset + y * scale, offset + (x + w) * scale,
                         offset + (y + h) * scale, r * scale)
    s = (np.arange(size * SS) + 0.5) / SS                      # sample centres in pixels
    px, py = np.meshgrid(s, s)
    dx = np.maximum(np.maximum(x0 + r - px, px - (x1 - r)), 0)
    dy = np.maximum(np.maximum(y0 + r - py, py - (y1 - r)), 0)
    inside = (dx * dx + dy * dy <= r * r) & (px >= x0) & (px <= x1) & (py >= y0) & (py <= y1)
    return inside.reshape(size, SS, size, SS).mean(axis=(1, 3))


def over(dst, color, alpha):
    """Paint a colour with per-pixel alpha onto an RGBA float image (premultiplied-free 'over')."""
    a_dst = dst[..., 3]
    a_out = alpha + a_dst * (1 - alpha)
    for c in range(3):
        num = color[c] / 255 * alpha + dst[..., c] * a_dst * (1 - alpha)
        dst[..., c] = np.where(a_out > 0, num / np.maximum(a_out, 1e-12), 0)
    dst[..., 3] = a_out


def render(size, full_bleed, content_share):
    """full_bleed: solid blue square under everything; content_share: how much of the side the 40-unit logo box uses."""
    img = np.zeros((size, size, 4))
    scale = size * content_share / 40
    offset = (size - 40 * scale) / 2
    if full_bleed:
        img[...] = (*(c / 255 for c in BLUE), 1.0)
    else:
        over(img, BLUE, coverage(size, SQUARE, scale, offset))
    for bar in BARS:
        over(img, bar[5], coverage(size, bar, scale, offset))
    return img


def write_png(path, img, alpha=True):
    data = np.clip(np.round(img * 255), 0, 255).astype(np.uint8)
    if not alpha:
        data = data[..., :3]
    h, w, ch = data.shape
    raw = b"".join(b"\x00" + data[row].tobytes() for row in range(h))   # filter type 0 per row

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)

    color_type = 6 if alpha else 2
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
    path.write_bytes(png)
    print(f"  {path.relative_to(OUT.parent.parent.parent)}  {w} x {h}  {len(png):,} bytes")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for n in (192, 512):
        write_png(OUT / f"icon-{n}.png", render(n, False, 40 / 48))      # same margin as icon.svg (4 of 48)
        write_png(OUT / f"maskable-{n}.png", render(n, True, 0.8))       # bars well inside the 80 % safe circle
    write_png(OUT / "apple-touch-icon.png", render(180, True, 1.0), alpha=False)
