"""The page of one building in a package: packed with its building package, without the office and without anything that commands an output."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import LABS  # noqa: E402

sys.path.insert(0, str(LABS / "tutorial10"))
import deploy_nf  # noqa: E402

DAY = {"date": "2026-01-15", "step_min": 10, "series": {"zone_temp_c": [20.0] * 145}}
SHED = {"format": "building-package/v1", "id": "shed", "name": "Shed", "model_sha256": "a" * 64, "calibration": {"pass": True},
        "model": {"sha256": "a" * 64, "zones": [{"name": "Z"}], "surfaces": [{"name": "S"}]}, "days": {"winter": DAY, "summer": DAY}}


class SitePageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_the_page_has_its_building_and_nothing_of_the_office(self):
        (self.root / "shed.building").write_text(json.dumps(SHED), encoding="utf-8")
        deploy_nf.add_site(self.root / "site", self.root / "shed.building", "http://twin.example:5010")
        names = {p.relative_to(self.root / "site").as_posix() for p in (self.root / "site").rglob("*") if p.is_file()}
        self.assertLessEqual({"index.html", "building.json", "site.json"}, names)
        self.assertEqual([n for n in names if "office" in n], [])
        page = (self.root / "site" / "index.html").read_text(encoding="utf-8")
        self.assertIn('name="site-source" content="packed"', page)
        for part in [n for n in names if n.startswith("assets/") and n.endswith((".js", ".css")) and Path(n).name in page]:
            self.assertIn(f'"./{part}"', page, "the page has to work below any address")
        self.assertEqual(json.loads((self.root / "site" / "site.json").read_text(encoding="utf-8")), {"twin": "http://twin.example:5010"})
        self.assertEqual(deploy_nf.output_code(self.root / "site"), [])

    def test_what_is_no_building_package_is_refused_before_anything_is_built(self):
        for number, wrong in enumerate((None, {}, {**SHED, "format": "other"}, {**SHED, "model_sha256": "b" * 64}, {**SHED, "days": {"winter": DAY}})):
            path = self.root / f"{number}.building"
            path.write_text("no json" if wrong is None else json.dumps(wrong), encoding="utf-8")
            with self.assertRaises(SystemExit):
                deploy_nf.add_site(self.root / "site", path, "")
            self.assertFalse((self.root / "site").exists())

    def test_rooms_become_points_of_the_edge_service(self):
        room = {"id": "room:lobby", "real_point": "MADE LOBBY", "real_unit": "F"}
        self.assertEqual(deploy_nf.edge_defaults({"bindings": [room]})["sensors"], [{"name": "MADE LOBBY", "real_unit": "F", "id": "lobby", "room": True}])
        self.assertTrue(any("room:lobby" in p for p in deploy_nf.shadow_problems({"bindings": [room]})), "a room needs a review like every other point")


if __name__ == "__main__":
    unittest.main()
