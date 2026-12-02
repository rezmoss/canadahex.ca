"""National Railway Network (NRWN), GeoBase series: Canada's railway track as real centrelines, and its stations.

Eleven provincial and territorial Shapefile packages from NRCan (Prince Edward Island and Nunavut have no railway).
Each track segment has a class (Main, Connecting, Siding, Spur, Yard, Crossover, Wye), status, operator and owner,
use (freight, passenger, tourist), the subdivision it belongs to, and the passenger services that run on it.

process() keeps operational Main and Connecting track (yards, spurs, sidings and crossovers are station detail, not
network) and joins segments into chains between real junctions with the same attributes (as nrn_roads does), each
simplified to 10 m with its end points pinned. Tier 0 ("main line") is track operated by the two Class I railways
(CN, CPKC) or carrying passengers (VIA Rail, GO, exo, and other services named on the segment); tier 1 is every other
main track (short lines, tourist lines). Passenger stations (and mixed ones) are kept with their services.

process() → {"tracks": [{tier, operator, sub, prov, pts: [lon, lat, …]}],
             "stations": [{name, kind, services, prov, lon, lat}]}
"""

from __future__ import annotations

from collections import Counter

from ..core.shapefile import read_zip
from ..core.source import Source, SourceInfo
from .nrn_roads import _clean, _simplify, chain_segments

BASE = "https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/geobase_nrwn_rfn/{pt}/nrwn_rfn_{pt}_shp_en.zip"
PROVINCES = ("nl", "ns", "nb", "qc", "on", "mb", "sk", "ab", "bc", "yt", "nt")
KEEP_CLASSES = {"Main", "Connecting"}
CLASS_I = ("Canadian National", "Canadian Pacific", "CPKC", "Canadian Pacific Kansas City")
PASSENGER_USE = {"Passenger", "Freight and Passenger"}
SIMPLIFY_M = 10.0


def _text(v):
    """Field text with the Windows-1252 en dash some names carry as a stray \\x96 fixed."""
    v = _clean(v)
    return v.replace("\x96", "–") if v else v


def tier_of(row: dict) -> int:
    op = _text(row.get("OPERATOENA")) or ""
    owner = _text(row.get("OWNERENA")) or ""
    users = [_text(row.get(f"TRKUSR{k}ENA")) for k in range(1, 5)]
    if any(op.startswith(c) or owner.startswith(c) for c in CLASS_I):
        return 0
    if row.get("USETYPE") in PASSENGER_USE or any(users):
        return 0
    return 1


class NrwnRail(Source):
    info = SourceInfo(
        id="nrwn_rail",
        title="National Railway Network (NRWN), GeoBase series",
        publisher="Natural Resources Canada (GeoBase; railway companies and provinces)",
        homepage="https://open.canada.ca/data/en/dataset/ac26807e-a1e8-49fa-87bf-451175a859b8",
        license="Open Government Licence – Canada",
        description="Canada's railway track as centrelines (main, connecting, sidings, spurs, yards) with operator, "
        "owner, use, subdivision and the passenger services on each segment, and the railway stations. Eleven "
        "provincial and territorial Shapefile packages (no railway in Prince Edward Island or Nunavut).",
        used_for=["Railways on their real courses", "Trains", "Passenger stations"],
    )

    def _zip(self, pt):
        return f"nrwn_rfn_{pt}_shp_en.zip"

    def fetch(self, force=False):
        for pt in PROVINCES:
            self.download(BASE.format(pt=pt), self._zip(pt), force=force, expect_binary=True)

    def process(self):
        tracks, stations = [], []
        counts = Counter()
        vintages = set()
        for pt in PROVINCES:
            zp = self.raw_dir / self._zip(pt)
            segs = []
            for row, geom in read_zip(zp, "_TRACK"):
                counts[f"class:{row.get('TRACKCLASS')}"] += 1
                if row.get("TRACKCLASS") not in KEEP_CLASSES or row.get("STATUS") != "Operational":
                    continue
                if row.get("GEOREVDATE"):
                    vintages.add(str(row["GEOREVDATE"])[:4])
                attrs = (tier_of(row), _text(row.get("OPERATOENA")), _text(row.get("SUBDI1NAME")))
                for part in geom or []:
                    if len(part) >= 2:
                        segs.append((attrs, part))
            chains = chain_segments(segs)
            for (tier, op, sub), pts in chains:
                pts = _simplify(pts, SIMPLIFY_M)
                tracks.append({"tier": tier, "operator": op, "sub": sub, "prov": pt.upper(),
                               "pts": [round(v, 5) for p in pts for v in p]})
                counts[f"tier{tier}"] += 1
            n_st = 0
            for row, geom in read_zip(zp, "_STATION"):
                services = sorted({s for s in (_text(row.get(f"STNUSR{k}ENA")) for k in range(1, 5)) if s})
                kind = row.get("STNTYPE")
                passenger = kind in ("Passenger Station", "Mixed") or any(
                    s.startswith(("VIA", "GO ", "exo", "Exo", "Ontario Northland", "Tshiuetin", "Keewatin", "Algoma"))
                    for s in services)
                if not passenger or not geom:
                    continue
                stations.append({"name": _text(row.get("STNENNAME")), "kind": kind, "services": services,
                                 "prov": pt.upper(), "lon": round(geom[0], 5), "lat": round(geom[1], 5)})
                n_st += 1
            print(f"    {pt.upper()}: {len(segs)} main/connecting segments → {len(chains)} chains, {n_st} passenger "
                  "stations")
        return {
            "vintage": "NRWN 2.0 (geometry revised " + "–".join(sorted(vintages)[::max(1, len(vintages) - 1)]) + ")",
            "_files": [self._zip(pt) for pt in PROVINCES],
            "tracks": tracks,
            "stations": stations,
            "counts": dict(counts),
        }
