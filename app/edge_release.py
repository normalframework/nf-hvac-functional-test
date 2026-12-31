"""One reviewed package to one edge device: look, install, check, go back. See EDGE_RUNBOOK.md.

    python edge_release.py number  --package KEPT/NEW                                 for the approval; asks no device
    python edge_release.py look    --out KEPT/before [--package KEPT/OLD]            reads only
    python edge_release.py install --package KEPT/NEW --before KEPT/before --facts facts.json --approval approval.json --memory-command "..."
    python edge_release.py check   --package KEPT/NEW --before KEPT/before           reads only
    python edge_release.py back    --package KEPT/OLD --before KEPT/before --replaces KEPT/NEW

The device is NF_URL, the login NF_TOKEN or NF_USER and NF_PASS. "install" sends the reviewed folder byte for byte and refuses without a preflight
that passes, a look at the device from the last hour, a kept copy of what is installed, and an approval that names this package and this device.
Nothing here switches an output, and a package whose hook could do so is refused. The folders hold addresses and names of your site: keep them private.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path

import deploy_nf
import rehearse_deploy

APP = deploy_nf.EPLUS_APP
CONFIG_KEYS = ("energyplus-twin/edge/config",)  # what a person set. State, status and records change every minute.
FRESH_S = 3600


def list_sha(package: Path) -> str:
    """Include the manifest, which controls the target and hook registration."""
    files = rehearse_deploy.hashes(package)
    files['app.json'] = hashlib.sha256((package / 'app.json').read_bytes()).hexdigest()
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def scope(package: Path, legacy: bool = False) -> list[str]:
    """Check the deployer's target, hook definitions and output gate."""
    try:
        manifest = json.loads((package / 'app.json').read_text(encoding='utf-8'))
        trusted = json.loads((deploy_nf.APP_DIR / 'app.json').read_text(encoding='utf-8'))
        if manifest.get('id') != APP:
            return ['package targets another app']
        if any(manifest.get(k) != trusted.get(k) for k in ('name', 'runtime', 'auth')):
            return ['package app identity or runtime differs from the approved app']
        hooks = manifest.get('hooks')
        expected = trusted['hooks']
        if legacy and hooks == [h for h in expected if h['id'] == deploy_nf.TWIN_HOOK]:
            expected = hooks
        if hooks != expected:
            return ['package does not have the intended hook definitions']
        entries = {h['entryPoint']: h['entryPoint'].lstrip('/') for h in expected}
        if manifest.get('files') != entries or any(not (package / rel).is_file() for rel in entries.values()):
            return ['package hook files are incomplete or unexpected']
        if not (package / 'hooks/edge_twin.js').is_file() and len(expected) > 1:
            return ['new package lacks its edge hook']
        if len(expected) > 1 and (why := output_code(package)):
            return [why]
        if len(expected) == 1 and (package / 'hooks/edge_twin.js').exists():
            return ['legacy package contains an unregistered edge hook']
        return []
    except (OSError, ValueError, KeyError, TypeError):
        return ['package manifest is missing or invalid']


def retained(device: Device, before: dict) -> list[str]:
    """Reopen the retained folder and compare it with the captured inventory."""
    if not before.get('installed'):
        return []
    if before.get('device') != device.url or not before.get('kept') or not isinstance(before.get('files'), dict) or not before['files']:
        return ['no verified retained package for this device']
    old = Path(before['kept'])
    bad = scope(old, legacy=True)
    try:
        if rehearse_deploy.hashes(old) != before['files']:
            bad.append('retained package no longer matches the installed inventory')
    except OSError:
        bad.append('retained package cannot be read')
    return bad


class Device:
    def __init__(self, url: str, token: str = "", basic: str = ""):
        self.url, self.token, self.basic = url.rstrip("/"), token, basic

    def get(self, path: str) -> bytes | None:
        try:
            return deploy_nf.request(self.url, "GET", path, None, self.token, self.basic)[1]
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
            raise

    def static(self, rel: str) -> bytes | None:
        return self.get(f"/api/v1/apps/static/{APP}/{rel.removeprefix('static/')}")

    def look(self) -> dict:
        """What must still be there afterwards. Reads only."""
        apps = json.loads(self.get("/api/v1/apps") or b"{}").get("applications", [])
        settings = self.static(deploy_nf.CONFIG)
        installed = self.static(deploy_nf.MANIFEST)
        keys = json.loads(self.get("/api/v1/point/configkeys?" + urllib.parse.urlencode({"keys": CONFIG_KEYS}, doseq=True)) or b"{}").get("values", {})
        return {"at": time.time(), "device": self.url, "installed": any(a.get("id") == APP for a in apps),
                "other_apps": sorted((a for a in apps if a.get("id") != APP), key=lambda a: str(a.get("id"))),
                "files": json.loads(installed) if installed else None, "settings": json.loads(settings) if settings else None, "keys": keys}


