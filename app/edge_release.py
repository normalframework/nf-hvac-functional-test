"""One reviewed package to one edge device: look, install, check, go back. See EDGE_RUNBOOK.md.

    python edge_release.py number  --package KEPT/NEW                                 for the approval; asks no device
    python edge_release.py look    --out KEPT/before [--package KEPT/OLD]            reads only; the way back is this package
    python edge_release.py plan    --package KEPT/NEW --before KEPT/before            the files that the install deletes, for the approval; asks no device
    python edge_release.py install --package KEPT/NEW --before KEPT/before --facts facts.json --approval approval.json --memory-command "..."
    python edge_release.py check   --package KEPT/NEW --before KEPT/before [--watch-minutes 60]    reads only; says if the schedule works
    python edge_release.py back    --package KEPT/OLD --before KEPT/before --replaces KEPT/NEW --approval approval.json

The device is NF_URL, the login NF_TOKEN or NF_USER and NF_PASS. "install" sends the reviewed folder byte for byte and refuses without a preflight
that passes, a look at the device from the last hour, a kept copy of what is installed, and an approval that names both packages, the device and
the look. It writes every step into KEPT/before/operation.jsonl before it takes it. When it breaks off, "back" goes on from there, also in a new
process and as often as needed. An installation that nobody kept a package of becomes one with legacy_import.py.
Nothing here switches an output, and a package whose hook could do so is refused. The folders hold addresses and names of your site: keep them private.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path

import deploy_nf
import rehearse_deploy
from release_record import Record

APP = deploy_nf.EPLUS_APP
CONFIG_KEYS = ("energyplus-twin/edge/config",)  # what a person set. State, status and records change every minute.
STATUS_KEY = "energyplus-twin/edge/status"
FRESH_S = 3600
LOOK = "edge-look/v3"
VOLATILE = {"lastRun", "mtime", "status", "statusMessage", "error", "clientSecret"}  # changes by itself, or is nobody's business
HOOK_FIELDS = ("name", "entryPoint", "mode", "invokeTimeout", "schedule", "runtimeConfig")
HALF = "not readable: sent only in part"
BOOKS = {deploy_nf.MANIFEST, deploy_nf.OWNED, "app.json"}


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


def plain(doc):
    """Without what changes by itself, and without empty and zero values, which the platform leaves out of its answers."""
    if isinstance(doc, dict):
        out = {k: plain(v) for k, v in doc.items() if k not in VOLATILE}
        return {k: v for k, v in out.items() if v not in (None, "", 0, False, [], {})}
    return [plain(v) for v in doc] if isinstance(doc, list) else doc


digest_of = lambda doc: hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()


def hook_view(hook: dict) -> dict:
    """What counts of one registered hook. The platform adds an id and a value to each virtual point; those are not compared."""
    points = hook.get("points") or {}
    labels = {v.get("label"): v.get("attrs") for v in points.get("globalVariables") or []}
    more = {k: v for k, v in points.items() if k != "globalVariables"}
    return plain({"id": hook.get("id"), **{k: hook.get(k) for k in HOOK_FIELDS}, "labels": labels, "points": more})


def record_of(path: str) -> str | None:
    """The hook whose registration the platform keeps in this file. Such a file comes and goes with the hook; no package has one."""
    found = re.fullmatch(r"hooks-update/([\w-]+)\.json", path)
    return found and found[1]


def same_record(record, wanted: dict) -> bool:
    """The file of the platform says exactly what a manifest says. A field that it leaves out has the value zero."""
    return isinstance(record, dict) and hook_view({"mode": "MODE_DISABLED", **record}) == hook_view(wanted)


def proven_records(device: "Device", app: dict | None, *manifests: dict) -> set[str]:
    """The registration files that can only be the platform's own: of a hook of ours, which is registered now as in one manifest, with the same content."""
    hooks, out = {h.get("id"): h for h in (app or {}).get("hooks") or []}, set()
    for path in (app or {}).get("paths") or []:
        key = record_of(path)
        for wanted in [h for m in manifests for h in m["hooks"] if h["id"] == key and key in hooks]:
            if not same_hook(hooks[key], wanted) and same_record(device.record(path), wanted):
                out.add(path)
    return out


def same_hook(shown: dict, wanted: dict) -> list[str]:
    """The fields of a registered hook that are other than in a manifest. A field that the device does not show is no difference: see unseen()."""
    want = hook_view(wanted)
    return [k for k in {**want, **shown} if k in shown and shown[k] != want.get(k)]


