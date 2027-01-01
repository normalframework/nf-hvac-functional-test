"""Edge deployment preflight and the local rehearsal of install, failure and rollback against a disposable mock on loopback."""
from __future__ import annotations

import contextlib
import copy
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import LABS  # noqa: E402

sys.path.insert(0, str(LABS / "tutorial10"))

import deploy_nf  # noqa: E402
import rehearse_deploy as rd  # noqa: E402

GOOD = {
    "architecture": "aarch64", "disk_free_mb": 4000, "mem_available_mb": 400, "swap_total_mb": 1024, "swap_used_mb": 10,
    "raspberry_pi": True, "throttled": "throttled=0x0", "temperature_c": 48.0, "clock_synchronised": True,
    "app": {"installed": True, "version": "abc", "backup_version": "abc"}, "listening": {"8090": "normalframework"},
    "twin": {"reachable": True, "ok": True, "version": "0.2.0"}, "expected_twin_version": "0.2.0",
}


def verdicts(**changes):
    facts = copy.deepcopy(GOOD)
    facts.update(changes)
    return {c["check"]: c["result"] for c in rd.preflight(facts)}


class PreflightTests(unittest.TestCase):
    def test_a_healthy_device_passes_every_check(self):
        self.assertEqual(set(verdicts().values()), {"pass"})
        self.assertEqual(len(verdicts()), 10)

    def test_an_unknown_fact_is_a_stop(self):
        self.assertEqual(set(c["result"] for c in rd.preflight({})), {"stop"})
        for key in GOOD:
            facts = {k: v for k, v in GOOD.items() if k != key}
            self.assertIn("stop", [c["result"] for c in rd.preflight(facts)], key)
        self.assertEqual(verdicts(mem_available_mb="plenty")["memory"], "stop")
        self.assertEqual(verdicts(clock_synchronised="yes")["clock"], "stop")

    def test_limits(self):
        for mb, want in ((119, "stop"), (120, "warn"), (179, "warn"), (180, "pass")):
            self.assertEqual(verdicts(mem_available_mb=mb)["memory"], want, mb)
        for mb, want in ((199, "stop"), (200, "warn"), (500, "pass")):
            self.assertEqual(verdicts(disk_free_mb=mb)["disk"], want, mb)
        for used, want in ((0, "pass"), (600, "warn"), (1000, "stop")):
            self.assertEqual(verdicts(swap_used_mb=used)["swap"], want, used)
        self.assertEqual(verdicts(swap_total_mb=0, swap_used_mb=0)["swap"], "warn")
        for c, want in ((69, "pass"), (70, "warn"), (80, "stop")):
            self.assertEqual(verdicts(temperature_c=c)["temperature"], want, c)
        self.assertEqual(verdicts(architecture="armv7l")["architecture"], "warn")
        self.assertEqual(verdicts(architecture="mips")["architecture"], "stop")
        self.assertEqual(verdicts(clock_synchronised=False)["clock"], "stop")

    def test_every_raspberry_pi_throttle_bit(self):
        for bit, want in ((0, "stop"), (1, "stop"), (2, "stop"), (3, "stop"), (16, "warn"), (17, "warn"), (18, "warn"), (19, "warn")):
            self.assertEqual(verdicts(throttled=hex(1 << bit))["throttling"], want, bit)
        reason = next(c["reason"] for c in rd.preflight({**GOOD, "throttled": "throttled=0x50005"}) if c["check"] == "throttling")
        for words in ("now: undervoltage, currently throttled", "since boot: undervoltage, throttling"):
            self.assertIn(words, reason)
        self.assertEqual(verdicts(throttled="0x20")["throttling"], "stop", "an unknown bit is not a pass")
        self.assertEqual(verdicts(raspberry_pi=False, throttled=None)["throttling"], "pass")
        self.assertEqual(verdicts(raspberry_pi=None)["throttling"], "stop")

    def test_application_port_and_twin(self):
        self.assertEqual(verdicts(app={"installed": False})["application"], "pass")
        self.assertEqual(verdicts(app={"installed": True, "version": "abc"})["application"], "stop")
        self.assertEqual(verdicts(app={"installed": True, "version": "abc", "backup_version": "old"})["application"], "stop")
        self.assertEqual(verdicts(listening={"8090": "nginx"})["port"], "stop")
        self.assertEqual(verdicts(listening={})["port"], "stop")
        self.assertEqual(verdicts(twin={"reachable": False})["twin"], "stop")
        self.assertEqual(verdicts(twin={"reachable": True, "ok": False, "version": "0.2.0"})["twin"], "stop")
        self.assertEqual(verdicts(twin={"reachable": True, "ok": True, "version": "0.1.0"})["twin"], "stop")

    def test_the_command_line_reads_a_file_and_exits_2_on_a_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "facts.json"
            for facts, code in ((GOOD, 0), ({**GOOD, "mem_available_mb": 50}, 2)):
                path.write_text(json.dumps(facts), encoding="utf-8")
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    self.assertEqual(rd.main(["preflight", str(path)]), code)
                self.assertIn("memory", out.getvalue())


