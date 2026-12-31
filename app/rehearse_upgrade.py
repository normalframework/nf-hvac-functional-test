"""Rehearse the upgrade of a twin server together with its page on the edge device, and the way back. Nothing real is touched.

  python rehearse_upgrade.py contract old-openapi.json new-openapi.json
  python rehearse_upgrade.py pair --old-image <installed> --new-image <proposed> --old-package <kept folder> --new-package <folder> --out <new folder>

`contract` compares what two servers offer, for each feature of the page. `pair` starts both images in containers and volumes of its own with a
random name, on free ports of 127.0.0.1, and installs both packages on a test double of Normal Framework. It removes only what it made. The
images are read and never changed. Needs Docker. The verdict is "ready for a person to decide" or "refused"; it never installs anything.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE))
import deploy_nf  # noqa: E402
import rehearse_deploy as edge  # noqa: E402

NEEDS = REPO / "energyplus-twin" / "viewer" / "src" / "lib" / "needs.json"
APP_DIR = "/app/energyplus-twin"
OWNED = "twin-rehearsal"  # start of every name that this script makes
EDGE_ORIGIN = "http://edge-gateway.example:8090"  # made; the real one goes into TWIN_CORS
KEEP = ("live", "models", "gl14")  # an old page must still have these with the new server, and a new page with the old one


# --- what two servers offer -----------------------------------------------------------------------
def _calls(doc: dict) -> dict[str, dict]:
    plain = lambda p: re.sub(r"\{[^}]+\}", "{}", p)
    return {f"{m.upper()} {plain(p)}": op for p, ops in doc.get("paths", {}).items() for m, op in ops.items() if m in ("get", "post", "put", "patch", "delete")}


def _body(doc: dict, op: dict) -> dict:
    schema = op.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {})
    options = [schema, *schema.get("anyOf", ())]
    for s in options:
        if "$ref" in s:
            s = doc["components"]["schemas"][s["$ref"].rsplit("/", 1)[1]]
        if "properties" in s:
            types = {n: json.dumps({k: p[k] for k in ("type", "enum", "const", "anyOf", "format") if k in p}, sort_keys=True) for n, p in s["properties"].items() if isinstance(p, dict)}
            return {"fields": set(s["properties"]), "types": types, "required": set(s.get("required", ())), "closed": s.get("additionalProperties") is False}
    return {"fields": set(), "types": {}, "required": set(), "closed": False}


def contract(old: dict, new: dict, needs: dict[str, list[str]] | None = None) -> dict:
    """Calls that went away or ask for more, and which feature of the page works with which server."""
    needs = needs or json.loads(NEEDS.read_text(encoding="utf-8"))
    a, b = _calls(old), _calls(new)
    plain = lambda c: re.sub(r"\{[^}]+\}", "{}", c)
    asked = {plain(call) for calls in needs.values() for call in calls}
    stricter, newer = [], []
    for name in sorted(set(a) & set(b)):
        x, y = _body(old, a[name]), _body(new, b[name])
        more, gone = sorted(y["required"] - x["required"]), sorted(x["fields"] - y["fields"]) if y["closed"] else []
        other = sorted(n for n in x["types"].keys() & y["types"].keys() if x["types"][n] != y["types"][n])
        if more or gone:
            stricter.append({"call": name, "now_required": more, "no_longer_accepted": gone})
        added = sorted(y["fields"] - x["fields"]) if x["closed"] else []
        if other or (added and name in asked):
            newer.append({"call": name, "unknown_to_the_installed_server": added if name in asked else [], "other_values": other})
    return {"old_version": old.get("info", {}).get("version"), "new_version": new.get("info", {}).get("version"), "old_paths": len(old.get("paths", {})), "new_paths": len(new.get("paths", {})),
            "removed": sorted(set(a) - set(b)), "added": sorted(set(b) - set(a)), "stricter": stricter, "bodies_to_read": newer,
            "features": {f: {"missing_in_old": [c for c in calls if plain(c) not in a], "missing_in_new": [c for c in calls if plain(c) not in b]} for f, calls in needs.items()}}


def pairs(c: dict) -> list[dict]:
    """The four combinations that an upgrade can pass through. `ok` means that the pages in KEEP work; the others say why they are closed."""
    lost = lambda side: sorted(f for f, m in c["features"].items() if m[side])
    old_page = not c["removed"] and not c["stricter"]
    unknown = [b for b in c["bodies_to_read"] if b["unknown_to_the_installed_server"]]
    rows = [{"page": "installed", "server": "installed", "ok": True, "closed": [], "why": "as it is now"},
            {"page": "installed", "server": "proposed", "ok": old_page, "closed": [], "why": "no call went away or asks for more" if old_page else "calls went away or ask for more: " + ", ".join([*c["removed"], *(s["call"] for s in c["stricter"])])},
            {"page": "proposed", "server": "installed", "ok": not set(lost("missing_in_old")) & set(KEEP), "closed": lost("missing_in_old"), "why": "pages without data are closed and name the missing calls" + (". The installed server refuses a new field in: " + ", ".join(b["call"] for b in unknown) if unknown else "")},
            {"page": "proposed", "server": "proposed", "ok": not lost("missing_in_new"), "closed": lost("missing_in_new"), "why": "every page has its calls" if not lost("missing_in_new") else "calls are missing"}]
    return rows


# --- the decision ---------------------------------------------------------------------------------
GATES = {
    "kept_package": "a kept package folder that equals the installed one, file by file",
    "package_scan": "a proposed package without tokens, private addresses or local paths",
    "server_backup": "a copy of the data and of the edited model of the installed server",
    "restore_proof": "that copy started once with the installed image, with the same models and runs",
    "upgrade_proof": "the proposed server started once on a copy, with the same models and runs",
    "origin": "the page of the edge device may steer the proposed server, and a page from elsewhere may not",
    "compatible": "a page and a server that work together at every step of the upgrade",
    "page_rollback": "a rollback of the page, also after an interrupted install",
    "settings_kept": "the point bindings and settings of the installed page, carried into the proposed package",
    "completed": "a rehearsal that reached its end",
}


def verdict(facts: dict) -> dict:
    """Refused unless every gate is proven. Something that was not looked at is not proven."""
    open_ = [text for key, text in GATES.items() if facts.get(key) is not True]
    return {"decision": "refused" if open_ else "ready for a person to decide", "missing": open_}


# --- containers of our own ------------------------------------------------------------------------
def docker(*args: str, stdin: bytes | None = None) -> str:
    done = subprocess.run(["docker", *args], capture_output=True, input=stdin)
    if done.returncode:
        raise RuntimeError(f"docker {args[0]} failed: {done.stderr.decode(errors='replace').strip()[:600]}")
    return done.stdout.decode(errors="replace")


class Lab:
    """Remembers what it made, and removes that and nothing else."""

    def __init__(self):
        self.stamp, self.containers, self.volumes = uuid.uuid4().hex[:10], [], []

    def name(self, what: str) -> str:
        return f"{OWNED}-{self.stamp}-{what}"

    def volume(self, what: str) -> str:
        name = self.name(what)
        docker("volume", "create", name)
        self.volumes.append(name)
        return name

    def create(self, what: str, image: str, volume: str, *more: str, command: tuple[str, ...] = ()) -> str:
        name = self.name(what)
        self.containers.append(name)
        docker("create", "--name", name, "--pull", "never", "-p", "127.0.0.1::5010", "-v", f"{volume}:/data", *more, image, *command)
        return name

    def start(self, name: str) -> str:
        docker("start", name)
        base = "http://" + docker("port", name, "5010/tcp").split()[0]
        for _ in range(120):
            with contextlib.suppress(OSError):
                if ask(base, "/health")["ok"]:
                    return base
            time.sleep(0.5)
        raise RuntimeError("the server did not become healthy: " + subprocess.run(["docker", "logs", "--tail", "20", name], capture_output=True, text=True).stderr[-600:])

    def close(self) -> list[str]:
        gone = []
        for kind, names in (("rm", self.containers), ("volume", self.volumes)):
            for name in names:
                done = subprocess.run(["docker", "rm", "-f", name] if kind == "rm" else ["docker", "volume", "rm", name], capture_output=True, text=True)
                gone.append(f"{name}: {'removed' if done.returncode == 0 else done.stderr.strip()}")
        return gone


def ask(base: str, path: str, body: dict | None = None, raw: bool = False):
    data = None if body is None else json.dumps(body).encode()
    with urllib.request.urlopen(urllib.request.Request(base + path, data, {"Content-Type": "application/json"}), timeout=120) as answer:
        got = answer.read()
    return got if raw else json.loads(got)


def knock(base: str, origin: str) -> int:
    """A harmless change (stop all runs; none is active) as a browser sends it from a page of this origin."""
    request = urllib.request.Request(base + "/api/runs/reset", b"{}", {"Content-Type": "application/json", "Origin": origin})
    try:
        with urllib.request.urlopen(request, timeout=30) as answer:
            return answer.status
    except urllib.error.HTTPError as exc:
        return exc.code


def tree(root: Path) -> dict[str, str]:
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob("*")) if p.is_file()}


def simulate(base: str, minutes: int = 30) -> str:
    run = ask(base, "/api/runs", {"clock_mode": "batch", "duration_s": 60 * minutes, "config": {"start_at": "01-15"}})["run_id"]
    for _ in range(400):
        doc = ask(base, f"/api/runs/{run}")
        if doc["finished"] or doc["status"] == "failed":
            break
        time.sleep(0.25)
    if doc["error_text"] or doc["step_index"] != minutes:
        raise RuntimeError(f"the run of {minutes} minutes did not finish: {doc['status']} {doc['error_text']}")
    return run


def state(base: str) -> dict:
    """Everything that has to survive: the active model, its history and every sample of every run."""
    same = lambda doc: hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()
    runs = {r["run_id"]: same(ask(base, f"/api/runs/{r['run_id']}/values")) for r in ask(base, "/api/runs")}
    history = ask(base, "/api/model/history")
    return {"active_sha256": hashlib.sha256(ask(base, "/api/model/idf", raw=True)).hexdigest(), "versions": sorted(v["sha256"] for v in history["versions"]), "runs": runs}


def pair(old_image: str, new_image: str, old_package: Path, new_package: Path, out: Path, device_files: dict | None = None) -> dict:
    """The whole rehearsal. out must be new; the backup and the report stay there. device_files: the file list that the device itself serves."""
    out.mkdir(parents=True)
    steps, facts, lab = [], {}, Lab()

    def step(name: str, ok: bool, seen: str) -> bool:
        steps.append({"step": name, "ok": bool(ok), "seen": seen})
        return bool(ok)

    images = {k: docker("image", "inspect", "--format", "{{.Id}}", i).strip() for k, i in (("installed", old_image), ("proposed", new_image))}
    report = {"evidence": "disposable containers and a test double on 127.0.0.1; no device and no running service was used", "images": images, "steps": steps}
    try:
        # A server like the installed one, with an edited model and a run.
        installed = lab.create("installed", old_image, lab.volume("installed"))
        base = lab.start(installed)
        text = ask(base, "/api/model/idf", raw=True).decode()
        edited = text.replace("Schedule:Constant, HeatSetpoint, Temperature, 21;", "Schedule:Constant, HeatSetpoint, Temperature, 20.5;")
        if edited == text:
            raise RuntimeError("the model of the installed image is not the expected house, so this rehearsal can not edit it")
        ask(base, "/api/model/apply", {"idf": edited, "note": "made edit"})
        simulate(base)
        before, old_api = state(base), ask(base, "/openapi.json")
        step("a server like the installed one", len(before["runs"]) == 1 and len(before["versions"]) == 2, f"version {old_api['info']['version']}, an edited model and a run of 30 minutes")

        # Backup with the server stopped. The first version keeps its edits in the container and not on the volume.
        docker("stop", "-t", "30", installed)
        backup = out / "backup"
        backup.mkdir()
        docker("cp", f"{installed}:/data", str(backup / "data"))
        docker("cp", f"{installed}:{APP_DIR}/data/model_workspace", str(backup / "model_workspace"))
        docker("cp", f"{installed}:{APP_DIR}/model/house.idf", str(backup / "house.idf"))
        listed = tree(backup)
        (out / "backup.sha256.json").write_text(json.dumps(listed, indent=1) + "\n", encoding="utf-8", newline="\n")
        facts["server_backup"] = step("backup", "data/twin.db" in listed and listed["house.idf"] == before["active_sha256"], f"{len(listed)} files, from the stopped container: volume, edited model and its history")

        def fill(name: str) -> None:
            """The files of the volume into a container that was made and not started, owned by the user of the image."""
            docker("cp", f"{backup / 'data'}{'/.'}", f"{name}:/data")
            docker("run", "--rm", "--pull", "never", "--user", "0", "--volumes-from", name, "--entrypoint", "chown", old_image, "-R", "twin", "/data")

        # The way back: the installed image with the copy, on another volume.
        def restored(what: str) -> dict:
            name = lab.create(what, old_image, lab.volume(what))
            fill(name)
            docker("cp", str(backup / "model_workspace"), f"{name}:{APP_DIR}/data/")
            docker("cp", str(backup / "house.idf"), f"{name}:{APP_DIR}/model/house.idf")
            base_ = lab.start(name)
            seen = state(base_)
            docker("stop", "-t", "30", name)
            return seen
        facts["restore_proof"] = step("restore with the installed image", restored("restored") == before, "same active model, same versions, same samples")

        # The proposed image on a copy.
        volume = lab.volume("proposed")
        proposed = lab.create("proposed", new_image, volume, "-e", f"TWIN_CORS={EDGE_ORIGIN}")
        fill(proposed)
        told = docker("run", "--rm", "--pull", "never", "--name", lab.name("import"), "-v", f"{volume}:/data", "-v", f"{backup.resolve()}:/old:ro", new_image, "python", "-m", "twin_server.cli", "model-import", "/old/model_workspace", "/old/house.idf")
        base = lab.start(proposed)
        after, new_api = state(base), ask(base, "/openapi.json")
        same = {k: after[k] == before[k] for k in ("active_sha256", "runs")} | {"versions": set(before["versions"]) <= set(after["versions"])}
        simulate(base)
        facts["upgrade_proof"] = step("the proposed server on a copy", all(same.values()) and ask(base, "/health")["ok"], f"version {new_api['info']['version']}; kept: {', '.join(k for k, v in same.items() if v)}; lost: {', '.join(k for k, v in same.items() if not v) or 'nothing'}; a new run finished")
        report["import"] = json.loads(told[told.index("{"):]) if "{" in told else told[-400:]

        # Since 0.3 a page of another host needs its origin in TWIN_CORS. Without it the page loads and its buttons answer 403.
        codes = [knock(base, origin) for origin in (EDGE_ORIGIN, "http://elsewhere.example")]
        facts["origin"] = step("TWIN_CORS", codes == [200, 403], f"the page of the edge device gets {codes[0]}, a page from elsewhere gets {codes[1]}")

        c = contract(old_api, new_api)
        report["contract"], report["pairs"] = c, pairs(c)
        for n, api in (("installed", old_api), ("proposed", new_api)):
            (out / f"openapi-{n}.json").write_text(json.dumps(api, indent=1) + "\n", encoding="utf-8", newline="\n")
        facts["compatible"] = step("page and server at every step", all(p["ok"] for p in report["pairs"]), "; ".join(f"{p['page']} page with {p['server']} server: {'works' if p['ok'] else 'does NOT work'}{', closed: ' + ', '.join(p['closed']) if p['closed'] else ''}" for p in report["pairs"]))

        # The page on the edge device.
        found = [f for f in edge.scan_package(new_package) if "twin_config.json: private address" not in f]
        facts["package_scan"] = step("the proposed package", not found, "; ".join(found) or "no token, private address or local path")
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(io.StringIO()), edge.mock_nf() as nf:
            edge.install(nf, old_package)
            carried = not edge.differences(nf, old_package)
            had = deploy_nf.load_twin_settings(nf.url, edge.APP_ID, nf.token)
            fresh = Path(tmp) / "package"  # as deploy() does it: the settings of the device, unchanged
            shutil.copytree(new_package, fresh)
            (fresh / "static" / deploy_nf.CONFIG).write_text(json.dumps(had, indent=1) + "\n", encoding="utf-8", newline="\n")
            edge.install(nf, fresh)
            has = deploy_nf.load_twin_settings(nf.url, edge.APP_ID, nf.token)
            drill = edge.rehearse(old_package, fresh)
            listed_ = json.loads(edge.fetch(nf, edge.APP_ID, deploy_nf.MANIFEST.removeprefix("static/")))
        # Only the file list of the device can say what the device has. The mock above got its files from the same folder.
        mine = edge.hashes(old_package)
        if device_files is None:
            facts["kept_package"] = step("the kept package is the installed one", False, "the file list of the device was not given (--installed-manifest)")
        else:
            differ = sorted(k for k in mine.keys() | device_files.keys() if mine.get(k) != device_files.get(k))
            facts["kept_package"] = step("the kept package is the installed one", carried and not differ, "every file has the hash that the device lists" if not differ else f"{len(differ)} files differ from the list of the device, first {differ[0]}")
        report["installed_manifest"] = listed_
        armed = [b for b in has.get("bindings", []) if b["id"] in ("heat_call", "cool_call") and b.get("pin")]
        facts["settings_kept"] = step("settings and bindings", had == has and bool(had), f"{len(had.get('bindings', []))} point bindings are the same; {len(armed)} of the outputs have a reviewed pin" + ("" if armed else ", so none can be armed until a person adds one"))
        report["page_drill"] = drill
        facts["page_rollback"] = step("the page: install, interruptions and rollback", drill["ok"], f"{sum(s['ok'] for s in drill['steps'])} of {len(drill['steps'])} steps are good")

        # Back again, after the proposed server has written its own data.
        docker("stop", "-t", "30", proposed)
        back = restored("back")
        step("back to the installed server", back == before, "the state of the backup. Runs and edits made after the upgrade are not in it; save the active model first")
        facts["restore_proof"] = facts["restore_proof"] and back == before
        facts["restore_proof"] = facts["restore_proof"] and step("the backup is unchanged", tree(backup) == listed, "compared file by file at the end")
        facts["completed"] = True
    except BaseException as exc:
        report["error"] = f"{type(exc).__name__}: {exc}"[:2000]
        raise
    finally:
        report["removed"] = lab.close()
        report["gates"], report["verdict"] = facts, verdict(facts)
        (out / "report.json").write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8", newline="\n")
    return report


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    c = sub.add_parser("contract")
    c.add_argument("old", type=Path)
    c.add_argument("new", type=Path)
    p = sub.add_parser("pair")
    for name in ("--old-image", "--new-image"):
        p.add_argument(name, required=True)
    for name in ("--old-package", "--new-package", "--out"):
        p.add_argument(name, required=True, type=Path)
    p.add_argument("--installed-manifest", type=Path, help="deployed_files.json as the device serves it. Without it nothing proves that the kept package is the installed one")
    args = ap.parse_args(argv)
    if args.command == "contract":
        doc = contract(*(json.loads(f.read_text(encoding="utf-8")) for f in (args.old, args.new)))
        rows = pairs(doc)
        print(json.dumps({**doc, "pairs": rows}, indent=1))
        return 0 if all(r["ok"] for r in rows) else 1
    for folder in (args.old_package, args.new_package):
        if not (folder / "app.json").is_file():
            raise SystemExit(f"REFUSED: {folder} is not a package folder. Without the package that is installed now there is no way back")
    installed = json.loads(args.installed_manifest.read_text(encoding="utf-8")) if args.installed_manifest else None
    if args.out.exists():
        raise SystemExit(f"FAIL: {args.out} exists already")
    report = pair(args.old_image, args.new_image, args.old_package, args.new_package, args.out, installed)
    for s in report["steps"]:
        print(f"{'PASS' if s['ok'] else 'FAIL'}  {s['step']}: {s['seen']}")
    v = report["verdict"]
    print(f"{v['decision'].upper()}" + ("" if not v["missing"] else ". Not proven: " + "; ".join(v["missing"])))
    return 0 if not v["missing"] else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
