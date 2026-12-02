"""Well-known project directories."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
RAW = DATA / "raw"  # untouched downloads, one folder per source (git-ignored)
INTERIM = DATA / "interim"  # per-source cleaned JSON (git-ignored)
WEB = ROOT / "static"  # the site: Hugo serves it as is, the pipeline writes its data/
WEB_DATA = WEB / "data"  # what the browser loads
