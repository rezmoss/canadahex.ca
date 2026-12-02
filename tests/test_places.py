"""Place names (pipeline/build/places.py): the name key used to match census counts and merge duplicates."""

import unittest

from pipeline.build.places import SKIP, norm


class PlaceTests(unittest.TestCase):
    def test_norm_ignores_accents_case_punctuation_and_parts(self):
        self.assertEqual(norm("Saint-Jérôme"), norm("saint jerome"))
        self.assertEqual(norm("Peggy's Cove"), norm("Peggys Cove"))
        self.assertEqual(norm("Six Nations (Part) 40"), norm("Six Nations 40"))

    def test_skipped_kinds_are_not_places(self):
        for t in ("Railway Point", "Neighbourhood", "Abandoned Locality", "Metro Station"):
            self.assertIn(t, SKIP)
        for t in ("Hamlet", "Community", "Locality", "Settlement"):
            self.assertNotIn(t, SKIP)


if __name__ == "__main__":
    unittest.main()
