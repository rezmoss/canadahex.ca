"""Cut a generated sprite sheet (transparent background, assets in an N × N grid) into one image per asset.

Each grid cell is cropped to its opaque pixels (alpha > 8), scaled to at most MAX_W px wide and saved as WebP.
Usage: python3 tools/slice_sprites.py sheet.png out_dir prefix [N=3] [first=0]   (first: number of the first asset)
Development tool (needs Pillow); the site uses its output in static/img/sprites/city/.
"""
import sys
from pathlib import Path

from PIL import Image

MAX_W = 320


def main_box(cell):
    """The bounding box of the biggest opaque piece in the cell (stray bits of a neighbouring asset left out)."""
    k = 4
    a = cell.getchannel("A").resize((cell.width // k, cell.height // k)).point(lambda v: 1 if v > 20 else 0)
    w, h = a.size
    px = a.load()
    seen = set()
    best = None
    for y in range(h):
        for x in range(w):
            if not px[x, y] or (x, y) in seen:
                continue
            stack, n, x0, y0, x1, y1 = [(x, y)], 0, x, y, x, y
            seen.add((x, y))
            while stack:
                cx, cy = stack.pop()
                n += 1
                x0, y0, x1, y1 = min(x0, cx), min(y0, cy), max(x1, cx), max(y1, cy)
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < w and 0 <= ny < h and px[nx, ny] and (nx, ny) not in seen:
                        seen.add((nx, ny))
                        stack.append((nx, ny))
            if best is None or n > best[0]:
                best = (n, x0, y0, x1, y1)
    if not best:
        return None
    _, x0, y0, x1, y1 = best
    return (max(0, x0 * k - k), max(0, y0 * k - k), min(cell.width, (x1 + 2) * k), min(cell.height, (y1 + 2) * k))


def main(sheet, out_dir, prefix, n="3", first="0"):
    n = int(n)
    im = Image.open(sheet).convert("RGBA")
    W, H = im.size
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    k = int(first)
    for j in range(n):
        for i in range(n):
            cell = im.crop((i * W // n, j * H // n, (i + 1) * W // n, (j + 1) * H // n))
            box = main_box(cell)
            if not box:
                continue
            c = cell.crop(box)
            if c.width > MAX_W:
                c = c.resize((MAX_W, round(c.height * MAX_W / c.width)), Image.LANCZOS)
            c.save(out / f"{prefix}{k}.webp", "WEBP", quality=88, method=6)
            print(f"{prefix}{k}.webp {c.size}")
            k += 1


if __name__ == "__main__":
    main(*sys.argv[1:6])
