"""ArcGIS REST feature layers (federal map services): paged GeoJSON downloads.

A layer query returns at most the server's maxRecordCount features, so a layer is fetched as numbered pages
(`resultOffset`), each cached as its own raw file. `maxAllowableOffset` (degrees) lets the server generalise
polygons, which keeps national outlines to a few MB.
"""

from __future__ import annotations

import json
import urllib.parse
from pathlib import Path


def query_url(layer_url: str, *, where: str = "1=1", fields: str = "*", offset: int = 0, count: int = 1000,
              simplify_deg: float | None = None, geometry: bool = True) -> str:
    q = {
        "where": where, "outFields": fields, "returnGeometry": "true" if geometry else "false", "outSR": "4326",
        "f": "geojson", "resultOffset": str(offset), "resultRecordCount": str(count), "orderByFields": "OBJECTID",
        "geometryPrecision": "4",  # ~10 m: full precision makes big layers time out on the server
    }
    if simplify_deg:
        q["maxAllowableOffset"] = str(simplify_deg)
    return f"{layer_url}/query?{urllib.parse.urlencode(q)}"


def fetch_layer(source, layer_url: str, name: str, *, force=False, count=1000, order="OBJECTID", **kw) -> list[str]:
    """Download every page of a layer into data/raw/<source>/<name>_pNN.geojson; returns the relative paths.
    Stops at the first page with fewer than `count` features."""
    paths, offset, page = [], 0, 0
    while True:
        rel = f"{name}_p{page:02d}.geojson"
        url = query_url(layer_url, offset=offset, count=count, **kw).replace("orderByFields=OBJECTID", f"orderByFields={order}")
        p = source.download(url, rel, force=force)
        paths.append(rel)
        n = len(json.loads(Path(p).read_text(encoding="utf-8")).get("features", []))
        if n < count:
            return paths
        offset += count
        page += 1


def features(raw_dir: Path, paths: list[str]) -> list[dict]:
    out = []
    for rel in paths:
        out.extend(json.loads((raw_dir / rel).read_text(encoding="utf-8")).get("features", []))
    return out
