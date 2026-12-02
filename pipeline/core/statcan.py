"""Statistics Canada tables: bulk CSV download and a streaming reader.

Every StatCan data table (product id, e.g. 98100005) is published as one zip at
https://www150.statcan.gc.ca/n1/tbl/csv/<pid>-eng.zip holding <pid>.csv (+ metadata). The zip is a stable,
key-free URL (the WDS API also needs no key, but its JSON endpoints are POST and are not needed here).

Two layouts exist:

* **long** (most tables): one row per cell, columns REF_DATE, GEO, DGUID, <dimension...>, UOM, ..., VALUE, STATUS.
* **wide** (2021 Census "98-10" tables): the last dimension is spread over columns named
  "<Dimension> (n):<Member>[k]", each followed by a "Symbol(s)" column.

`rows()` reads either layout and yields one dict per (row, value column):
    {"geo": GEO name, "dguid": DGUID, "level", "code", "ref": REF_DATE, "dims": {dimension: member, ...} (every
     dimension, the spread one included; names without the "(15A)" suffix), "col": member of the spread dimension
     or None (long layout), "value": float | None, "symbol": str}
StatCan symbols: ".." / "..." / "x" / "F" mean not available, suppressed or too unreliable: the value is then None.

Geography codes come from the DGUID (2021 vintage):
    2021A000011124 Canada, 2021A0002pp province, 2021A0003pppp census division (CDUID),
    2021S0503ccc CMA, 2021S0504ccc CA (with parts: S0505/S0506; skipped by `geo_code`), 2021S0510pppp population
    centre (PCUID).
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from pathlib import Path
from typing import Callable, Iterator

BASE = "https://www150.statcan.gc.ca/n1/tbl/csv"
TABLE_PAGE = "https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid={pid}01"

_SPREAD = re.compile(r"^(?P<dim>.+?) \(\d+[A-Za-z]?\):\s*(?P<member>.*?)\s*\[\d+\]$")
_NUM = re.compile(r"^-?\d+(\.\d+)?$")


def url(pid: str) -> str:
    return f"{BASE}/{pid}-eng.zip"


def page(pid: str) -> str:
    return TABLE_PAGE.format(pid=pid)


def geo_code(dguid: str) -> tuple[str, str] | None:
    """('canada'|'pr'|'cd'|'cma'|'ca', code) from a 2021 DGUID, or None for other levels (CMA parts, CSDs...)."""
    if dguid in ("2021A000011124", "2016A000011124"):
        return ("canada", "01")
    if dguid[:4].isdigit() and dguid[4:9] == "A0002":  # provinces: same codes in every vintage
        return ("pr", dguid[9:])
    if dguid.startswith("2021A0003"):
        return ("cd", dguid[9:])
    if dguid[:4].isdigit() and dguid[4:9] == "S0503":  # CMA codes are stable across vintages (GDP uses 2016's)
        return ("cma", dguid[9:])
    if dguid.startswith("2021S0504"):
        return ("ca", dguid[9:])
    if dguid.startswith(("2021S0505", "2021S0506")):  # a CMA/CA's part in one province: code = province + CMA/CA id
        return ("part", dguid[9:])
    if dguid.startswith("2021S0510"):  # population centre (PCUID)
        return ("pc", dguid[9:])
    return None


def _value(raw: str, symbol: str) -> float | None:
    raw = (raw or "").strip()
    if not raw or not _NUM.match(raw):
        return None
    if symbol.strip() in ("x", "F", "..", "...", "X"):
        return None
    return float(raw)


def rows(path: Path, keep: Callable[[dict], bool] | None = None, *, geo_levels=("canada", "pr", "cd", "cma", "ca")) -> Iterator[dict]:
    """Stream the table's CSV straight out of the zip (no extraction: some are > 1 GB unpacked).

    `keep(row)` sees {"dguid", "geo", "dims"} before values are parsed and may skip the row cheaply.
    Rows outside `geo_levels` are skipped."""
    pid = re.match(r"\d+", Path(path).name).group(0)
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n == f"{pid}.csv")
        with z.open(name) as raw:
            reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
            header = next(reader)
            spread = [(k, _SPREAD.match(h)) for k, h in enumerate(header)]
            spread = [(k, dim_name(m.group("dim")), m.group("member").strip()) for k, m in spread if m]
            idx = {h: k for k, h in enumerate(header)}
            skip = {"REF_DATE", "GEO", "DGUID", "Coordinate", "UOM", "UOM_ID", "SCALAR_FACTOR", "SCALAR_ID", "VECTOR",
                    "COORDINATE", "VALUE", "STATUS", "SYMBOL", "TERMINATED", "DECIMALS", "Symbol", "Symbols"}
            first_spread = spread[0][0] if spread else len(header)
            dim_cols = [(k, dim_name(h)) for k, h in enumerate(header[:first_spread]) if h not in skip]
            for row in reader:
                if len(row) < len(header) - 1:
                    continue  # footnote lines at the end of the file
                dguid = row[idx["DGUID"]]
                gc = geo_code(dguid)
                if gc is None or gc[0] not in geo_levels:
                    continue
                rec = {"dguid": dguid, "geo": row[idx["GEO"]], "level": gc[0], "code": gc[1],
                       "ref": row[idx["REF_DATE"]], "dims": {h: row[k] for k, h in dim_cols}}
                if keep is not None and not keep(rec):
                    continue
                if spread:
                    for k, dim, member in spread:
                        sym = row[k + 1] if k + 1 < len(row) else ""
                        yield {**rec, "dims": {**rec["dims"], dim: member}, "col": member,
                               "value": _value(row[k], sym), "symbol": sym}
                else:
                    sym = row[idx["STATUS"]] if "STATUS" in idx else ""
                    yield {**rec, "col": None, "value": _value(row[idx["VALUE"]], sym), "symbol": sym}


def dim_name(header: str) -> str:
    """Dimension name without StatCan's member-count suffix: 'Age (15A)' → 'Age'."""
    return re.sub(r"\s*\(\d+[A-Za-z]?\)\s*$", "", header.strip())


def member_code(member: str) -> str:
    """Leading classification code of a member label: '31-33 Manufacturing' → '31-33', '5415 Computer…' → '5415'."""
    m = re.match(r"^([0-9][0-9A-Z-]*)\s", member.strip())
    return m.group(1) if m else ""
