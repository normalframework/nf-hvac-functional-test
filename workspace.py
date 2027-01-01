"""Build a disposable workspace from a pinned simulator and tracked NF sources."""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
CORE = "https://github.com/bbartling/open-building-twin.git"
LESSON = Path("demystifying-modelica-boptest-cdl/labs/tutorial10")


def run(where, *args):
    subprocess.run(args, cwd=where, check=True)


def prepare(dest: Path, source: str):
    rev = (ROOT / "core.lock").read_text().strip()
    if not re.fullmatch("[0-9a-f]{40}", rev):
        raise SystemExit("core.lock must contain a full Git commit ID")
    dest.mkdir(parents=True, exist_ok=False)
    run(dest, "git", "init", "-q")
    run(dest, "git", "fetch", "--quiet", "--depth=1", "--no-tags", source, rev)
    run(dest, "git", "checkout", "--quiet", "--detach", rev)
    files = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "app", "platform", "tests"], cwd=ROOT
    ).decode().split("\0")
    bases = {"app": dest / LESSON, "tests": dest / "tests", "platform": dest}
    for name in filter(None, files):
        src = ROOT / name
        base, *tail = Path(name).parts
        out = bases[base].joinpath(*tail)
        if src.is_symlink() or not src.is_file() or not out.resolve().is_relative_to(dest):
            raise SystemExit(f"Invalid workspace input {name}")
        if out.exists() and name != "app/README.md":
            raise SystemExit(f"Core already owns {name}. Review the dependency before upgrading.")
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, out)
    print("Prepared", dest / LESSON)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dest", type=Path, help="new, disposable folder")
    parser.add_argument("--core", type=Path, help="local Git repository containing the pinned revision")
    parser.add_argument("--check", action="store_true", help="run offline integration tests and package")
    options = parser.parse_args()
    dest = options.dest.resolve()
    prepare(dest, options.core.resolve().as_uri() if options.core else CORE)
    if options.check:
        viewer = dest / "energyplus-twin/viewer"
        npm = shutil.which("npm")
        if not npm:
            raise SystemExit("Install Node.js and npm")
        for args in (["ci"], ["test"], ["run", "build"]):
            run(viewer, npm, *args)
        run(dest / LESSON, sys.executable, "deploy_nf.py", "--engine", "energyplus", "--package-only",
            "--out", dest / "package")
        run(dest / LESSON, sys.executable, "deploy_nf.py", "--package-only", "--shadow-only", "--bindings", dest / "tests" / "made_points.json",
            "--out", dest / "package-watch-only")
        modules = sorted(p.stem for p in (ROOT / "tests").glob("test_*.py") if (dest / "tests" / p.name).exists())
        if not modules:
            raise SystemExit("Missing platform tests")
        run(dest / "tests", sys.executable, "-m", "unittest", "-v", *modules,
            "test_platform_boundary", "test_twin_js", "test_run_all")


if __name__ == "__main__":
    main()
