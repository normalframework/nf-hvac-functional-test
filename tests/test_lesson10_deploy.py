"""Lesson 10 deployer against a small Normal Framework stand-in: retries, stop first, size check, changed files only."""
from __future__ import annotations

import base64
import contextlib
import io
import json
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import APP as EPLUS_APP, COURSE, LABS

sys.path.insert(0, str(LABS / "tutorial10"))

import deploy_nf  # noqa: E402

APP = "/api/v1/apps/energyplus-twin"
STATIC = "/api/v1/apps/static/energyplus-twin/"


class FakeNF(ThreadingHTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.apps = {"energyplus-twin": "STATUS_INSTALLED"}
        self.files, self.log, self.fail, self.cut = {}, [], [], None
        self.url = f"http://127.0.0.1:{self.server_address[1]}"

    @property
    def installed(self):
        return bool(self.apps)

    @installed.setter
    def installed(self, value):
        if value:
            self.apps.setdefault("energyplus-twin", "STATUS_INSTALLED")
        else:
            self.apps.clear()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, code, body=b"{}", head=False):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def handle_any(self):
        nf, method, path = self.server, self.command, self.path.partition("?")[0]
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        nf.log.append((method, path))
        for rule in nf.fail:
            if rule["path"] in path and rule["times"] > 0:
                rule["times"] -= 1
                return self.answer(rule["code"])
        if path == "/api/v1/apps" and method == "GET":
            apps = [{"id": app_id, "status": status} for app_id, status in nf.apps.items()]
            return self.answer(200, json.dumps({"applications": apps}).encode())
        if path == "/api/v1/apps" and method == "POST":
            body = json.loads(raw) if raw else {}
            app_id = deploy_nf.nf_slug_from_name(body.get("name", body.get("id", "")))
            nf.apps[app_id] = "STATUS_INSTALLED"
            return self.answer(200)
        if path == APP + "/hooks/eplus-twin" and method == "POST":
            nf.stop = json.loads(raw)
            return self.answer(200, b'{"pid": "5"}')
        if path == APP + "/hooks/eplus-twin/runs":
            return self.answer(200, b'{"runs": [{"pid": "5", "state": "STATE_SUCCESS"}]}')
        if path.startswith(APP + "/files/"):
            rel = path[len(APP + "/files/"):]
            if method == "DELETE":
                return self.answer(200 if nf.files.pop(rel, None) is not None else 404)
            nf.files[rel] = base64.b64decode(json.loads(raw))
            return self.answer(200)
        if path.startswith("/api/v1/apps/") and method == "DELETE":
            rest = path.split("/api/v1/apps/", 1)[1]
            if "/" not in rest and nf.apps.pop(rest, None) is not None:
                return self.answer(200)
            if "/" not in rest:
                return self.answer(404)
        if path.startswith("/api/v1/apps/static/") and method in ("GET", "HEAD"):
            suffix = path.split("/api/v1/apps/static/", 1)[1]
            rel = suffix.split("/", 1)[1] if "/" in suffix else suffix
            body = nf.files.get("static/" + rel)
            if body is not None and path.endswith(nf.cut or "\0"):
                body = body[:-1]
            return self.answer(404) if body is None else self.answer(200, body, method == "HEAD")
        return self.answer(200)

    do_GET = do_POST = do_PATCH = do_DELETE = do_HEAD = handle_any


