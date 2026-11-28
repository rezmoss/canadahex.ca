"""Build the deploy package: dist/canadahex/ is the static site, ready to serve at the root of https://canadahex.ca/,
and canadahex.zip in the project root is the same folder zipped for uploading.

The source code lives in its GitHub repository (linked from the in-app help); the site itself carries no source zip.
The zip is deterministic (sorted entries, fixed timestamps), so rebuilding from unchanged files gives a byte-identical
archive.
"""

from __future__ import annotations

import shutil
import zipfile
from pathlib import Path

from .core.paths import ROOT, WEB

NAME = "canadahex"
DIST = ROOT / "dist"
SITE = DIST / NAME
SKIP_NAMES = {"__pycache__", ".DS_Store"}
SKIP_SUFFIXES = {".pyc", ".part"}
# Dev-only pages (art gallery, trailer maker, sprite tests) stay in the repository, off the public site.
SITE_SKIP_DIRS = {"dev"}

ZIP_TIME = (2026, 1, 1, 0, 0, 0)


def _files(base: Path, rel_items):
    for item in rel_items:
        p = base / item
        if p.is_file():
            yield p
        elif p.is_dir():
            for f in sorted(p.rglob("*")):
                if f.is_file() and not (SKIP_NAMES & set(f.relative_to(base).parts)) and f.suffix not in SKIP_SUFFIXES:
                    yield f


def _zip(path: Path, files, base: Path, prefix: str) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".zip.part")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(set(files), key=lambda f: f.relative_to(base).as_posix()):
            info = zipfile.ZipInfo(f"{prefix}/{f.relative_to(base).as_posix()}", ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, f.read_bytes(), compresslevel=9)
    tmp.replace(path)
    return path.stat().st_size


def _stamp_versions(site: Path) -> None:
    """Cache-busting for the packaged site: every js/css/data file gets a short content hash. index.html loads
    main.js and style.css as path?v=hash, declares an import map so every module import does the same, and sets
    window.__v for the data files and lazily added stylesheets (see versioned() in js/main.js)."""
    import hashlib
    import json as _json
    v = {}
    for f in sorted(site.rglob("*")):
        rel = f.relative_to(site).as_posix()
        if f.is_file() and rel.split("/")[0] in ("js", "css", "data") and f.suffix in (".js", ".css", ".json"):
            v[rel] = hashlib.sha256(f.read_bytes()).hexdigest()[:10]
    imports = {f"./{p}": f"./{p}?v={h}" for p, h in v.items() if p.endswith(".js")}
    idx = site / "index.html"
    html = idx.read_text()
    head = (f'<script>window.__v={_json.dumps({p: h for p, h in v.items() if not p.endswith(".js")}, separators=(",", ":"))};</script>\n'
            f'  <script type="importmap">{_json.dumps({"imports": imports}, separators=(",", ":"))}</script>\n  ')
    html = html.replace('<link rel="stylesheet" href="css/style.css">',
                        head + f'<link rel="stylesheet" href="css/style.css?v={v.get("css/style.css", "")}">', 1)
    html = html.replace('<script type="module" src="js/main.js"></script>',
                        f'<script type="module" src="js/main.js?v={v["js/main.js"]}"></script>', 1)
    if "importmap" not in html or "main.js?v=" not in html:
        raise SystemExit("package: could not stamp versions into index.html (its <link>/<script> lines changed?)")
    idx.write_text(html)


def cmd_package() -> None:
    missing = [p for p in ("data/cities.json", "data/world.json", "index.html") if not (WEB / p).exists()]
    if missing:
        raise SystemExit(f"web/ is incomplete ({', '.join(missing)} missing): run `uv run python -m pipeline all` first")
    if SITE.exists():
        shutil.rmtree(SITE)
    SITE.mkdir(parents=True)

    # 1. The site: web/ without the dev pages.
    n_site = 0
    for f in _files(WEB, ["."]):
        rel = f.relative_to(WEB)
        if rel.parts[0] in SITE_SKIP_DIRS:
            continue
        dst = SITE / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, dst)
        n_site += 1

    _stamp_versions(SITE)

    # 2. The whole site as one zip, for uploading.
    bundle = ROOT / f"{NAME}.zip"
    site_size = _zip(bundle, _files(SITE, ["."]), SITE, NAME)
    (DIST / f"{NAME}-site.zip").unlink(missing_ok=True)  # older layout

    mb = lambda b: f"{b / 1e6:.1f} MB"
    print(f"{bundle.name}  ({mb(site_size)})  ← upload this: it unzips to {NAME}/ ({n_site} site files)")


HUGO_STATIC = ROOT / "static"  # this repo is a Hugo site: Hugo serves static/ at https://canadahex.ca/


def cmd_deploy() -> None:
    """Package, then mirror dist/canadahex/ into static/ (files no longer built are removed). `hugo server` previews it,
    `hugo` builds public/ for the host."""
    cmd_package()
    if HUGO_STATIC.exists():
        shutil.rmtree(HUGO_STATIC)
    shutil.copytree(SITE, HUGO_STATIC)
    n = sum(1 for f in HUGO_STATIC.rglob("*") if f.is_file())
    size = sum(f.stat().st_size for f in HUGO_STATIC.rglob("*") if f.is_file())
    print(f"deployed {n} files ({size / 1e6:.1f} MB) to {HUGO_STATIC}; preview: hugo server; build: hugo")
