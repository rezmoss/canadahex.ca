"""ISED National Broadband Data: broadband availability at each pseudo-household (PHH).

Two files joined on PHH_ID:
* NBD_PHH_Speeds: for every PHH, whether 50/10 Mbps (download/upload) service is available, considering all wired and
  wireless technologies (Combined_50_10), and whether LTE mobile service is available.
* PHH_2021 (Pseudo-Household Demographic Distribution): each PHH's point (latitude, longitude) and the 2021 Census
  dwellings occupied by usual residents it stands for.

process() sums occupied dwellings, and those with 50/10 Mbps available, on a 0.01° longitude/latitude grid (about
1 km) per province, so a builder can put them on the map without the 16 million points and keep each cell in its own
province. Availability is what providers report to ISED as available (wired or fixed wireless; Combined_50_10 is
Wired OR Wireless, satellite and mobile are separate), not what households subscribe to or the speed they get. The
speeds file is dated by the zip's entries (the release); the dwellings are the 2021 Census's.
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections import defaultdict

from ..core.source import Source, SourceInfo

BASE = "https://ised-isde.canada.ca/app/scr/sittibc/web/api/openData/"
SPEEDS, PHH = "NBD_PHH_Speeds.zip", "PHH_2021_CSV.zip"
CELL_DEG = 0.01


def _csv_rows(zip_path, pick):
    """Rows of every CSV in the zip whose name passes `pick`, streamed."""
    with zipfile.ZipFile(zip_path) as z:
        for name in sorted(n for n in z.namelist() if n.lower().endswith(".csv") and pick(n)):
            with z.open(name) as fh:
                yield from csv.DictReader(io.TextIOWrapper(fh, encoding="utf-8-sig", errors="replace", newline=""))


class IsedBroadband(Source):
    info = SourceInfo(
        id="ised_broadband",
        title="National Broadband Data: availability by pseudo-household (ISED)",
        publisher="Innovation, Science and Economic Development Canada",
        homepage="https://open.canada.ca/data/en/dataset/00a331db-121b-445d-b119-35dbbe3eedd9",
        license="Open Government Licence – Canada",
        description="Whether 50/10 Mbps broadband (and LTE mobile) is available at each of Canada's pseudo-households, "
        "the points ISED uses to stand for the 2021 Census dwellings, as reported by providers. Joined with the "
        "Pseudo-Household Demographic Distribution for each point's location and dwelling count.",
        used_for=["Broadband lens (share of households with 50/10 Mbps available)"],
    )

    def fetch(self, force=False):
        self.download(BASE + SPEEDS, SPEEDS, force=force, expect_binary=True)
        self.download(BASE + PHH, PHH, force=force, expect_binary=True)

    def process(self):
        # Speeds: the national "Current" file (the zip also holds per-province copies and Canada Infrastructure Bank
        # extracts). Flags per PHH_ID in a bytearray: bit 1 = 50/10 Mbps available, bit 2 = LTE mobile.
        flags = bytearray()
        n_speed = 0
        for r in _csv_rows(self.raw_dir / SPEEDS, lambda n: n.endswith("PHH_Speeds_Current-PHH_Vitesses_Actuelles.csv")):
            pid = int(r["PHH_ID"])
            if pid >= len(flags):
                flags.extend(bytes(max(pid + 1 - len(flags), 1 << 20)))
            flags[pid] = (r["Combined_50_10_Combine"] == "1") | ((r["Avail_LTE_Mobile_Dispo"] == "1") << 1) | 4
            n_speed += 1
        grid = defaultdict(lambda: [0.0, 0.0, 0.0])  # "pr,i,j" → [occupied dwellings, with 50/10, with LTE]
        n_phh = unmatched = 0
        tot = [0.0, 0.0, 0.0]
        for r in _csv_rows(self.raw_dir / PHH, lambda n: "PHH-" in n):
            n_phh += 1
            try:
                d = float(r["URDwell2021_RH2021"] or 0)
                if d <= 0:
                    continue
                lat, lon, pid = float(r["Latitude"]), float(r["Longitude"]), int(r["PHH_ID"])
                pr = r["Pruid_Pridu"].strip()
            except (TypeError, ValueError, KeyError):
                continue
            f = flags[pid] if pid < len(flags) else 0
            if not f & 4:
                unmatched += d  # no speed record: counted as dwellings, not as covered
            g = grid[f"{pr},{int((lon + 180) // CELL_DEG)},{int((lat + 90) // CELL_DEG)}"]
            g[0] += d
            tot[0] += d
            if f & 1:
                g[1] += d
                tot[1] += d
            if f & 2:
                g[2] += d
                tot[2] += d
        print(f"    {n_speed:,} speed records, {n_phh:,} pseudo-households; {tot[0]:,.0f} occupied dwellings, "
              f"{tot[1] / tot[0]:.1%} with 50/10 Mbps available, {tot[2] / tot[0]:.1%} with LTE; "
              f"{unmatched:,.0f} dwellings at points without a speed record; {len(grid):,} grid cells")
        with zipfile.ZipFile(self.raw_dir / SPEEDS) as z:
            released = max(i.date_time for i in z.infolist())[:3]
        rel = f"{released[0]}-{released[1]:02d}-{released[2]:02d}"
        return {"vintage": f"National Broadband Data (ISED), speeds file of {rel}, on the 2021 Census pseudo-households",
                "_files": [SPEEDS, PHH], "released": rel,
                "cell_deg": CELL_DEG, "grid": {k: [round(v, 1) for v in g] for k, g in grid.items()},
                "national": {"dwellings": round(tot[0]), "with_50_10": round(tot[1]), "with_lte": round(tot[2]),
                             "no_speed_record": round(unmatched)}}
