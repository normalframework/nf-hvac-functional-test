"""Every copy of the Lesson 2 thermostat gives the same calls as the recorded run of the CDL FMU."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from repo_paths import APP as EPLUS_APP, COURSE, LABS
except ImportError:
    raise unittest.SkipTest("Course checkout not present")
if not (LABS / "tutorial10" / "nf_app").is_dir():
    raise unittest.SkipTest("Optional NF lesson not installed")

LABS = LABS
for folder in ("tutorial02", "tutorial03", "tutorial09", "tutorial10"):
    sys.path.insert(0, str(LABS / folder))

import thermostat_trace as reference  # noqa: E402
from cdl_mo import hysteresis_params  # noqa: E402
from cdl_thermostat import HeatingThermostat  # noqa: E402
from cosim_fmu import PythonHysteresisController  # noqa: E402
from heat_pump_case import Supervisor, c_to_k, k_to_c  # noqa: E402

TRACE = json.loads(reference.TRACE.read_text(encoding="utf-8"))
GENERATED = LABS / "tutorial04" / "normal_hook.js"
HOOK = LABS / "tutorial10" / "nf_app" / "hooks" / "boptest_twin.js"

# Replays every case of the trace; interleaved cases advance step by step next to each other.
NODE = """
const [trace, generated, hookPath] = process.argv.slice(1);
const { cases, interleaved } = JSON.parse(require('fs').readFileSync(trace));
const js = require(generated), hook = require(hookPath);
const K = (c) => c + 273.15, C = (k) => k - 273.15;
const routes = {
  generated: () => { const t = js.createThermostat(); return (h, c, r) => t.step(h, c, r); },
  generated_kelvin: () => { const t = js.createThermostat(); return (h, c, r) => t.step(h, c, C(K(r))); },
  nf_hook: () => { let m = { heating: false, cooling: false }; return (h, c, r) => (m = hook.thermostat(m, h, c, C(K(r)))); },
};
const partner = Object.fromEntries(interleaved.flatMap((g) => g.map((n) => [n, g])));
const out = {};
for (const [route, make] of Object.entries(routes)) {
  out[route] = {};
  for (const name of Object.keys(cases)) {
    if (out[route][name]) continue;
    const group = partner[name] || [name];
    const steps = Object.fromEntries(group.map((n) => [n, make()]));
    group.forEach((n) => { out[route][n] = []; });
    for (let i = 0; i < cases[group[0]].length; i++) for (const n of group) {
      const [h, c, r] = cases[n][i];
      const y = steps[n](h, c, r);
      out[route][n].push([y.heating, y.cooling]);
    }
  }
}
js.resetHvac();
out.single_zone = cases.heating_edges.map(([h, c, r]) => { const y = js.stepHvac(h, c, r); return [y.heating, y.cooling]; });
out.label = hook.THERMOSTAT;
out.bands = [js.DEFAULT_BAND_K, hook.DEFAULT_PROFILE.band_k];
console.log(JSON.stringify(out));
"""


def replay(make) -> dict:
    partner = {n: g for g in TRACE["interleaved"] for n in g}
    out = {}
    for name in TRACE["cases"]:
        if name in out:
            continue
        group = partner.get(name, [name])
        steps = {n: make() for n in group}
        out.update({n: [] for n in group})
        for i in range(len(TRACE["cases"][name])):
            for n in group:
                heat, cool, room = TRACE["cases"][n][i][:3]
                out[n].append([bool(x) for x in steps[n](heat, cool, room)])
    return out


class ThermostatParityTests(unittest.TestCase):
    expected = {name: [row[3:] for row in rows] for name, rows in TRACE["cases"].items()}

    def test_trace_belongs_to_the_current_model(self):
        rev = TRACE["revisions"]
        again = "run labs/tutorial02/export_fmu.py and thermostat_trace.py"
        self.assertEqual(rev["model"], reference.sha256(reference.MODEL), again)
        self.assertEqual(rev["graph_source"], reference.sha256(reference.GRAPH_SOURCE), again)
        self.assertTrue(rev["fmu_guid"] and "OpenModelica" in rev["fmu_generator"])
        self.assertIn("FMU", TRACE["recorded_with"])
        self.assertEqual({n: [tuple(r[:3]) for r in rows] for n, rows in TRACE["cases"].items()}, reference.CASES)

    def test_trace_covers_both_edges_from_both_sides(self):
        for name, column in (("heating_edges", 3), ("cooling_edges", 4)):
            calls = [row[column] for row in TRACE["cases"][name]]
            switches = [(a, b) for a, b in zip(calls, calls[1:]) if a != b]
            self.assertEqual(switches, [(False, True), (True, False), (False, True)], name)

    def test_python_routes(self):
        self.assertEqual(hysteresis_params(reference.MODEL), (-0.5, 0.5))
        self.assertEqual(replay(lambda: HeatingThermostat().step), self.expected)

        def kelvin():
            stat = HeatingThermostat()
            return lambda heat, cool, room: stat.step(heat, cool, k_to_c(c_to_k(room)))
        self.assertEqual(replay(kelvin), self.expected)
        self.assertEqual(replay(lambda: PythonHysteresisController().advance), self.expected)

    def test_supervisor_applies_the_same_calls_in_kelvin(self):
        for name, rows in TRACE["cases"].items():
            sup = Supervisor(21.0, 24.0)
            for heat, cool, room, heating, cooling in rows:
                sup.heat_sp_c, sup.cool_sp_c = heat, cool
                signals = sup.command({"reaTZon_y": c_to_k(room)})
                self.assertEqual((sup.heating, sup.cooling), (heating, cooling), name)
                # the cooling call never reaches this heating-only plant
                self.assertEqual(signals["oveTSet_u"], round(c_to_k(heat if heating else 16.0), 2))

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_javascript_routes(self):
        done = subprocess.run(["node", "-e", NODE, str(reference.TRACE), str(GENERATED), str(HOOK)],
                              capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        out = json.loads(done.stdout)
        for route in ("generated", "generated_kelvin", "nf_hook"):
            self.assertEqual(out[route], self.expected, route)
        self.assertEqual(out["single_zone"], self.expected["heating_edges"])
        self.assertEqual(out["bands"], [0.5, 0.5])
        self.assertEqual(out["label"]["route"], "hand port")

    def test_every_route_is_labelled(self):
        for path, label in ((GENERATED, r"Route: generated"), (LABS / "tutorial09" / "cdl_thermostat.py", r"Route: hand port"),
                            (HOOK, r"route: 'hand port'")):
            self.assertTrue(re.search(label, path.read_text(encoding="utf-8")), path)

    def test_exact_edge_holds_the_last_call(self):
        # 20.5 and 21.5 are exact in binary: an error of exactly 0.5 K is not beyond the band.
        for step in (HeatingThermostat().step, PythonHysteresisController().advance):
            self.assertEqual([bool(step(21, 24, t)[0]) for t in (20.5, 20.4, 21.5, 21.6)], [False, True, True, False])

    def test_rounded_display_value_is_not_used_for_control(self):
        room = 20.4996
        self.assertEqual(round(room, 3), 20.5)
        self.assertTrue(HeatingThermostat().step(21, 24, room)[0])

    def test_compiled_fmu_when_present(self):
        from run_cosim import FMU_PATH
        try:
            import fmpy  # noqa: F401
        except ImportError:
            self.skipTest("FMPy not installed")
        if not FMU_PATH.is_file():
            self.skipTest("exported FMU is not on this machine")
        self.assertEqual(reference.record()["cases"], TRACE["cases"])


if __name__ == "__main__":
    unittest.main()