def edge_mode(keys: dict) -> str:
    raw = keys.get(CONFIG_KEYS[0])
    if not raw:
        return "shadow"
    try:
        doc = json.loads(base64.b64decode(raw))
        return str(doc.get("mode") or "shadow")
    except (ValueError, AttributeError):
        return "not readable"


def output_code(package: Path) -> str:
    """Why the hook of this package may not be sent; empty when its outputs are switched off in its code."""
    hook = package / "hooks" / "edge_twin.js"
    if not hook.is_file():
        return ""  # a version from before the edge service
    said = re.findall(r"^const FIELD_OUTPUTS = (.*);", hook.read_text(encoding="utf-8"), re.M)
    return "" if said == ["false"] else f"the edge service of this package has real outputs: FIELD_OUTPUTS = {said}"


def refusals(device: Device, package: Path, before: dict, facts: dict, approval: dict, now: float | None = None) -> list[str]:
    """Every reason against this install. An empty list is the only yes."""
    now = time.time() if now is None else now
    no = [f"preflight {r['check']}: {r['reason']}" for r in rehearse_deploy.preflight(facts) if r["result"] == "stop"]
    if not (package / "app.json").is_file():
        return [*no, f"{package} is not a package folder"]
    no.extend(scope(package))
    no += [f"package scan: {f}" for f in rehearse_deploy.scan_package(package) if f != "static/twin_config.json: private address"]
    if before.get("device") != device.url:
        no.append("the look belongs to another device")
    if not 0 <= now - float(before.get("at") or 0) <= FRESH_S:
        no.append("the look at the device is older than an hour. Look again")
    if before.get("installed") and not before.get("kept"):
        no.append("no kept package equals what is installed, so there is no way back")
    else:
        no.extend(retained(device, before))
    if (mode := edge_mode(before.get("keys", {}))) not in ("shadow", "bench"):
        no.append(f"the edge service is set to {mode}")
    sent = json.loads((package / "static" / "twin_config.json").read_text(encoding="utf-8")) if (package / "static" / "twin_config.json").is_file() else {}
    if before.get("settings") is not None and sent != before["settings"] and approval.get("settings_change") is not True:
        no.append("the package has other settings than the device, and the approval does not say settings_change")
    no.extend(approval_checks(device, package, approval, now, before.get('installed', False)))
    return no


def approval_checks(device: Device, package: Path, approval: dict, now: float, stopping: bool) -> list[str]:
    no = []
    if approval.get("package") != list_sha(package):
        no.append("the approval does not name this package (package)")
    if str(approval.get("device") or "").rstrip("/") != device.url:
        no.append("the approval does not name this device (device)")
    if not str(approval.get("by") or "").strip():
        no.append("the approval has no name (by)")
    if approval.get("physical_outputs") is not False:
        no.append("the approval must say physical_outputs: false")
    if stopping and approval.get('session_stop') is not True:
        no.append('the approval must authorize session_stop, which can publish virtual samples')
    try:
        until = datetime.fromisoformat(str(approval.get("valid_until")).replace("Z", "+00:00"))
        if until.tzinfo is None or until <= datetime.fromtimestamp(now, timezone.utc):
            no.append("the approval has run out, or valid_until has no time zone")
    except ValueError:
        no.append("the approval has no readable valid_until")
    return no


def findings(device: Device, package: Path, before: dict) -> list[str]:
    """What is not as it should be after an install or a way back. Reads only."""
    bad, now = [], device.look()
    want = rehearse_deploy.hashes(package)
    if now["files"] != want:
        bad.append("the list of installed files is not that of the package")
    for rel, digest in want.items():
        if rel.startswith("static/"):
            body = device.static(rel)
            if body is None or hashlib.sha256(body).hexdigest() != digest:
                bad.append(f"{rel} is {'missing' if body is None else 'different'}")
    if now["other_apps"] != before["other_apps"]:
        bad.append("another application is not as it was")
    if now["keys"] != before["keys"]:
        bad.append("the settings of the edge service changed")
    return bad


