"""Near-real-time feeds, snapshotted when the site is built (fetch them with --force to refresh before a deploy):

* cwfis_hotspots: satellite fire detections over Canada in the last 24 hours (Canadian Wildland Fire Information
  System, Natural Resources Canada). A hotspot is a heat detection by MODIS, VIIRS or other sensors: wildfires, but
  also prescribed burns, slash-pile and crop-residue burning and industrial flares.
* swpc_aurora: NOAA Space Weather Prediction Center OVATION aurora forecast (chance of visible aurora overhead, per
  1° cell, for the next 30 to 90 minutes) and the latest planetary Kp index.
* nrcan_earthquakes: earthquakes located by the Canadian National Seismograph Network in the last 30 days (Earthquakes
  Canada, NRCan), from its FDSN event service. Includes events Earthquakes Canada marks as suspected industry-related.
"""

from __future__ import annotations

import datetime as dt
import json

from ..core.source import Source, SourceInfo

PROVINCES = {"BC", "AB", "SK", "MB", "ON", "QC", "NB", "NS", "PE", "NL", "YT", "NT", "NU", "PC"}  # PC: Parks Canada


class CwfisHotspots(Source):
    info = SourceInfo(
        id="cwfis_hotspots",
        title="Fire hotspots, last 24 hours (CWFIS)",
        publisher="Natural Resources Canada, Canadian Forest Service",
        homepage="https://cwfis.cfs.nrcan.gc.ca/maps/fm3",
        license="Open Government Licence – Canada",
        description="Satellite heat detections (MODIS, VIIRS and others) in Canada in the 24 hours before the site was "
        "built, from the Canadian Wildland Fire Information System. They include wildfires and also prescribed, "
        "slash-pile and agricultural burns and industrial flares.",
        used_for=["Fire and smoke animation at the hotspots"],
    )
    URL = ("https://cwfis.cfs.nrcan.gc.ca/geoserver/public/ows?service=WFS&version=1.1.0&request=GetFeature"
           "&typename=public:hotspots_last24hrs&outputFormat=application/json"
           "&propertyName=lat,lon,agency,frp,rep_date,sensor")

    def fetch(self, force=False):
        self.download(self.URL, "hotspots_last24hrs.json", force=force)

    def process(self):
        p = self.raw_dir / "hotspots_last24hrs.json"
        feats = json.loads(p.read_text())["features"]
        pts = []
        for f in feats:
            q = f["properties"]
            if q.get("agency") not in PROVINCES:
                continue
            pts.append({"lon": round(q["lon"], 4), "lat": round(q["lat"], 4), "frp": q.get("frp"), "time": q.get("rep_date"),
                        "agency": q["agency"], "sensor": q.get("sensor")})
        fetched = dt.datetime.strptime(json.loads(p.read_text()).get("timeStamp", "")[:16], "%Y-%m-%dT%H:%M").strftime(
            "%Y-%m-%d %H:%M UTC") if json.loads(p.read_text()).get("timeStamp") else dt.datetime.fromtimestamp(
            p.stat().st_mtime, dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")  # the server's response time
        print(f"    {len(pts)} hotspots in Canada (of {len(feats)}), fetched {fetched}")
        return {"vintage": f"Fire hotspots, 24 hours to {fetched}", "_files": [p.name], "fetched": fetched, "hotspots": pts}


class SwpcAurora(Source):
    info = SourceInfo(
        id="swpc_aurora",
        title="Aurora forecast (OVATION) and Kp index",
        publisher="NOAA Space Weather Prediction Center",
        homepage="https://www.swpc.noaa.gov/products/aurora-30-minute-forecast",
        license="Public domain (U.S. Government work)",
        description="The OVATION model's chance of visible aurora overhead per 1° cell, for the 30 to 90 minutes after "
        "the site was built, and the latest planetary Kp index (geomagnetic activity, 0–9).",
        used_for=["Northern lights animation"],
    )

    def fetch(self, force=False):
        self.download("https://services.swpc.noaa.gov/json/ovation_aurora_latest.json", "ovation_aurora_latest.json", force=force)
        self.download("https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json", "noaa-planetary-k-index.json", force=force)

    def process(self):
        o = json.loads((self.raw_dir / "ovation_aurora_latest.json").read_text())
        cells = []
        for lon, lat, prob in o["coordinates"]:
            lon = lon - 360 if lon > 180 else lon
            if 40 <= lat <= 84 and -145 <= lon <= -50:  # every cell, zeros included: the builder averages, then thresholds
                cells.append([lon, lat, prob])
        kp = json.loads((self.raw_dir / "noaa-planetary-k-index.json").read_text())
        rows = kp[1:] if kp and isinstance(kp[0], list) else kp  # a header row, then [time, Kp, ...] (or dicts)
        last = rows[-1]
        kp_time, kp_val = (last[0], float(last[1])) if isinstance(last, list) else (last.get("time_tag"), float(last.get("Kp")))
        print(f"    {len(cells)} cells over Canada, {sum(c[2] >= 3 for c in cells)} with ≥3% chance; max {max((c[2] for c in cells), default=0)}%; "
              f"Kp {kp_val} at {kp_time}; forecast for {o.get('Forecast Time')}")
        return {"vintage": f"OVATION aurora forecast for {o.get('Forecast Time')}",
                "_files": ["ovation_aurora_latest.json", "noaa-planetary-k-index.json"],
                "observed": o.get("Observation Time"), "forecast": o.get("Forecast Time"),
                "kp": kp_val, "kp_time": kp_time, "cells": cells}


class NrcanEarthquakes(Source):
    info = SourceInfo(
        id="nrcan_earthquakes",
        title="Earthquakes in and near Canada, last 30 days (Earthquakes Canada)",
        publisher="Natural Resources Canada, Earthquakes Canada",
        homepage="https://earthquakescanada.nrcan.gc.ca/recent/maps-cartes/index-en.php",
        license="Open Government Licence – Canada",
        description="Events located by the Canadian National Seismograph Network in the 30 days before the site was "
        "built (time, place, depth, magnitude), from the Earthquakes Canada FDSN event service. Some are marked "
        "as suspected industry-related (for example near oil and gas operations).",
        used_for=["Earthquake ripple animation"],
    )

    def fetch(self, force=False):
        start = (dt.date.today() - dt.timedelta(days=30)).isoformat()
        self.download(f"https://www.earthquakescanada.nrcan.gc.ca/fdsnws/event/1/query?starttime={start}&format=text",
                      "events_30d.txt", force=force)

    def process(self):
        lines = (self.raw_dir / "events_30d.txt").read_text().splitlines()
        ev = []
        for ln in lines:
            if not ln.strip() or ln.startswith("#"):
                continue
            eid, time, lat, lon, depth, mtype, mag, name = (ln.split("|") + [""] * 8)[:8]
            en = name.split("/")[0].strip()
            low = en.lower()
            # Earthquakes Canada labels non-earthquake events in the place text: blasts, mining-related events and
            # suspected industry-related (induced) events; the rest are earthquakes.
            kind = ("blast" if "blast" in low else "mining" if "mining" in low
                    else "industry" if "industry-related" in low else "earthquake")
            ev.append({"id": eid, "time": time, "lat": float(lat), "lon": float(lon), "depth": float(depth or 0),
                       "mag": float(mag), "mag_type": mtype, "place": en, "kind": kind,
                       "suspected": low.startswith("suspected")})
        ev.sort(key=lambda e: e["time"])
        span = f"{ev[0]['time'][:10]} to {ev[-1]['time'][:10]}" if ev else "none"
        from collections import Counter
        print(f"    {len(ev)} events, {span}; largest M{max((e['mag'] for e in ev), default=0)}; "
              f"{dict(Counter(e['kind'] for e in ev))}")
        return {"vintage": f"Earthquakes Canada, {span}", "_files": ["events_30d.txt"], "events": ev}
