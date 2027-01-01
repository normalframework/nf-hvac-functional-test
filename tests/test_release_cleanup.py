"""What an approved release may delete, and what has to be there afterwards. On the loopback double, with an installation from before the edge service.

The double keeps a file hooks-update/<id>.json for every registered hook and answers 500 for a file that is not there, as an isolated Normal
Framework 3.10 did."""
from __future__ import annotations

import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_release_recovery as base  # noqa: E402
from test_release_recovery import APP, LINK, Record, deploy_nf, er, rd  # noqa: E402

NOTE, KEEP = "static/operator-note.txt", b"keep"
OLD_NAME = deploy_nf.LEFTOVERS[1]


class CleanupTests(base.RecoveryTests):
    """Uses the set-up of the recovery tests; their own tests are not run a second time."""

    def looked(self, files: dict, **more) -> dict:
        """A device with these files too, looked at, and its approval."""
        self.fresh()
        self.nf.files[APP].update(files)
        look = self.device().look()
        self.assertEqual(er.keep(look, self.old), [])
        return {"before": look, "approval": {**self.approval, "look": er.evidence(look), "removes": sorted(er.cleanup(look, self.new)[0]), **more}}

    def folder(self) -> Path:
        import tempfile
        self.nf.log.clear()
        return Path(tempfile.mkdtemp(dir=self.root))

    def test_a_list_that_changed_after_the_look_deletes_nothing(self):
        given = self.looked({NOTE: KEEP, deploy_nf.OWNED: b"[]"})
        self.nf.files[APP][deploy_nf.OWNED] = json.dumps([NOTE]).encode()
        self.assertNotEqual(er.evidence(self.device().look()), er.evidence(given["before"]))
        with self.assertRaisesRegex(SystemExit, "changed since the look"):
            self.install(self.folder(), **given)
        self.assertEqual((self.nf.writes(), self.nf.files[APP][NOTE]), ([], KEEP))

    def test_a_list_that_names_a_file_of_somebody_is_refused_before_a_change(self):
        given = self.looked({NOTE: KEEP, deploy_nf.OWNED: json.dumps([NOTE]).encode()})
        with self.assertRaisesRegex(SystemExit, "names files that are not of the kept package: static/operator-note.txt"):
            self.install(self.folder(), **given)
        self.assertEqual((self.nf.writes(), self.nf.files[APP][NOTE]), ([], KEEP))
        for broken in (b"{", b'{"a": 1}', b"[1]"):
            given = self.looked({deploy_nf.OWNED: broken})
            with self.subTest(broken), self.assertRaisesRegex(SystemExit, "can not be read"):
                self.install(self.folder(), **given)
            self.assertEqual(self.nf.writes(), [])

    def test_files_of_somebody_and_old_names_stay_through_an_install_and_a_way_back(self):
        mine = {NOTE: KEEP, OLD_NAME: b"// not of a release\n", ".gitignore": b"node_modules\n", "package.json": b"{}\n"}
        given = self.looked({**mine, deploy_nf.OWNED: b"[]"})
        folder = self.folder()
        self.assertEqual(self.install(folder, **given), [])
        self.assertEqual({k: self.nf.files[APP].get(k) for k in mine}, mine)
        self.assertEqual(er.findings(self.device(), self.new, given["before"]), [])
        self.assertEqual(er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder)), [])
        self.assertEqual({k: self.nf.files[APP].get(k) for k in mine}, mine)

    def test_a_check_misses_no_file_of_somebody(self):
        given = self.looked({NOTE: KEEP})
        self.assertEqual(self.install(self.folder(), **given), [])
        for change, word in (({NOTE: b"other"}, "different"), ({NOTE: None}, "missing")):
            with self.subTest(word):
                for rel, body in change.items():
                    self.nf.files[APP].pop(rel) if body is None else self.nf.files[APP].update({rel: body})
                self.assertIn(f"{NOTE} is not of this app, and it is {word} now", er.findings(self.device(), self.new, given["before"]))

    def test_a_new_file_never_replaces_one_of_somebody(self):
        given = self.looked({"static/new.js": b"// of a person\n"})
        with self.assertRaisesRegex(SystemExit, "would replace files that are not of the kept package: static/new.js"):
            self.install(self.folder(), **given)
        self.assertEqual(self.nf.writes(), [])

    def test_the_approval_names_the_files_that_go(self):
        given = self.looked({})
        for removes in (None, [], [*given["approval"]["removes"], NOTE]):
            if removes == given["approval"]["removes"]:
                continue
            with self.subTest(removes), self.assertRaisesRegex(SystemExit, "does not name the files that are deleted"):
                self.install(self.folder(), before=given["before"], approval={**given["approval"], "removes": removes})
            self.assertEqual(self.nf.writes(), [])

    def test_a_file_that_changes_during_the_release_is_not_deleted(self):
        rel = "static/new.js"  # of the new package only: the way back deletes it
        given, folder = self.looked({}), self.folder()
        self.assertEqual(self.install(folder, **given), [])
        real = er.between
        with mock.patch.object(er, "between", lambda *a: (real(*a), self.nf.files[APP].update({rel: b"// changed right now\n"}))[0]):
            with self.assertRaisesRegex(SystemExit, "is not the file that was reviewed"):
                er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder))
        self.assertEqual(self.nf.files[APP][rel], b"// changed right now\n")

    def test_a_release_that_broke_off_leaves_the_files_of_somebody(self):
        for cut in ((6, "half"), (9, "after"), (12, "before")):
            given = self.looked({NOTE: KEEP, OLD_NAME: b"// not of a release\n"})
            folder = self.folder()
            self.nf.cut, self.nf.changes = cut, 0
            with self.subTest(cut), self.assertRaises(LINK):
                self.install(folder, **given)
            self.nf.heal()
            self.assertEqual(er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder)), [], cut)
            self.assertEqual((self.nf.files[APP][NOTE], self.nf.files[APP][OLD_NAME]), (KEEP, b"// not of a release\n"))
            self.nf.files[APP].pop(NOTE), self.nf.files[APP].pop(OLD_NAME)
            self.assert_original(str(cut))

    def test_the_files_of_the_platform_come_and_go_with_the_hook(self):
        given, folder = self.looked({}), self.folder()
        self.assertEqual(list(given["before"]["records"]), ["eplus-twin"])
        self.assertEqual(self.install(folder, **given), [])
        self.assertIn("hooks-update/edge-twin.json", self.device().paths())
        self.assertEqual(er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder)), [])
        self.assertNotIn("hooks-update/edge-twin.json", self.device().paths())

    def test_only_the_proven_file_of_the_platform_is_accepted(self):
        good = json.loads(self.nf_record("edge-twin"))
        for name, files in {"another hook": {"hooks-update/other.json": b"{}"}, "another ending": {"hooks-update/edge-twin.js": b"x"}, "a folder below": {"hooks-update/a/edge-twin.json": json.dumps(good).encode()},
                            "another registration": {"hooks-update/edge-twin.json": json.dumps({**good, "entryPoint": "/hooks/other.js"}).encode()},
                            "no registration": {"hooks-update/edge-twin.json": b"not json"}}.items():
            given, folder = self.looked({}), self.folder()
            self.assertEqual(self.install(folder, **given), [])
            self.nf.files[APP].update(files)
            self.nf.log.clear()
            with self.subTest(name):
                self.assertIn(f"files of nobody: {next(iter(files))}", er.findings(self.device(), self.new, given["before"]))
                with self.assertRaisesRegex(SystemExit, "files of neither package"):
                    er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder))
                self.assertEqual(self.nf.writes(), [])
        # The file of a hook that is not registered is not the platform's.
        given = self.looked({"hooks-update/edge-twin.json": json.dumps(good).encode()})
        app = {**given["before"]["app"]}
        self.assertEqual(er.proven_records(self.device(), app, json.loads((self.new / "app.json").read_text(encoding="utf-8"))), {"hooks-update/eplus-twin.json"})

    def nf_record(self, hook: str) -> bytes:
        self.fresh()
        self.nf.hooks[APP][hook] = next(h for h in json.loads((self.new / "app.json").read_text(encoding="utf-8"))["hooks"] if h["id"] == hook)
        return self.nf.held(APP)[f"hooks-update/{hook}.json"]

    def test_other_rights_or_another_runtime_stop_the_way_back(self):
        for change in ({"runtime": "RUNTIME_PYTHON"}, {"auth": {"apiKey": {"scopes": ["normalgw.hpl.v1.readonly"]}}}):
            given, folder = self.looked({}), self.folder()
            self.assertEqual(self.install(folder, **given), [])
            self.nf.log.clear()
            shown = self.nf.shown
            with self.subTest(change), mock.patch.object(self.nf, "shown", lambda a: {**shown(a), **(change if a == APP else {})}):
                with self.assertRaisesRegex(SystemExit, "runtime or rights"):
                    er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder))
            self.assertEqual(self.nf.writes(), [])

    def test_a_finished_install_whose_hook_can_not_stop_goes_back_after_a_statement(self):
        given, folder = self.looked({}), self.folder()
        self.assertEqual(self.install(folder, **given), [])
        go = lambda said=None: er.back(self.device(), self.old, given["before"], self.new, given["approval"], base.room, Record(folder), said)
        files = dict(self.nf.files[APP])
        with mock.patch.object(deploy_nf, "stop_session", lambda *a, **k: "STATE_ERROR"):
            with self.assertRaisesRegex(SystemExit, "not confirmed.*EDGE_RUNBOOK") as refused:
                go()
            self.assertEqual(self.nf.files[APP], files)
            release = str(refused.exception).split("release ")[-1]
            good = {"by": "a made person", "seen": "the twin server lists no run that works", "run_is_over": True, "release": release, "device": self.nf.url, "at": datetime.now(timezone.utc).isoformat()}
            for name, change in {"nobody": {"by": ""}, "not over": {"run_is_over": "yes"}, "another release": {"release": "0"}, "old": {"at": "2026-01-01T00:00:00+00:00"}, "no zone": {"at": "2026-01-01T00:00:00"}}.items():
                with self.subTest(name), self.assertRaisesRegex(SystemExit, "the statement about the simulation"):
                    go({**good, **change})
                self.assertEqual(self.nf.files[APP], files)
            self.assertEqual(go(good), [])
        self.assert_original()
        self.assertIn("statement", [r["step"] for r in Record(folder).rows[1:]])

    def test_the_plan_for_the_approval(self):
        given, folder = self.looked({NOTE: KEEP}), self.folder()
        (folder / "before.json").write_text(json.dumps(given["before"]), encoding="utf-8")
        said = io.StringIO()
        with redirect_stdout(said):
            self.assertEqual(er.main(["plan", "--package", str(self.new), "--before", str(folder)]), 0)
        self.assertIn(json.dumps({"removes": given["approval"]["removes"]}), said.getvalue())
        self.assertIn(f"keeps {NOTE}, which is not of this app", said.getvalue())
        self.assertEqual(self.nf.writes(), [])