def registered(before: dict, manifest: dict) -> list[str]:
    """How the hooks on the device differ from those of a manifest."""
    app = before.get("app") or {}
    if not isinstance(app.get("hooks"), list):
        return ["the device does not show which hooks are registered"]
    want, have = {h["id"]: h for h in manifest["hooks"]}, {h.get("id"): h for h in app["hooks"]}
    bad = [] if app.get("runtime") in (None, manifest.get("runtime")) else ["the device shows another runtime"]
    if set(want) != set(have):
        return [*bad, f"registered hooks are {sorted(map(str, have))}, expected {sorted(want)}"]
    for key, hook in want.items():
        if wrong := same_hook(have[key], hook):
            bad.append(f"hook {key} is registered with another {', '.join(sorted(wrong))}")
        if have[key].get("entryPoint") is None or have[key].get("mode") is None:
            bad.append(f"the device does not show how hook {key} is started")
        if hook.get("schedule") and not have[key].get("schedule"):
            bad.append(f"the device shows no schedule for hook {key}")
    return bad


def unseen(before: dict, manifest: dict) -> list[str]:
    """Fields of the registration that the device does not show, so that a reviewer knows what rests on the history alone."""
    app = before.get("app") or {}
    have = {h.get("id"): h for h in app.get("hooks") or []}
    out = [k for k in ("runtime", "auth") if app.get(k) is None]
    return out + [f"{h['id']}.{k}" for h in manifest["hooks"] for k in hook_view(h) if k not in have.get(h["id"], {})]


def evidence(look: dict) -> str:
    """One number for all that a look found, for the approval. The time of the look is not part of it."""
    return digest_of({k: look.get(k) for k in ("format", "device", "installed", "app", "other_apps", "files", "held", "owned", "records", "settings", "keys")})


receipt_of = lambda package: Path(package).with_name(Path(package).name + ".receipt.json")
one_hook = lambda package: [h["id"] for h in json.loads((Path(package) / "app.json").read_text(encoding="utf-8"))["hooks"]] == [deploy_nf.TWIN_HOOK]


def keep(look: dict, package: Path) -> list[str]:
    """Make a package the way back of this look. The reasons why it is not; then the look has none."""
    look.update(kept=None, kept_sha=None, receipt=None)
    try:
        bad = scope(package, legacy=True)
        if rehearse_deploy.hashes(package) != look["files"]:
            bad.append("the package is not what is installed")
        if not bad:
            manifest = json.loads((package / "app.json").read_text(encoding="utf-8"))
            bad = registered(look, manifest)
            bad += [f"the platform keeps another registration of hook {h['id']} in its file" for h in manifest["hooks"] if h["id"] in (look.get("records") or {}) and not same_record(look["records"][h["id"]], h)]
        if not bad and one_hook(package):
            receipt = json.loads(receipt_of(package).read_text(encoding="utf-8")) if receipt_of(package).is_file() else {}
            if receipt.get("package") != list_sha(package) or receipt.get("device") != look["device"]:
                bad.append("a package from before the edge service needs its receipt from legacy_import.py, for this package and this device")
            look["receipt"] = receipt or None
    except (OSError, ValueError, KeyError, TypeError) as exc:
        bad = [f"the package can not be read ({type(exc).__name__})"]
    if not bad:
        look.update(kept=str(Path(package).resolve()), kept_sha=list_sha(package))
    return bad


def retained(device: Device, before: dict) -> list[str]:
    """Reopen the kept folder and compare it again with all that the look found."""
    if not before.get("installed"):
        return []
    if before.get("device") != device.url or not before.get("kept") or not isinstance(before.get("files"), dict) or not before["files"]:
        return ["no verified retained package for this device"]
    now = dict(before)
    if bad := keep(now, Path(before["kept"])):
        return bad
    return [] if (now["kept_sha"], now["receipt"]) == (before.get("kept_sha"), before.get("receipt")) else ["the retained package or its receipt changed since the look"]


GONE = (400, 404)  # for a file of an app. For anything else 400 is an error


