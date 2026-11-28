"""Wildlife: where and when each species is seen, per hex, for the wildlife animation and its cards.

GBIF observation points (2015–2025, records GBIF places in Canada, its waters included) are counted per hex. A land animal recorded on a hex the map draws as water (a
shore, an islet) counts on the nearest land hex within two rings; a whale, seal or seabird recorded from the shore
counts on the nearest sea hex within two rings; anything further off is dropped. Birds that fly and freshwater
species keep their hex. The month counts give each species' season (share of its busiest month).

The animation shows an animal on a hex with a chance that grows with the log of its records there (records follow
observers, so a straight count would put every moose next to a city), times its month's share of the peak month.
"""

from __future__ import annotations

import html
import re
from collections import defaultdict

from ..core.geo import MapProjection
from ..core.hexgrid import HexGrid
from ..core.store import load_interim, load_interim_payload, write_web
from .cities import ring_search

REQUIRES = ["_world", "gbif_wildlife", "sara_status"]
PRODUCES = ["wildlife.json"]

RULE = ("Each animal appears only on hexes with GBIF records of that species (2015–2025 human observations GBIF places in "
        "Canada; records on a shore or islet the map draws as the wrong surface are assigned to a hex of the right kind "
        "within two rings), more often where there are more records (by the logarithm of the count), and in the "
        "months it is recorded across Canada. Not every hex with records shows an animal at any moment.")
NOTE = ("Records are sightings reported to GBIF (iNaturalist research-grade observations, eBird checklists, government "
        "surveys and other datasets), not population counts: they cluster where people live, travel and go whale "
        "watching. The animation is drawn for fun; its places and seasons come from the data.")
SNAP_RINGS = 2
# Canadian English names where the Wikipedia article title differs (the card links the article either way)
EN_NAME = {"caribou": "Caribou", "black_bear": "Black bear", "grizzly": "Grizzly bear", "wolf": "Grey wolf", "beaver": "Beaver", "harbour_seal": "Harbour seal",
           "gray_whale": "Grey whale", "orca": "Killer whale (orca)", "minke": "Minke whale", "bison": "Bison",
           "loon": "Common loon", "puffin": "Atlantic puffin", "gannet": "Northern gannet"}


def _plain(s: str | None, limit: int = 300) -> str | None:
    """Commons 'Artist' fields are HTML: keep the text."""
    if not s:
        return None
    t = html.unescape(re.sub(r"<[^>]+>", "", s)).strip()
    t = re.sub(r"\s+", " ", t)
    return t[:limit] or None


def build() -> None:
    world = load_interim("_world")
    p = load_interim_payload("gbif_wildlife")
    sara = load_interim("sara_status")["species"]
    proj = MapProjection(**world["projection"])
    grid = HexGrid(**world["grid"])
    owner, water = world["owner"], world["water"]
    is_land = lambda c: owner[c] >= 0
    is_sea = lambda c: owner[c] < 0 and water[c] in (1, 2)

    def snap(c, ok):
        if ok(c):
            return c
        for _ring, n in ring_search(grid, c, SNAP_RINGS):
            if ok(n):
                return n
        return -1

    species, cells = [], defaultdict(dict)
    for k, s in enumerate(p["data"]["species"]):
        ok = {"land": is_land, "sea": is_sea}.get(s["habitat"])
        per = defaultdict(int)
        dropped = 0
        moved = 0
        for lon, lat, n in s["points"]:
            x, y = proj(lon, lat)
            c = grid.cell_at(x, y)
            if c < 0:
                dropped += n
                continue
            if ok:
                c2 = snap(c, ok)
                if c2 < 0:
                    dropped += n
                    continue
                moved += n if c2 != c else 0
                c = c2
            per[c] += n
        for c, n in per.items():
            cells[c][k] = n
        peak = max(s["months"]) or 1
        en, fr = s["wiki"].get("en", {}), s["wiki"].get("fr", {})
        img = s.get("image")
        st = sara.get(s["sci"])
        if st is None:
            raise ValueError(f"wildlife: no reviewed Species at Risk Act status for {s['sci']}")
        species.append({
            "key": s["key"], "sci": s["sci"], "taxon": s["taxon"], "group": s["group"], "motif": s["motif"],
            "habitat": s["habitat"], "name": EN_NAME.get(s["key"]) or en.get("title"), "name_fr": s["fr"],
            "season": [round(m / peak, 2) for m in s["months"]], "records": sum(per.values()), "hexes": len(per),
            "dropped": dropped, "moved": moved, "match": s.get("match"),
            "about": en.get("extract"), "about_fr": fr.get("extract"), "wiki": en.get("url"), "wiki_fr": fr.get("url"),
            "image": {"src": img["thumb"].split("?", 1)[0], "page": img["page"], "license": img["license"],
                      "license_url": img.get("license_url"), "artist": _plain(img.get("artist")), "credit": _plain(img.get("credit"), 200), "file": img.get("file")} if img else None,
            "status": {"sara": st["sara_summary"], "populations": st["sara"], "cosewic": None if (st.get("cosewic_note") or "").startswith("Not assessed") else st.get("cosewic_note"),
                       "source": st.get("source")},
            "gbif": f"https://www.gbif.org/occurrence/search?taxon_key={s['taxon']}&country=CA&year=2015,2025"
                    "&basis_of_record=HUMAN_OBSERVATION",
        })
    rows = [[c, *[v for kv in sorted(d.items()) for v in kv]] for c, d in sorted(cells.items())]
    write_web("wildlife.json", {
        "version": 1, "vintage": p["vintage"], "sources": ["gbif_wildlife", "sara_status"], "rule": RULE, "note": NOTE,
        "species": species, "cell_columns": "cell, then species index and record count pairs", "cells": rows})
    print(f"    {len(species)} species, {sum(s['records'] for s in species):,} records on {len(rows):,} hexes; "
          f"fewest: {min(species, key=lambda s: s['records'])['key']} ({min(s['records'] for s in species)})")


def check(web_dir) -> list[tuple[str, str]]:
    import json
    from pathlib import Path
    path = Path(web_dir) / "wildlife.json"
    if not path.exists():
        return [("NOTE", "wildlife.json not built (optional; run: python -m pipeline build wildlife)")]
    doc = json.loads(path.read_text())
    sp = doc["species"]
    probs = []
    sums = defaultdict(int)
    for row in doc["cells"]:
        for j in range(1, len(row), 2):
            sums[row[j]] += row[j + 1]
    for k, s in enumerate(sp):
        if sums[k] != s["records"]:
            probs.append(f"{s['key']}: cell sum {sums[k]} ≠ records {s['records']}")
        if len(s["season"]) != 12 or max(s["season"]) != 1:
            probs.append(f"{s['key']}: season must be 12 shares of the peak month")
        if not s.get("status") or not s["status"].get("sara"):
            probs.append(f"{s['key']}: no Species at Risk Act status")
        if not s.get("image"):
            probs.append(f"{s['key']}: no free picture")
    kb = path.stat().st_size / 1e3
    out = [("FAIL", "wildlife.json: " + "; ".join(probs[:6]))] if probs else []
    out.append(("PASS" if kb < 400 else "WARN", f"wildlife.json: {len(sp)} species, {sum(s['records'] for s in sp):,} records on "
                f"{len(doc['cells']):,} hexes, {kb:.0f} kB (lazy-loaded)"))
    return out
