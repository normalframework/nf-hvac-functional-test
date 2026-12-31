"""An upgrade that breaks off at every change it makes, and the way back from there by a new process. On the loopback double only.

The double follows the API definitions of the platform. That the real platform does the same is not shown here: see EDGE_RUNBOOK.md.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import LABS  # noqa: E402

sys.path.insert(0, str(LABS / "tutorial10"))

import deploy_nf  # noqa: E402
import edge_release as er  # noqa: E402
import legacy_import as li  # noqa: E402
import rehearse_deploy as rd  # noqa: E402
from release_record import NAME, Record  # noqa: E402
from test_edge_release import package  # noqa: E402
from test_legacy_import import Made, sha  # noqa: E402
from test_rehearse_deploy import GOOD  # noqa: E402

APP = deploy_nf.EPLUS_APP
LINK = OSError, SystemExit
room = lambda last=False: None


class RecoveryTests(unittest.TestCase):
    """The old installation is one from before the edge service: one hook, no schedule, imported from a raw copy."""

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        double = rd.mock_nf()
        cls.nf = double.__enter__()
        cls.addClassCleanup(double.__exit__, None, None, None)
        cls.made = Made(cls.root, cls.nf.url)
        cls.new = package(cls.root, "new")
        cls.nf.add_app(rd.OTHER_APP, rd.OTHER_FILES)
        cls.nf.keys = {"of/somebody": "bWFkZQ=="}
        cls.nf.add_app(APP, {**cls.made.files, deploy_nf.MANIFEST: json.dumps(cls.made.before["files"], indent=1).encode()})
        cls.nf.hooks[APP] = {h["id"]: h for h in json.loads(cls.made.manifest)["hooks"]}
        look, raw = cls.device().look(), cls.made.raw()
        files, receipt = cls.made.read(raw, before=look)
        cls.old = cls.root / "legacy"
        for rel, body in files.items():
            (cls.old / rel).parent.mkdir(parents=True, exist_ok=True)
            (cls.old / rel).write_bytes(body)
        er.receipt_of(cls.old).write_text(json.dumps({**receipt, "package": er.list_sha(cls.old)}), encoding="utf-8")
        assert er.keep(look, cls.old) == [], er.keep(look, cls.old)
        cls.before = look
        cls.start = {"files": {a: dict(f) for a, f in cls.nf.files.items()}, "hooks": json.loads(json.dumps(cls.nf.hooks)), "keys": dict(cls.nf.keys)}
        cls.approval = {"by": "a made reviewer", "device": cls.nf.url, "package": er.list_sha(cls.new), "recovery": er.list_sha(cls.old), "look": er.evidence(look),
                        "legacy": {k: receipt[k] for k in ("raw_sha256", "registration_sha256", "not_shown_by_device")},
                        "removes": sorted(er.cleanup(look, cls.new)[0]), "physical_outputs": False, "session_stop": True, "settings_change": True, "valid_until": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()}

    @classmethod
    def device(cls):
        return er.Device(cls.nf.url, cls.nf.token)

    def fresh(self) -> Path:
        self.nf.heal()
        self.nf.files = {a: dict(f) for a, f in self.start["files"].items()}
        self.nf.hooks, self.nf.keys = json.loads(json.dumps(self.start["hooks"])), dict(self.start["keys"])
        self.nf.log.clear()
        folder = Path(tempfile.mkdtemp(dir=self.root))
        (folder / "before.json").write_text(json.dumps(self.before), encoding="utf-8")
        return folder

    def install(self, folder, **changes):
        given = {"before": self.before, "approval": self.approval, **changes}
        return er.install(self.device(), self.new, given["before"], GOOD, given["approval"], room, Record(folder))

    def back(self, folder, approval=None):  # a new Device and a Record read from the disk: nothing is remembered in memory
        return er.back(self.device(), self.old, self.before, self.new, approval or self.approval, room, Record(folder))

    def assert_original(self, note=""):
        self.assertEqual(self.nf.files, self.start["files"], note)
        self.assertEqual(self.nf.hooks, self.start["hooks"], note)
        self.assertEqual(self.nf.keys, self.start["keys"], note)

    def changes_of(self, action) -> int:
        self.nf.log.clear()
        self.assertEqual(action(), [])
        return len(self.nf.writes())

    def test_install_and_way_back(self):
        folder = self.fresh()
        self.assertEqual(self.install(folder), [])
        self.assertEqual(set(self.nf.hooks[APP]), {"eplus-twin", "edge-twin"})
        self.assertEqual(Record(folder).ended, "installed")
        self.assertEqual(self.back(folder), [])
        self.assert_original()
        self.assertEqual(Record(folder).ended, "restored")
        self.nf.log.clear()
        self.assertEqual(self.back(folder), [], "once more is no harm")
        self.assertEqual(self.nf.writes(), [])

    def test_an_install_cut_before_every_change(self):
        self.cut_install("before")

    def test_an_install_cut_in_the_middle_of_every_change(self):
        self.cut_install("half")

    def test_an_install_cut_after_every_change(self):
        self.cut_install("after")

    def test_a_way_back_cut_before_every_change(self):
        self.cut_back("before")

    def test_a_way_back_cut_in_the_middle_of_every_change(self):
        self.cut_back("half")

    def test_a_way_back_cut_after_every_change(self):
        self.cut_back("after")

    def cut_install(self, how):
        total = self.changes_of(lambda: self.install(self.fresh()))
        self.assertGreater(total, 12)
        for n in range(1, total + 1):
            with self.subTest(change=n):
                folder = self.fresh()
                self.nf.cut = (n, how)
                with self.assertRaises(LINK):
                    self.install(folder)
                self.assertIsNone(Record(folder).ended)
                self.nf.heal()
                with self.assertRaisesRegex(SystemExit, "did not finish|changed since the look|broke off here"):
                    self.install(folder)  # never forward over half an install
                self.assertEqual(self.back(folder), [])
                self.assert_original(f"{n} {how}")

    def cut_back(self, how):
        folder = self.fresh()
        self.install(folder)
        total = self.changes_of(lambda: self.back(folder))
        for n in range(1, total + 1):
            with self.subTest(change=n):
                folder = self.fresh()
                self.install(folder)
                self.nf.cut, self.nf.changes = (n, how), 0
                with self.assertRaises(LINK):
                    self.back(folder)
                self.nf.heal()
                self.assertEqual(self.back(folder), [])
                self.assert_original(f"{n} {how}")

    def test_every_way_to_say_that_a_file_is_not_there(self):
        self.addCleanup(setattr, self.nf, "gone", 404)
        for gone in (400, "page"):
            self.nf.gone = gone
            total = self.changes_of(lambda: self.install(self.fresh()))
            for n in range(1, total + 1, 3):
                with self.subTest(gone=gone, change=n):
                    folder = self.fresh()
                    self.nf.cut = (n, "before")
                    with self.assertRaises(LINK):
                        self.install(folder)
                    self.nf.heal()
                    self.assertEqual(self.back(folder), [])
                    self.assert_original(f"{gone} {n}")

    def test_a_stop_from_before_a_restart_is_no_stop(self):
        """After a finished install the app runs again, so somebody can have started a session. Each way back needs its own confirmed stop."""
        ended = lambda folder: self.assertEqual(Record(folder).ended, "installed")
        not_ended = lambda folder: self.assertIsNone(Record(folder).ended)
        for finds, check in (([], ended), (["something is not as it should be"], not_ended)):
            folder = self.fresh()
            with unittest.mock.patch.object(er, "findings", return_value=finds):
                self.assertEqual(self.install(folder), finds)
            check(folder)
            self.nf.log.clear()
            with unittest.mock.patch.object(deploy_nf, "stop_session", return_value="STATE_FAILED"):
                for _ in range(3):
                    with self.assertRaisesRegex(SystemExit, "session stop was not confirmed"):
                        self.back(folder)
            self.assertFalse([w for w in self.nf.writes() if "/files/" in str(w)], self.nf.writes())
            self.assertEqual(self.back(folder), [])
            self.assert_original()

    def test_two_cuts_one_after_the_other(self):
        for first, second in ((6, 3), (9, 6), (12, 9), (14, 11)):
            folder = self.fresh()
            for cut, go in (((first, "half"), self.install), ((second, "half"), self.back)):
                self.nf.cut, self.nf.changes = cut, 0
                with self.assertRaises(LINK):
                    go(folder)
                self.nf.heal()
            self.assertEqual(self.back(folder), [])
            self.assert_original(f"{first} {second}")

    def test_by_the_commands_in_new_processes(self):
        folder = self.fresh()
        for name, doc in (("facts", GOOD), ("approval", self.approval)):
            (folder / f"{name}.json").write_text(json.dumps(doc), encoding="utf-8")
        env = {**os.environ, "NF_TOKEN": self.nf.token, "NF_USER": "", "NF_PASS": ""}
        common = ["--url", self.nf.url, "--before", str(folder), "--approval", str(folder / "approval.json")]

        def run(*args):
            code = "import sys, deploy_nf, edge_release; deploy_nf.RETRY_S = 0; sys.exit(edge_release.main(sys.argv[1:]))"
            return subprocess.run([sys.executable, "-c", code, *args], cwd=LABS / "tutorial10", env=env, capture_output=True, text=True, timeout=120)
        self.nf.cut = (8, "half")
        broken = run("install", *common, "--package", str(self.new), "--facts", str(folder / "facts.json"), "--memory-command", f'"{sys.executable}" -c "print(400)"')
        self.assertNotEqual(broken.returncode, 0)
        self.assertGreater(self.nf.changes, 7, broken.stderr)
        self.nf.heal()
        fixed = run("back", *common, "--package", str(self.old), "--replaces", str(self.new))
        self.assertEqual(fixed.returncode, 0, fixed.stdout + fixed.stderr)
        self.assert_original()
        checked = run("check", "--url", self.nf.url, "--before", str(folder), "--package", str(self.old))
        self.assertEqual(checked.returncode, 0, checked.stdout + checked.stderr)

    def test_anything_unknown_on_the_device_stops_the_way_back(self):
        app = APP
        drift = {
            "a page file of nobody": lambda nf: nf.files[app].update({"static/index.html": b"somebody else\n"}),
            "one more file": lambda nf: nf.files[app].update({"hooks/own.js": b"1"}),
            "one more hook": lambda nf: nf.hooks[app].update({"own": {"id": "own", "mode": "MODE_SCHEDULED"}}),
            "another schedule": lambda nf: nf.hooks[app]["eplus-twin"].update({"mode": "MODE_SCHEDULED"}),
            "another application": lambda nf: nf.files[rd.OTHER_APP].update({"hooks/other.js": b"new\n"}),
            "stored settings": lambda nf: nf.keys.update({er.CONFIG_KEYS[0]: "e30="}),
            "another list": lambda nf: nf.files[app].update({deploy_nf.MANIFEST: b'{"static/own.js": "1"}'}),
            "no files to read": lambda nf: setattr(nf, "no_read", True),
        }
        for name, change in drift.items():
            with self.subTest(name):
                folder = self.fresh()
                self.nf.cut = (9, "before")
                with self.assertRaises(LINK):
                    self.install(folder)
                self.nf.heal()
                self.nf.log.clear()
                change(self.nf)
                with self.assertRaisesRegex(SystemExit, "REFUSED|FAIL"):
                    self.back(folder)
                self.assertEqual(self.nf.writes(), [])

    def test_only_a_release_with_its_record_can_go_back(self):
        folder = self.fresh()
        self.install(folder)
        self.nf.log.clear()
        for name, call in {"no record": lambda: self.back(self.root / "nothing"), "another approval": lambda: self.back(folder, {**self.approval, "by": "somebody"})}.items():
            with self.subTest(name), self.assertRaisesRegex(SystemExit, "no record of this release"):
                call()
        self.assertEqual(self.nf.writes(), [])
        # An approval that ran out meanwhile does not leave a device with half a package.
        late = {**self.approval, "valid_until": (datetime.now(timezone.utc) + timedelta(seconds=1)).isoformat()}
        folder = self.fresh()
        self.nf.cut = (9, "half")
        with self.assertRaises(LINK):
            self.install(folder, approval=late)
        self.nf.heal()
        with unittest.mock.patch.object(er.time, "time", return_value=er.time.time() + 7200):
            self.assertEqual(self.back(folder, late), [])
        self.assert_original()

    def test_the_approval_names_the_copy_and_the_registration(self):
        for name, change in {"nothing": None, "another copy": {**self.approval["legacy"], "raw_sha256": "0" * 64}, "another registration": {**self.approval["legacy"], "registration_sha256": "0" * 64},
                             "what is not shown": {**self.approval["legacy"], "not_shown_by_device": ["auth"]}}.items():
            with self.subTest(name), self.assertRaisesRegex(SystemExit, "does not name the copy"):
                self.install(self.fresh(), approval={**self.approval, "legacy": change})
        self.assertEqual(self.nf.writes(), [])

    def test_a_copy_that_only_looks_like_the_installed_one_is_no_way_back(self):
        folder = self.fresh()
        self.nf.files[APP]["static/index.html"] = b"<p>changed on the device</p>\n"  # its list still says the old number
        look = self.device().look()
        self.assertEqual(er.keep(look, self.old), [])
        with self.assertRaisesRegex(SystemExit, "does not hold what its list"):
            self.install(folder, before=look, approval={**self.approval, "look": er.evidence(look)})
        self.assertEqual(self.nf.writes(), [])

    def test_a_record_that_is_cut_or_damaged(self):
        folder = self.fresh()
        self.nf.cut = (9, "half")
        with self.assertRaises(LINK):
            self.install(folder)
        self.nf.heal()
        file = folder / NAME
        whole = file.read_bytes()
        file.write_bytes(whole + b'{"step": "se')  # the power went while a line was written: that step was not taken
        self.assertEqual(self.back(folder), [])
        self.assert_original()
        self.assertTrue(all(json.loads(line) for line in file.read_bytes().splitlines()))
        file.write_bytes(b"x" + whole)
        with self.assertRaisesRegex(SystemExit, "damaged"):
            Record(folder)

    def test_the_next_release_keeps_the_record_of_the_last(self):
        folder = self.fresh()
        self.install(folder)
        self.back(folder)
        self.assertEqual(self.install(folder), [])
        self.assertTrue((folder / "operation-001.jsonl").exists())


class WatchTests(unittest.TestCase):
    def run_watch(self, ticks, scheduled=True, minutes=5, **status):
        import base64
        clock = [0.0]

        class Double:
            def json(self, path):
                n = int(clock[0] // 60)
                doc = {"tick": ticks(n), "mode": "shadow", "field_outputs": False, **status}
                return {"values": {er.STATUS_KEY: base64.b64encode(json.dumps(doc).encode()).decode()}} if doc["tick"] is not None else {"values": {}}
        return er.watch(Double(), scheduled, minutes, clock=lambda: clock[0], sleep=lambda s: clock.__setitem__(0, clock[0] + s))

    def test_a_schedule_is_only_believed_when_it_works(self):
        self.assertEqual(self.run_watch(lambda n: 100 + n), [])
        self.assertTrue(self.run_watch(lambda n: 100), "stands still")
        self.assertTrue(self.run_watch(lambda n: None), "never worked")
        self.assertTrue(self.run_watch(lambda n: 100 + n + (n > 2)), "left one out")
        self.assertTrue(self.run_watch(lambda n: 100 + n, mode="bench"))
        self.assertTrue(self.run_watch(lambda n: 100 + n, field_outputs=True))

    def test_after_a_way_back_nothing_may_move(self):
        self.assertEqual(self.run_watch(lambda n: 100, scheduled=False), [])
        self.assertEqual(self.run_watch(lambda n: None, scheduled=False), [])
        self.assertTrue(self.run_watch(lambda n: 100 + n, scheduled=False))


if __name__ == "__main__":
    unittest.main()