class ScanTests(unittest.TestCase):
    def test_secrets_private_addresses_and_local_paths_are_found_and_not_echoed(self):
        planted = {
            "a.js": "fetch('http://192.168.7.20:5010')", "b.json": '{"x":"C:\\\\Users\\\\someone\\\\x"}', "c.js": "/home/someone/repo/x",
            "d.txt": "Authorization: Bearer abcdefghijklmnop123456", "e.pem": "-----BEGIN PRIVATE KEY-----", "f.js.map": "{}",
            "g.js": "http://user:hunter22@host.example/",
        }
        with tempfile.TemporaryDirectory() as tmp:
            for name, text in planted.items():
                (Path(tmp) / name).write_text(text, encoding="utf-8")
            (Path(tmp) / "ok.js").write_text("http://127.0.0.1:8090 http://twin.example:5010 v10.0.0 http://<PC>:5000", encoding="utf-8")
            found = rd.scan_package(Path(tmp))
        self.assertEqual({f.split(":")[0] for f in found}, set(planted))
        self.assertNotIn("hunter22", " ".join(found))

    def test_only_the_published_example_address_is_let_through(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "hint.js").write_text("e.g. http://192.168.1.50:5010", encoding="utf-8")
            self.assertEqual(rd.scan_package(Path(tmp)), [])
            (Path(tmp) / "hint.js").write_text("e.g. http://192.168.1.50:5010 and http://192.168.1.51:5010", encoding="utf-8")
            self.assertEqual(rd.scan_package(Path(tmp)), ["hint.js: private address"])

    def own(self, root: Path, twin="http://192.168.7.20:5010") -> dict:
        """The three places of the address, written by the packager itself."""
        settings = {"twin": twin, "bindings": [{"id": "zone_temp", "real_point": "ROOM", "real_unit": "F"}]}
        for folder in ("hooks", "static/site"):
            (root / folder).mkdir(parents=True)
        hook = root / "hooks" / "edge_twin.js"
        hook.write_bytes((rd.deploy_nf.APP_DIR / "hooks" / "edge_twin.js").read_bytes())
        rd.deploy_nf.bundle_edge(hook, settings, shadow_only=True)
        (root / "static" / "twin_config.json").write_text(json.dumps(settings, indent=1), encoding="utf-8")
        (root / "static" / "site" / "site.json").write_text(json.dumps({"twin": twin}) + "\n", encoding="utf-8", newline="\n")
        return settings

    def test_the_address_of_its_own_twin_server_is_let_through_only_where_the_packager_puts_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.own(root)
            self.assertEqual(len(rd.scan_package(root)), 3)
            self.assertEqual(rd.scan_package(root, own_twin=True), [])
            for rel in ("hooks/edge_twin.js", "static/site/site.json", "static/twin_config.json"):
                whole = (root / rel).read_bytes()
                for more in (b"\n// http://192.168.7.20:5010", b"\n// http://192.168.7.21:5010"):  # the same address once more, and another one
                    (root / rel).write_bytes(whole + more)
                    self.assertIn(f"{rel}: private address", rd.scan_package(root, own_twin=True))
                (root / rel).write_bytes(whole.replace(b"192.168.7.20", b"192.168.7.21"))
                self.assertIn("private address", " ".join(rd.scan_package(root, own_twin=True)), rel)
                (root / rel).write_bytes(whole)
            (root / "static" / "page.js").write_text("fetch('http://192.168.7.20:5010')", encoding="utf-8")
            self.assertEqual(rd.scan_package(root, own_twin=True), ["static/page.js: private address"])

    def test_an_address_with_a_password_is_never_its_own_twin_server(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.own(Path(tmp), "http://user:hunter22@192.168.7.20:5010")
            self.assertEqual(len(rd.scan_package(Path(tmp), own_twin=True)), 6)


def small_package(out: Path, version: str) -> Path:
    files = {
        "app.json": (deploy_nf.APP_DIR / "app.json").read_bytes(), "hooks/eplus_twin.js": f"// {version}\n".encode(),
        "static/index.html": f'<script src="./assets/app-{version}.js"></script>'.encode(),
        f"static/assets/app-{version}.js": f"console.log('{version}')".encode(), "static/twin_config.json": b"{}\n",
    }
    for rel, body in files.items():
        (out / rel).parent.mkdir(parents=True, exist_ok=True)
        (out / rel).write_bytes(body)
    return out


class DeployerTests(unittest.TestCase):
    """deploy_nf.py against the double: content is checked, stale files survive no stopped deploy, embed/ stays at home."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.old, self.new = small_package(self.tmp / "old", "v1"), small_package(self.tmp / "new", "v2")
        context = rd.mock_nf()
        self.nf = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        self.files = lambda: self.nf.files["energyplus-twin"]

    def install(self, package):
        with contextlib.redirect_stdout(io.StringIO()) as self.said:
            return rd.install(self.nf, package)

    def test_a_damaged_file_of_the_same_size_is_found_and_sent_again(self):
        self.install(self.old)
        good = self.files()["static/index.html"]
        self.files()["static/index.html"] = b"#" * len(good)
        out = self.install(self.old)
        self.assertEqual((out["files_uploaded"], self.files()["static/index.html"]), (1, good))

    def test_a_file_that_stays_damaged_stops_the_deploy(self):
        self.nf.corrupt = "static/index.html"
        with self.assertRaisesRegex(SystemExit, "index.html with other content of the same size"):
            self.install(self.old)
        self.assertNotIn(("PATCH", "/api/v1/apps/energyplus-twin/restart"), self.nf.log)

    def test_without_the_content_the_size_is_compared_and_that_is_said(self):
        self.install(self.old)
        self.nf.no_content = True
        out = self.install(self.old)
        self.assertEqual(out["files_uploaded"], 0)
        self.assertIn("static/index.html", out["checked_by_size_only"])
        self.assertIn("by size only", self.said.getvalue())

    def test_the_next_deploy_after_a_stopped_one_removes_its_own_stale_files_only(self):
        self.install(self.old)
        self.files()["static/site-notes.txt"] = b"put there by a person"
        self.nf.die_after, self.nf.uploads = 3, 0
        with self.assertRaises(OSError):
            self.install(self.new)
        self.nf.heal()
        self.install(self.new)
        self.assertNotIn("static/assets/app-v1.js", self.files())
        self.assertEqual(self.files()["static/site-notes.txt"], b"put there by a person")
        self.assertNotIn(deploy_nf.OWNED, self.files())

    def test_a_file_that_could_not_be_deleted_is_remembered(self):
        self.install(self.old)
        self.nf.keep = "static/assets/app-v1.js"
        self.install(self.new)
        self.assertIn(self.nf.keep, json.loads(self.files()[deploy_nf.OWNED]))
        self.nf.keep = None
        self.install(self.new)
        self.assertNotIn("static/assets/app-v1.js", self.files())
        self.assertNotIn(deploy_nf.OWNED, self.files())

    def test_the_embed_library_is_not_packaged_and_a_page_that_names_it_is_reported(self):
        dist = self.tmp / "dist"
        (dist / "embed").mkdir(parents=True)
        (dist / "index.html").write_text("<p>page</p>", encoding="utf-8")
        (dist / "embed" / "house-viewer.js").write_text("export {}", encoding="utf-8")
        with mock.patch.object(deploy_nf, "ensure_twin_built", lambda read_only=False: dist):
            deploy_nf.package(self.tmp / "out")
        self.assertFalse((self.tmp / "out" / "static" / "embed").exists())
        self.assertEqual(rd.left_out_references(self.tmp / "out"), [])
        (self.tmp / "out" / "static" / "app.js").write_text("import('./embed/house-viewer.js')", encoding="utf-8")
        self.assertEqual(rd.left_out_references(self.tmp / "out"), ["static/app.js"])


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.old, self.new = small_package(self.tmp / "old", "v1"), small_package(self.tmp / "new", "v2")

    def test_install_failures_and_rollback(self):
        report = rd.rehearse(self.old, self.new)
        failed = [s for s in report["steps"] if not s["ok"]]
        self.assertEqual(failed, [], failed)
        names = [s["step"] for s in report["steps"]]
        for wanted in ("first install beside another app", "upgrade", "second run", "rollback", "the mock dies halfway",
                       "disk full", "wrong token", "a file differs"):
            self.assertIn(wanted, names)

    def test_the_mock_listens_on_loopback_and_never_on_the_twin_port(self):
        with rd.mock_nf() as nf:
            self.assertEqual(nf.server_address[0], "127.0.0.1")
            self.assertNotEqual(nf.server_address[1], 5010)

    def test_the_real_token_of_the_environment_is_not_used(self):
        with mock.patch.dict("os.environ", {"NF_TOKEN": "from-the-environment", "NF_URL": "http://device.example:8090"}):
            with mock.patch.object(deploy_nf, "request", wraps=deploy_nf.request) as sent:
                rd.rehearse(self.old, self.new)
        self.assertTrue(sent.call_args_list)
        for call in sent.call_args_list:
            self.assertTrue(call.args[0].startswith("http://127.0.0.1:"), call.args[0])
            self.assertNotIn("from-the-environment", call.args)

    def test_a_retained_package_is_restored_as_it_is_with_every_file_sent_again(self):
        with rd.mock_nf() as nf:
            deploy_nf.deploy(nf.url, nf.token, from_dir=self.old)
            before = nf.snapshot("energyplus-twin")
            deploy_nf.deploy(nf.url, nf.token, from_dir=self.new)
            nf.files["energyplus-twin"]["static/index.html"] = b"x" * len((self.old / "static/index.html").read_bytes())
            out = deploy_nf.deploy(nf.url, nf.token, from_dir=self.old, replaces=self.new)
            self.assertEqual(out["files_unchanged"], 0)
            self.assertEqual(nf.snapshot("energyplus-twin"), before)

    def test_a_retained_package_takes_no_new_settings(self):
        with self.assertRaisesRegex(SystemExit, "settings"):
            deploy_nf.deploy("http://127.0.0.1:9", from_dir=self.old, settings={"twin": "http://twin.example:5010"})


if __name__ == "__main__":
    unittest.main()