class DeployTests(unittest.TestCase):
    def setUp(self):
        self.nf = FakeNF()
        threading.Thread(target=self.nf.serve_forever, daemon=True).start()
        self.addCleanup(self.nf.server_close)
        self.addCleanup(self.nf.shutdown)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        out = Path(tmp.name)
        self.files = {"hooks/eplus_twin.js": b"hook", "static/index.html": b"page"}

        def package(**_kwargs):
            self.package_options = _kwargs
            for rel, body in self.files.items():
                (out / rel).parent.mkdir(parents=True, exist_ok=True)
                (out / rel).write_bytes(body)
            (out / "app.json").write_bytes((deploy_nf.APP_DIR / "app.json").read_bytes())
            return [out / rel for rel in self.files] + [out / "app.json"]

        for name, value in (("OUT", out), ("package", package), ("RETRY_S", 0)):
            patch = mock.patch.object(deploy_nf, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def deploy(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return deploy_nf.deploy(self.nf.url)

    def test_stops_the_session_before_it_uploads_and_restarts(self):
        self.nf.files["static/unity_bridge_sw.js"] = b"old"
        out = self.deploy()
        steps = [(m, p) for m, p in self.nf.log if m != "GET" and m != "HEAD"]
        self.assertEqual(steps[0], ("POST", APP + "/hooks/eplus-twin"))
        self.assertEqual(self.nf.stop, {"action": "stop", "takeover": "true"})
        self.assertIn(("POST", APP + "/hooks"), steps)
        self.assertEqual(steps[-1], ("PATCH", APP + "/restart"))
        self.assertEqual((out["files_uploaded"], out["session_stop"]), (2, "STATE_SUCCESS"))
        self.assertEqual(out["old_files_removed"], ["static/unity_bridge_sw.js"])

    def test_a_redeploy_uploads_only_what_changed_and_drops_old_files(self):
        self.deploy()
        self.files["hooks/eplus_twin.js"] = b"new hook"
        del self.files["static/index.html"]
        self.nf.log.clear()
        out = self.deploy()
        self.assertEqual((out["files_uploaded"], out["files_unchanged"], out["old_files_removed"]), (1, 0, ["static/index.html"]))
        self.assertEqual(self.nf.files["hooks/eplus_twin.js"], b"new hook")
        self.assertEqual(self.deploy()["files_uploaded"], 0)

    def test_short_errors_are_retried_and_lasting_ones_are_not_hidden(self):
        self.nf.fail = [{"path": "index.html", "code": 403, "times": 2}, {"path": "/restart", "code": 503, "times": 1}]
        self.assertEqual(self.deploy()["files_uploaded"], 2)
        self.nf.fail = [{"path": "/files/hooks", "code": 403, "times": 99}]
        self.files["hooks/eplus_twin.js"] = b"hook 2"
        with self.assertRaises(deploy_nf.urllib.error.HTTPError):
            self.deploy()
        self.assertEqual(json.loads(self.nf.files[deploy_nf.MANIFEST]), {}, "the file list must not outlive a broken deploy")
        self.nf.fail = []
        self.assertEqual(self.deploy()["files_uploaded"], 2)

    def test_a_short_file_stops_the_deploy(self):
        self.nf.cut = "index.html"
        with self.assertRaisesRegex(SystemExit, "index.html with 3 bytes, expected 4"):
            self.deploy()
        self.assertNotIn(("PATCH", APP + "/restart"), self.nf.log)

    def test_a_first_install_and_a_hook_that_cannot_stop_do_not_block(self):
        self.nf.apps.clear()
        out = self.deploy()
        self.assertEqual(out["session_stop"], "installed")
        self.assertIn("energyplus-twin", self.nf.apps)
        self.assertEqual(out["app_id"], "energyplus-twin")
        self.nf.fail = [{"path": APP + "/hooks/eplus-twin", "code": 500, "times": 3}]
        self.assertIn("not stopped", self.deploy()["session_stop"])

    def test_a_fresh_install_uses_energyplus_twin_not_a_slug_from_the_old_display_name(self):
        self.nf.apps.clear()
        manifest = json.loads((deploy_nf.APP_DIR / "app.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "energyplus-twin")
        out = self.deploy()
        self.assertEqual(out["app_id"], "energyplus-twin")
        self.assertEqual(set(self.nf.apps), {"energyplus-twin"})
        self.nf.apps.clear()
        self.nf.apps["energyplus-digital-twin"] = "STATUS_INSTALLED"
        self.nf.apps["boptest-twin"] = "STATUS_INSTALLED"
        self.nf.apps["unrelated"] = "STATUS_INSTALLED"
        self.nf.files["static/twin_config.json"] = b'{"twin":"http://saved:5010"}'
        out = self.deploy()
        self.assertEqual(out["app_id"], "energyplus-twin")
        self.assertEqual(set(self.nf.apps), {"energyplus-twin", "energyplus-digital-twin", "boptest-twin", "unrelated"})
        self.assertFalse(any(m == "DELETE" and p.count("/") == 4 for m, p in self.nf.log))

    def test_existing_settings_are_preserved_verbatim_without_flags(self):
        saved = {"twin": "http://saved:5010", "future": {"mode": "test"},
                 "bindings": [{"id": "zone_temp", "real_point": "ai.1", "future": 42}]}
        self.nf.files["static/twin_config.json"] = json.dumps(saved).encode()
        self.deploy()
        self.assertEqual(self.package_options["settings"], saved)

    def test_unreadable_settings_abort_before_mutation(self):
        self.nf.files["static/twin_config.json"] = b"broken json"
        with self.assertRaises(ValueError):
            self.deploy()
        self.assertTrue(all(m in ("GET", "HEAD") for m, _ in self.nf.log))
        self.nf.log.clear()
        self.nf.fail = [{"path": "twin_config.json", "code": 503, "times": 3}]
        with self.assertRaises(deploy_nf.urllib.error.HTTPError):
            self.deploy()
        self.assertTrue(all(m in ("GET", "HEAD") for m, _ in self.nf.log))
    def test_the_description_names_what_is_deployed(self):
        manifest = json.loads((deploy_nf.APP_DIR / "app.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "energyplus-twin")
        self.assertEqual(manifest["id"], "energyplus-twin")
        text = manifest["description"]
        self.assertIn("EnergyPlus", text)
        self.assertNotIn("BOPTEST", text)
        self.assertNotIn("Unity", text)


class TwinViewerBuildTests(unittest.TestCase):
    def test_stale_dist_detects_newer_viewer_sources(self):
        dist = deploy_nf.TWIN / "dist"
        index = dist / "index.html"
        if not index.is_file():
            self.skipTest("energyplus-twin/viewer/dist missing (run npm run build once)")
        import os

        # An older copy of the build, and not a newer source: a test beside this one may be packaging these files.
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "index.html"
            copy.write_bytes(index.read_bytes())
            newest = deploy_nf._viewer_source_mtime()
            os.utime(copy, (newest + 1, newest + 1))
            self.assertFalse(deploy_nf.twin_viewer_dist_stale(Path(tmp)))
            os.utime(copy, (newest - 120, newest - 120))
            self.assertTrue(deploy_nf.twin_viewer_dist_stale(Path(tmp)))


class PointSettingsTests(unittest.TestCase):
    def test_an_earlier_file_keeps_its_points_and_new_flags_add_to_them(self):
        old = {"twin": "http://x:5010", "zoneTemp": "ai.1", "heatRelay": "bo.1"}
        out = deploy_nf.point_settings(old, {"ductTemp": "av.2"})
        self.assertEqual(out["twin"], "http://x:5010")
        self.assertEqual({b["id"]: b["real_point"] for b in out["bindings"]},
                         {"zone_temp": "ai.1", "heat_call": "bo.1", "supply_air_temp": "av.2"})
        self.assertNotIn("zoneTemp", out)
        self.assertEqual(deploy_nf.point_settings(out, {}), out, "a plain redeploy changes nothing")

    def test_a_bindings_file_fills_in_and_flags_win(self):
        template = json.loads((ROOT / "energyplus-twin/bindings/house_bindings.json").read_text(encoding="utf-8"))
        self.assertEqual(deploy_nf.point_settings({}, {}, template)["bindings"], [], "the example is not wired")
        template["bindings"][0].update(real_point="ZN-T", real_unit="degF")
        out = deploy_nf.point_settings({}, {}, template)
        self.assertEqual(out["bindings"], [{"id": "zone_temp", "real_point": "ZN-T", "real_unit": "degF"}])
        self.assertEqual(deploy_nf.point_settings({}, {"zoneTemp": "ai.9"}, template)["bindings"], [{"id": "zone_temp", "real_point": "ai.9"}])
        self.assertEqual(deploy_nf.point_settings(out, {"zoneTemp": ""})["bindings"], [])


if __name__ == "__main__":
    unittest.main()
