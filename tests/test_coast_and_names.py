"""City ↔ population centre name matching (city_tiles) and the map-sheet cut test of the 1:50,000 sea (geo_tiles)."""
import unittest

from pipeline.build.city_tiles import _name_keys
from pipeline.build.geo_tiles import _sheet_edge


class NameKeys(unittest.TestCase):
    def test_accents_case_and_parts(self):
        self.assertIn("sainthyacinthe", _name_keys("Saint-Hyacinthe"))
        self.assertIn("valdor", _name_keys("Val-d'Or"))
        self.assertTrue({"welland", "pelham"} <= _name_keys("Welland - Pelham"))
        self.assertTrue(_name_keys("Montréal") & _name_keys("Montreal"))

    def test_different_towns_differ(self):
        self.assertFalse(_name_keys("Cobourg") & _name_keys("Bowmanville - Newcastle"))


class SheetEdge(unittest.TestCase):
    def test_meridian_and_parallel_cuts(self):
        self.assertTrue(_sheet_edge((-63.5, 44.6), (-63.5, 44.7)))  # on the -63.5° meridian
        self.assertTrue(_sheet_edge((-63.61, 44.75), (-63.55, 44.75)))  # on the 44.75° parallel
        self.assertTrue(_sheet_edge((-63.25, 44.62), (-63.25, 44.68)))

    def test_coast_is_not_a_cut(self):
        self.assertFalse(_sheet_edge((-63.57, 44.64), (-63.56, 44.65)))
        self.assertFalse(_sheet_edge((-63.5, 44.6), (-63.4, 44.6)))  # not on a quarter-degree parallel
        self.assertFalse(_sheet_edge((-63.5, 44.6), (-63.49, 44.7)))  # leaves the meridian


if __name__ == "__main__":
    unittest.main()