for _name in [n for n in dir(base.RecoveryTests) if n.startswith("test_")]:
    setattr(CleanupTests, _name, None)
del base.RecoveryTests, _name


class DirectDeployTests(unittest.TestCase):
    """deploy_nf.py by itself never replaces an installed app, unless somebody calls the instance disposable and it is one."""

    def run_main(self, *args, counts=("0", "0"), installed=True, url=None):
        with rd.mock_nf() as nf:
            nf.add_app("other", {})
            if installed:
                nf.add_app(APP, {"static/index.html": b"x"})
            real, sent = deploy_nf.api, []

            def api(base_, method, path, *rest, **more):
                if path == "/api/v1/point/layers":  # as Normal Framework 3.10 answers: the count is a text
                    return {"layers": [{"name": "default", "pointCount": "13"}, *({"name": n, "pointCount": c} for n, c in zip(("hpl:bacnet:1", "hpl:modbus:1"), counts))]}
                return real(nf.url, method, path, *rest, **more)
            env = {"NF_TOKEN": nf.token, "NF_USER": "", "NF_PASS": ""}
            with mock.patch.object(deploy_nf, "api", api), mock.patch.object(deploy_nf, "deploy", lambda *a, **k: sent.append(a) or {}), mock.patch.dict(deploy_nf.os.environ, env), \
                    mock.patch.object(sys, "argv", ["deploy_nf.py", "--url", url or nf.url, *args]), redirect_stdout(io.StringIO()):
                try:
                    deploy_nf.main()
                except SystemExit as exc:
                    self.assertIn("REFUSED, nothing was sent", str(exc))
            self.assertEqual(nf.writes(), [])
            return len(sent)

    def test_an_installed_app_is_replaced_by_a_release_only(self):
        self.assertEqual(self.run_main(), 0)
        self.assertEqual(self.run_main(installed=False), 1)

    def test_a_disposable_instance_has_no_equipment_and_is_here(self):
        self.assertEqual(self.run_main("--disposable-instance"), 1)
        self.assertEqual(self.run_main("--disposable-instance", counts=("1", "0")), 0)
        self.assertEqual(self.run_main("--disposable-instance", counts=("0", "3")), 0)
        self.assertEqual(self.run_main("--disposable-instance", counts=("0", None)), 0)
        self.assertEqual(self.run_main("--disposable-instance", counts=()), 0)
        self.assertEqual(self.run_main("--disposable-instance", url="http://192.168.1.50:8090"), 0)


if __name__ == "__main__":
    unittest.main()
