"""Preflight of an edge device from written facts, and a local rehearsal of install, failure and rollback.

  python rehearse_deploy.py preflight facts.json          # exit 2 when any check says stop
  python rehearse_deploy.py rehearse --viewer-dist DIR    # package, check, install and roll back against a mock on 127.0.0.1
  python rehearse_deploy.py hashes <package>              # the file list that Normal Framework should hold
  python rehearse_deploy.py scan <package>                # secrets, private addresses, local paths

Nothing here contacts a device: preflight only reads a file, and the rehearsal only talks to the mock that it starts itself,
with a made-up token. The mock is a test double and proves nothing about Normal Framework. See EDGE_RUNBOOK.md.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import hashlib
import io
import json
import os
import re
import secrets
import shutil
import sys
import tempfile
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import deploy_nf

APP_ID = deploy_nf.EPLUS_APP
OTHER_APP = "other-app"
NF_PORT = "8090"
DISK_STOP_MB, DISK_WARN_MB = 200, 500
MEMORY_STOP_MB, MEMORY_WARN_MB = 120, 180
TEMP_WARN_C, TEMP_STOP_C = 70, 80  # Raspberry Pi throttles progressively from 80 C and fully at 85 C
# vcgencmd get_throttled: bits 0-3 are true now, the same conditions 16 bits higher have happened since boot
THROTTLE = {0: "undervoltage", 1: "ARM frequency capped", 2: "currently throttled", 3: "soft temperature limit"}
THROTTLE_PAST = {16: "undervoltage", 17: "ARM frequency capping", 18: "throttling", 19: "soft temperature limit"}


# --- preflight -----------------------------------------------------------------------------------
def _number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 else None


def _architecture(f):
    arch = f.get("architecture")
    if arch in ("aarch64", "arm64", "x86_64", "amd64"):
        return "pass", arch
    if arch in ("armv7l", "armv8l"):
        return "warn", f"{arch} is 32 bit: confirm that this Normal Framework build supports it"
    return "stop", f"architecture {arch!r} is unknown or not supported"


def _disk(f):
    free = _number(f.get("disk_free_mb"))
    if free is None:
        return "stop", "free disk space is unknown"
    result = "stop" if free < DISK_STOP_MB else "warn" if free < DISK_WARN_MB else "pass"
    return result, f"{free:.0f} MB free (stop below {DISK_STOP_MB}, warn below {DISK_WARN_MB})"


def _memory(f):
    free = _number(f.get("mem_available_mb"))
    if free is None:
        return "stop", "available memory is unknown"
    result = "stop" if free < MEMORY_STOP_MB else "warn" if free < MEMORY_WARN_MB else "pass"
    return result, f"{free:.0f} MB available (stop below {MEMORY_STOP_MB}, warn below {MEMORY_WARN_MB})"


def _swap(f):
    total, used = _number(f.get("swap_total_mb")), _number(f.get("swap_used_mb"))
    if total is None or used is None:
        return "stop", "swap is unknown"
    if total == 0:
        return "warn", "no swap: running out of memory stops processes at once"
    share = used / total
    result = "stop" if share > 0.9 else "warn" if share > 0.5 else "pass"
    return result, f"{used:.0f} of {total:.0f} MB swap in use"


def _throttling(f):
    if f.get("raspberry_pi") is False:
        return "pass", "not a Raspberry Pi: no throttle flags to read"
    if f.get("raspberry_pi") is not True:
        return "stop", "it is unknown whether this is a Raspberry Pi"
    text = str(f.get("throttled", "")).strip().removeprefix("throttled=")
    if not re.fullmatch(r"0x[0-9a-fA-F]+", text):
        return "stop", "the output of vcgencmd get_throttled is unknown"
    flags = int(text, 16)
    now = [name for bit, name in THROTTLE.items() if flags >> bit & 1]
    past = [name for bit, name in THROTTLE_PAST.items() if flags >> bit & 1]
    unknown = flags & ~sum(1 << bit for bit in (*THROTTLE, *THROTTLE_PAST))
    parts = [f"now: {', '.join(now)}"] if now else []
    parts += [f"since boot: {', '.join(past)}"] if past else []
    parts += [f"unknown bits {unknown:#x}"] if unknown else []
    return "stop" if now or unknown else "warn" if past else "pass", "; ".join(parts) or "no flag set"


def _temperature(f):
    c = _number(f.get("temperature_c"))
    if c is None:
        return "stop", "temperature is unknown"
    result = "stop" if c >= TEMP_STOP_C else "warn" if c >= TEMP_WARN_C else "pass"
    return result, f"{c:.0f} C (warn from {TEMP_WARN_C}, stop from {TEMP_STOP_C})"


def _clock(f):
    if f.get("clock_synchronised") is True:
        return "pass", "clock is synchronised"
    return "stop", "clock is not synchronised" if f.get("clock_synchronised") is False else "clock state is unknown"


def _application(f):
    app = f.get("app") if isinstance(f.get("app"), dict) else {}
    if app.get("installed") is False:
        return "pass", "not installed yet: nothing to back up"
    if app.get("installed") is not True or not app.get("version"):
        return "stop", "the installed application version is unknown"
    if app.get("backup_version") != app["version"]:
        return "stop", f"version {app['version']} is installed and there is no backup of exactly that version"
    return "pass", f"version {app['version']} is installed and backed up"


def _port(f):
    listening = f.get("listening")
    owner = listening.get(NF_PORT) if isinstance(listening, dict) else None
    if not owner:
        return "stop", f"it is unknown what listens on port {NF_PORT}, or nothing does"
    if owner != "normalframework":
        return "stop", f"port {NF_PORT} is held by {owner!r}, not by Normal Framework"
    return "pass", f"Normal Framework holds port {NF_PORT}; the static app opens no port of its own"


def _twin(f):
    twin, want = f.get("twin") if isinstance(f.get("twin"), dict) else {}, f.get("expected_twin_version")
    if twin.get("reachable") is not True:
        return "stop", "the twin server is not known to be reachable from the device"
    if twin.get("ok") is not True:
        return "stop", "the twin server does not report healthy"
    if not want or twin.get("version") != want:
        return "stop", f"twin server version {twin.get('version')!r}, expected {want!r}"
    return "pass", f"twin server {want} is healthy"


CHECKS = (("architecture", _architecture), ("disk", _disk), ("memory", _memory), ("swap", _swap), ("throttling", _throttling),
          ("temperature", _temperature), ("clock", _clock), ("application", _application), ("port", _port), ("twin", _twin))


def preflight(facts: dict) -> list[dict]:
    """One pass, warn or stop for every check. A fact that is missing or unreadable is a stop."""
    return [dict(zip(("check", "result", "reason"), (name, *check(facts)))) for name, check in CHECKS]


# --- package -------------------------------------------------------------------------------------
def package_files(root: Path) -> dict[str, Path]:
    return {p.relative_to(root).as_posix(): p for p in sorted(root.rglob("*")) if p.is_file()}


def hashes(root: Path) -> dict[str, str]:
    """The list that deploy_nf.py leaves on Normal Framework for this package (app.json is not uploaded as a file)."""
    return {rel: hashlib.sha256(p.read_bytes()).hexdigest() for rel, p in package_files(root).items() if rel != "app.json"}


SECRET_NAMES = re.compile(r"(^|/)\.env|\.(pem|key|p12|pfx|map)$", re.I)
EXAMPLE_ADDRESS = "192.168.1.50"  # the made-up address that the viewer and the hook show as a hint
CONTENT = {
    "private address": re.compile(r"(?<![\w.])(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}(?![\w.])"),
    "absolute local path": re.compile(r"[A-Za-z]:[\\/]{1,2}Users[\\/]|(?<![\w./-])/(home|Users)/[A-Za-z][\w.-]*/"),
    "private key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    "token": re.compile(r"Bearer [A-Za-z0-9._~+/-]{16,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bsk-[A-Za-z0-9_-]{24,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.eyJ[\w-]+"),
    "password in an address": re.compile(r"\bhttps?://[^/\s\"'`<>:@]+:[^/\s\"'`<>@]+@"),
}


PLAIN_TWIN = re.compile(r"https?://[A-Za-z0-9.-]+(:\d{1,5})?/?")


def without_own_twin(root: Path) -> dict[str, str]:
    """The text of the three files in which the packager writes the address of the twin server, without it: {file: text}.

    Only the exact text that the packager makes from the settings of this package is taken out, once. Every other address stays and is found."""
    files = package_files(root)
    read = lambda rel: files[rel].read_bytes().decode("latin-1") if rel in files else ""
    out, config = {}, f"static/{deploy_nf.CONFIG}"
    try:
        settings = json.loads(files[config].read_text(encoding="utf-8"))
        twin = settings["twin"]
        if not PLAIN_TWIN.fullmatch(twin):
            return {}
        line = lambda s: f"const DEFAULT_CONFIG = {json.dumps(deploy_nf.edge_defaults(s), ensure_ascii=True)};"
        places = {config: (f'"twin": {json.dumps(twin)}', '"twin": ""'), "hooks/edge_twin.js": (line(settings), line({**settings, "twin": ""}))}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, SystemExit):
        return {}
    for rel, (own, rest) in places.items():
        if read(rel).count(own) == 1:
            out[rel] = read(rel).replace(own, rest)
    if read("static/site/site.json") == json.dumps({"twin": twin}) + "\n":
        out["static/site/site.json"] = ""
    return out


def scan_package(root: Path, own_twin: bool = False) -> list[str]:
    """Findings as "file: kind". The matched text is never repeated. own_twin lets the address of its own twin server through, where the packager puts it."""
    rest = without_own_twin(root) if own_twin else {}
    own = [v for k in ("NF_TOKEN", "NF_PASS", "TWIN_API_KEY") if len(v := os.environ.get(k, "")) >= 6]
    local = [form for path in (deploy_nf.REPO, Path.home())
             for form in (str(path), path.as_posix(), str(path).replace("\\", "\\\\"))]
    found = []
    for rel, path in package_files(root).items():
        text = path.read_bytes().decode("latin-1")
        kinds = [kind for kind, pattern in CONTENT.items()
                 if any(kind != "private address" or m.group() != EXAMPLE_ADDRESS for m in pattern.finditer(rest.get(rel, text) if kind == "private address" else text))]
        if any(v in text for v in own):
            kinds.append("a credential of this shell")
        if any(v in text for v in local):
            kinds.append("a path of this computer")
        if SECRET_NAMES.search(rel):
            kinds.append("a file that does not belong in a package")
        found += [f"{rel}: {kind}" for kind in kinds]
    return found


def left_out_references(package: Path) -> list[str]:
    """Page files that name the embed library, which the package leaves out. None means the page can not ask for it."""
    return [rel for rel, p in package_files(package).items() if rel.startswith("static/") and p.suffix in (".html", ".js", ".css", ".json")
            and re.search(rb"embed/|house-viewer", p.read_bytes())]


def build_package(out: Path, viewer_dist: Path | None = None) -> Path:
    """deploy_nf.package() with a placeholder twin address. Never runs npm: the viewer must be built already."""
    dist = viewer_dist or deploy_nf.TWIN / "dist"
    if not (dist / "index.html").is_file() or (viewer_dist is None and deploy_nf.twin_viewer_dist_stale(dist)):
        raise SystemExit("FAIL: no current viewer build; run npm run build in energyplus-twin/viewer, or give --viewer-dist")
    with mock.patch.object(deploy_nf, "ensure_twin_built", lambda read_only=False: dist):
        deploy_nf.package(out, settings=deploy_nf.point_settings({}, {"twin": "http://twin.example:5010"}))
    return out


def make_previous(package: Path, out: Path) -> Path:
    """A made-up earlier version of a package: another hook, no scheduled hook, another page, one file more and one file less."""
    shutil.copytree(package, out)
    (out / "hooks" / "edge_twin.js").unlink(missing_ok=True)
    manifest = json.loads((out / "app.json").read_text(encoding="utf-8"))
    manifest["hooks"] = [h for h in manifest["hooks"] if h["id"] != deploy_nf.EDGE_HOOK]
    manifest["files"].pop("/hooks/edge_twin.js", None)
    (out / "app.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    hook, page = out / "hooks" / "eplus_twin.js", out / "static" / "index.html"
    hook.write_bytes(hook.read_bytes() + b"\n// earlier version\n")
    page.write_bytes(page.read_bytes().replace(b"</body>", b'<script src="./earlier.js"></script></body>') + b"<!-- earlier -->\n")
    (out / "static" / "earlier.js").write_bytes(b"// only in the earlier version\n")
    dropped = sorted(p for p in (out / "static").rglob("*.txt"))[:1]
    for path in dropped:
        path.unlink()
    return out


# --- disposable Normal Framework double ----------------------------------------------------------
class MockNF(ThreadingHTTPServer):
    """Apps, files and hooks in memory, on an unused loopback port. Faults: die_after, full_after (uploads), corrupt (a file),
    keep (a file that can not be deleted), no_content (page files are not handed out, only their size), no_read (the call that reads any file of
    an app is not known) and cut = (n, how): the connection ends at the n-th change, "before" it, "after" it, or "half" of an upload.

    The answers follow the API definitions that Normal Framework 3.10 brings along (automation/v1/program.proto): the list of apps shows files and
    hooks, a hook that is sent again is merged into the old one, and GET .../files/<path> reads a file as base64. Seen on an isolated Normal
    Framework 3.10: every registered hook has a file hooks-update/<id>.json with its registration, which goes with the hook; to read a file
    that is not there answers 500, and to delete one answers 400."""

    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), _Handler)
        self.token = "rehearsal-" + secrets.token_hex(12)
        self.files, self.hooks, self.log, self.keys = {}, {}, [], {}
        self.die_after = self.full_after = self.corrupt = self.keep = None
        self.uploads, self.dead, self.no_content, self.no_read, self.cut, self.changes = 0, False, False, False, None, 0
        self.url = f"http://127.0.0.1:{self.server_address[1]}"
        self.gone = 404  # or 400, or "page"

    def add_app(self, app_id: str, files: dict) -> None:
        self.files[app_id] = dict(files)
        self.hooks[app_id] = {}

    def held(self, app_id: str) -> dict:
        """The files of an app, with the records that the platform writes by itself. It leaves out what has the value zero, such as MODE_DISABLED."""
        records = {f"hooks-update/{k}.json": json.dumps({f: v for f, v in h.items() if f != "status" and v != "MODE_DISABLED"}, indent=2).encode() for k, h in self.hooks[app_id].items()}
        return {**records, **self.files[app_id]}

    def snapshot(self, app_id: str) -> dict:
        return {"files": dict(self.files.get(app_id, {})), "hooks": json.loads(json.dumps(self.hooks.get(app_id, {})))}

    def heal(self) -> None:
        self.die_after = self.full_after = self.corrupt = self.keep = None
        self.uploads, self.dead, self.no_content, self.no_read, self.cut, self.changes = 0, False, False, False, None, 0

    def shown(self, app_id: str) -> dict:
        files = [{"path": "/" + rel, "hash": hashlib.md5(b).hexdigest(), "size": str(len(b)), "mtime": "2026-01-01T00:00:00Z"} for rel, b in sorted(self.held(app_id).items())]
        hooks = [{**h, "lastRun": {"pid": secrets.token_hex(4)}} for h in self.hooks[app_id].values()]
        return {"id": app_id, "name": app_id, "runtime": "RUNTIME_NODE_JS", "status": "STATUS_INSTALLED", "files": files, "hooks": hooks,
                "auth": {"apiKey": {"scopes": ["normalgw.hpl.v1.readwrite", "normalgw.hpl.v2.readwrite"], "clientId": "made", "clientSecret": "made-secret"}}}

    def writes(self) -> list:
        return [entry for entry in self.log if entry[0] not in ("GET", "HEAD")]


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, code, body=b"{}"):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Test-Double", "rehearse_deploy")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def missing(self):
        """A file that is not there. Which of the three answers a platform gives is not known for every version."""
        gone = self.server.gone
        return self.answer(200, b"<!DOCTYPE html><html>console</html>") if gone == "page" else self.answer(gone)

    def handle_any(self):
        nf, method, path = self.server, self.command, self.path.partition("?")[0]
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        upload = method == "POST" and "/files/" in path
        if upload and nf.die_after is not None and nf.uploads >= nf.die_after:
            nf.dead = True
        if nf.dead:
            self.close_connection = True
            return None
        if self.headers.get("Authorization") != "Bearer " + nf.token:
            return self.answer(401)
        nf.log.append((method, path))
        if method not in ("GET", "HEAD") and nf.cut:
            nf.changes += 1
            if nf.changes == nf.cut[0]:
                nf.dead = True
                if nf.cut[1] == "before" or (nf.cut[1] == "half" and not upload):
                    self.close_connection = True
                    return None
                if nf.cut[1] == "half":
                    body = base64.b64decode(json.loads(raw))
                    app_id, _, rel = path.removeprefix("/api/v1/apps/").partition("/files/")
                    nf.files[app_id][rel] = body[:len(body) // 2]
                    self.close_connection = True
                    return None
                self.answer = lambda *args: setattr(self, "close_connection", True)  # done, and nobody hears it
        if path == "/api/v1/point/configkeys" and method == "GET":
            asked = urllib.parse.parse_qs(self.path.partition("?")[2]).get("keys", [])
            return self.answer(200, json.dumps({"values": {k: nf.keys[k] for k in asked if k in nf.keys}}).encode())
        if path == "/api/v1/apps":
            if method == "POST":
                nf.add_app(deploy_nf.nf_slug_from_name(json.loads(raw)["name"]), {})
                return self.answer(200)
            apps = [nf.shown(a) for a in nf.files]
            return self.answer(200, json.dumps({"applications": apps}).encode())
        if path.startswith("/api/v1/apps/static/"):
            app_id, _, rel = path.removeprefix("/api/v1/apps/static/").partition("/")
            body = nf.files.get(app_id, {}).get("static/" + rel)
            if body is not None and nf.no_content and method == "GET" and not rel.endswith("_files.json") and rel != deploy_nf.CONFIG:
                return self.answer(405)
            return self.missing() if body is None else self.answer(200, body)
        app_id, _, rest = path.removeprefix("/api/v1/apps/").partition("/")
        if app_id not in nf.files:
            return self.answer(404)
        if rest.startswith("files/"):
            rel = rest.removeprefix("files/")
            if method == "GET":
                if nf.no_read:
                    return self.answer(200, b"<!DOCTYPE html><html></html>")  # what the platform says to a path that it does not know
                body = nf.held(app_id).get(rel)
                return self.answer(500) if body is None else self.answer(200, json.dumps({"data": base64.b64encode(body).decode(), "totalCount": str(len(body))}).encode())
            if method == "DELETE":
                if rel == nf.keep:
                    return self.answer(500)
                return self.answer(200 if nf.files[app_id].pop(rel, None) is not None else 400)
            if nf.full_after is not None and nf.uploads >= nf.full_after:
                return self.answer(507, b'{"error": "no space left on device"}')
            nf.uploads += 1
            body = base64.b64decode(json.loads(raw))
            if rel == nf.corrupt:
                body = bytes([body[0] ^ 1]) + body[1:]  # same size, other content
            nf.files[app_id][rel] = body
            return self.answer(200)
        if rest == "hooks" and method == "POST":
            hook = json.loads(raw)
            nf.hooks[app_id][hook["id"]] = {**nf.hooks[app_id].get(hook["id"], {}), **hook}
            return self.answer(200)
        if rest.startswith("hooks/"):
            hook, _, tail = rest.removeprefix("hooks/").partition("/")
            if method == "DELETE":
                return self.answer(200 if nf.hooks[app_id].pop(hook, None) is not None else 404)
            if tail == "runs":
                return self.answer(200, b'{"runs": [{"pid": "1", "state": "STATE_SUCCESS"}]}')
            return self.answer(200, b'{"pid": "1"}')
        return self.answer(200 if rest == "restart" else 404)

    do_GET = do_POST = do_PATCH = do_DELETE = do_HEAD = handle_any


@contextlib.contextmanager
def mock_nf():
    nf = MockNF()
    thread = threading.Thread(target=nf.serve_forever, args=(0.05,), daemon=True)
    thread.start()
    try:
        loopback = {"no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"}
        with mock.patch.dict(os.environ, loopback), mock.patch.object(deploy_nf, "RETRY_S", 0):
            yield nf
    finally:
        nf.shutdown()
        nf.server_close()


# --- checks against the server -------------------------------------------------------------------
def install(nf: MockNF, package: Path, token: str | None = None) -> dict:
    """The usual deploy, fed with an already checked package in place of a new build."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "nf_app"

        def use(engine="energyplus", settings=None):
            shutil.copytree(package, out)
            if settings is not None:
                (out / "static" / deploy_nf.CONFIG).write_text(json.dumps(settings, indent=1) + "\n", encoding="utf-8", newline="\n")
            return list(package_files(out).values())

        with mock.patch.object(deploy_nf, "OUT", out), mock.patch.object(deploy_nf, "package", use):
            return deploy_nf.deploy(nf.url, nf.token if token is None else token)


