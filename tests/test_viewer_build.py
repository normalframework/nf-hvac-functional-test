"""Two packagers at the same time build the viewer once, and nobody reinstalls packages that are already right. A made-up viewer, and node."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from repo_paths import COURSE, REPO

L10 = COURSE / "labs" / "tutorial10"
VIEWER = REPO / "energyplus-twin" / "viewer"
BUILD = """import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
appendFileSync(path.join(root, 'builds.log'), `start ${process.pid}\\n`);
await new Promise((r) => setTimeout(r, 1500));
mkdirSync(path.join(root, 'dist'), { recursive: true });
writeFileSync(path.join(root, 'dist', 'index.html'), 'built');
appendFileSync(path.join(root, 'builds.log'), 'end\\n');
"""
ASK = """import sys; from pathlib import Path
sys.path.insert(0, sys.argv[1])
import deploy_nf
deploy_nf.TWIN = Path(sys.argv[2])
print((deploy_nf.ensure_twin_built() / 'index.html').read_text())
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class BuildTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(ignore_cleanup_errors=True)))
        (self.root / "scripts").mkdir()
        (self.root / "scripts" / "build.mjs").write_text(BUILD, encoding="utf-8")

    def ask(self):
        return subprocess.Popen([sys.executable, "-c", ASK, str(L10), str(self.root)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

    def log(self):
        path = self.root / "builds.log"
        return path.read_text().split("\n")[:-1] if path.exists() else []

    def test_four_at_once_build_once(self):
        for p in [self.ask() for _ in range(4)]:
            out, err = p.communicate(timeout=60)
            self.assertEqual((p.returncode, out.strip()[-5:]), (0, "built"), err)
        self.assertEqual(len(self.log()), 2, self.log())  # one start and one end

    def test_a_killed_one_does_not_block_the_next(self):
        first = self.ask()
        for _ in range(200):
            if self.log():
                break
            time.sleep(0.05)
        first.kill()
        first.communicate()
        out, err = self.ask().communicate(timeout=60)
        self.assertEqual(out.strip()[-5:], "built", err)


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class InstallTests(unittest.TestCase):
    """installed(folder) of scripts/build.mjs: are the packages in node_modules the ones of package-lock.json?"""

    def current(self, change=lambda lock, have: None, vite=True, have=True):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            package = lambda v, **more: {"version": v, "integrity": f"sha512-{v}", **more}
            lock = {"node_modules/vite": package("1.0.0"), "node_modules/a": package("2.0.0"), "node_modules/other-system": package("1.0.0", optional=True)}
            real = {k: dict(v) for k, v in lock.items() if not v.get("optional")}
            change(lock, real)
            (root / "node_modules" / "vite").mkdir(parents=True)
            if vite:
                (root / "node_modules" / "vite" / "package.json").write_text("{}")
            (root / "package-lock.json").write_text(json.dumps({"packages": {"": {"name": "x"}, **lock}}))
            if have:
                (root / "node_modules" / ".package-lock.json").write_text(json.dumps({"packages": real}))
            code = "const { installed } = await import(process.argv[1]); console.log(installed(process.argv[2]));"
            return subprocess.run(["node", "--input-type=module", "-e", code, (VIEWER / "scripts" / "build.mjs").as_uri(), str(root)], capture_output=True, text=True, timeout=60, check=True).stdout.strip() == "true"

    def test_when_the_packages_are_right_and_when_not(self):
        self.assertTrue(self.current())
        self.assertFalse(self.current(have=False))
        self.assertFalse(self.current(vite=False))
        self.assertFalse(self.current(lambda lock, have: have.pop("node_modules/a")))
        self.assertFalse(self.current(lambda lock, have: lock["node_modules/a"].update(version="3.0.0", integrity="sha512-3")))
        self.assertFalse(self.current(lambda lock, have: have.update({"node_modules/left": {"version": "1", "integrity": "x"}})))


if __name__ == "__main__":
    unittest.main()