def cleanup(before: dict, package: Path) -> tuple[dict[str, str], list[str]]:
    """Which files an install deletes, each with its SHA-256, and what speaks against it. Only files of the kept package, with its bytes, go: a
    name in a list on the device or an old name of a release never decides. Everything else on the device stays."""
    was, held, paths = before.get("files") or {}, before.get("held") or {}, set((before.get("app") or {}).get("paths") or [])
    will, no = rehearse_deploy.hashes(package), []
    if not before.get("installed"):
        return {}, []
    if (before.get("app") or {}).get("paths") is None:
        no.append("the device does not list the files of the app, so nobody can tell which are of somebody else")
    owned = before.get("owned")
    if owned is not None and (not isinstance(owned, list) or any(not isinstance(x, str) for x in owned)):
        no.append(f"the list of an earlier release ({deploy_nf.OWNED}) can not be read")
    elif strange := sorted((set(owned or []) & paths) - set(was) - BOOKS):
        no.append(f"the list of an earlier release names files that are not of the kept package: {', '.join(strange[:5])}")
    if foreign := sorted((paths & set(will)) - set(was) - BOOKS):
        no.append(f"the new package would replace files that are not of the kept package: {', '.join(foreign[:5])}")
    return {rel: sha for rel, sha in sorted(was.items()) if rel not in will and held.get(rel) == sha}, no


def preserved(before: dict, *packages: Path) -> dict[str, str]:
    """The files of the app that are of nobody we know. They have to be there afterwards, unchanged."""
    ours = set(before.get("files") or {}) | BOOKS | {rel for p in packages for rel in rehearse_deploy.hashes(p)}
    hooks = {h["id"] for h in json.loads((deploy_nf.APP_DIR / "app.json").read_text(encoding="utf-8"))["hooks"]}
    return {rel: sha for rel, sha in (before.get("held") or {}).items() if rel not in ours and record_of(rel) not in hooks}


class Device:
    def __init__(self, url: str, token: str = "", basic: str = ""):
        self.url, self.token, self.basic = url.rstrip("/"), token, basic

    def get(self, path: str, absent: tuple[int, ...] = (404,)) -> bytes | None:
        try:
            return deploy_nf.request(self.url, "GET", path, None, self.token, self.basic)[1]
        except urllib.error.HTTPError as exc:
            if exc.code in absent:
                return None
            raise

    def json(self, path: str) -> dict:
        """An unknown path answers 200 with the web page of the console, so the content has to say that it is an answer."""
        raw = self.get(path)
        try:
            doc = json.loads(raw or b"{}")
        except ValueError:
            doc = None
        if not isinstance(doc, dict):
            raise SystemExit(f"FAIL: {path.partition('?')[0]} did not answer as Normal Framework does")
        return doc

    def static(self, rel: str) -> bytes | None:
        """A file of the page. The platform can say in three ways that it is not there: 404, 400, or 200 with a web page that it also gives for a made name."""
        path = f"/api/v1/apps/static/{APP}/"
        body = self.get(path + rel.removeprefix("static/"), GONE)
        if body is not None and body.lstrip()[:1] == b"<" and body == self.get(path + "no-such-file-" + secrets.token_hex(8), GONE):
            return None
        return body

    def held(self, rel: str) -> str | None:
        """SHA-256 of a file of the app as the device has it now, hooks too. None: not there. Raises when nobody can tell."""
        if rel.startswith("static/"):
            body = self.static(rel)
        else:
            body = self.file(rel)
        return None if body is None else hashlib.sha256(body).hexdigest()

    def file(self, rel: str) -> bytes | None:
        """Any file of the app. The platform answers 500 for one that is not there, so its own list has to say the same."""
        try:
            raw = self.get(f"/api/v1/apps/{APP}/files/{urllib.parse.quote(rel)}", GONE)
        except urllib.error.HTTPError as exc:
            if exc.code != 500 or rel in self.paths():
                raise
            return None
        if raw is None:
            return None
        try:
            return base64.b64decode(json.loads(raw)["data"], validate=True)
        except (ValueError, KeyError, TypeError):
            raise SystemExit(f"FAIL: this platform does not hand out {rel}, so nobody can compare it") from None

    def paths(self) -> list[str]:
        mine = next((a for a in self.json("/api/v1/apps").get("applications", []) if a.get("id") == APP), {})
        if not isinstance(mine.get("files"), list):
            raise SystemExit("FAIL: this platform does not list the files of the app, so nobody can tell which are there")
        return sorted(str(f.get("path")).lstrip("/") for f in mine["files"])

    def record(self, rel: str):
        """What the platform wrote into its file of a registered hook. None when it is not there or can not be read."""
        try:
            return json.loads(self.file(rel) or b"null")
        except ValueError:
            return None

    def trouble(self) -> list[str]:
        mine = next((a for a in self.json("/api/v1/apps").get("applications", []) if a.get("id") == APP), {})
        bad = [f"hook {h.get('id')} is in the state {h['status']}" for h in mine.get("hooks") or [] if h.get("status") in ("HOOK_STATUS_ERROR", "HOOK_STATUS_STOPPED")]
        return bad + ([f"the app is in the state {mine['status']}"] if "ERROR" in str(mine.get("status")) else [])

    def books(self, rel: str, empty=None):
        """One of the lists of the deployer, or HALF. The web page of the console in its place means that it is not there."""
        raw = self.static(rel)
        if raw is None or raw.lstrip()[:1] == b"<":
            return empty
        try:
            return json.loads(raw)
        except ValueError:
            return HALF

    def look(self, content: bool = True) -> dict:
        """What must still be there afterwards. Reads only. Of other apps only a number is kept: their records can hold secrets."""
        apps = self.json("/api/v1/apps").get("applications", [])
        mine = next((a for a in apps if a.get("id") == APP), None)
        files, settings = self.books(deploy_nf.MANIFEST), self.books(deploy_nf.CONFIG)
        if content and HALF in (files, settings):
            raise SystemExit("FAIL: the list of files or the settings of the app can not be read. An install broke off here")
        keys = self.json("/api/v1/point/configkeys?" + urllib.parse.urlencode({"keys": CONFIG_KEYS}, doseq=True)).get("values", {})
        app = None
        if mine is not None:
            auth = (mine.get("auth") or {}).get("apiKey")
            app = {"runtime": mine.get("runtime"), "auth": None if auth is None else {"apiKey": {"scopes": auth.get("scopes")}},
                   "hooks": None if mine.get("hooks") is None else sorted((hook_view(h) for h in mine["hooks"]), key=lambda h: str(h.get("id"))),
                   "paths": None if mine.get("files") is None else sorted(str(f.get("path")).lstrip("/") for f in mine["files"])}
        paths = (app or {}).get("paths") or []
        return {"format": LOOK, "at": time.time(), "device": self.url, "installed": mine is not None, "app": app,
                "other_apps": sorted(({"id": a.get("id"), "status": a.get("status"), "sha256": digest_of(plain(a))} for a in apps if a.get("id") != APP), key=lambda a: str(a["id"])),
                "files": files, "held": {rel: self.held(rel) for rel in sorted({*(files or {}), *paths})} if content else None,
                "owned": self.books(deploy_nf.OWNED), "records": {record_of(p): self.record(p) for p in paths if record_of(p)} if content else None, "settings": settings, "keys": keys}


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


