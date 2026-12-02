"""Straits between islands and other land (build/channels.py), the interior point of a population centre
(sources/statcan_boundaries.interior_point) and where a shore town is drawn (build/towns.shore_point)."""

from __future__ import annotations

import unittest

from pipeline.build.channels import canonical, direction_neighbours, find_channels
from pipeline.build.towns import shore_point
from pipeline.core.geo import ring_contains
from pipeline.core.hexgrid import HexGrid
from pipeline.sources.statcan_boundaries import interior_point

LAND, WATER = 0, 2


class _Identity:
    """A 'projection' that passes map km through (rings and island points are given in km)."""

    def __call__(self, x, y):
        return x, y


def _box(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


class ChannelTest(unittest.TestCase):
    def setUp(self):
        # 20 x 14 cells of 10 km. Mainland: x < 100. Island: 103 < x < 160 (a 3 km strait at x = 100..103).
        # Far island: 175 < x < 190, separated by open water (cells there are water).
        self.grid = HexGrid(10.0, 20, 14)
        self.rings = [(("pr", "BC"), _box(0, 0, 100, 200)), (("pr", "BC"), _box(103, 20, 160, 180)),
                      (("pr", "BC"), _box(175, 60, 190, 120))]
        self.water = []
        for i in range(self.grid.size):
            x, y = self.grid.center(*self.grid.col_row(i))
            on = any(ring_contains(r, x, y) for _, r in self.rings) or 98 <= x <= 106 and 20 <= y <= 180
            self.water.append(LAND if on else WATER)
        self.islands = [{"id": "isle", "name": "Isle", "lon": 130.0, "lat": 100.0, "area_km2": 57 * 160},
                        {"id": "far", "name": "Far", "lon": 182.0, "lat": 90.0, "area_km2": 15 * 60}]

    def test_strait_cut_between_island_and_mainland(self):
        edges, report = find_channels(self.grid, _Identity(), self.water, self.rings, self.islands, land_id=LAND)
        isle = next(r for r in report if r["id"] == "isle")
        cells = set(isle["cells"])
        self.assertTrue(cells)
        self.assertTrue(edges)
        es = set(edges)
        # every island cell's land neighbour outside the island is behind a channel edge
        for i in cells:
            for d, j in enumerate(direction_neighbours(self.grid, i)):
                if j >= 0 and self.water[j] == LAND and j not in cells:
                    self.assertIn(canonical(self.grid, i, d), es)
        # every channel edge lies between two land cells, one of them the island's
        for i, d in edges:
            j = direction_neighbours(self.grid, i)[d]
            self.assertEqual(self.water[i], LAND)
            self.assertEqual(self.water[j], LAND)
            self.assertTrue((i in cells) != (j in cells))

    def test_island_in_open_water_needs_no_channel(self):
        _, report = find_channels(self.grid, _Identity(), self.water, self.rings, self.islands, land_id=LAND)
        far = next(r for r in report if r["id"] == "far")
        self.assertEqual(far["edges"], 0)

    def test_island_joined_to_other_land_is_skipped(self):
        # an "island" whose outline is the whole mainland (Cape Breton joined by the causeway)
        bad = [{"id": "cb", "name": "CB", "lon": 50.0, "lat": 100.0, "area_km2": 1000}]
        edges, report = find_channels(self.grid, _Identity(), self.water, self.rings, bad, land_id=LAND)
        self.assertEqual(edges, [])
        self.assertIn("skipped", report[0])

    def test_canonical_is_symmetric(self):
        i = self.grid.index(5, 5)
        for d, j in enumerate(direction_neighbours(self.grid, i)):
            self.assertEqual(canonical(self.grid, i, d), canonical(self.grid, j, (d + 3) % 6))


class InteriorPointTest(unittest.TestCase):
    def test_convex_ring_gives_its_centroid(self):
        x, y = interior_point(_box(0, 0, 4, 2))
        self.assertAlmostEqual(x, 2)
        self.assertAlmostEqual(y, 1)

    def test_u_shaped_ring_point_is_inside(self):
        # a town wrapped around a bay: its centroid is in the water
        u = [(0, 0), (6, 0), (6, 6), (4, 6), (4, 2), (2, 2), (2, 6), (0, 6)]
        x, y = interior_point(u)
        self.assertTrue(ring_contains(u, x, y))


class ShorePointTest(unittest.TestCase):
    def test_point_on_water_moves_onto_nearest_land_cell(self):
        g = HexGrid(10.0, 6, 6)
        owner = [-1] * g.size
        land = g.index(2, 2)
        owner[land] = 0
        cx, cy = g.center(2, 2)
        x, y, c = shore_point(g, owner, g.index(3, 2), cx + 17.0, cy)
        self.assertEqual(c, land)
        self.assertEqual(g.cell_at(x, y), land)
        self.assertGreater(x, cx)  # toward its real position


if __name__ == "__main__":
    unittest.main()
