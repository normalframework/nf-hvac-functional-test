"""Optional NF lesson integration tests."""
from __future__ import annotations
import json, shutil, socket, subprocess, sys, tempfile, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from repo_paths import LABS
except ImportError:
    raise unittest.SkipTest("Course checkout not present")
L10 = LABS / "tutorial10"
if not (L10 / "nf_app").is_dir():
    raise unittest.SkipTest("Optional NF lesson not installed")
from boptest_mock import MockBoptest
from nf_test_util import start_nf_mock

def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Lesson10RunnerTests(unittest.TestCase):
    def test_runner_skips_without_services(self):
        import os
        env = {k: v for k, v in os.environ.items() if k != "NF_URL"}
        env["BOPTEST_URL"] = "http://127.0.0.1:9"
        done = subprocess.run([sys.executable, str(L10 / "run_all.py")], env=env,
                              capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("SKIP", done.stdout)


@unittest.skipUnless(shutil.which("node"), "node not installed")
class Lesson10Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mock = MockBoptest().__enter__()
        cls.port = free_port()
        try:
            cls.nf = start_nf_mock(cls.port)
        except RuntimeError as exc:
            cls.mock.__exit__(None, None, None)
            raise AssertionError(str(exc)) from exc

    @classmethod
    def tearDownClass(cls):
        cls.nf.terminate()
        cls.nf.wait(timeout=10)
        cls.mock.__exit__(None, None, None)

    def test_fpt_passes_through_nf_api(self):
        done = subprocess.run([sys.executable, str(L10 / "fpt.py"), "--nf", f"http://127.0.0.1:{self.port}",
                               "--boptest", self.mock.url, "--poll", "0.05"], capture_output=True, text=True, timeout=300)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("10/10 checks passed", done.stdout)
        self.assertIn("evidence tier mocked", done.stdout)
        self.assertTrue(self.mock.sessions and all(s.stopped for s in self.mock.sessions.values()))

    def test_hook_rejects_bad_url_and_unknown_action(self):
        script = ("const h=require(process.argv[1]);(async()=>{for (const a of [{action:'start',boptest_url:'nope'},"
                  "{action:'dance'}]){try{await h({args:a});console.log('NOERROR')}catch(e){console.log('ERR')}}})()")
        done = subprocess.run(["node", "-e", script, str(L10 / "nf_app" / "hooks" / "boptest_twin.js")],
                              capture_output=True, text=True, timeout=60)
        self.assertEqual(done.stdout.split(), ["ERR", "ERR"], done.stderr)

    def test_hook_step_size_fan_and_busy_worker(self):
        script = r"""
const h = require(process.argv[1]); const url = process.argv[2];
const run = (args) => h({ args: { owner: 't', ...args } });
const fails = async (args) => { try { await run(args); return 'no error'; } catch (e) { return e.message; } };
(async () => {
  const out = {};
  out.badStep = await fails({ action: 'start', boptest_url: url, step_s: '30' });
  const first = await run({ action: 'start', boptest_url: url, step_s: '60', heat_sp_c: '19', cool_sp_c: '21' });
  out.start = [first.step_s, first.start_time_s === first.sim_time_s, first.fan];
  const auto = await run({ action: 'step', steps: '5' });
  out.untouched = Object.keys(auto.intervals[0].actual_override_payload).some((k) => k.startsWith('oveFan'));
  out.moved = [auto.sim_time_s - auto.start_time_s, auto.steps];
  await run({ action: 'fan', fan: 'on' });
  const on = await run({ action: 'step' });
  out.on = [on.intervals[0].actual_override_payload.oveFan_u, on.fan];
  await run({ action: 'fan', fan: 'auto' });
  const back = await run({ action: 'step' });
  out.back = [back.intervals[0].actual_override_payload.oveFan_activate, back.fan];
  out.badFan = await fails({ action: 'fan', fan: 'fast' });
  await run({ action: 'stop' });
  out.noSession = await fails({ action: 'fan', fan: 'on' });
  console.log(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });
"""
        hook = str(L10 / "nf_app" / "hooks" / "boptest_twin.js")
        done = subprocess.run(["node", "-e", script, hook, self.mock.url], capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        out = json.loads(done.stdout)
        self.assertIn("step_s must be a whole number", out["badStep"])
        self.assertEqual(out["start"][:2], [60, True])
        self.assertEqual((out["start"][2]["command"], out["start"][2]["power_w"]), ("auto", 0))
        self.assertFalse(out["untouched"], "the fan input was sent although nobody touched the fan")
        self.assertEqual(out["moved"], [300, 5])
        self.assertEqual(out["on"][0], 1)
        self.assertEqual({k: out["on"][1][k] for k in ("command", "on", "override_active", "power_w")},
                         {"command": "on", "on": True, "override_active": True, "power_w": 510.2})
        self.assertEqual((out["back"][0], out["back"][1]["override_active"], out["back"][1]["on"]), (0, False, False))
        self.assertIn("fan must be auto or on", out["badFan"])
        self.assertIn("no BOPTEST session", out["noSession"])

        busy = ("const h=require(process.argv[1]);h({args:{action:'start',boptest_url:process.argv[2],queue_wait_s:'0.1'}})"
                ".then(()=>console.log('started'),(e)=>console.log(e.message))")
        self.mock.busy = True
        try:
            done = subprocess.run(["node", "-e", busy, hook, self.mock.url], capture_output=True, text=True, timeout=60)
        finally:
            self.mock.busy = False
        self.assertIn("worker is busy with another test", done.stdout)
        self.assertTrue(all(s.stopped for s in self.mock.sessions.values()), "a queued test was left behind")

    def test_package_contains_unity_hook_and_bridge(self):
        sys.path.insert(0, str(L10))
        import deploy_nf
        folder = tempfile.TemporaryDirectory()  # results/nf_app may hold the package that somebody is about to install
        self.addCleanup(folder.cleanup)
        out = Path(folder.name) / "package"
        files = {p.relative_to(out).as_posix() for p in deploy_nf.package(out, engine="legacy-boptest")}
        u = deploy_nf.UNITY_DIR
        for rel in (
            "hooks/boptest_twin.js",
            "static/index.html",
            f"static/{u}/index.html",
            f"static/{u}/twin_bar.js",
            f"static/{u}/twin_points.js",
            f"static/{u}/unity_bridge.js",
            f"static/{u}/Build/webgl.wasm.gz",
            "app.json",
        ):
            self.assertIn(rel, files)
        main = (out / "static" / "index.html").read_text(encoding="utf-8")
        self.assertIn(f'url={deploy_nf.UNITY_DIR}/index.html', main)
        html = (out / "static" / u / "index.html").read_text(encoding="utf-8")
        self.assertNotIn("serviceWorker", html)
        self.assertNotIn("unity_bridge_sw.js", html)
        self.assertLess(html.index("twin_points.js"), html.index("unity_bridge.js"))
        self.assertLess(html.index("unity_bridge.js"), html.index("</head>"))
        self.assertLess(html.index("unity_bridge.js"), html.index('webgl.loader.js"'))
        self.assertLess(html.index("twin_points.js"), html.index("twin_bar.js"))
        v = deploy_nf.script_version(out / "static" / u)
        for name in deploy_nf.PAGE_SCRIPTS:
            self.assertIn(f'src="{name}?v={v}"', html)
        build = out / "static" / u / "Build"
        self.assertIn(f"static/{u}/Build/webgl.framework.js", files)
        self.assertNotIn(f"static/{u}/Build/webgl.framework.js.gz", files)
        self.assertNotEqual((build / "webgl.framework.js").read_bytes()[:2], b"\x1f\x8b")
        self.assertIn('frameworkUrl: buildUrl + "/webgl.framework.js"', html)
        self.assertNotIn("webgl.framework.js.gz", html)
        for name in ("webgl.wasm.gz", "webgl.data.gz"):
            self.assertEqual((build / name).read_bytes()[:2], b"\x1f\x8b")
        legacy = L10 / "nf_app" / "app.legacy-boptest.json"
        manifest_files = json.loads(legacy.read_text(encoding="utf-8"))["files"]
        self.assertIn("/static/unity_bridge.js", manifest_files)
        self.assertNotIn("/static/unity_bridge_sw.js", manifest_files)
        tracked = (L10 / "nf_app" / "hooks" / "boptest_twin.js").read_text(encoding="utf-8")
        packaged = (out / "hooks" / "boptest_twin.js").read_text(encoding="utf-8")
        self.assertIn(f"HOOK_REVISION = 'sha256:{deploy_nf.hook_revision(tracked)}'", packaged)
        manifest = json.loads((out / "app.json").read_text(encoding="utf-8"))
        labels = {g["label"] for g in manifest["hooks"][0]["points"]["globalVariables"]}
        self.assertIn("bop_zone_temp_c", labels)
        hook = (L10 / "nf_app" / "hooks" / "boptest_twin.js").read_text(encoding="utf-8")
        for label in labels:
            self.assertIn(label, hook)

    def test_bench_diagram_files(self):
        from xml.etree import ElementTree

        path = L10 / "images" / "bench_architecture.svg"
        self.assertEqual(ElementTree.parse(path).getroot().tag, "{http://www.w3.org/2000/svg}svg")
        svg = path.read_text(encoding="utf-8")
        for word in ("Edge gateway", "BACnet", "JCI FEC", "Windows Firewall", "BOPTEST", "browser"):
            self.assertIn(word, svg)


if __name__ == "__main__":
    unittest.main()