def shadow_refusals(package: Path) -> list[str]:
    """Why this package could do more than watch. Its own word is not enough: every script of it is searched for what commands an output."""
    no, hook, build, config = [], package / "hooks" / "edge_twin.js", package / "static" / "build.json", package / "static" / "twin_config.json"
    said = re.findall(r"^const SHADOW_ONLY = (.*?);", hook.read_text(encoding="utf-8"), re.M) if hook.is_file() else []
    if said != ["true"]:
        no.append(f"its edge service is not built to watch only: SHADOW_ONLY = {said}")
    try:
        if json.loads(build.read_text(encoding="utf-8")).get("read_only") is not True:
            no.append("its page is not the one that only watches (build.json)")
    except (OSError, ValueError, AttributeError):
        no.append("its page does not say how it was built (build.json)")
    try:
        no += deploy_nf.shadow_problems(json.loads(config.read_text(encoding="utf-8")))
    except (OSError, ValueError, AttributeError):
        no.append("its settings can not be read (twin_config.json)")
    no += [f"code that commands an output, {found}" for found in deploy_nf.output_code(package)]
    return [f"the package can do more than watch: {n}" for n in no]


def refusals(device: Device, package: Path, before: dict, facts: dict, approval: dict, now: float | None = None) -> list[str]:
    """Every reason against this install. An empty list is the only yes."""
    now = time.time() if now is None else now
    no = [f"preflight {r['check']}: {r['reason']}" for r in rehearse_deploy.preflight(facts) if r["result"] == "stop"]
    if not (package / "app.json").is_file():
        return [*no, f"{package} is not a package folder"]
    no.extend(scope(package))
    no += shadow_refusals(package)
    no += [f"package scan: {f}" for f in rehearse_deploy.scan_package(package, own_twin=True)]
    if before.get("device") != device.url:
        no.append("the look belongs to another device")
    if not 0 <= now - float(before.get("at") or 0) <= FRESH_S:
        no.append("the look at the device is older than an hour. Look again")
    if before.get("installed") and not before.get("kept"):
        no.append("no kept package equals what is installed, so there is no way back")
    else:
        no.extend(retained(device, before))
    if before.get("format") != LOOK:
        return [*no, "the look is of another version. Look again"]
    held = before.get("held") or {}
    if before.get("installed") and any(held.get(rel) != sha for rel, sha in (before.get("files") or {}).items()):
        no.append("the device does not hold what its list of files says")
    remove, why = cleanup(before, package)
    no += why
    if approval.get("removes") != sorted(remove):
        no.append(f"the approval does not name the files that are deleted (removes): {json.dumps(sorted(remove))}")
    if (mode := edge_mode(before.get("keys", {}))) != "shadow":
        no.append(f"the edge service is set to {mode}. A release needs shadow mode")
    sent = json.loads((package / "static" / "twin_config.json").read_text(encoding="utf-8")) if (package / "static" / "twin_config.json").is_file() else {}
    if before.get("settings") is not None and sent != before["settings"] and approval.get("settings_change") is not True:
        no.append("the package has other settings than the device, and the approval does not say settings_change")
    no.extend(approval_checks(device, package, approval, now, before))
    return no


