"""Canada Research Chairs: the 2025 allocation of chairs to each university (Chairs Secretariat, Tri-agency
Institutional Programs Secretariat).

Every five years the program reallocates its regular chairs in proportion to the research funding each
institution received from the three federal granting agencies (NSERC, CIHR, SSHRC) over the previous years, plus
"special" chairs for small universities. The allocation is the only official, open, per-institution measure of
research intensity in Canada that covers every university, so it stands in for research spending here.

The table: one row per institution; columns NSERC / CIHR / SSHRC / Special chairs, each Tier 1 and Tier 2. A value
marked "*" includes one competition chair (kept in the count).

process() → {"year": 2025, "institutions": [{name, chairs, tier1, tier2, nserc, cihr, sshrc, special,
              competition}]} sorted by chairs, most first.
"""

from __future__ import annotations

import html
import re

from ..core.source import Source, SourceInfo

URL = "https://www.chairs-chaires.gc.ca/program-programme/2025_allocations_attributions-eng.aspx"
PAGE = "allocations_2025.html"
AGENCIES = ["nserc", "cihr", "sshrc", "special"]


def _cell(text: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", "", text)).split())


class CrcChairs(Source):
    info = SourceInfo(
        id="crc_chairs",
        title="Canada Research Chairs: 2025 allocations by institution",
        publisher="Canada Research Chairs Secretariat (Government of Canada)",
        homepage="https://www.chairs-chaires.gc.ca/program-programme/allocation-attribution-eng.aspx",
        license="Open Government Licence - Canada (Government of Canada web content)",
        description="How many Canada Research Chairs each university holds after the 2025 reallocation, by "
        "granting agency (NSERC natural sciences and engineering, CIHR health, SSHRC social sciences and "
        "humanities) and tier. Chairs are allocated in proportion to each university's federal research funding, "
        "so the count is a proxy for research intensity, not a dollar figure.",
        used_for=["Wonders: research universities"],
    )

    def fetch(self, force=False):
        self.download(URL, PAGE, force=force)

    def process(self):
        text = (self.raw_dir / PAGE).read_text(encoding="utf-8", errors="replace")
        body = text[text.find("<tbody"):text.find("</tbody>")]
        out = []
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", body, re.S):
            tds = [_cell(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
            if len(tds) != 9:
                continue
            vals = [int(re.sub(r"\D", "", v) or 0) for v in tds[1:]]
            rec = {"name": tds[0], "chairs": sum(vals), "tier1": sum(vals[0::2]), "tier2": sum(vals[1::2]),
                   "competition": sum("*" in v for v in tds[1:])}
            for k, a in enumerate(AGENCIES):
                rec[a] = vals[2 * k] + vals[2 * k + 1]
            out.append(rec)
        if len(out) < 50:
            raise ValueError(f"crc_chairs: only {len(out)} rows parsed from {PAGE}; the page layout changed?")
        out.sort(key=lambda r: (-r["chairs"], r["name"]))
        print(f"    {len(out)} institutions, {sum(r['chairs'] for r in out)} chairs; top: {out[0]['name']} {out[0]['chairs']}")
        return {"vintage": "Canada Research Chairs 2025 allocations", "_files": [PAGE], "year": 2025,
                "institutions": out, "total": sum(r["chairs"] for r in out)}
