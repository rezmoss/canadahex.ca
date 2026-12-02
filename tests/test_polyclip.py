"""Cutting rings and lines into tiles (core/polyclip.py): no area lost or invented, holes kept, cut edges on tile edges."""

import unittest

from pipeline.core.polyclip import (clip_line_to_tiles, clip_ring_to_tiles, ring_area, simplify_line,
                                    simplify_ring)


def total_area(out):
    return sum(ring_area(r) for items in out.values() for _p, r in items)


class RingTests(unittest.TestCase):
    def test_square_across_four_tiles_keeps_its_area(self):
        sq = [(50.0, 50.0), (150.0, 50.0), (150.0, 150.0), (50.0, 150.0)]  # 100 x 100, centred on a tile corner
        out = {}
        clip_ring_to_tiles(sq, 100.0, (0, 0, 4, 4), out)
        self.assertEqual(sorted(out), [(0, 0), (0, 1), (1, 0), (1, 1)])
        self.assertAlmostEqual(total_area(out), ring_area(sq))
        for (tx, ty), items in out.items():
            self.assertAlmostEqual(ring_area(items[0][1]), 2500.0)
            for x, y in items[0][1]:  # every vertex inside its tile
                self.assertTrue(tx * 100 <= x <= tx * 100 + 100 and ty * 100 <= y <= ty * 100 + 100)

    def test_hole_keeps_opposite_orientation(self):
        outer = [(10.0, 10.0), (190.0, 10.0), (190.0, 90.0), (10.0, 90.0)]
        hole = [(80.0, 30.0), (80.0, 70.0), (120.0, 70.0), (120.0, 30.0)]  # reversed, straddles x = 100
        out = {}
        clip_ring_to_tiles(outer, 100.0, (0, 0, 2, 1), out)
        clip_ring_to_tiles(hole, 100.0, (0, 0, 2, 1), out)
        self.assertAlmostEqual(total_area(out), ring_area(outer) + ring_area(hole))
        signs = {round(ring_area(r) / abs(ring_area(r))) for items in out.values() for _p, r in items}
        self.assertEqual(signs, {1, -1})

    def test_concave_ring_split_in_two_keeps_area(self):
        # a U shape whose two arms end in the next tile: one ring there becomes two pieces (joined by a zero-width
        # bridge along the cut, which has no area)
        u = [(10.0, 10.0), (190.0, 10.0), (190.0, 90.0), (160.0, 90.0), (160.0, 40.0), (40.0, 40.0), (40.0, 90.0),
             (10.0, 90.0)]
        out = {}
        clip_ring_to_tiles(u, 100.0, (0, 0, 2, 1), out)
        self.assertAlmostEqual(total_area(out), ring_area(u))

    def test_outside_the_limit_is_dropped(self):
        out = {}
        clip_ring_to_tiles([(-50.0, 10.0), (-10.0, 10.0), (-10.0, 50.0)], 100.0, (0, 0, 2, 2), out)
        self.assertEqual(out, {})

    def test_simplify_ring_keeps_corners(self):
        sq = [(0.0, 0.0), (5.0, 0.001), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)]
        self.assertEqual(simplify_ring(sq, 0.01), [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)])


class LineTests(unittest.TestCase):
    def test_line_cut_at_tile_edges(self):
        out = {}
        clip_line_to_tiles([(10.0, 50.0), (250.0, 50.0)], 100.0, (0, 0, 3, 1), out, "r")
        self.assertEqual(sorted(out), [(0, 0), (1, 0), (2, 0)])
        self.assertEqual(out[(1, 0)][0], ("r", [(100.0, 50.0), (200.0, 50.0)]))
        self.assertEqual(out[(0, 0)][0][1], [(10.0, 50.0), (100.0, 50.0)])

    def test_line_leaving_and_coming_back(self):
        out = {}
        clip_line_to_tiles([(50.0, 50.0), (150.0, 50.0), (150.0, 60.0), (50.0, 60.0)], 100.0, (0, 0, 2, 1), out)
        self.assertEqual(len(out[(0, 0)]), 2)  # two separate runs in the first tile
        self.assertEqual(len(out[(1, 0)]), 1)

    def test_simplify_line_pins_ends(self):
        self.assertEqual(simplify_line([(0.0, 0.0), (1.0, 0.0001), (2.0, 0.0)], 0.01), [(0.0, 0.0), (2.0, 0.0)])


if __name__ == "__main__":
    unittest.main()


from pipeline.core.png import decode_rgba, encode_rgba  # noqa: E402


class PngTests(unittest.TestCase):
    def test_round_trip(self):
        w, h = 5, 3
        px = bytes((x * 40 + y * 7 + c * 3) & 255 for y in range(h) for x in range(w) for c in range(4))
        data = encode_rgba(w, h, px)
        self.assertTrue(data.startswith(b"\x89PNG"))
        self.assertEqual(decode_rgba(data), (w, h, px))

    def test_size_mismatch_rejected(self):
        with self.assertRaises(ValueError):
            encode_rgba(2, 2, b"\x00" * 15)