def approval_checks(device: Device, package: Path, approval: dict, now: float, before: dict) -> list[str]:
    no = []
    stopping = before.get("installed", False)
    if approval.get("look") != evidence(before):
        no.append("the approval does not name this look at the device (look)")
    if stopping and (not before.get("kept_sha") or approval.get("recovery") != before["kept_sha"]):
        no.append("the approval does not name the package of the way back (recovery)")
    if receipt := before.get("receipt"):
        want = {"raw_sha256": receipt.get("raw_sha256"), "registration_sha256": receipt.get("registration_sha256"), "not_shown_by_device": receipt.get("not_shown_by_device")}
        if approval.get("legacy") != want:
            no.append("the approval does not name the copy, the registration and what the device does not show of it (legacy)")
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


def others_changed(before: dict, now: dict) -> list[str]:
    was, are = ({a["id"]: a for a in look["other_apps"]} for look in (before, now))
    names = sorted(str(k) for k in {**was, **are} if was.get(k) != are.get(k))
    return [f"another application is not as it was: {', '.join(names)}"] if names else []


def rights(before: dict, now: dict) -> list[str]:
    changed = before["app"] and [k for k in ("runtime", "auth") if (now["app"] or {}).get(k) != before["app"].get(k)]
    return ["runtime or rights of the app are not as they were"] if changed else []


def findings(device: Device, package: Path, before: dict) -> list[str]:
    """What is not as it should be after an install or a way back. Reads only. It compares what the device holds, not only what it lists."""
    bad, now = [], device.look(content=False)
    want = rehearse_deploy.hashes(package)
    if now["files"] != want:
        bad.append("the list of installed files is not that of the package")
    for rel, digest in want.items():
        if (has := device.held(rel)) != digest:
            bad.append(f"{rel} is {'missing' if has is None else 'different'}")
    bad.extend(registered(now, json.loads((package / "app.json").read_text(encoding="utf-8"))))
    bad.extend(rights(before, now))
    bad.extend(device.trouble())
    there, stays = set((now["app"] or {}).get("paths") or []), preserved(before, package)
    records = proven_records(device, now["app"], json.loads((package / "app.json").read_text(encoding="utf-8")))
    if left := sorted((there & set(before.get("files") or {})) - set(want)):
        bad.append(f"old files are still there: {', '.join(left[:5])}")
    if extra := sorted(there - set(stays) - set(before.get("files") or {}) - set(want) - BOOKS - records):
        bad.append(f"files of nobody: {', '.join(extra[:5])}")
    for rel, sha in stays.items():
        if (has := device.held(rel)) != sha:
            bad.append(f"{rel} is not of this app, and it is {'missing' if has is None else 'different'} now")
    bad.extend(others_changed(before, now))
    if now["keys"] != before["keys"]:
        bad.append("the settings of the edge service changed")
    return bad


def install(device: Device, package: Path, before: dict, facts: dict, approval: dict, room, record: Record) -> list[str]:
    if no := refusals(device, package, before, facts, approval):
        raise SystemExit("REFUSED, nothing was sent:\n- " + "\n- ".join(no))
    seen = device.look()
    if {k: seen[k] for k in seen if k != "at"} != {k: before[k] for k in seen if k != "at"}:
        raise SystemExit("REFUSED, nothing was sent: the device changed since the look. Look again")
    if bad := retained(device, before):
        raise SystemExit('REFUSED, nothing was sent: ' + '; '.join(bad))
    room()
    record.begin(device=device.url, look=evidence(before), new=list_sha(package), old=before.get("kept_sha"), approval=digest_of(approval))
    record.step("attempt", what="install")
    deploy_nf.deploy(device.url, device.token, device.basic, from_dir=package, room=room, way_back=False, require_stop=True, record=record.step,
                     remove=cleanup(before, package)[0], held=device.held)
    if not (bad := findings(device, package, before)):
        record.step("installed")
    return bad


