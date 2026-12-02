"""GeoPackage geometry parsing and NRN road chaining (junctions must survive joining and simplification)."""

import sqlite3
import struct
import tempfile
import unittest
from pathlib import Path

from pipeline.core import gpkg
from pipeline.sources.nrn_roads import _simplify, chain_segments


def gp_blob(wkb: bytes, srs: int = 4617, envelope: bool = True) -> bytes:
    flags = 0x01 | (0x02 if envelope else 0)  # little-endian header, envelope code 1 (xy)
    head = b"GP" + bytes([0, flags]) + struct.pack("<i", srs)
    return head + (struct.pack("<4d", 0, 1, 0, 1) if envelope else b"") + wkb


def wkb_line(pts, code=2):
    dims = 3 if code == 1002 else 2
    out = struct.pack("<BII", 1, code, len(pts))
    for p in pts:
        out += struct.pack("<" + "d" * dims, *(p + (0.0,) * (dims - len(p))))
    return out


class GeometryTests(unittest.TestCase):
    def test_linestring(self):
        g = gpkg.parse_geometry(gp_blob(wkb_line([(1.0, 2.0), (3.0, 4.0)])))
        self.assertEqual(g, ("LineString", [(1.0, 2.0), (3.0, 4.0)]))

    def test_linestring_z_without_envelope(self):
        g = gpkg.parse_geometry(gp_blob(wkb_line([(1.0, 2.0, 9.0), (3.0, 4.0, 9.0)], code=1002), envelope=False))
        self.assertEqual(g, ("LineString", [(1.0, 2.0), (3.0, 4.0)]))

    def test_multilinestring_and_point(self):
        mls = struct.pack("<BII", 1, 5, 2) + wkb_line([(0.0, 0.0), (1.0, 1.0)]) + wkb_line([(2.0, 2.0), (3.0, 3.0)])
        g = gpkg.parse_geometry(gp_blob(mls))
        self.assertEqual(gpkg.lines_of(g), [[(0.0, 0.0), (1.0, 1.0)], [(2.0, 2.0), (3.0, 3.0)]])
        pt = gpkg.parse_geometry(gp_blob(struct.pack("<BIdd", 1, 1, 5.0, 6.0)))
        self.assertEqual(pt, ("Point", (5.0, 6.0)))

    def test_empty_and_null(self):
        self.assertIsNone(gpkg.parse_geometry(None))
        empty = b"GP" + bytes([0, 0x11]) + struct.pack("<i", 4617)
        self.assertIsNone(gpkg.parse_geometry(empty))

    def test_rows_with_rtree(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.gpkg"
            db = sqlite3.connect(p)
            db.execute("CREATE TABLE gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id)")
            db.execute("INSERT INTO gpkg_geometry_columns VALUES ('X_ROADSEG', 'geom', 'LINESTRING', 4617)")
            db.execute("CREATE TABLE X_ROADSEG (fid INTEGER PRIMARY KEY, geom BLOB, ROADCLASS TEXT)")
            db.execute("CREATE VIRTUAL TABLE rtree_X_ROADSEG_geom USING rtree(id, minx, maxx, miny, maxy)")
            for fid, (x0, x1) in enumerate([(0, 1), (10, 11)], 1):
                db.execute("INSERT INTO X_ROADSEG VALUES (?, ?, 'Arterial')",
                           (fid, gp_blob(wkb_line([(float(x0), 0.0), (float(x1), 0.0)]))))
                db.execute("INSERT INTO rtree_X_ROADSEG_geom VALUES (?, ?, ?, 0, 0)", (fid, x0, x1))
            db.commit()
            db.close()
            db = gpkg.open_gpkg(p)
            t = gpkg.find_table(db, "roadseg")
            self.assertEqual(t, "X_ROADSEG")
            self.assertEqual(len(list(gpkg.rows(db, t, ["ROADCLASS"]))), 2)
            hits = list(gpkg.rows(db, t, ["ROADCLASS"], bbox=(-1, -1, 2, 1)))
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0][1], "Arterial")
            db.close()


A = ("arterial", "2", None, None, True, 2)
B = ("freeway", "401", None, None, True, 4)