def install(device: Device, package: Path, before: dict, facts: dict, approval: dict, room) -> list[str]:
    if no := refusals(device, package, before, facts, approval):
        raise SystemExit("REFUSED, nothing was sent:\n- " + "\n- ".join(no))
    seen = device.look()
    if {k: seen[k] for k in seen if k != "at"} != {k: before[k] for k in seen if k != "at"}:
        raise SystemExit("REFUSED, nothing was sent: the device changed since the look. Look again")
    if bad := retained(device, before):
        raise SystemExit('REFUSED, nothing was sent: ' + '; '.join(bad))
    deploy_nf.deploy(device.url, device.token, device.basic, from_dir=package, room=room, way_back=False, require_stop=True)
    return findings(device, package, before)


def back(device: Device, package: Path, before: dict, replaces: Path, approval: dict, room) -> list[str]:
    """Restore only the verified original, using the approved replacement's file list."""
    no = retained(device, before) + scope(package, legacy=True) + scope(replaces)
    try:
        if not before.get('installed') or rehearse_deploy.hashes(package) != before.get('files'):
            no.append('rollback package does not match the original inventory')
        no.extend(approval_checks(device, replaces, approval, time.time(), True))
    except OSError:
        no.append('a package is missing or unreadable')
    if no:
        raise SystemExit('REFUSED, nothing was sent: ' + '; '.join(no))
    seen = device.look()
    if (seen.get('device') != device.url or not seen.get('installed') or
            seen.get('other_apps') != before.get('other_apps') or seen.get('keys') != before.get('keys') or
            seen.get('files') != rehearse_deploy.hashes(replaces) or
            edge_mode(seen.get('keys', {})) not in ('shadow', 'bench')):
        raise SystemExit('REFUSED, nothing was sent: device does not match the approved replacement')
    if bad := retained(device, before):
        raise SystemExit('REFUSED, nothing was sent: ' + '; '.join(bad))
    deploy_nf.deploy(device.url, device.token, device.basic, from_dir=package, replaces=replaces, room=room, require_stop=True)
    return findings(device, package, before)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("number").add_argument("--package", type=Path, required=True)
    for name in ("look", "install", "check", "back"):
        p = sub.add_parser(name)
        p.add_argument("--url", default=os.environ.get("NF_URL", "http://127.0.0.1:8090"))
        p.add_argument("--package", type=Path, required=name != "look")
        if name == "look":
            p.add_argument("--out", type=Path, required=True)
        else:
            p.add_argument("--before", type=Path, required=True)
        if name == "install":
            p.add_argument("--facts", type=Path, required=True)
            p.add_argument("--approval", type=Path, required=True)
            p.add_argument("--memory-command", required=True)
        if name == "back":
            p.add_argument("--replaces", type=Path, required=True)
            p.add_argument('--approval', type=Path, required=True)
            p.add_argument("--memory-command")
    args = ap.parse_args(argv)
    if args.command == "number":
        print(list_sha(args.package))
        return 0
    user, pw = os.environ.get("NF_USER", ""), os.environ.get("NF_PASS", "")
    device = Device(args.url, os.environ.get("NF_TOKEN", ""), f"{user}:{pw}" if user and pw else "")
    read = lambda p: json.loads(p.read_text(encoding="utf-8-sig"))

    if args.command == "look":
        doc = device.look()
        doc["kept"] = str(args.package.resolve()) if args.package and doc["files"] is not None and rehearse_deploy.hashes(args.package) == doc["files"] else None
        args.out.mkdir(parents=True)
        (args.out / "before.json").write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(f"installed: {doc['installed']}; kept package equals it: {bool(doc['kept'])}; other applications: {len(doc['other_apps'])}; edge service: {edge_mode(doc['keys'])}")
        return 0 if doc["kept"] or not doc["installed"] else 2
    before = read(args.before / "before.json")
    if args.command == "install":
        bad = install(device, args.package, before, read(args.facts), read(args.approval), deploy_nf.MemoryGuard(args.memory_command))
    elif args.command == "back":
        room = deploy_nf.MemoryGuard(args.memory_command) if args.memory_command else lambda last=False: None
        bad = back(device, args.package, before, args.replaces, read(args.approval), room)
    else:
        bad = findings(device, args.package, before)
    print("\n".join(bad) if bad else "PASS: the device holds this package, and everything else is as it was")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
