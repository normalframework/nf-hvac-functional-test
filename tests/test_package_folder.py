"""The folder of the package that somebody means to install keeps its app, hook, settings and page, whatever else is packaged or tested."""
import contextlib
import hashlib
import io
import json
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS))
from repo_paths import APP, LABS  # noqa: E402

sys.path.insert(0, str(LABS / "tutorial10"))
import deploy_nf  # noqa: E402


@unittest.skipUnless(shutil.which("npm"), "node is not installed")
class PackageFolderTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for name, value in (("OUT", self.root / "nf_app"), ("LEGACY_OUT", self.root / "nf_app_legacy")):
            patch = mock.patch.object(deploy_nf, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def run_main(self, *args):
        with mock.patch.object(sys, "argv", ["deploy_nf.py", *args]), contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(deploy_nf.main(), 0)
        return said.getvalue()

    def hashes(self, folder):
        return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.rglob("*") if p.is_file()}

    def test_the_chosen_package_is_whole_and_stays(self):
        self.run_main("--package-only", "--twin", "http://twin.example:5010", "--zone-temp", "ZN-T")
        out = deploy_nf.OUT
        manifest = json.loads((out / "app.json").read_text(encoding="utf-8"))
        self.assertEqual((manifest["id"], [h["id"] for h in manifest["hooks"]][0]), ("energyplus-twin", "edge-twin"))
        self.assertEqual({h["id"]: h["mode"] for h in manifest["hooks"]}, {"edge-twin": "MODE_SCHEDULED", "thermostat": "MODE_ON_REQUEST"})
        self.assertTrue(any("hooks/" in t and "`thermostat`" in t.replace("'", "`").replace('"', "`") for t in (p.read_text(encoding="utf-8") for p in (out / "static" / "assets").glob("*.js"))), "the page asks a hook that exists")
        self.assertEqual({h["entryPoint"] for h in manifest["hooks"]}, {f"/{p.relative_to(out).as_posix()}" for p in (out / "hooks").iterdir()})
        self.assertEqual(json.loads((out / "static" / "building.json").read_text(encoding="utf-8"))["format"], "building-package/v2")
        self.assertEqual(json.loads((out / "static" / "twin_config.json").read_text(encoding="utf-8")),
                         {"twin": "http://twin.example:5010", "bindings": [{"id": "zone_temp", "real_point": "ZN-T"}], "web_weather": {"model": {"latitude": 41.98, "longitude": -87.92}}})
        before = self.hashes(out)
        self.assertIn("nf_app_legacy", self.run_main("--package-only", "--engine", "legacy-boptest"))
        self.run_main("--package-only", "--out", str(self.root / "elsewhere"))
        self.assertEqual(self.hashes(out), before)
        self.assertEqual(json.loads((deploy_nf.LEGACY_OUT / "app.json").read_text(encoding="utf-8"))["id"], "boptest-twin")

    def test_real_outputs_need_a_flag_and_a_review(self):
        device = {"id": "11", "mac": "0b0b011"}
        row = lambda i, name, obj, unit="": {"id": i, "real_point": name, "pin": {"uuid": "u-" + i, "object": obj, "device": device, "unit": unit}}
        rows = [row("zone_temp", "MADE ZONE", "ai.301", "DEG_F"), row("fan_call", "MADE FAN", "bo.400"), row("heat_call", "MADE HEAT", "bo.401")]
        review = {"by": "a reviewer", "valid_until": "2099-01-01T00:00:00Z", "limits": {"min_off_s": 0}}
        file = self.root / "points.json"

        def build(doc, *more):
            file.write_text(json.dumps(doc), encoding="utf-8")
            out = Path(tempfile.mkdtemp(dir=self.root)) / "package"
            self.run_main("--package-only", "--bindings", str(file), "--out", str(out), *more)
            return [(out / name).read_text(encoding="utf-8") for name in ("hooks/edge_twin.js", "lib/settings.json")]
        on, off = build({"bindings": rows, "outputs": review}, "--outputs"), build({"bindings": rows, "outputs": review})
        self.assertIn("\nconst FIELD_OUTPUTS = true;", on[0])
        self.assertIn("\nconst FIELD_OUTPUTS = false;", off[0])
        config = lambda made: json.loads(made[1])
        self.assertEqual((config(on)["mode"], config(on)["pretend_cooling"], config(on)["fan"]["name"], config(on)["approval"]["by"]), ("field", False, "MADE FAN", "a reviewer"))
        self.assertEqual(config(off)["mode"], "shadow")
        bench = {**review, "pretend_cooling": True}
        self.assertIs(config(build({"bindings": rows, "outputs": bench}, "--outputs"))["pretend_cooling"], True)
        with self.assertRaisesRegex(SystemExit, "without a cooling relay"):
            build({"bindings": [*rows, row("cool_call", "MADE COOL", "bo.402")], "outputs": bench}, "--outputs")
        self.assertNotEqual(config(on)["revision"], config(build({"bindings": rows, "outputs": {**review, "limits": {}}}, "--outputs"))["revision"])
        for doc, why in (({"bindings": rows}, "who reviewed them"), ({"bindings": rows[:2], "outputs": review}, "heat_call is not linked"),
                         ({"bindings": [*rows[:2], row("heat_call", "MADE HEAT", "av.1")], "outputs": review}, "no binary output"),
                         ({"bindings": [*rows[:2], {"id": "heat_call", "real_point": "MADE HEAT"}], "outputs": review}, "no binary output")):
            with self.subTest(why), self.assertRaisesRegex(SystemExit, why):
                build(doc, "--outputs")
        with self.assertRaisesRegex(SystemExit, "only watch"):
            build({"bindings": rows, "outputs": review}, "--outputs", "--shadow-only")

    def test_a_folder_with_files_is_refused_for_every_caller(self):
        fixtures = {"notes only": {"notes.txt": "keep"}, "another project": {"app.json": '{"id":"different-project"}', "notes.txt": "keep"},
                    "our app with more in it": {"app.json": '{"id":"energyplus-twin"}', "static/mine.txt": "keep"}}
        for n, (name, files) in enumerate(fixtures.items()):
            mine = self.root / f"mine{n}"
            for rel, content in files.items():
                (mine / rel).parent.mkdir(parents=True, exist_ok=True)
                (mine / rel).write_text(content)
            before = self.hashes(mine)
            for call in (lambda: self.run_main("--package-only", "--out", str(mine)), lambda: deploy_nf.package(mine), lambda: deploy_nf.package(mine, engine="legacy-boptest")):
                with self.subTest(name), self.assertRaisesRegex(SystemExit, "not empty"):
                    call()
                self.assertEqual(self.hashes(mine), before)
        self.assertEqual(list(self.root.glob(".package-*")), [])

    def test_files_that_arrive_during_the_build_stay(self):
        mine, real = self.root / "mine", deploy_nf._build

        def build(*a):
            real(*a)
            mine.mkdir()
            (mine / "app.json").write_text("{}")
        with mock.patch.object(deploy_nf, "_build", build), self.assertRaisesRegex(SystemExit, "not empty"):
            deploy_nf.package(mine)
        self.assertEqual([p.name for p in mine.iterdir()], ["app.json"])

    def test_an_empty_folder_is_used_and_a_failed_build_changes_nothing(self):
        empty = self.root / "empty"
        empty.mkdir()
        self.assertTrue(deploy_nf.package(empty))
        self.run_main("--package-only", "--twin", "http://twin.example:5010")
        before = self.hashes(deploy_nf.OUT)
        with mock.patch.object(deploy_nf, "pack_edge", side_effect=SystemExit("FAIL: made")), self.assertRaises(SystemExit):
            deploy_nf.package()
        self.assertEqual(self.hashes(deploy_nf.OUT), before)
        with contextlib.redirect_stdout(io.StringIO()):
            deploy_nf.package()  # the package before is kept
        self.assertEqual(self.hashes(self.root / "nf_app.before-001"), before)
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ["empty", "nf_app", "nf_app.before-001"])

    def test_no_test_and_no_lesson_runner_packages_into_the_default_folder(self):
        for path in [*TESTS.glob("*.py"), *(TESTS / "js").glob("*.js"), LABS / "tutorial10" / "run_all.py"]:
            if path.name == Path(__file__).name:
                continue
            text = path.read_text(encoding="utf-8")
            self.assertEqual(re.findall(r"(?<!\")deploy_nf\.package\((?:\)|engine|settings)", text), [], path.name)
            if "--package-only" in text:
                self.assertIn("--out", text, path.name)


if __name__ == "__main__":
    unittest.main()
