"""The way of one reviewed package to an edge device and back, on the loopback double. No device is contacted."""
from __future__ import annotations

import base64
import contextlib
import copy
import io
import json
import shutil
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import LABS  # noqa: E402

sys.path.insert(0, str(LABS / "tutorial10"))

import deploy_nf  # noqa: E402
import edge_release as er  # noqa: E402
import rehearse_deploy as rd  # noqa: E402
from release_record import Record  # noqa: E402
from test_rehearse_deploy import GOOD  # noqa: E402

CONFIG = base64.b64encode(json.dumps({"mode": "shadow", "zone": {"name": "MADE ZONE"}}).encode()).decode()


ZONE = {"id": "zone_temp", "real_point": "MADE ZONE TEMP", "real_unit": "F", "pin": {"uuid": "u-zone", "object": "ai.301", "device": {"id": "11", "mac": "0b0b011"}, "unit": "DEG_F"}}


def settings(twin: str = "http://made:1", *more: dict) -> str:
    return json.dumps({"twin": twin, "bindings": [ZONE, *more]}) + "\n"


def package(root: Path, text: str, outputs: str = "false") -> Path:
    for rel, body in {"app.json": (deploy_nf.APP_DIR / "app.json").read_text(encoding="utf-8"),
                      "hooks/eplus_twin.js": f"// {text}\n", "hooks/edge_twin.js": f"'use strict';\nconst FIELD_OUTPUTS = {outputs};\nconst SHADOW_ONLY = true;\n", "static/build.json": '{"read_only": true}\n',
                      "static/index.html": f"<p>{text}</p>\n", "static/twin_config.json": settings(), f"static/{text}.js": f"// {text}\n"}.items():
        p = root / text / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8", newline="\n")
    return root / text


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        double = rd.mock_nf()
        self.nf = double.__enter__()
        self.addCleanup(double.__exit__, None, None, None)
        self.old, self.new = package(self.root, "old"), package(self.root, "new")
        self.nf.add_app(rd.OTHER_APP, rd.OTHER_FILES)
        self.nf.keys[er.CONFIG_KEYS[0]] = CONFIG
        self.device = er.Device(self.nf.url, self.nf.token)
        deploy_nf.deploy(self.nf.url, self.nf.token, from_dir=self.old)
        self.before = self.device.look()
        self.assertEqual(er.keep(self.before, self.old), [])
        self.records = self.root / "records"
        self.records.mkdir()
        self.nf.log.clear()
        self.approval = {"by": "a made reviewer", "device": self.nf.url, "package": er.list_sha(self.new), "recovery": er.list_sha(self.old),
                         "look": er.evidence(self.before), "physical_outputs": False, "session_stop": True, "removes": ["static/old.js"],
                         "valid_until": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()}

    def install(self, room=lambda last=False: None, **changes):
        given = {"package": self.new, "before": self.before, "facts": GOOD, "approval": self.approval, **changes}
        return er.install(self.device, given["package"], given["before"], given["facts"], given["approval"], room, Record(self.records))

    def back(self, package=None, before=None, approval=None, room=lambda last=False: None, device=None):
        return er.back(device or self.device, package or self.old, before or self.before, self.new, approval or self.approval, room, Record(self.records))

    def test_install_check_and_way_back_leave_everything_else_alone(self):
        other = self.nf.snapshot(rd.OTHER_APP)
        self.assertEqual(self.install(), [])
        self.assertIsNone(self.device.static("static/old.js"))
        self.assertEqual(self.back(), [])
        self.assertEqual(er.findings(self.device, self.old, self.before), [])
        self.assertIsNone(self.device.static("static/new.js"))
        self.assertEqual(self.nf.snapshot(rd.OTHER_APP), other)
        self.assertEqual(self.nf.keys, {er.CONFIG_KEYS[0]: CONFIG})
        for method, path in self.nf.writes():  # no licence, no point, no command, no other application
            self.assertTrue(path.startswith(f"/api/v1/apps/{deploy_nf.EPLUS_APP}/"), f"{method} {path}")

    def test_the_commands_do_the_same(self):
        kept = self.root / "kept"
        with mock.patch.dict("os.environ", {"NF_TOKEN": self.nf.token}), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(er.main(["look", "--url", self.nf.url, "--out", str(kept), "--package", str(self.new)]), 2)  # not what is installed
            shutil.rmtree(kept)
            self.assertEqual(er.main(["look", "--url", self.nf.url, "--out", str(kept)]), 2)  # the first look at an old installation that nobody kept
            self.assertIn('"recovery": null', out.getvalue().splitlines()[-1])
            shutil.rmtree(kept)
            self.assertEqual(er.main(["look", "--url", self.nf.url, "--out", str(kept), "--package", str(self.old)]), 0)
            self.assertEqual(er.main(["number", "--package", str(self.new)]), 0)
            self.assertIn(self.approval["package"], out.getvalue())
            (self.root / "facts.json").write_text(json.dumps(GOOD), encoding="utf-8")
            asked = json.loads(next(line for line in out.getvalue().splitlines()[::-1] if line.startswith("for the approval: ")).partition(": ")[2])
            self.assertEqual(asked, {k: self.approval[k] for k in ("look", "recovery")})
            (self.root / "approval.json").write_text(json.dumps(self.approval), encoding="utf-8")
            files = ["--url", self.nf.url, "--package", str(self.new), "--before", str(kept)]
            with mock.patch.object(deploy_nf, "MemoryGuard", lambda command: lambda last=False: None):
                self.assertEqual(er.main(["install", *files, "--facts", str(self.root / "facts.json"), "--approval", str(self.root / "approval.json"), "--memory-command", "made"]), 0)
            self.assertEqual(er.main(["check", *files]), 0)
            self.assertEqual(er.main(["back", "--url", self.nf.url, "--package", str(self.old), "--before", str(kept), "--replaces", str(self.new), "--approval", str(self.root / 'approval.json')]), 0)
            self.assertEqual(er.main(["check", *files]), 1)

    def test_looking_and_checking_only_read(self):
        self.device.look()
        er.findings(self.device, self.old, self.before)
        self.assertEqual(self.nf.writes(), [])

    def test_every_missing_condition_refuses_before_anything_is_sent(self):
        later = time.time() + 7200
        field = base64.b64encode(b'{"mode": "field"}').decode()
        cases = {
            "memory": dict(facts={**GOOD, "mem_available_mb": 119}), "unknown fact": dict(facts={}),
            "no way back": dict(before={**self.before, "kept": None}), "old look": dict(before={**self.before, "at": time.time() - 7200}),
            "other device": dict(before={**self.before, "device": "http://other"}), "field mode": dict(before={**self.before, "keys": {er.CONFIG_KEYS[0]: field}}),
            "bench mode": dict(before={**self.before, "keys": {er.CONFIG_KEYS[0]: base64.b64encode(b'{"mode": "bench"}').decode()}}),
            "look of an older version": dict(before={k: v for k, v in self.before.items() if k != "format"}),
            "another look": dict(approval={**self.approval, "look": "0" * 64}), "another way back": dict(approval={**self.approval, "recovery": "0" * 64}),
            "real outputs": dict(package=package(self.root / "bad", "live", "true")),
            **{f"approval without {k}": dict(approval={x: v for x, v in self.approval.items() if x != k}) for k in self.approval},
            "outputs approved": dict(approval={**self.approval, "physical_outputs": True}), "other package": dict(approval={**self.approval, "package": "0" * 64}),
            "expired": dict(approval={**self.approval, "valid_until": "2020-01-01T00:00:00Z"}), "no zone": dict(approval={**self.approval, "valid_until": "2099-01-01T00:00:00"}),
        }
        for name, change in cases.items():
            with self.subTest(name), self.assertRaisesRegex(SystemExit, "REFUSED, nothing was sent"):
                self.install(**change)
        self.assertEqual(self.nf.writes(), [])
        self.assertTrue(er.refusals(self.device, self.new, self.before, GOOD, self.approval, now=later))

    def test_only_a_package_that_can_not_command_an_output_is_sent(self):
        output = {"id": "heat_call", "real_point": "MADE HEAT", "pin": {**ZONE["pin"], "object": "bo.401"}}
        cases = {
            "SHADOW_ONLY": ("hooks/edge_twin.js", "'use strict';\nconst FIELD_OUTPUTS = false;\nconst SHADOW_ONLY = false;\n"),
            "build.json": ("static/build.json", '{"read_only": false}'), "names an output: heat_call": ("static/twin_config.json", settings("http://made:1", output)),
            "no zone temperature": ("static/twin_config.json", '{"twin": "http://made:1"}'),
            "no reviewed uuid, object, device, unit": ("static/twin_config.json", json.dumps({"bindings": [{k: v for k, v in ZONE.items() if k != "pin"}]})),
            "the address of the commands": ("static/new.js", "fetch('/api/v2/command/write', {method: 'POST'})"), "writeproperty": ("hooks/eplus_twin.js", "http.post('/api/v1/bacnet/writeproperty')"),
            r"\.delete": ("hooks/eplus_twin.js", "sdk.http.delete('/api/v2/command' + id)"),
        }
        for n, (words, (rel, text)) in enumerate(cases.items()):
            bad = package(self.root / f"bad{n}", "new")
            (bad / rel).write_text(text, encoding="utf-8")
            with self.subTest(words), self.assertRaises(SystemExit) as stopped:
                self.install(package=bad, approval={**self.approval, "package": er.list_sha(bad), "settings_change": True})
            self.assertIn("can do more than watch", str(stopped.exception))
            self.assertIn(words, str(stopped.exception))
        self.assertEqual(self.nf.writes(), [])

    def test_a_reviewed_folder_that_changed_is_another_package(self):
        (self.new / "static" / "new.js").write_text("// changed after the review\n", encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "does not name this package"):
            self.install()

    def test_other_settings_need_a_word_in_the_approval(self):
        (self.new / "static" / "twin_config.json").write_text(settings("http://made:2"), encoding="utf-8")
        approval = {**self.approval, "package": er.list_sha(self.new)}
        with self.assertRaisesRegex(SystemExit, "settings_change"):
            self.install(approval=approval)
        self.assertEqual(self.install(approval={**approval, "settings_change": True}), [])

    def test_a_device_that_changed_since_the_look_is_looked_at_again(self):
        self.nf.add_app("newcomer", {})
        with self.assertRaisesRegex(SystemExit, "changed since the look"):
            self.install()
        self.assertEqual(self.nf.writes(), [])

    def test_memory_that_runs_out_on_the_way_ends_an_install_and_not_a_way_back(self):
        asked = []

        def room(last=False):
            asked.append(last)
            if len(asked) > 3:
                raise SystemExit("FAIL: too little memory")
        with self.assertRaisesRegex(SystemExit, "too little memory"):
            self.install(room=room)
        self.assertNotEqual(er.findings(self.device, self.new, self.before), [])
        self.assertEqual(self.back(room=lambda last=False: asked.append(last)), [])
        self.assertEqual(er.findings(self.device, self.old, self.before), [])

    def test_the_check_finds_what_is_wrong(self):
        self.install()
        broken = copy.deepcopy(self.nf.files)
        app = self.nf.files[deploy_nf.EPLUS_APP]
        app["static/new.js"] = b"// chanced\n"
        del app["static/index.html"]
        del self.nf.files[rd.OTHER_APP]
        self.nf.keys.clear()
        self.assertEqual(er.findings(self.device, self.new, self.before), [
            "static/index.html is missing", "static/new.js is different", f"another application is not as it was: {rd.OTHER_APP}", "the settings of the edge service changed"])
        self.nf.files = broken

    def test_a_schedule_that_the_device_does_not_show_is_said(self):
        manifest = json.loads((deploy_nf.APP_DIR / "app.json").read_text(encoding="utf-8"))
        look = {"app": {"hooks": [er.hook_view(h) for h in manifest["hooks"]]}}
        self.assertEqual(er.registered(look, manifest), [])
        edge = next(h for h in look["app"]["hooks"] if h["id"] == "edge-twin")
        del edge["schedule"]
        self.assertEqual(er.registered(look, manifest), ["the device shows no schedule for hook edge-twin"])

    def test_the_scan_passes_only_the_two_ways_to_list_the_commands(self):
        reads = ["http.get('/api/v2/command', { params: { page_size: PAGE } })", "await j(await g(`/api/v2/command`),`command list`)"]
        writes = ["const C='/api/v2/command'; fetch(C,{method:'POST'})", "fetch('/api/v2/command',{method:'POST'})", "http.post('/api/v2/command', { params: 1 })", "post('/api/v2/command'),'command list'",
                  "http.post('/api/v2/command', { name })", "http.delete('/api/v2/command/' + id)", "write({commandId: 1})", "'/api/' + 'v2/command'", "http.get('/api/v2/command/write')"]
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "a.js"
            for text in reads:
                file.write_text(text, encoding="utf-8")
                self.assertEqual(deploy_nf.output_code(Path(tmp)), [], text)
            for text in writes:
                file.write_text(reads[0] + ";" + text, encoding="utf-8")
                self.assertTrue(deploy_nf.output_code(Path(tmp)), text)

    def test_missing_or_changed_kept_package_refuses_before_upload(self):
        moved = self.old.with_name("moved")
        self.old.rename(moved)
        with self.assertRaises(SystemExit):
            self.install()
        moved.rename(self.old)
        (self.old / "static/old.js").write_text("changed", encoding="utf-8")
        with self.assertRaises(SystemExit):
            self.install()
        self.assertEqual(self.nf.writes(), [])

    def test_wrong_app_hooks_and_stop_failure_refuse_before_upload(self):
        manifest = self.new / "app.json"
        doc = json.loads(manifest.read_text(encoding="utf-8"))
        doc["id"] = "other-fixture"
        manifest.write_text(json.dumps(doc), encoding="utf-8")
        with self.assertRaises(SystemExit):
            self.install(approval={**self.approval, "package": er.list_sha(self.new)})
        self.assertEqual(self.nf.writes(), [])
        doc["id"] = deploy_nf.EPLUS_APP
        doc["hooks"].append({"id": "unrelated"})
        manifest.write_text(json.dumps(doc), encoding="utf-8")
        with self.assertRaises(SystemExit):
            self.install(approval={**self.approval, "package": er.list_sha(self.new)})
        self.assertEqual(self.nf.writes(), [])
        doc["hooks"].pop()
        manifest.write_text(json.dumps(doc), encoding="utf-8")
        with mock.patch.object(deploy_nf, "stop_session", return_value="no answer"), self.assertRaises(SystemExit):
            self.install(approval={**self.approval, "package": er.list_sha(self.new)})
        self.assertEqual(self.nf.writes(), [])

    def test_back_rechecks_scope_and_original_inventory(self):
        self.assertEqual(self.install(), [])
        self.nf.log.clear()
        moved = self.old.with_name('moved')
        self.old.rename(moved)
        with self.assertRaises(SystemExit):
            self.back()
        moved.rename(self.old)
        (self.old / 'static/index.html').write_text('tampered', encoding='utf-8')
        with self.assertRaises(SystemExit):
            self.back()
        self.assertEqual(self.nf.writes(), [])

    def test_partial_inventory_cannot_skip_the_required_stop(self):
        # Simulate a second manifest read that no longer names the running hook.
        request = deploy_nf.request

        def omit_hook(*args, **kwargs):
            if args[1] == "GET" and args[2].endswith(deploy_nf.MANIFEST.removeprefix("static/")):
                return 200, b'{"static/index.html": "changed"}'
            return request(*args, **kwargs)

        with mock.patch.object(deploy_nf, "request", side_effect=omit_hook):
            with self.assertRaisesRegex(SystemExit, "stop was not confirmed"):
                deploy_nf.deploy(self.nf.url, self.nf.token, from_dir=self.new, require_stop=True)
        self.assertEqual(self.nf.writes(), [])

    def test_stop_failure_on_back_sends_no_files(self):
        self.assertEqual(self.install(), [])
        self.nf.log.clear()
        with mock.patch.object(deploy_nf, 'stop_session', return_value='no answer'), self.assertRaises(SystemExit):
            self.back()
        self.assertEqual(self.nf.writes(), [])

    def test_active_simulator_stop_is_authorized_and_precedes_upload(self):
        events = []
        stop = deploy_nf.stop_session

        def active_stop(*args, **kwargs):
            events.append('active simulator publishes a final virtual sample')
            self.assertFalse(any('/files/' in path for _, path in self.nf.writes()))
            return stop(*args, **kwargs)

        with mock.patch.object(deploy_nf, 'stop_session', side_effect=active_stop):
            with self.assertRaisesRegex(SystemExit, 'session_stop'):
                self.install(approval={**self.approval, 'session_stop': False})
            self.assertEqual(events, [])
            self.assertEqual(self.install(), [])
        self.assertEqual(len(events), 1)