def between(device: Device, before: dict, old: Path, new: Path, unsure: set[str]) -> list[str]:
    """Why the device is not somewhere on the way between these two packages. An empty list: everything on it is known."""
    was, will = rehearse_deploy.hashes(old), rehearse_deploy.hashes(new)
    now, bad = device.look(content=False), []
    if not now["installed"]:
        return ["the app is gone"]
    bad.extend(others_changed(before, now))
    if now["keys"] != before["keys"]:
        bad.append("the settings of the edge service changed")
    bad.extend(rights(before, now))
    if now["files"] not in (was, will, {}, None) and deploy_nf.MANIFEST not in unsure:
        bad.append("the list of installed files belongs to neither package")
    if (owned := device.books(deploy_nf.OWNED, [])) == HALF:
        owned = [] if deploy_nf.OWNED in unsure else ["a list that can not be read"]
    manifests = [json.loads((p / "app.json").read_text(encoding="utf-8")) for p in (old, new)]
    strange = (set(owned) | set(now["app"]["paths"] or [])) - proven_records(device, now["app"], *manifests) - set(was) - set(will) - set((before["app"] or {}).get("paths") or []) - BOOKS
    if strange:
        bad.append(f"files of neither package: {', '.join(sorted(strange)[:5])}")
    for rel in sorted({*was, *will} - unsure):
        if device.held(rel) not in (was.get(rel), will.get(rel), None):
            bad.append(f"{rel} is of neither package")
    known = [{h["id"]: h for h in m["hooks"]} for m in manifests]
    if now["app"]["hooks"] is None:
        bad.append("the device does not show which hooks are registered")
    for hook in now["app"]["hooks"] or []:
        if not any(hook.get("id") in k and not same_hook(hook, k[hook["id"]]) for k in known):
            bad.append(f"hook {hook.get('id')} is registered as in neither package")
    return bad


def statement_problems(device: Device, head: dict, said: dict, now: float) -> list[str]:
    """What is missing in the statement of a person that no simulation of the page runs any more, although the hook did not confirm a stop."""
    no = [f"it does not say {k}" for k in ("by", "seen") if not str(said.get(k) or "").strip()]
    if said.get("run_is_over") is not True:
        no.append("it does not say run_is_over")
    if said.get("release") != digest_of(head) or str(said.get("device") or "").rstrip("/") != device.url:
        no.append("it is not for this release and device (release, device)")
    try:
        at = datetime.fromisoformat(str(said.get("at"))).timestamp() if datetime.fromisoformat(str(said.get("at"))).tzinfo else None
    except ValueError:
        at = None
    if at is None or not 0 <= now - at <= FRESH_S:
        no.append("it is not from the last hour (at, with a time zone)")
    return no


def back(device: Device, package: Path, before: dict, replaces: Path, approval: dict, room, record: Record, statement: dict | None = None) -> list[str]:
    """Restore the original, from a finished install or from anywhere in the middle of one or of an earlier way back.

    Only for a release whose record is here, with the same packages, look and approval. The approval may have run out since: it was checked when
    the release began, and a device with half a package must not wait for a new one.
    A hook that does not work can not confirm that it stopped its simulation. Then a person looks at the twin server and says so in a statement.
    """
    head = record.head or {}
    no = retained(device, before) + scope(package, legacy=True) + scope(replaces)
    try:
        same = {"device": device.url, "look": evidence(before), "new": list_sha(replaces), "old": list_sha(package), "approval": digest_of(approval)}
        if not before.get("installed") or same["old"] != before.get("kept_sha"):
            no.append("rollback package is not the retained one")
        if wrong := [k for k, v in same.items() if head.get(k) != v]:
            no.append(f"there is no record of this release: other {', '.join(wrong)}")
    except OSError:
        no.append('a package is missing or unreadable')
    if edge_mode(before.get("keys", {})) != "shadow":
        no.append("the edge service is not in shadow mode")
    if statement is not None:
        no += [f"the statement about the simulation: {w}" for w in statement_problems(device, head, statement, time.time())]
    if no:
        raise SystemExit('REFUSED, nothing was sent: ' + '; '.join(no))
    if record.ended == "restored" and not findings(device, package, before):
        return []
    if bad := between(device, before, package, replaces, record.unsure()):
        raise SystemExit("REFUSED, nothing was sent: the device is not on the way between the two packages: " + "; ".join(bad))
    stopped = record.stopped()  # confirmed earlier in this attempt. It is asked again, but a hook with half its code can not answer
    was, will, unsure = rehearse_deploy.hashes(package), rehearse_deploy.hashes(replaces), record.unsure()
    remove = {rel: None if rel in unsure else sha for rel, sha in will.items() if rel not in was and rel not in (before.get("held") or {})}
    record.step("attempt", what="back")
    if statement is not None:
        record.step("statement", said=statement)
    try:
        deploy_nf.deploy(device.url, device.token, device.basic, from_dir=package, room=room, require_stop=not stopped and statement is None, record=record.step,
                         remove=remove, held=device.held)
    except SystemExit as exc:
        if "session stop was not confirmed" in str(exc):
            raise SystemExit(f"{exc}. When the hook can not answer, a person can state that its simulation is over: EDGE_RUNBOOK.md, release {digest_of(head)}") from None
        raise
    if not (bad := findings(device, package, before)):
        record.step("restored")
    return bad