def rollback(nf: MockNF, previous: Path, replaces: Path) -> dict:
    return deploy_nf.deploy(nf.url, nf.token, from_dir=previous, replaces=replaces)


def fetch(nf: MockNF, app_id: str, rel: str) -> bytes | None:
    try:
        return deploy_nf.request(nf.url, "GET", f"/api/v1/apps/static/{app_id}/{rel}", None, nf.token, tries=1)[1]
    except OSError:
        return None


def differences(nf: MockNF, package: Path) -> list[str]:
    """Files that the server does not hold as packaged. Static files are fetched; hooks are only visible in the double."""
    bad = []
    for rel, digest in hashes(package).items():
        body = fetch(nf, APP_ID, rel.removeprefix("static/")) if rel.startswith("static/") else nf.files.get(APP_ID, {}).get(rel)
        if body is None or hashlib.sha256(body).hexdigest() != digest:
            bad.append(rel)
    listed = fetch(nf, APP_ID, deploy_nf.MANIFEST.removeprefix("static/"))
    if listed is None or json.loads(listed) != hashes(package):
        bad.append(deploy_nf.MANIFEST)
    return bad


def page_loads(nf: MockNF, app_id: str) -> bool:
    """index.html and everything it names are served. The page is not run in a browser."""
    page = fetch(nf, app_id, "index.html")
    if page is None:
        return False
    refs = re.findall(r"""(?:src|href)=["'](?:\./)?([\w][\w./-]*)""", page.decode("utf-8", "replace"))
    return all(fetch(nf, app_id, ref) is not None for ref in refs)


