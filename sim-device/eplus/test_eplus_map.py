"""Unit tests for the bundle-driven EnergyPlus map (no EnergyPlus needed). python3 -m unittest discover sim-device/eplus"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import eplus_map  # noqa: E402

BUNDLE = json.loads((HERE / "models" / "acme_office_cz6a.json").read_text(encoding="utf-8"))
LAYOUT = HERE.parent.parent / "hooks" / "lib" / "sim" / "sim_layout_office.json"


class Session:
    supply_kg_s = {a["equipment_id"]: 8.0 for a in BUNDLE["ahus"]}


def spec(specs, eq, role):
    return next(s for s in specs if s["equipment_id"] == eq and role in s["roles"])


def apply(s, **cmd):
    return s["apply"]({r: cmd.get(r) for r in s["roles"]}, Session())


class MapTest(unittest.TestCase):
    def test_known_roles_refuse_unknown(self):
        roles = eplus_map.known_roles(eplus_map.actuator_specs(BUNDLE))
        eq = BUNDLE["ahus"][0]["equipment_id"]
        self.assertIn((eq, "outdoor_air_intake_damper_position_command"), roles)
        self.assertNotIn((eq, "no_such_role"), roles)
        self.assertNotIn((eq, "heating_stage_1_command"), roles)

    def test_bundle_covers_layout(self):
        layout = json.loads(LAYOUT.read_text(encoding="utf-8"))
        terms = {t["equipment_id"] for a in BUNDLE["ahus"] for t in a["terminals"]}
        self.assertEqual(terms, {z["eplus_vav"] for z in layout["zones"] if z.get("eplus_vav")})
        self.assertEqual(BUNDLE["model_id"], layout["eplus"]["model_id"])
        self.assertEqual(BUNDLE["timestep_minutes"], 1)

    def test_one_spec_set_per_equipment(self):
        acts = eplus_map.actuator_specs(BUNDLE)
        outs = eplus_map.output_specs(BUNDLE)
        n_terms = sum(len(a["terminals"]) for a in BUNDLE["ahus"])
        self.assertEqual(len([s for s in acts if "discharge_air_volume_flow_rate_setpoint" in s["roles"]]), n_terms)
        self.assertEqual(len(outs), len(BUNDLE["ahus"]) + n_terms + len(BUNDLE["hw_plants"]))

    def test_release_and_commands(self):
        acts = eplus_map.actuator_specs(BUNDLE)
        a = BUNDLE["ahus"][0]["equipment_id"]
        t = BUNDLE["ahus"][0]["terminals"][0]
        p = BUNDLE["hw_plants"][0]["equipment_id"]
        box = spec(acts, t["equipment_id"], "discharge_air_volume_flow_rate_setpoint")
        self.assertEqual(apply(box), [None])  # released: the model's own minimum
        self.assertAlmostEqual(apply(box, discharge_air_volume_flow_rate_setpoint=t["max_m3s"] * 1000)[0], 1.0)
        self.assertEqual(apply(box, purge_operating_mode_command=1), [1.0])
        self.assertEqual(apply(spec(acts, a, "supply_fan_command"), supply_fan_command=0), [1.0])
        self.assertEqual(apply(spec(acts, a, "outdoor_air_intake_damper_position_command"), outdoor_air_intake_damper_position_command=0), [0.0])
        cool, heat = apply(spec(acts, a, "cooling_valve_position_command"), cooling_valve_position_command=0, heating_valve_position_command=0)
        self.assertEqual((cool, heat), (60.0, -30.0))
        self.assertEqual(apply(spec(acts, p, "boiler_enable_command"), boiler_enable_command=0), [5.0])
        self.assertEqual(apply(spec(acts, p, "hot_water_pump_command"), hot_water_pump_command=0), [0.0, 0.0])

    def test_build_bundle_rejects_missing_inputs(self):
        with tempfile.TemporaryDirectory() as d:
            out = subprocess.run(
                [sys.executable, str(HERE / "build_bundle.py"), "--layout", str(LAYOUT), "--idf", str(Path(d) / "none.idf"), "--epw", str(Path(d) / "none.epw"), "--out", str(Path(d) / "b.json")],
                capture_output=True, text=True,
            )
            self.assertNotEqual(out.returncode, 0)


if __name__ == "__main__":
    unittest.main()
