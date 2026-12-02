"""OpenStreetMap waterfalls across the border (American Falls, Bridal Veil Falls …): the NHN has the Canadian falls only.

Overpass API: every way tagged waterway=waterfall in the US urban areas near a Canadian city (us_border), and the
waterway=river lines around them, whose drawing direction is the direction of flow (an OSM convention). A waterfall
mapped as an area (a closed way) becomes its crest: the run of its outline on the upstream side (against the flow of
the nearest river line); an open way is taken as the crest. Each crest is turned so the water drops to its right
(lon/lat, y up), as nhn_city's falls.

process() → {"falls": [{name, pts}]}. © OpenStreetMap contributors, ODbL 1.0.
"""

from __future__ import annotations

import json
import math
import urllib.parse

from ..core.source import Source, SourceInfo

API = "https://overpass-api.de/api/interpreter"


class OsmFalls(Source):
    info = SourceInfo(
        id="osm_falls",
        title="OpenStreetMap: waterfalls on the American side of the border cities",
        publisher="OpenStreetMap contributors",
        homepage="https://www.openstreetmap.org/copyright",
        license="Open Database License (ODbL) 1.0, © OpenStreetMap contributors",
        description="Waterfalls (waterway=waterfall) and the rivers around them, in the US urban areas near a "
        "Canadian city, from the Overpass API.",
        used_for=["The American and Bridal Veil Falls at Niagara, drawn on their real crest"],
    )

    def _bbox(self):
        from ..core.store import load_interim_payload
        urban = load_interim_payload("us_border")["data"]["urban"]
        boxes = []
        for u in urban:
            xs = [v for r in u["rings"] for v in r[0::2]]
            ys = [v for r in u["rings"] for v in r[1::2]]
            boxes.append((min(ys) - 0.02, min(xs) - 0.02, max(ys) + 0.02, max(xs) + 0.02))  # a falls on the edge (Niagara)
        return boxes

    def fetch(self, force=False):
        parts = "".join(f'way["waterway"="waterfall"]({s},{w},{n},{e});' for s, w, n, e in self._bbox())
        q = f"[out:json][timeout:120];({parts});out geom tags;"
        self.download(f"{API}?{urllib.parse.urlencode({'data': q})}", "falls.json", force=force)
        rivers = "".join(f'way["waterway"="river"]({s - 0.02},{w - 0.02},{n + 0.02},{e + 0.02});'
                         for s, w, n, e in self._falls_boxes())
        if rivers:
            q = f"[out:json][timeout:120];({rivers});out geom;"
            self.download(f"{API}?{urllib.parse.urlencode({'data': q})}", "rivers.json", force=force)

    def _falls_boxes(self):
        p = self.raw_dir / "falls.json"
        if not p.exists():
            return []
        out = []
        for e in json.loads(p.read_text())["elements"]:
            g = e.get("geometry") or []
            if g:
                out.append((min(v["lat"] for v in g), min(v["lon"] for v in g), max(v["lat"] for v in g), max(v["lon"] for v in g)))
        return out

    def process(self):
        falls = json.loads((self.raw_dir / "falls.json").read_text())["elements"]
        rp = self.raw_dir / "rivers.json"
        rivers = [[(v["lon"], v["lat"]) for v in e.get("geometry", [])] for e in json.loads(rp.read_text())["elements"]] if rp.exists() else []
        out = []
        for e in falls:
            pts = [(v["lon"], v["lat"]) for v in e.get("geometry", [])]
            if len(pts) < 2:
                continue
            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            # the flow: the nearest river segment's direction (km-ish: longitude scaled by cos(lat))
            k = math.cos(math.radians(cy))
            best = None
            for line in rivers:
                for a, b in zip(line, line[1:]):
                    dx, dy = (b[0] - a[0]) * k, b[1] - a[1]
                    L2 = dx * dx + dy * dy or 1e-18
                    t = max(0.0, min(1.0, (((cx - a[0]) * k) * dx + (cy - a[1]) * dy) / L2))
                    d = math.hypot((a[0] - cx) * k + t * dx, a[1] - cy + t * dy)
                    if best is None or d < best[0]:
                        best = (d, dx, dy)
            if best is None or best[0] > 0.02:
                continue
            fx, fy = best[1], best[2]
            closed = pts[0] == pts[-1]
            if closed:
                # the crest: the longest run of the outline on the upstream side of the centre
                ring = pts[:-1]
                up = [((p[0] - cx) * k) * fx + (p[1] - cy) * fy < 0 for p in ring]
                n = len(ring)
                start = next((i for i in range(n) if up[i] and not up[i - 1]), None)
                if start is None:
                    continue
                run = []
                i = start
                while up[i % n] and len(run) < n:
                    run.append(ring[i % n])
                    i += 1
                pts = run
            if len(pts) < 2:
                continue
            lx, ly = (pts[-1][0] - pts[0][0]) * k, pts[-1][1] - pts[0][1]
            if lx * fy - ly * fx > 0:  # the flow must cross from the line's left to its right
                pts = pts[::-1]
            out.append({"name": e.get("tags", {}).get("name"), "pts": [round(v, 6) for p in pts for v in p]})
        print(f"    {len(out)} falls: " + ", ".join(sorted({f['name'] or '?' for f in out})))
        return {"vintage": "OpenStreetMap (Overpass API)", "_files": ["falls.json", "rivers.json"], "falls": out}