# --- rehearsal -----------------------------------------------------------------------------------
OTHER_FILES = {"hooks/other.js": b"other hook\n", "static/index.html": b'<script src="./other.js"></script>\n', "static/other.js": b"// other\n"}


def rehearse(previous: Path, package: Path) -> dict:
    """Install, upgrade, repeat, roll back and break it, all against the double. Each step says what was seen."""
    steps = []

    def step(name: str, ok: bool, seen: str) -> None:
        steps.append({"step": name, "ok": bool(ok), "seen": seen})

    def other_intact(nf):
        return nf.files[OTHER_APP] == OTHER_FILES and page_loads(nf, OTHER_APP) and not any(f"/{OTHER_APP}/" in p for _, p in nf.writes())

    with contextlib.redirect_stdout(io.StringIO()):
        with mock_nf() as nf:
            nf.add_app(OTHER_APP, OTHER_FILES)
            install(nf, previous)
            first = nf.snapshot(APP_ID)
            bad = differences(nf, previous)
            step("first install beside another app", not bad and page_loads(nf, APP_ID) and other_intact(nf),
                 f"{len(bad)} files differ; both pages load; the other app is unchanged")
            install(nf, package)
            installed = nf.snapshot(APP_ID)
            bad = differences(nf, package)
            step("upgrade", not bad and page_loads(nf, APP_ID) and other_intact(nf), f"{len(bad)} files differ from the package")
            nf.log.clear()
            again = install(nf, package)
            restarts = sum(p.endswith("/restart") for _, p in nf.writes())
            step("second run", nf.snapshot(APP_ID) == installed and not again["files_uploaded"],
                 f"no file or hook changed; it still asks the hook to stop its simulation and restarts the app ({restarts} restart)")
            page = nf.files[APP_ID]["static/index.html"]
            nf.files[APP_ID]["static/index.html"] = bytes([page[0] ^ 1]) + page[1:]
            repaired = install(nf, package)
            step("a damaged file is sent again", nf.snapshot(APP_ID) == installed and repaired["files_uploaded"] == 1,
                 "a page damaged on the server, at the same size, was found and sent again")
            rollback(nf, previous, package)
            step("rollback", nf.snapshot(APP_ID) == first and page_loads(nf, APP_ID) and other_intact(nf),
                 "files, file list and hooks equal the first install byte for byte")

        changed = [rel for rel, digest in hashes(package).items() if hashes(previous).get(rel) != digest]
        static = [rel for rel in changed if rel.startswith("static/") and (package / rel).stat().st_size]
        halfway = 2 + max(1, len(changed) // 2)  # the two file lists are uploaded first
        faults = (("the mock dies halfway", {"die_after": halfway}), ("disk full", {"full_after": halfway}),
                  ("wrong token", {}), ("a file differs", {"corrupt": static[-1] if static else None}))
        for name, fault in faults:
            with mock_nf() as nf:
                nf.add_app(OTHER_APP, OTHER_FILES)
                install(nf, previous)
                before = nf.snapshot(APP_ID)
                nf.heal()
                nf.log.clear()
                vars(nf).update(fault)
                try:
                    install(nf, package, "wrong" if name == "wrong token" else None)
                    error = ""
                except (Exception, SystemExit) as exc:
                    error = f"{type(exc).__name__}: {exc}"[:120]
                nf.heal()
                bad, loads = differences(nf, package), page_loads(nf, APP_ID)
                if name == "wrong token":
                    ok = "401" in error and nf.snapshot(APP_ID) == before and not nf.writes()
                    step(name, ok and other_intact(nf), "refused with 401 before any change")
                    continue
                if name == "a file differs":
                    detected = fault["corrupt"] in bad and "other content of the same size" in error
                    seen = f"deploy stopped on the content after one more try; {len(bad)} file(s) differ before rollback"
                else:
                    detected = bool(error) and bool(bad)
                    seen = f"deploy stopped ({error.split(':')[0]}); page {'still loads' if loads else 'is broken'} before rollback"
                if name == "the mock dies halfway":
                    # go on without rolling back: the next usual deploy must clean up after the stopped one
                    install(nf, package)
                    stale = set(hashes(previous)) - set(hashes(package))
                    detected = detected and not differences(nf, package) and not stale & set(nf.files[APP_ID])
                    seen += f"; a second deploy finished and removed {len(stale)} stale file(s)"
                rollback(nf, previous, package)
                step(name, detected and nf.snapshot(APP_ID) == before and page_loads(nf, APP_ID) and other_intact(nf),
                     seen + "; rollback restored the earlier version byte for byte")
    return {"evidence": "test double on 127.0.0.1", "ok": all(s["ok"] for s in steps), "steps": steps}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    pre = sub.add_parser("preflight")
    pre.add_argument("facts", type=Path)
    pre.add_argument("--expect-twin-version")
    run = sub.add_parser("rehearse")
    run.add_argument("--viewer-dist", type=Path, help="a built viewer; default energyplus-twin/viewer/dist")
    run.add_argument("--work", type=Path, help="folder that does not exist yet; default a temporary one")
    for name in ("hashes", "scan"):
        sub.add_parser(name).add_argument("package", type=Path)
    args = ap.parse_args(argv)

    if args.command == "preflight":
        facts = json.loads(args.facts.read_text(encoding="utf-8-sig"))
        if args.expect_twin_version:
            facts["expected_twin_version"] = args.expect_twin_version
        results = preflight(facts)
        for row in results:
            print(f"{row['result'].upper():5} {row['check']}: {row['reason']}")
        stops = sum(r["result"] == "stop" for r in results)
        print(f"STOP: {stops} check(s) stop the install" if stops else "No check stops the install. Read every WARN.")
        return 2 if stops else 0
    if args.command != "rehearse" and not args.package.is_dir():
        raise SystemExit(f"FAIL: no package folder at {args.package}")
    if args.command == "hashes":
        print(json.dumps(hashes(args.package), indent=1))
        return 0
    if args.command == "scan":
        found = scan_package(args.package, own_twin=True)
        print("\n".join(found) if found else "PASS: nothing found")
        if without_own_twin(args.package) and scan_package(args.package):
            print("It holds the private address of your twin server. Do not share the folder")
        return 1 if found else 0

    work = args.work or Path(tempfile.mkdtemp(prefix="edge-rehearsal-"))
    package = build_package(work / "package", args.viewer_dist)
    again = build_package(work / "package-again", args.viewer_dist)
    previous = make_previous(package, work / "previous")
    found, listed = scan_package(package), hashes(package)
    (work / "hashes.json").write_text(json.dumps(listed, indent=1) + "\n", encoding="utf-8", newline="\n")
    sizes = sorted(((p.stat().st_size, rel) for rel, p in package_files(package).items()), reverse=True)
    report = rehearse(previous, package)
    report["package"] = {"files": len(sizes), "bytes": sum(s for s, _ in sizes), "findings": found,
                         "names_left_out": left_out_references(package), "same_when_packaged_twice": hashes(again) == listed,
                         "list_sha256": hashlib.sha256((work / "hashes.json").read_bytes()).hexdigest()}
    report["ok"] = report["ok"] and not found and not report["package"]["names_left_out"] and report["package"]["same_when_packaged_twice"]
    (work / "report.json").write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8", newline="\n")
    for size, rel in sizes:
        print(f"{size:>9}  {rel}")
    print(f"package: {len(sizes)} files, {report['package']['bytes']} bytes, list sha256 {report['package']['list_sha256'][:12]}, "
          f"packaged twice {'alike' if report['package']['same_when_packaged_twice'] else 'DIFFERENT'}")
    print("embed/ is left out; page files that name it: " + (", ".join(report["package"]["names_left_out"]) or "none"))
    print("scan: " + ("; ".join(found) if found else "nothing found"))
    for row in report["steps"]:
        print(f"{'PASS' if row['ok'] else 'FAIL'}  {row['step']}: {row['seen']}")
    print(f"{'PASS' if report['ok'] else 'FAIL'}: rehearsal against a test double; nothing was deployed. Files in {work}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