GRACE_MINUTES = 3  # so long may the first minute of the schedule take
LATE_S, AHEAD_S = 90, 30  # a status is that of now when it is not older, and not further ahead of the clock of this computer


def minute_problems(doc: dict, now: float) -> list[str]:
    """What is wrong with the stored status of one minute."""
    bad, at, done = [], doc.get("tick_at"), doc.get("done_at")
    if doc.get("mode") != "shadow" or doc.get("field_outputs") is not False:
        bad.append(f"mode {doc.get('mode')}, real outputs {doc.get('field_outputs')}")
    if doc.get("watch_only") is not True:
        bad.append("the service does not say that it only watches")
    if doc.get("refused") != 0:
        bad.append(f"{doc.get('refused')} commands were tried and refused in the package")
    if not all(isinstance(t, (int, float)) for t in (at, done)) or done < at or at // 60000 != doc.get("tick"):
        bad.append("the minute was not completed, or its times do not fit")
    elif not -AHEAD_S <= now - done / 1000 <= LATE_S:
        bad.append(f"its time is {now - done / 1000:.0f} s from the clock of this computer")
    zone = doc.get("zone") or {}
    if not isinstance(zone.get("value_c"), (int, float)):
        bad.append(f"the zone temperature could not be used: {zone.get('error') or 'no reading'}")
    return bad


def watch(device: Device, scheduled: bool, minutes: float, clock=time.time, sleep=time.sleep, say=lambda text: None) -> list[str]:
    """Whether the schedule works, from the status that the edge service stores each minute: as many completed minutes as asked for, one after the
    other, each fresh, only watching, and not one missed or decided twice. The first may take GRACE_MINUTES. Without a scheduled hook nothing may
    move. What this can not compare it says."""
    def status() -> dict:
        raw = device.json("/api/v1/point/configkeys?" + urllib.parse.urlencode({"keys": STATUS_KEY})).get("values", {}).get(STATUS_KEY)
        return json.loads(base64.b64decode(raw)) if raw else {}
    want, first, seen, bad = max(1, math.ceil(minutes)), status().get("tick"), {}, []
    end = clock() + (GRACE_MINUTES * 60 if scheduled else want * 60 + 5)
    while clock() < end and not (scheduled and len(seen) == want):
        sleep(10)
        doc = status()
        tick = doc.get("tick")
        if tick is None or tick == first:
            continue
        if tick not in seen:
            if scheduled:
                bad += [f"minute {tick}: {why}" for why in minute_problems(doc, clock())]
                if ours := [c.get("name") for c in active_commands(device) if str(c.get("name", "")).startswith("eplus-twin")]:
                    bad.append(f"minute {tick}: the platform has an active command {ours[0]}")
                if not seen:
                    end = clock() + (want - 1) * 60 + 25
            say(f"minute {tick}, {len(seen) + 1} of {want}" if scheduled else f"minute {tick}")
        seen[tick] = doc  # the newest one: what was sent to the twin server is stored a moment later
    if not scheduled:
        return [f"the edge service still works: {len(seen)} minutes"] if seen else []
    ticks = list(seen)
    if len(seen) < want:
        bad.append(f"{len(seen)} of {want} minutes were completed" + ("" if seen else f"; none within {GRACE_MINUTES} minutes"))
    if gaps := [b - a - 1 for a, b in zip(ticks, ticks[1:]) if b != a + 1]:
        bad.append(f"minutes are missing or came twice: {gaps}")
    if len(ticks) > 1:
        a, b = seen[ticks[0]].get("counts") or {}, seen[ticks[-1]].get("counts") or {}
        if any(not isinstance(c.get(k), int) for c in (a, b) for k in ("ticks", "missed")):
            bad.append("the service does not count its minutes")
        else:
            if b["missed"] != a["missed"]:
                bad.append(f"the service counts {b['missed'] - a['missed']} missed minutes")
            if b["ticks"] - a["ticks"] != ticks[-1] - ticks[0]:
                bad.append(f"the service decided {b['ticks'] - a['ticks'] + 1} times in {ticks[-1] - ticks[0] + 1} minutes")
    if seen:
        bad += told_apart(list(seen.values()), say)
    return bad


