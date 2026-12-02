"""Every file the app loads carries a content hash (?v=…), so a visitor never keeps an old copy after an update.

The page (Hugo, layouts/home.html + layouts/_partials/versions.html) stamps the hash of every .js/.css/.json/.webp/
.png/.svg under static/js, css, data and img into an import map and window.__v; tile folders carry theirs in their
index files. These tests fail when code loads a file some other way, or when a file type appears that is not hashed.
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
HASHED = {".js", ".css", ".json", ".webp", ".png", ".svg"}
TILE_DIRS = ("data/rt/", "data/geo/", "data/land/", "data/cs/")  # hashed through road_tiles.json, geo_tiles.json, land_tiles.json, city_streets.json
OK_LOAD = re.compile(r"versioned\(|asset\(|\?v=|__v")


def app_js():
    for f in sorted((STATIC / "js").rglob("*.js")):
        yield f, f.read_text(encoding="utf-8")


class CacheBustingTests(unittest.TestCase):
    def test_every_site_file_type_is_hashed(self):
        bad = []
        for top in ("js", "css", "data", "img"):
            for f in (STATIC / top).rglob("*"):
                rel = f.relative_to(STATIC).as_posix()
                if f.is_file() and f.name != ".DS_Store" and f.suffix not in HASHED:
                    bad.append(rel)
        self.assertEqual(bad, [], "files the page would not hash: add their type to versions.html and HASHED")

    def test_fetches_are_versioned(self):
        bad = []
        for f, text in app_js():
            for n, line in enumerate(text.splitlines(), 1):
                if re.search(r"\bfetch\(", line) and not OK_LOAD.search(line):
                    bad.append(f"{f.relative_to(ROOT)}:{n}: {line.strip()[:100]}")
        self.assertEqual(bad, [], "fetch() without versioned()/?v=")

    def test_images_and_styles_are_versioned(self):
        bad = []
        for f, text in app_js():
            for n, line in enumerate(text.splitlines(), 1):
                loads = re.search(r"\.(src|href)\s*=\s*[^=]", line) or re.search(r"new URL\(", line)
                const = re.search(r"\.(?:src|href)\s*=\s*([A-Z_][A-Z0-9_]*)\s*;", line)
                if const:  # a constant: versioned where it is defined
                    m = re.search(rf"const {const.group(1)}\s*=.*", text)
                    line = m.group(0) if m else line
                if loads and not OK_LOAD.search(line) and "location" not in line and "blob:" not in line \
                        and "createObjectURL" not in line and "toDataURL" not in line and "mailto" not in line:
                    bad.append(f"{f.relative_to(ROOT)}:{n}: {line.strip()[:100]}")
        self.assertEqual(bad, [], "image/stylesheet loads without asset()/?v=")

    def test_stamping_covers_the_same_types_and_skips_only_tiles(self):
        partial = (ROOT / "layouts/_partials/versions.html").read_text()
        for ext in HASHED:
            self.assertIn(f'"{ext}"', partial)
        for d in TILE_DIRS:
            self.assertIn(f'"{d.rstrip("/")}"', partial)
        home = (ROOT / "layouts/home.html").read_text()
        for top in ("js", "css", "data", "img"):
            self.assertIn(f'(partial "versions.html" "{top}")', home)


if __name__ == "__main__":
    unittest.main()
