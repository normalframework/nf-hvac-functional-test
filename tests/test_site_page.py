"""The page in a package: the building file with the devices beside it, and nothing that commands an output."""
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

SHED = {"format": "building-package/v2", "id": "shed", "name": "Shed", "model_sha256": "a" * 64, "calibration": {"state": "pass"}, "points": [], "link": {"points": [{"point": "zone_temp"}]},
        "model": {"sha256": "a" * 64, "zones": [{"name": "Z"}], "surfaces": [{"name": "S"}]}}


class SitePageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def file(self, doc, name="shed.building"):
        (self.root / name).write_text(doc if isinstance(doc, str) else json.dumps(doc), encoding="utf-8")
        return self.root / name

    def test_the_page_has_its_building_and_its_devices(self):
        pin = lambda device: {"uuid": "u", "object": "ai.1", "unit": "DEG_F", "device": {"id": device, "mac": "0b"}}
        rows = [{"id": "zone_temp", "real_point": "A", "pin": pin("11")}, {"id": "supply_air_temp", "real_point": "B", "pin": pin("11")}, {"id": "outdoor_temp", "real_point": "C", "pin": pin("12")}]
        deploy_nf.add_page(self.root / "static", SHED, {"bindings": rows, "devices": {"11": "FEC"}})
        names = {p.relative_to(self.root / "static").as_posix() for p in (self.root / "static").rglob("*") if p.is_file()}
        self.assertLessEqual({"index.html", "building.json", "site.json"}, names)
        page = (self.root / "static" / "index.html").read_text(encoding="utf-8")
        for part in [n for n in names if n.startswith("assets/") and n.endswith((".js", ".css")) and Path(n).name in page]:
            self.assertIn(f'"./{part}"', page, "the page has to work below any address")
        self.assertEqual(json.loads((self.root / "static" / "site.json").read_text(encoding="utf-8")),
                         {"devices": [{"id": "11", "name": "FEC", "points": ["zone_temp", "supply_air_temp"]}, {"id": "12", "name": "Device 12", "points": ["outdoor_temp"]}]})
        self.assertEqual(deploy_nf.output_code(self.root / "static"), [])
        self.assertEqual(deploy_nf.devices_of({"bindings": [{"id": "room:lobby", "real_point": "D"}]}), [{"id": "device", "name": "BACnet device", "points": ["lobby"]}])

    def test_what_is_no_building_file_is_refused(self):
        for wrong in ("no json", {}, {**SHED, "format": "building-package/v1"}, {**SHED, "model_sha256": "b" * 64}, {**SHED, "link": {"points": []}}, {k: v for k, v in SHED.items() if k != "points"}):
            with self.assertRaisesRegex(SystemExit, "no building file"):
                deploy_nf.read_building(self.file(wrong), None)

    def test_the_edge_service_learns_the_points_of_the_building(self):
        self.assertEqual(deploy_nf.edge_defaults({}, SHED["link"])["link"], SHED["link"])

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
        with self.assertRaisesRegex(SystemExit, "no such points: room:a"):
            deploy_nf.read_building(self.file({**SHED, "points": house}), settings)
        self.assertTrue(any("no zone temperature" in p for p in deploy_nf.shadow_problems({"bindings": [review("outdoor_temp", 1, "DEG_F")]})))

    def test_rooms_become_points_of_the_edge_service(self):
        room = {"id": "room:lobby", "real_point": "MADE LOBBY", "real_unit": "F"}
        self.assertEqual(deploy_nf.edge_defaults({"bindings": [room]})["sensors"], [{"name": "MADE LOBBY", "real_unit": "F", "id": "lobby", "room": True}])
        self.assertTrue(any("room:lobby" in p for p in deploy_nf.shadow_problems({"bindings": [room]})), "a room needs a review like every other point")

    def test_the_weather_always_comes_along(self):
        """From a linked sensor, else from the web at the place that is set, else at the place of the model. Off only when somebody says so."""
        shed = {**SHED, "model": {**SHED["model"], "place": {"latitude": 41.98, "longitude": -87.92}}}
        model = {"model": {"latitude": 41.98, "longitude": -87.92}}
        web = lambda settings, building=SHED: deploy_nf.edge_defaults(deploy_nf.with_place(settings, building)).get("web_weather")
        self.assertEqual(web({}), True)
        self.assertEqual(web({}, shed), model)
        self.assertEqual(web({"web_weather": deploy_nf.web_place("50, 8.5")}, shed), {"latitude": 50.0, "longitude": 8.5, **model})
        self.assertIsNone(web({"web_weather": deploy_nf.web_place("off")}, shed))
        self.assertEqual(web({"bindings": [{"id": "outdoor_temp", "real_point": "MADE OUTDOOR"}]}, shed), model)  # for humidity, sun and wind
        for wrong in ("", "50", "91,0", "0,0", "nan,1", "here"):
            with self.assertRaises(SystemExit):
                deploy_nf.web_place(wrong)


if __name__ == "__main__":
    unittest.main()