def active_commands(device: Device) -> list[dict]:
    rows = device.json("/api/v2/command").get("commands")
    if not isinstance(rows, list):
        raise SystemExit("FAIL: the platform does not list its active commands")
    return rows


def told_apart(docs: list[dict], say) -> list[str]:
    """What the watch says about the twin server and about commands, and what it leaves open."""
    twin = [d.get("twin") or {} for d in docs]
    taken, sent, on = sum(t.get("accepted") or 0 for t in twin), sum(t.get("sent") or 0 for t in twin), [t for t in twin if t.get("live")]
    say("commands: the package tried none, and the platform lists none of it. That the platform or the gateway would deny one is not shown here: it is a fact of the preflight")
    if not on:
        say("twin server: no readings were taken, so nothing was compared there" + (f" ({twin[-1]['note']})" if twin[-1].get("note") else ""))
        return []
    say(f"twin server: took {taken} of {sent} delivered readings. Compare their point and time with its receipts by themselves; this watch did not")
    short = [d for d in docs if (d.get("comparison") or {}).get("state") != "ready"]
    return ["live predictions are on, and the service says that a comparison is not possible. Switch them off"] if short else []


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    sub.add_parser("number").add_argument("--package", type=Path, required=True)
    p = sub.add_parser("plan")
    p.add_argument("--package", type=Path, required=True)
    p.add_argument("--before", type=Path, required=True)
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
            p.add_argument("--statement", type=Path, help="only when the hook can not confirm that its simulation stopped: what a person saw on the twin server (EDGE_RUNBOOK.md)")
        if name == "check":
            p.add_argument("--watch-minutes", type=float, default=0, help="also follow the scheduled hook for this long")
    args = ap.parse_args(argv)
    if args.command == "number":
        print(list_sha(args.package))
        return 0
    if args.command == "plan":
        before = json.loads((args.before / "before.json").read_text(encoding="utf-8-sig"))
        remove, why = cleanup(before, args.package)
        print("for the approval: " + json.dumps({"removes": sorted(remove)}))
        print("\n".join([f"deletes {rel} {sha}" for rel, sha in remove.items()] + [f"keeps {rel}, which is not of this app" for rel in preserved(before, args.package)] + [f"REFUSED: {w}" for w in why]))
        return 2 if why else 0
    user, pw = os.environ.get("NF_USER", ""), os.environ.get("NF_PASS", "")
    device = Device(args.url, os.environ.get("NF_TOKEN", ""), f"{user}:{pw}" if user and pw else "")
    read = lambda p: json.loads(p.read_text(encoding="utf-8-sig"))

    if args.command == "look":
        doc = {**device.look(), "kept": None, "kept_sha": None, "receipt": None}
        why = keep(doc, args.package) if args.package else ["no --package"]
        args.out.mkdir(parents=True)
        (args.out / "before.json").write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(f"installed: {doc['installed']}; way back: {'yes' if doc['kept'] else 'no, ' + '; '.join(why) if doc['installed'] else 'not needed'}; other applications: {len(doc['other_apps'])}; edge service: {edge_mode(doc['keys'])}")
        print("for the approval: " + json.dumps({"look": evidence(doc), "recovery": doc["kept_sha"], **({"legacy": {k: doc["receipt"][k] for k in ("raw_sha256", "registration_sha256", "not_shown_by_device")}} if doc["kept"] and doc["receipt"] else {})}))
        return 0 if doc["kept"] or not doc["installed"] else 2
    before, record = read(args.before / "before.json"), Record(args.before)
    if args.command == "install":
        bad = install(device, args.package, before, read(args.facts), read(args.approval), deploy_nf.MemoryGuard(args.memory_command), record)
    elif args.command == "back":
        room = deploy_nf.MemoryGuard(args.memory_command) if args.memory_command else lambda last=False: None
        bad = back(device, args.package, before, args.replaces, read(args.approval), room, record, read(args.statement) if args.statement else None)
    else:
        bad = findings(device, args.package, before)
        if args.watch_minutes and not bad:
            bad = watch(device, not one_hook(args.package), args.watch_minutes, say=lambda text: print(text, flush=True))
    print("\n".join(bad) if bad else "PASS: the device holds this package, and everything else is as it was")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