class ChainTests(unittest.TestCase):
    def test_joins_through_degree_two_nodes_in_any_direction(self):
        segs = [(A, [(0, 0), (1, 0)]), (A, [(2, 0), (1, 0)]), (A, [(2, 0), (3, 0)])]
        chains = chain_segments(segs)
        self.assertEqual(len(chains), 1)
        pts = chains[0][1]
        self.assertEqual({pts[0], pts[-1]}, {(0, 0), (3, 0)})
        self.assertEqual(len(pts), 4)

    def test_junction_splits_chains(self):
        # a T junction at (1, 0): three chains, all ending exactly on the junction
        segs = [(A, [(0, 0), (1, 0)]), (A, [(1, 0), (2, 0)]), (A, [(1, 0), (1, 1)])]
        chains = chain_segments(segs)
        self.assertEqual(len(chains), 3)
        for _a, pts in chains:
            self.assertIn((1, 0), (pts[0], pts[-1]))

    def test_attribute_change_splits_chains(self):
        segs = [(A, [(0, 0), (1, 0)]), (B, [(1, 0), (2, 0)])]
        self.assertEqual(len(chain_segments(segs)), 2)

    def test_ring_emitted_once(self):
        segs = [(A, [(0, 0), (1, 0)]), (A, [(1, 0), (1, 1)]), (A, [(1, 1), (0, 0)])]
        chains = chain_segments(segs)
        self.assertEqual(len(chains), 1)
        self.assertEqual(len(chains[0][1]), 4)

    def test_simplify_pins_end_points(self):
        pts = [(-79.0, 43.0), (-78.99999, 43.000001), (-78.9, 43.0)]
        out = _simplify(pts, 10.0)
        self.assertEqual(out, [pts[0], pts[-1]])
        bent = [(-79.0, 43.0), (-78.95, 43.01), (-78.9, 43.0)]  # ~1 km off the chord: kept
        self.assertEqual(_simplify(bent, 10.0), bent)


if __name__ == "__main__":
    unittest.main()


from pipeline.core.roadnet import bridge_gaps, collapse_carriageways  # noqa: E402


class BridgeTests(unittest.TestCase):
    def test_gap_through_unnumbered_street_is_filled(self):
        # highway A ends at a town; it continues on two town streets, then highway B goes on
        full = [[(0.0, 0.0), (0.01, 0.0)], [(0.01, 0.0), (0.02, 0.0)], [(0.02, 0.0), (0.03, 0.0)],
                [(0.03, 0.0), (0.04, 0.0)]]
        keep = [True, False, False, True]
        added, _lines, _snaps = bridge_gaps(full, keep, radius_km=5)
        self.assertEqual(sorted(added), [1, 2])

    def test_real_dead_end_stays(self):
        full = [[(0.0, 0.0), (0.01, 0.0)], [(5.0, 5.0), (5.01, 5.0)]]
        added, _lines, _snaps = bridge_gaps(full, [True, True], radius_km=5)
        self.assertEqual(added, {})

    def test_border_slip_is_snapped(self):
        # two highway pieces ending 10 m apart (two provinces' files)
        full = [[(0.0, 0.0), (0.01, 0.0)], [(0.01009, 0.0), (0.02, 0.0)]]
        added, lines, snaps = bridge_gaps(full, [True, True], radius_km=5)
        self.assertEqual(snaps, 1)
        self.assertTrue(any(i >= 2 for i in added))


class CarriagewayTests(unittest.TestCase):
    def test_pair_moves_to_centreline_and_ramp_follows(self):
        north = {"key": (0, "A-20"), "oneway": True, "pts": [(0.0, 0.0), (1.0, 0.0), (2.0, 0.0)]}
        south = {"key": (0, "A-20"), "oneway": True, "pts": [(2.0, 0.06), (1.0, 0.06), (0.0, 0.06)]}
        ramp = {"key": (1, None), "oneway": True, "pts": [(1.0, 0.0), (1.0, -1.0)]}  # meets the north carriageway
        out, n = collapse_carriageways([north, south, ramp])
        self.assertEqual(n, 2)
        self.assertTrue(all(abs(y - 0.03) < 1e-9 for ln in out[:2] for _x, y in ln["pts"]))
        self.assertEqual(out[2]["pts"][0], out[0]["pts"][1])  # the ramp still meets the highway

    def test_two_way_and_different_names_untouched(self):
        a = {"key": (1, "Hwy 7"), "oneway": False, "pts": [(0.0, 0.0), (1.0, 0.0)]}
        b = {"key": (1, "Hwy 8"), "oneway": True, "pts": [(0.0, 0.05), (1.0, 0.05)]}
        out, n = collapse_carriageways([a, b])
        self.assertEqual(n, 0)
        self.assertEqual(out[1]["pts"], [(0.0, 0.05), (1.0, 0.05)])