class PackageUnitTests(unittest.TestCase):
    """A package that only watches is built only when the review says what its temperatures mean and where they come from."""

    def problems(self, name="zone_temp", **change):
        row = {**ZONE, "id": name, **change}
        rows = [row] if name == "zone_temp" else [ZONE, row]
        return "; ".join(deploy_nf.shadow_problems({"bindings": rows}))

    def pin(self, **change):
        return {**ZONE["pin"], **change}

    def test_units_have_to_agree(self):
        for name in ("zone_temp", "outdoor_temp"):
            with self.subTest(name):
                self.assertEqual(self.problems(name), "")
                self.assertEqual(self.problems(name, real_unit=None), "")
                self.assertEqual(self.problems(name, pin=self.pin(unit="DEGREES_FAHRENHEIT")), "")
                self.assertIn("has two units: the review says DEG_F, real_unit says C", self.problems(name, real_unit="C"))
                self.assertIn("has the unit KELVIN", self.problems(name, pin=self.pin(unit="KELVIN")))
                for nothing in ("", "UNITS_UNKNOWN", "NO_UNITS"):
                    self.assertIn("has no unit", self.problems(name, real_unit=None, pin=self.pin(unit=nothing)))
                    self.assertEqual(self.problems(name, pin=self.pin(unit=nothing)), "")

    def test_the_whole_device(self):
        for device in ("11", {"id": "11"}, {"mac": "0b0b011"}, {"id": "", "mac": "0b0b011"}, {"net": 1, "id": "11"}, ["11"]):
            with self.subTest(device):
                self.assertIn("no whole device", self.problems(pin=self.pin(device=device)))
        self.assertEqual(self.problems(pin=self.pin(device={"id": "11", "adr": "BQ=="})), "")


if __name__ == "__main__":
    unittest.main()
