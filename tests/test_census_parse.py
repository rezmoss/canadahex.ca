"""Census table selection: a dimension is pinned to its grand total, never to a category that starts with "Total"."""

import tempfile
import unittest
import zipfile
from pathlib import Path

from pipeline.sources import _census_parse as cp

# A miniature wide-layout 98-10 table: the visible-minority dimension has the grand total and a category whose
# name also starts with "Total" (this mix-up once replaced Canada's 99,025 serving members with 13,785).
CSV = '''REF_DATE,GEO,DGUID,Visible minority (3),Statistics (1),Coordinate,Military service status (3):Total - Military service status[1],Symbol,Military service status (3):Currently serving member[2],Symbol,Military service status (3):Veteran[3],Symbol
2021,Canada,2021A000011124,Total - Visible minority,Count,1.1.1,29527350,,99025,,444520,
2021,Canada,2021A000011124,Total visible minority population,Count,1.2.1,7471295,,13785,,19135,
2021,Canada,2021A000011124,Not a visible minority,Count,1.3.1,22056055,,85240,,425385,
2021,Ontario,2021A000235,Total - Visible minority,Count,2.1.1,11500000,,x,,9085,
'''


class TotalsTest(unittest.TestCase):
    def test_is_total(self):
        self.assertTrue(cp._is_total("Total - Visible minority"))
        self.assertTrue(cp._is_total("Total – Household type including census family structure"))
        self.assertTrue(cp._is_total("All ages"))
        self.assertFalse(cp._is_total("Total visible minority population"))
        self.assertFalse(cp._is_total("Not a visible minority"))

    def test_collect_picks_grand_total_and_keeps_suppressed_as_missing(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "98109999-eng.zip"
            with zipfile.ZipFile(path, "w") as z:
                z.writestr("98109999.csv", CSV)
            old = cp.INTERIM
            cp.INTERIM = Path(d)  # keep the result cache out of the real data/interim
            try:
                out = cp.collect(path, "Military service status", {"Statistics": "Count"})
            finally:
                cp.INTERIM = old
        self.assertEqual(out["canada:01"]["Currently serving member"], 99025)
        self.assertEqual(out["canada:01"]["Veteran"], 444520)
        self.assertNotIn("Currently serving member", out["pr:35"])  # "x" (suppressed) → absent, not 0
        self.assertEqual(out["pr:35"]["Veteran"], 9085)


class FaithTest(unittest.TestCase):
    def test_suppressed_component_is_unknown_not_zero(self):
        from pipeline.build.lenses import faith_values
        rel = {k: 10 for c in __import__("pipeline.build.lenses", fromlist=["x"]).FAITH_CATEGORIES for k in c["keys"]}
        rel["catholic"] = None
        share, cats = faith_values({"religion": rel, "religion_total": 1000})
        self.assertNotIn("catholic", cats)  # unknown, left out
        self.assertEqual(cats["muslim"], 10)
        self.assertAlmostEqual(share, 0.99)


class RangeTest(unittest.TestCase):
    def test_server_ignoring_range_is_not_cached(self):
        import io
        from unittest import mock
        from pipeline.core import fetch

        class Resp(io.BytesIO):
            status = 200
            headers = {"Content-Type": "application/octet-stream", "Content-Length": "10"}
            def __enter__(self): return self
            def __exit__(self, *a): return False

        with tempfile.TemporaryDirectory() as d, mock.patch("urllib.request.urlopen", return_value=Resp(b"0123456789")):
            with self.assertRaises(fetch.UnexpectedContentError):
                fetch._fetch_to("https://example.org/f.tif", Path(d) / "x", 10, {"Range": "bytes=2-5"}, True)


class HtmlLabelTest(unittest.TestCase):
    """A zip served as text/html (ISED does this) is kept; a real HTML page is refused."""

    def _resp(self, body):
        import io

        class Resp(io.BytesIO):
            status = 200
            headers = {"Content-Type": "text/html", "Content-Length": str(len(body))}
            def __enter__(self): return self
            def __exit__(self, *a): return False
        return Resp(body)

    def test_zip_labelled_html_is_kept_and_page_refused(self):
        from unittest import mock
        from pipeline.core import fetch
        with tempfile.TemporaryDirectory() as d:
            with mock.patch("urllib.request.urlopen", return_value=self._resp(b"PK\x03\x04data")):
                fetch._fetch_to("https://example.org/a.zip", Path(d) / "a", 10, None, True)
            with mock.patch("urllib.request.urlopen", return_value=self._resp(b"<!DOCTYPE html><p>blocked")):
                with self.assertRaises(fetch.UnexpectedContentError):
                    fetch._fetch_to("https://example.org/b.zip", Path(d) / "b", 10, None, True)


if __name__ == "__main__":
    unittest.main()
