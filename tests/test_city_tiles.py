"""City tile rules (pipeline/build/city_tiles.py): how many tiles, how big, and the street grid's direction."""

import math
import unittest

from pipeline.build.city_tiles import street_bearing, tile_count, tile_size


class CityTileRuleTests(unittest.TestCase):
    def test_tile_count_follows_the_published_rule(self):
        self.assertEqual(tile_count(5_647_656), 20)  # Toronto
        self.assertEqual(tile_count(758_515), 15)  # Winnipeg
        self.assertEqual(tile_count(100_000), 10)
        self.assertEqual(tile_count(84_793), 8)  # Peterborough
        self.assertEqual(tile_count(3_000), 1)
        self.assertEqual(tile_count(50_000_000), 20)

    def test_tile_size_is_2_4_or_8_km(self):
        self.assertEqual(tile_size(1829, 20), 8.0)  # Toronto: 9.6 → 8
        self.assertEqual(tile_size(357, 15), 4.0)  # Winnipeg: 4.9 → 4
        self.assertEqual(tile_size(55, 8), 2.0)  # Peterborough: 2.6 → 2
        self.assertEqual(tile_size(622, 16), 8.0)  # Calgary: 6.2 → 8 (nearer in ratio)

    def test_street_bearing_finds_a_turned_grid(self):
        a = math.radians(-30)
        segs = []
        for k in range(10):  # a grid turned by -30°: streets along a and across it, 1 km each
            for b in (a, a + math.pi / 2):
                x, y = k * 0.3, k * 0.2
                segs.append((x, y, x + math.cos(b), y + math.sin(b)))
        self.assertAlmostEqual(street_bearing(segs), -29.5, delta=1.0)
        self.assertIsNone(street_bearing([(0, 0, 1, 0)]))  # too little street


if __name__ == "__main__":
    unittest.main()
