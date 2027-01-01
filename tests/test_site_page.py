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
SHED = {"format": "building-package/v1", "id": "shed", "name": "Shed", "model_sha256": "a" * 64, "calibration": {"pass": True}, "points": [],
        "model": {"sha256": "a" * 64, "zones": [{"name": "Z"}], "surfaces": [{"name": "S"}]}, "days": {"winter": DAY, "summer": DAY}}


class SitePageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_the_page_has_its_building_and_nothing_of_the_office(self):
        (self.root / "shed.building").write_text(json.dumps(SHED), encoding="utf-8")
        deploy_nf.add_site(self.root / "site", self.root / "shed.building", {"twin": "http://twin.example:5010"})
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
                deploy_nf.add_site(self.root / "site", path, None)
            self.assertFalse((self.root / "site").exists())

    def test_the_list_of_the_office_makes_a_package_that_only_watches(self):
        """Filled in and reviewed as it comes, for one room and for many, without a point of an output."""
        def review(name, number, unit):
            return {"id": name, "real_point": f"MADE {number}", "real_unit": unit, "pin": {"uuid": f"u-{number}", "object": f"ai.{number}", "device": {"id": "11", "mac": "0b0b011"}, "unit": unit}}
        house, many = ["zone_temp", "outdoor_temp", "supply_air_temp"], ["outdoor_temp", "room:a", "room:b", "temp:cc.outlet_temp_c", "damper:a.damper_fraction", "valve:cc", "status:sf"]
        for points in (house, many):
            settings = {"twin": "http://twin.example:5010", "bindings": [review(n, i, "PERCENT" if n.startswith(("valve", "damper")) else "" if n.startswith("status") else "DEG_F") for i, n in enumerate(points)]}
            self.assertEqual(deploy_nf.shadow_problems(settings), [])
            self.assertEqual(deploy_nf.unknown_points(settings, {**SHED, "points": points}), [])
        self.assertEqual(deploy_nf.unknown_points(settings, {**SHED, "points": house}), many[1:])  # the list of another building
        # every weather that the live link knows reaches the device, and what it does not know is refused instead of lost
        every = {"bindings": [review("zone_temp", 1, "DEG_F"), *(review(n, i + 2, "") for i, n in enumerate(deploy_nf.WEATHER_IDS))]}
        self.assertEqual([w["id"] for w in deploy_nf.edge_defaults(every)["weather"]], ["outdoor_temp", "outdoor_humidity", "sun_direct", "sun_diffuse", "wind_speed", "wind_direction"])
        for name in ("solar", "outdoor_pressure", "wind_gust"):
            with self.assertRaisesRegex(SystemExit, f"no such weather: {name}"):
                deploy_nf.edge_defaults({"bindings": [review(name, 1, "")]})
        (self.root / "shed.building").write_text(json.dumps({**SHED, "points": house}), encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "no such points: room:a"):
            deploy_nf.add_site(self.root / "site", self.root / "shed.building", settings)
        (self.root / "old.building").write_text(json.dumps({k: v for k, v in SHED.items() if k != "points"}), encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "names no points"):  # an older package can not be checked, so it is not built
            deploy_nf.add_site(self.root / "site", self.root / "old.building", settings)
        self.assertFalse((self.root / "site").exists())
        self.assertTrue(any("no zone temperature" in p for p in deploy_nf.shadow_problems({"bindings": [review("outdoor_temp", 1, "DEG_F")]})))

    def test_rooms_become_points_of_the_edge_service(self):
        room = {"id": "room:lobby", "real_point": "MADE LOBBY", "real_unit": "F"}
        self.assertEqual(deploy_nf.edge_defaults({"bindings": [room]})["sensors"], [{"name": "MADE LOBBY", "real_unit": "F", "id": "lobby", "room": True}])
        self.assertTrue(any("room:lobby" in p for p in deploy_nf.shadow_problems({"bindings": [room]})), "a room needs a review like every other point")

    def test_the_weather_always_comes_along(self):
        """From a linked sensor, else from the web at the place that is set, else at the place of the model. Off only when somebody says so."""
        (self.root / "shed.building").write_text(json.dumps({**SHED, "model": {**SHED["model"], "place": {"latitude": 41.98, "longitude": -87.92}}}), encoding="utf-8")
        model = {"model": {"latitude": 41.98, "longitude": -87.92}}
        web = lambda settings, building=None: deploy_nf.edge_defaults(deploy_nf.with_place(settings, building)).get("web_weather")
        self.assertEqual(web({}), True)
        self.assertEqual(web({}, self.root / "shed.building"), model)
        self.assertEqual(web({"web_weather": deploy_nf.web_place("50, 8.5")}, self.root / "shed.building"), {"latitude": 50.0, "longitude": 8.5, **model})
        self.assertIsNone(web({"web_weather": deploy_nf.web_place("off")}, self.root / "shed.building"))
        self.assertEqual(web({"bindings": [{"id": "outdoor_temp", "real_point": "MADE OUTDOOR"}]}, self.root / "shed.building"), model)  # for humidity, sun and wind
        for wrong in ("", "50", "91,0", "0,0", "nan,1", "here"):
            with self.assertRaises(SystemExit):
                deploy_nf.web_place(wrong)


if __name__ == "__main__":
    unittest.main()
