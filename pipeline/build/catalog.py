"""sources.json – the Almanac's bibliography, generated from the registry + manifests.

Each source cites only the raw files its latest process() used (interim "files"),
or every manifest entry if it did not say (an entry may name a folder: every file in it). A curated source (a
reviewed file checked in under sources/curated/) cites that file.
"""

import hashlib
import subprocess
from datetime import datetime, timezone

from ..core.fetch import read_manifest
from ..core.store import load_interim_payload, write_web
from ..sources import SOURCES
from ..sources.curated_facts import HERE as CURATED

REQUIRES: list[str] = []
PRODUCES = ["sources.json"]
RUN_LAST = True


def curated_file(s) -> dict:
    """The citation of a curated source's checked-in file: its publisher's page, last commit date of the file
    (else its modification date), hash and size."""
    path = CURATED / s.file
    data = path.read_bytes()
    try:
        day = subprocess.run(["git", "log", "-1", "--format=%cs", "--", str(path)], capture_output=True, text=True,
                             cwd=path.parent, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        day = ""
    day = day or datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).date().isoformat()
    return {"file": f"curated/{s.file}", "url": s.info.homepage, "retrieved": day,
            "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def build() -> None:
    out = []
    for s in SOURCES:
        try:
            payload = load_interim_payload(s.id)
        except FileNotFoundError:
            payload = {}
        manifest = read_manifest(getattr(s, "manifest_id", s.id))  # a source reading another's downloads cites them
        used = payload.get("files")  # raw files the latest process() said it used, else cite them all
        # a used entry names a file, or a folder of them ("tiles" → every "tiles/…" file)
        within = lambda f: [n for n in sorted(manifest) if n == f or n.startswith(f.rstrip("/") + "/")]
        names = sorted(manifest) if used is None else sorted({n for f in used for n in within(f)})
        missing = [] if used is None else [f for f in used if not within(f)]
        if missing:
            print(f"    ! {s.id}: {len(missing)} used file(s) missing from manifest")
        files = [
            {"file": name, "url": m["url"], "retrieved": m["retrieved"], "sha256": m["sha256"], "bytes": m["bytes"],
             **({"range": m["range"]} if m.get("range") else {})}
            for name in names
            for m in [manifest[name]]
        ]
        if not files and getattr(s, "file", ""):
            files = [curated_file(s)]  # a reviewed file checked in with the pipeline (sources/curated/)
        vintage = payload.get("vintage")
        out.append({**s.info.to_dict(), "vintage": vintage, "files": files})
    write_web("sources.json", out)
