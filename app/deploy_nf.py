"""Package and deploy the EnergyPlus twin app to Normal Framework (app id energyplus-twin, React viewer + eplus-twin hook).

  python deploy_nf.py --package-only          # build results/nf_app/ (hook + viewer), no NF needed
  NF_URL=http://<edge>:8090 python deploy_nf.py --twin http://<twin-host>:5010 --zone-temp ai.12
  python deploy_nf.py --package-only --engine legacy-boptest   # Lesson 10 BOPTEST + Unity package for teaching

The EnergyPlus settings are kept in static/twin_config.json on Normal Framework and stay at the next deploy.

Normal Framework serves an app's static/ folder at /api/v1/apps/static/<app-id>/ on the console origin.
Credentials come from NF_TOKEN or NF_USER / NF_PASS; nothing is stored in the repository.

A redeploy first stops the simulation of the running hooks, then uploads the files that changed or that Normal
Framework no longer serves as packaged. Short errors are retried, every static file is compared by its SHA-256
(by size only when the content is not handed out, and that is said), and files that an earlier version left
behind are deleted, also after a deploy that stopped halfway. This script does not compare hooks; edge_release.py reads them back.

Keep the folder of every package that was installed: --from-package sends one again as it is, every file, which is
how to go back. See EDGE_RUNBOOK.md.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import gzip
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent.parent
APP_DIR = HERE / "nf_app"
WEBGL = HERE.parent / "tutorial05" / "webgl"
TWIN = REPO / "energyplus-twin" / "viewer"
SHARED_UI = HERE.parent / "tutorial09" / "twin_ui.js"  # overlay on the legacy Unity viewer only
UNITY_DIR = "unity"  # static/unity/ — Lesson 5 WebGL + twin_ui + bridge (learning path)
OUT = HERE / "results" / "nf_app"  # the package that you mean to install
LEGACY_OUT = HERE / "results" / "nf_app_legacy"  # apart, so that the teaching package never takes the place of the other
# The bridge must run before the inline script that starts loading webgl.loader.js, so it goes in <head>, not deferred.
# {v} is a hash of the three scripts, so a browser never keeps an older one after a redeploy.
PAGE_SCRIPTS = ("twin_ui.js", "twin_points.js", "unity_bridge.js", "twin_bar.js")
HEAD_INJECT = '<script src="twin_points.js?v={v}"></script>\n<script src="unity_bridge.js?v={v}"></script>\n</head>'
INJECT = '<script src="twin_ui.js?v={v}" defer></script>\n<script src="twin_bar.js?v={v}" defer></script>\n</body>'
MANIFEST = "static/deployed_files.json"  # file -> sha256 of the version on Normal Framework, written last
# Every name that this script put there and has not removed yet. Only there while a deploy runs, or after one that
# did not finish or could not delete a file.
OWNED = "static/owned_files.json"
# Files of the first Lesson 10 releases, which kept no list.
LEFTOVERS = (
    "static/Build/webgl.framework.js.gz",
    "static/unity_bridge_sw.js",
    "static/twin_ui.js",
    "static/twin_bar.js",
    "static/twin_points.js",
    "static/unity_bridge.js",
    "static/Build/webgl.framework.js",
    "static/Build/webgl.wasm.gz",
    "static/Build/webgl.data.gz",
    "static/Build/webgl.loader.js",
)
RETRIES = 3
RETRY_S = 2.0
FRAMEWORK_GZ = 'frameworkUrl: buildUrl + "/webgl.framework.js.gz"'
# Unity asks the framework for the page address and refuses its own web requests when that is plain http on anything
# but localhost ("Insecure connection not allowed", player setting insecureHttpOption). See unityUrl in unity_bridge.js.
DOCUMENT_URL = "document.URL"
UNITY_URL = "TwinUnityUrl(document.URL)"
STREAMING = 'streamingAssetsUrl: "StreamingAssets"'
LEGACY_MANIFEST = APP_DIR / "app.legacy-boptest.json"
LEGACY_APP = "boptest-twin"
EPLUS_APP, BOPTEST_HOOK, TWIN_HOOK, EDGE_HOOK = "energyplus-twin", "boptest-twin", "eplus-twin", "edge-twin"
EPLUS_APP_SLUG_MISTAKE = "energyplus-digital-twin"  # NF 3.10.9 derived this from the old display name
POINT_FLAGS = {"zoneTemp": "zone_temp", "ductTemp": "supply_air_temp", "heatRelay": "heat_call", "coolRelay": "cool_call"}  # flag -> id in energyplus-twin/bindings
SITE_SERVER = 'name="site-source" content="server"'
CONFIG = "twin_config.json"  # settings of the EnergyPlus page, so that its plain address works
REVISION_LINE = "const HOOK_REVISION = 'source';"
CONTROLLER = REPO / "energyplus-twin" / "controller" / "thermostat_core.js"  # the one copy of the CDL thermostat
CONTROLLER_BEGIN, CONTROLLER_END = "// SHARED_CONTROLLER_BEGIN", "// SHARED_CONTROLLER_END"


def hook_revision(source: str) -> str:
    """SHA-256 of the tracked hook, with LF line ends so that Windows and Linux agree."""
    return hashlib.sha256(source.replace("\r\n", "\n").encode("utf-8")).hexdigest()[:12]


def script_version(unity_static: Path) -> str:
    """Hash of the control scripts of the Unity page, for the ?v= part of their addresses."""
    text = "".join((unity_static / name).read_text(encoding="utf-8") for name in PAGE_SCRIPTS)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def bundle_controller(hook: Path, controller: Path | None = None) -> None:
    """Put thermostat_core.js into the packaged hook in place of its require, so Normal Framework gets one self-contained file."""
    source = hook.read_text(encoding="utf-8").replace("\r\n", "\n")
    if source.count(CONTROLLER_BEGIN) != 1 or source.count(CONTROLLER_END) != 1:
        raise SystemExit("FAIL: eplus_twin.js has no shared controller markers")
    start, stop = source.index(CONTROLLER_BEGIN), source.index(CONTROLLER_END) + len(CONTROLLER_END)
    core = (controller or CONTROLLER).read_text(encoding="utf-8").replace("\r\n", "\n")
    bundled = (f"{CONTROLLER_BEGIN}: bundled from energyplus-twin/controller/thermostat_core.js by deploy_nf.py. Do not edit here.\n"
               "const {\n  BAND_K, MARGIN_K, LIMITS_C, MINUTES_TO_PROVE, POWER_ON_W, POWER_OFF_W, thermostat, commands, proveResponse,\n"
               "} = (function () {\n  const module = { exports: {} };\n" + core.rstrip("\n") + "\n  return module.exports;\n})();\n"
               + CONTROLLER_END)
    hook.write_text(source[:start] + bundled + source[stop:], encoding="utf-8", newline="\n")


EDGE_FILES = ("controller/thermostat_core.js", "edge/sequence_core.js", "edge/service.js", "edge/fake_outputs.js", "edge/health.js", "edge/units.js", "edge/nf_ports.js", "edge/web_weather.js", "edge/nf_outputs.js")
OUTPUT_FILES = {"edge/nf_outputs.js", "edge/fake_outputs.js"}  # a package that only watches is built without them
SHADOW_LINE = "const SHADOW_ONLY = false;"
EDGE_BEGIN, EDGE_END = "// EDGE_MODULES_BEGIN", "// EDGE_MODULES_END"
EDGE_DEFAULTS = "const DEFAULT_CONFIG = {};"


# The weather of the live link, under its names; the same list as WEATHER in edge/nf_ports.js, which a test compares.
WEATHER_IDS = ("outdoor_temp", "outdoor_humidity", "sun_direct", "sun_diffuse", "wind_speed", "wind_direction")


def strange_weather(settings: dict | None) -> list[str]:
    """Weather that no part of the live link stands for. One number for all of the sun can not be split into direct and diffuse without a guess."""
    return [r["id"] for r in (settings or {}).get("bindings", []) if re.match(r"(outdoor|outside|sun|solar|wind|irradiance|weather)(_|$)", str(r.get("id"))) and r["id"] not in WEATHER_IDS]


def edge_defaults(settings: dict | None) -> dict:
    """The points of the page for the edge service, by name. It watches with them; an output needs a reviewed configuration."""
    if no := strange_weather(settings):
        raise SystemExit(f"FAIL: the edge service knows no such weather: {', '.join(no)}. It takes {', '.join(WEATHER_IDS)}")
    rows = {r["id"]: r for r in (settings or {}).get("bindings", [])}
    point = lambda name: {"name": rows[name]["real_point"], **{k: rows[name][k] for k in ("real_unit", "pin") if rows[name].get(k)}}
    out = {"mode": "shadow", **{key: point(name) for key, name in (("zone", "zone_temp"), ("heat", "heat_call"), ("cool", "cool_call")) if name in rows}}
    weather = [{"id": name, **point(name)} for name in WEATHER_IDS if name in rows]
    # Under the names of the live predictions of the twin server. A room has the limits of a room sensor.
    sensors = [{**point(name), "id": name.split(":", 1)[1] if name.startswith(("room:", "temp:", "damper:")) else name, **({"room": True} if name.startswith("room:") else {})}
               for name in rows if name.startswith(("room:", "temp:", "damper:", "valve:", "status:")) or name == "supply_air_temp"]
    # This side always brings the weather: each part from a reviewed sensor, or from the web when no such sensor is linked.
    web = (settings or {}).get("web_weather", {})
    if web is not False:
        out["web_weather"] = web or True
    return {**out, **({"weather": weather} if weather else {}), **({"sensors": sensors} if sensors else {}), **({"twin_url": settings["twin"]} if (settings or {}).get("twin") else {})}


OUTPUT_IDS = ("heat_call", "cool_call")
PIN = ("uuid", "object", "device", "unit")
OUTPUT_CODE = (r"new_expiration", r"cancel_on_conflict", r"(?i)command_?id", r"(?i)writeproperty", r"\.delete\s*\(\s*['\"`]/api/")
# The two ways in which these programs list the active commands. The address of the commands in any other place is refused, whatever is done with it there.
OUTPUT_LIST = r"""(?x) \bhttp\.get\(\s*(['"`])/api/v2/command\1\s*,\s*\{\s*params\b
    | (?<![\w$.])(?!(?:post|put|patch|delete|write)\b)[\w$]+\(\s*(['"`])/api/v2/command\2\s*\)\s*,\s*(['"`])command\ list\3"""


UNIT_NAMES = {"F": ("f", "degf", "fahr", "degfahr", "fahrenheit", "degfahrenheit", "degreef", "degreesf", "degreefahrenheit", "degreesfahrenheit"),
              "C": ("c", "degc", "cel", "degcel", "celsius", "degcelsius", "degreec", "degreesc", "degreecelsius", "degreescelsius")}


def unit_of(text) -> str:
    """C, F or nothing. The same names as in edge/units.js; a test compares the two."""
    plain = re.sub(r"[\s_.°º-]", "", str(text or "").lower())
    return next((unit for unit, names in UNIT_NAMES.items() if plain in names), "")


def unit_problem(row: dict) -> str:
    """Why it is not sure what a number of this temperature means."""
    named = {who: str(text) for who, text in (("the review", (row.get("pin") or {}).get("unit")), ("real_unit", row.get("real_unit"))) if str(text or "").strip().upper() not in ("", "UNITS_UNKNOWN", "NO_UNITS")}
    if not named:
        return "has no unit"
    if strange := [text for text in named.values() if not unit_of(text)]:
        return f"has the unit {strange[0]}, which is no known unit of a temperature"
    return "" if len({unit_of(text) for text in named.values()}) == 1 else "has two units: " + ", ".join(f"{who} says {text}" for who, text in named.items())


def shadow_problems(settings: dict | None) -> list[str]:
    """Why these settings do not fit a package that only watches. The points have to be known exactly: a name can move to another device."""
    rows, no = (settings or {}).get("bindings", []), []
    if named := [r["id"] for r in rows if r.get("id") in OUTPUT_IDS] + [k for k in ("heatRelay", "coolRelay") if (settings or {}).get(k)]:
        no.append(f"it names an output: {', '.join(named)}")
    if not any(r.get("id") == "zone_temp" or str(r.get("id")).startswith("room:") for r in rows):
        no.append("it names no zone temperature (zone_temp, or room:<name> in a building with several)")
    for row in rows:
        pin = row.get("pin") or {}
        if lost := [k for k in PIN if k not in pin or (k != "unit" and not pin[k])]:
            no.append(f"{row.get('id')} has no reviewed {', '.join(lost)} (pin)")
        elif not isinstance(pin["device"], dict) or not pin["device"].get("id") or not (pin["device"].get("mac") or pin["device"].get("adr")):
            no.append(f"{row.get('id')} has no whole device in its review: its number (id) and its address (mac or adr)")
        elif (str(row.get("id")).endswith("_temp") or str(row.get("id")).startswith(("room:", "temp:"))) and (why := unit_problem(row)):
            no.append(f"{row['id']} {why}")
    return no


def output_code(root: Path) -> list[str]:
    """Every place in the scripts and pages of a package that could command an output. To list the active commands is a read."""
    texts = {p.relative_to(root).as_posix(): p.read_text(encoding="utf-8", errors="replace") for p in sorted(root.rglob("*")) if p.is_file() and p.suffix in (".js", ".mjs", ".html")}
    found = [f"{rel}: {pattern}" for rel, text in texts.items() for pattern in OUTPUT_CODE if re.search(pattern, text)]
    return found + [f"{rel}: the address of the commands, and not to list them" for rel, text in texts.items() if re.search(r"(?i)v2/+command", re.sub(OUTPUT_LIST, "", text))]


def bundle_edge(hook: Path, settings: dict | None = None, shadow_only: bool = False) -> None:
    """Put the files of the edge service into the packaged hook, each as it is, so that the device gets one self-contained file."""
    source = hook.read_text(encoding="utf-8").replace("\r\n", "\n")
    if any(source.count(mark) != 1 for mark in (EDGE_BEGIN, EDGE_END, EDGE_DEFAULTS)):
        raise SystemExit("FAIL: edge_twin.js has no edge markers")
    start, stop = source.index(EDGE_BEGIN), source.index(EDGE_END) + len(EDGE_END)
    files = "".join(f"  {json.dumps(name)}: function (module, require) {{\n{(REPO / 'energyplus-twin' / name).read_text(encoding='utf-8').rstrip()}\n  }},\n" for name in EDGE_FILES if not (shadow_only and name in OUTPUT_FILES))
    bundled = (f"{EDGE_BEGIN}: bundled from energyplus-twin by deploy_nf.py. Do not edit here.\nconst files = {{\n{files}}};\nconst loaded = {{}};\n"
               "function load(name) {\n  if (!loaded[name]) {\n    const module = { exports: {} };\n    loaded[name] = module;\n"
               "    files[name](module, (path) => path.startsWith('node:') ? require(path) : load(path.startsWith('./') ? name.replace(/[^/]*$/, '') + path.slice(2) : path.replace('../', '')));\n  }\n"
               f"  return loaded[name].exports;\n}}\n{EDGE_END}")
    source = source[:start] + bundled + source[stop:]
    if shadow_only:
        if source.count(SHADOW_LINE) != 1:
            raise SystemExit("FAIL: edge_twin.js has no line for a package that only watches")
        source = source.replace(SHADOW_LINE, SHADOW_LINE.replace("false", "true"))
    hook.write_text(source.replace(EDGE_DEFAULTS, f"const DEFAULT_CONFIG = {json.dumps(edge_defaults(settings), ensure_ascii=True)};"), encoding="utf-8", newline="\n")


def point_settings(old: dict, given: dict, bindings: dict | None = None) -> dict:
    """Settings of the page with every device point under "bindings". Later wins: earlier deploy, bindings file, flags.

    Files of earlier versions name zoneTemp, heatRelay and coolRelay at the top; they are moved into the list.
    An empty flag takes a point out.
    """
    rows = {POINT_FLAGS[k]: {"id": POINT_FLAGS[k], "real_point": v} for k, v in old.items() if k in POINT_FLAGS and v}
    if old.get("zoneTempUnit") and "zone_temp" in rows:
        rows["zone_temp"]["real_unit"] = old["zoneTempUnit"]
    for row in [*old.get("bindings", []), *(bindings or {}).get("bindings", [])]:
        if row.get("real_point"):
            rows[row["id"]] = {k: row[k] for k in ("id", "real_point", "real_unit", "pin") if row.get(k)}  # pin: the reviewed point and device
    for flag, name in POINT_FLAGS.items():
        if given.get(flag):
            rows[name] = {"id": name, "real_point": given[flag]}
        elif flag in given:
            rows.pop(name, None)
    plain = {k: v for k, v in {**old, **given}.items() if k not in POINT_FLAGS and k not in ("bindings", "zoneTempUnit")}
    return {**plain, "bindings": list(rows.values())}


VIEWER_BUILD_INPUTS = ("index.html", "package.json", "package-lock.json", "vite.config.ts", "vite.embed.config.ts", "scripts/build.mjs")


def _viewer_source_mtime() -> float:
    """Newest mtime among viewer sources that affect dist/."""
    latest = 0.0
    for name in VIEWER_BUILD_INPUTS:
        path = TWIN / name
        if path.is_file():
            latest = max(latest, path.stat().st_mtime)
    for path in (REPO / "energyplus-twin" / name for name in EDGE_FILES):  # the page simulates a call with the same files
        latest = max(latest, path.stat().st_mtime)
    for folder in ("src", "public"):
        root = TWIN / folder
        if not root.is_dir():
            continue
        for path in root.rglob("*"):
            if path.is_file() and not path.name.startswith("."):
                latest = max(latest, path.stat().st_mtime)
    return latest


def twin_viewer_dist_stale(dist: Path | None = None) -> bool:
    """True when dist/index.html is missing or older than energyplus-twin/viewer sources."""
    dist = dist or (TWIN / "dist")
    built = dist / "index.html"
    if not built.is_file():
        return True
    return _viewer_source_mtime() > built.stat().st_mtime + 0.5


@contextlib.contextmanager
def _build_alone(wait_s: float = 900):
    """One build of the viewer at a time on this computer. The system lets go of the lock when its holder ends, however it ends."""
    with open(TWIN / ".build.lock", "a+b") as handle:
        end, told = time.monotonic() + wait_s, False
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() > end:
                    raise SystemExit("FAIL: another program builds energyplus-twin/viewer and does not end") from None
                if not told:
                    print("energyplus-twin/viewer: another program builds it; waiting", flush=True)
                    told = True
                time.sleep(0.2)
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def ensure_twin_built(read_only: bool = False) -> Path:
    """Build energyplus-twin/viewer when its folder is missing or older than sources. Whoever comes second uses the build of the first."""
    dist = TWIN / ("dist-read-only" if read_only else "dist")
    if not twin_viewer_dist_stale(dist):
        return dist
    with _build_alone():
        return _build_viewer(dist)


def _build_viewer(dist: Path) -> Path:
    if not twin_viewer_dist_stale(dist):
        return dist
    stale = (dist / "index.html").is_file()
    node = shutil.which("node") or (shutil.which("node.exe") if os.name == "nt" else None)
    if not node:
        reason = f"{dist.name}/ is older than viewer sources" if stale else f"{dist.name}/ is missing"
        raise SystemExit(f"FAIL: node required to build energyplus-twin/viewer ({reason}; run npm run build in that folder)")
    if stale:
        print(f"energyplus-twin/viewer: {dist.name}/ is older than sources — rebuilding…", flush=True)
    subprocess.run([node, str(TWIN / "scripts" / "build.mjs"), *(["--read-only"] if dist.name == "dist-read-only" else [])], check=True)
    if not (dist / "index.html").is_file():
        raise SystemExit(f"FAIL: twin viewer build did not produce {dist / 'index.html'}")
    if twin_viewer_dist_stale(dist):
        raise SystemExit("FAIL: viewer dist/ is still older than sources after build (check npm run build in energyplus-twin/viewer)")
    return dist


def folder_of(engine: str) -> Path:
    return LEGACY_OUT if engine == "legacy-boptest" else OUT


def _claim(out: Path) -> None:
    """Make the name of a package free without deleting anything. Raises when somebody else's files are there."""
    if not os.path.lexists(out):
        return
    if out.is_symlink() or not out.is_dir():
        raise SystemExit(f"FAIL: {out} is not a folder")
    if not any(out.iterdir()):
        out.rmdir()  # works on an empty folder only
        return
    if out.resolve() not in {p.resolve() for p in (OUT, LEGACY_OUT)}:
        raise SystemExit(f"FAIL: {out} is not empty. Nothing was changed; name a new or an empty folder")
    # The two folders of this script are used again. The package before is kept beside the new one: it is what a rollback sends.
    kept = next(p for n in range(1, 10000) if not os.path.lexists(p := out.with_name(f"{out.name}.before-{n:03}")))
    os.rename(out, kept)
    print(f"note: the package before is in {kept}")


def unknown_points(settings: dict | None, doc: dict) -> list[str]:
    """Points of the settings that the live link of this building does not know: the twin server would leave them out without a word. Weather and outputs have rules of their own."""
    return [r["id"] for r in (settings or {}).get("bindings", []) if r["id"] not in doc["points"] and (r["id"] == "zone_temp" or r["id"].startswith(("room:", "temp:", "damper:", "valve:", "status:")))]


def web_place(text: str) -> dict | bool:
    """--web-weather: "off", or latitude,longitude."""
    if text.strip().lower() == "off":
        return False
    try:
        lat, lon = (float(x) for x in text.split(","))
    except ValueError:
        lat = lon = math.nan
    if not (abs(lat) <= 90 and abs(lon) <= 180) or lat == lon == 0:
        raise SystemExit('FAIL: --web-weather takes "off" or latitude,longitude, for example 41.98,-87.92')
    return {"latitude": lat, "longitude": lon}


def with_place(settings: dict | None, building: Path | None) -> dict | None:
    """The place of the building model, for the web weather of a device where nobody set a location."""
    web = (settings or {}).get("web_weather", {})
    try:
        place = json.loads(building.read_text(encoding="utf-8"))["model"]["place"] if building else None
        place = {k: float(place[k]) for k in ("latitude", "longitude")} if place else None
    except (OSError, ValueError, KeyError, TypeError):  # add_site says what is wrong with the file
        place = None
    return settings if web is False or not place else {**(settings or {}), "web_weather": {**(web or {}), "model": place}}


def add_site(out: Path, building: Path, settings: dict | None) -> None:
    """The page of one building, with the building package from the office beside it. Its one order is the hold of the thermostat, through the hook eplus-twin."""
    try:
        doc = json.loads(building.read_text(encoding="utf-8"))
        good = doc["format"] == "building-package/v1" and doc["model"]["sha256"] == doc["model_sha256"] and doc["model"]["zones"] and all(doc["days"][s]["series"] for s in ("winter", "summer"))
    except (OSError, ValueError, KeyError, TypeError):
        good = False
    if not good:
        raise SystemExit(f"FAIL: {building} is no building package. Download it from the office app")
    if not isinstance(doc.get("points"), list):
        raise SystemExit(f"FAIL: {building} names no points, so nobody can tell whether your settings fit it. It is from an older office app: download it again")
    if no := unknown_points(settings, doc):
        raise SystemExit(f"FAIL: {building} has no such points: {', '.join(no[:10])}. Use the point list of the same building from the office app")
    npm = shutil.which("npm")
    if not npm:
        raise SystemExit("FAIL: Node.js and npm are needed to build the page of the building")
    with _build_alone():
        subprocess.run([npm, "run", "build:simple"], cwd=TWIN, check=True, stdout=subprocess.DEVNULL)
        shutil.copytree(TWIN / "dist-simple", out, ignore=shutil.ignore_patterns("office*"))
    page = (out / "index.html").read_text(encoding="utf-8")
    if page.count(SITE_SERVER) != 1:
        raise SystemExit("FAIL: the page of the building does not say where its data is")
    (out / "index.html").write_text(page.replace(SITE_SERVER, SITE_SERVER.replace("server", "packed")), encoding="utf-8", newline="\n")
    (out / "building.json").write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8", newline="\n")
    (out / "site.json").write_text(json.dumps({"twin": (settings or {}).get("twin") or ""}) + "\n", encoding="utf-8", newline="\n")


def package(out: Path | None = None, engine: str = "energyplus", settings: dict | None = None, shadow_only: bool = False, building: Path | None = None) -> list[Path]:
    """Build a package in a fresh folder and give it its name when it is whole. A folder with other files is refused, for every caller.

    A build that fails changes nothing. Default is EnergyPlus only; legacy-boptest adds BOPTEST + Unity (Lesson 10 teaching).
    shadow_only builds a package that only watches: no code in it commands an output, and only reviewed points are read."""
    settings = with_place(settings, building)
    if shadow_only and (engine != "energyplus" or (no := shadow_problems(settings))):
        raise SystemExit("FAIL: a package that only watches is not built: " + ("; ".join(no) if engine == "energyplus" else "it has no BOPTEST pages"))
    out = Path(out or folder_of(engine))
    if out.is_dir() and any(out.iterdir()) and out.resolve() not in {p.resolve() for p in (OUT, LEGACY_OUT)}:
        raise SystemExit(f"FAIL: {out} is not empty. Nothing was changed; name a new or an empty folder")
    out.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=".package-", dir=out.parent))
    try:
        _build(work / "package", engine, settings, shadow_only)
        if building:
            add_site(work / "package" / "static" / "site", building, settings)
            if shadow_only and (found := output_code(work / "package")):
                raise SystemExit(f"FAIL: the package that only watches has code that commands an output: {'; '.join(found)}")
        _claim(out)
        os.rename(work / "package", out)  # fails when a folder with files came there in between
    finally:
        shutil.rmtree(work, ignore_errors=True)  # made by this call, and nobody else knows it
    return sorted(p for p in out.rglob("*") if p.is_file())


def _build(out: Path, engine: str, settings: dict | None, shadow_only: bool = False) -> None:
    if engine == "legacy-boptest" and not (WEBGL / "index.html").is_file():
        raise SystemExit(f"FAIL: Lesson 5 viewer missing at {WEBGL}")
    twin_dist = ensure_twin_built(shadow_only)
    shutil.copytree(APP_DIR / "hooks", out / "hooks")
    bundle_controller(out / "hooks" / "eplus_twin.js")
    if engine == "energyplus":
        bundle_edge(out / "hooks" / "edge_twin.js", settings, shadow_only)
    else:
        (out / "hooks" / "edge_twin.js").unlink()
    # embed/ is the viewer as a library for other host pages; this page never asks for it, so the device does not get it.
    shutil.copytree(twin_dist, out / "static", ignore=shutil.ignore_patterns("embed"))
    twin_index = out / "static" / "index.html"
    html = twin_index.read_text(encoding="utf-8")
    html = html.replace('name="twin-backend" content="flask"', 'name="twin-backend" content="nf"')
    twin_index.write_text(html, encoding="utf-8", newline="\n")
    (out / "static" / CONFIG).write_text(json.dumps(settings or {}, indent=1) + "\n", encoding="utf-8", newline="\n")
    if engine == "energyplus":
        shutil.copy2(APP_DIR / "app.json", out / "app.json")
        (out / "hooks" / "boptest_twin.js").unlink(missing_ok=True)
        if shadow_only and (found := output_code(out)):
            raise SystemExit(f"FAIL: the package that only watches has code that commands an output: {'; '.join(found)}")
        return
    unity_root = out / "static" / UNITY_DIR
    shutil.copytree(WEBGL, unity_root)
    hook = out / "hooks" / "boptest_twin.js"
    source = hook.read_text(encoding="utf-8")
    if source.count(REVISION_LINE) != 1:
        raise SystemExit("FAIL: boptest_twin.js has no revision line to stamp")
    hook.write_text(source.replace(REVISION_LINE, f"const HOOK_REVISION = 'sha256:{hook_revision(source)}';"),
                    encoding="utf-8", newline="\n")
    for name in PAGE_SCRIPTS:
        src = SHARED_UI if name == "twin_ui.js" else APP_DIR / "static" / name
        shutil.copy2(src, unity_root / name)
    framework_gz = unity_root / "Build" / "webgl.framework.js.gz"
    framework = gzip.decompress(framework_gz.read_bytes()).decode("utf-8")
    if framework.count(DOCUMENT_URL) != 2:
        raise SystemExit("FAIL: the Unity framework does not read document.URL where expected; check a new Lesson 5 build")
    framework_gz.with_suffix("").write_bytes(framework.replace(DOCUMENT_URL, UNITY_URL).encode("utf-8"))
    framework_gz.unlink()
    unity_index = unity_root / "index.html"
    html = (WEBGL / "index.html").read_text(encoding="utf-8")
    if html.count(FRAMEWORK_GZ) != 1:
        raise SystemExit(f"FAIL: Lesson 5 index.html does not set {FRAMEWORK_GZ} exactly once")
    html = html.replace(FRAMEWORK_GZ, 'frameworkUrl: buildUrl + "/webgl.framework.js"')
    if html.count(STREAMING) != 1:
        raise SystemExit(f"FAIL: Lesson 5 index.html does not set {STREAMING} exactly once")
    html = html.replace(STREAMING, 'streamingAssetsUrl: TwinUnityUrl(new URL("StreamingAssets", document.URL).href)')
    if "</head>" not in html:
        raise SystemExit("FAIL: Lesson 5 index.html has no </head> for the bridge scripts")
    v = script_version(unity_root)
    unity_index.write_text(html.replace("</head>", HEAD_INJECT.format(v=v), 1).replace("</body>", INJECT.format(v=v), 1), encoding="utf-8")
    shutil.copy2(LEGACY_MANIFEST, out / "app.json")


def request(base: str, method: str, path: str, body=None, token: str = "", basic: str = "", tries: int = RETRIES):
    """One API call as (headers, bytes). 403, 5xx and connection errors are retried; every call here can be repeated."""
    headers = {"Accept": "*/*"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    if token:
        headers["Authorization"] = "Bearer " + token
    elif basic:
        headers["Authorization"] = "Basic " + base64.b64encode(basic.encode()).decode()
    for n in range(1, tries + 1):
        req = urllib.request.Request(base.rstrip("/") + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                return resp.headers, resp.read()
        except urllib.error.HTTPError as exc:
            if n == tries or (exc.code != 403 and exc.code < 500):
                raise
        except OSError:
            if n == tries:
                raise
        time.sleep(RETRY_S * n)


def api(base: str, method: str, path: str, body=None, token: str = "", basic: str = "", tries: int = RETRIES):
    raw = request(base, method, path, body, token, basic, tries)[1].decode("utf-8")
    return json.loads(raw) if raw.strip() else {}


def nf_slug_from_name(name: str) -> str:
    """How Normal Framework 3.10.9 chooses an app id when the POST body id is ignored."""
    return re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")


def load_twin_settings(base: str, app_id: str, token: str = "", basic: str = "") -> dict:
    try:
        value = json.loads(request(base, "GET", f"/api/v1/apps/static/{app_id}/{CONFIG}", None, token, basic)[1])
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return {}  # older installs may have no settings file
        raise
    if not isinstance(value, dict):
        raise ValueError(f"invalid settings for {app_id}")
    return value


def ensure_eplus_app(call, manifest: dict) -> tuple[str, str]:
    """Install or reuse energyplus-twin. NF may ignore manifest id and slug the display name instead."""
    want = manifest["id"]
    apps = call("GET", "/api/v1/apps").get("applications", [])
    ids = {a.get("id") for a in apps}
    if want in ids:
        return want, "existing"
    stray = EPLUS_APP_SLUG_MISTAKE
    payload = {k: manifest[k] for k in ("id", "name", "description", "runtime", "auth")}
    call("POST", "/api/v1/apps", payload)
    for _ in range(30):
        apps = call("GET", "/api/v1/apps").get("applications", [])
        ids = {a.get("id") for a in apps}
        if want in ids and any(a.get("id") == want and a.get("status") == "STATUS_INSTALLED" for a in apps):
            return want, "installed"
        if stray in ids and want not in ids:
            raise SystemExit(
                f"FAIL: Normal Framework created app id {stray!r} from name {payload['name']!r}; "
                f"set name to {want!r} (see labs/tutorial10/nf_app/app.json); existing apps were preserved"
            )
        time.sleep(2)
    raise SystemExit(f"FAIL: app {want!r} did not reach STATUS_INSTALLED within 60s")


def stop_session(call, app_id: str, hook: str = BOPTEST_HOOK, wait_s: float = 90.0) -> str:
    """Ask a running hook to stop its simulation, which a restart would leave on the server. Best effort."""
    path = f"/api/v1/apps/{app_id}/hooks/{hook}"
    try:
        pid = str(call("POST", path, {"action": "stop", "takeover": "true"}).get("pid") or "")
        deadline = time.monotonic() + wait_s
        while pid and time.monotonic() < deadline:
            runs = call("GET", path + "/runs?page_size=5").get("runs") or []
            state = next((r.get("state") for r in runs if str(r.get("pid")) == pid), "")
            if state and state not in ("STATE_ENQUEUED", "STATE_SCHEDULED", "STATE_RUNNING"):
                return state
            time.sleep(1)
        return "no answer"
    except (OSError, ValueError) as exc:
        return f"not stopped ({exc})"


MIN_MEMORY_MB = 120


class MemoryGuard:
    """Asks the device how much memory is free with a command of yours, for example over SSH. An answer that can not be read counts as too little."""

    def __init__(self, command: str, limit_mb: float = MIN_MEMORY_MB, every_s: float = 5.0):
        self.command, self.limit, self.every, self.last, self.seen = command, limit_mb, every_s, 0.0, []

    def __call__(self, last: bool = False) -> None:
        """`last`: the check after the restart. It always asks, and gives the application some seconds to start first."""
        if last:
            time.sleep(self.every)
        elif self.last and time.monotonic() - self.last < self.every:
            return
        try:
            done = subprocess.run(self.command, shell=True, capture_output=True, text=True, timeout=30)
            free = float(done.stdout.strip()) if done.returncode == 0 else None
        except (ValueError, subprocess.TimeoutExpired):
            free = None
        self.last = time.monotonic()
        self.seen.append(free)
        if free is None or not free >= self.limit:
            raise SystemExit(f"FAIL: {'the free memory of the device could not be read' if free is None else f'the device has {free:g} MB of memory left'}, and {self.limit:g} MB are needed. "
                             "Nothing more is sent. If files were already sent, roll back with --from-package. A rollback only warns about memory")


def deploy(base: str, token: str = "", basic: str = "", engine: str = "all", settings: dict | None = None,
           bindings: dict | None = None, from_dir: Path | None = None, replaces: Path | None = None, room=lambda last=False: None,
           way_back: bool = True, require_stop: bool = False, remove: dict | None = None, held=None, record=lambda step, **more: None) -> dict:
    """With from_dir, send that retained package unchanged and in full, without trusting the server's file list.

    replaces names the package whose install did not finish, so that the files only it has are removed too.
    room is asked before the first change, before every file and after the restart; it ends the install when the device has too little memory.
    With from_dir it only warns, because a way back that is refused leaves the device with half a package. way_back=False is for a reviewed
    package that goes forward: then too little memory ends it.
    remove is the whole list of files that may be deleted, each with the SHA-256 that it must have right before (None: it was being written when
    a release broke off). Then no list on the device and no old name adds one to it. held(path) tells what the device has. edge_release.py gives both.
    record is told every step before it is taken. The file list is published last but for the restart: a device that shows the whole list has
    every file and every hook of it.
    """
    if from_dir and (settings or bindings):
        raise SystemExit("FAIL: a retained package is sent as it is; it takes no new settings or bindings")
    if from_dir and way_back:
        ask = room

        def room(last: bool = False) -> None:
            try:
                ask(last)
            except SystemExit as exc:
                print(f"WARNING, the rollback goes on: {exc}", file=sys.stderr)
    room()
    if from_dir and not (from_dir / "app.json").is_file():
        raise SystemExit(f"FAIL: {from_dir} is not a package folder (no app.json)")
    pack_engine = engine if engine != "all" else "energyplus"
    root = from_dir or folder_of(pack_engine)
    target_id = EPLUS_APP if pack_engine == "energyplus" else LEGACY_APP
    if from_dir:
        files = sorted(p for p in root.rglob("*") if p.is_file())
    else:
        apps = api(base, "GET", "/api/v1/apps", token=token, basic=basic).get("applications", [])
        old = load_twin_settings(base, target_id, token, basic) if any(a.get("id") == target_id for a in apps) else {}
        options: dict = {"engine": pack_engine}
        if old or settings or bindings:
            options["settings"] = point_settings(old, settings or {}, bindings) if settings or bindings else old
        files = package(**options)
    manifest = json.loads((root / "app.json").read_text(encoding="utf-8"))
    app_id = manifest["id"]
    eplus = app_id == EPLUS_APP and pack_engine == "energyplus"
    call = lambda m, p, b=None: api(base, m, p, b, token, basic)
    static = f"/api/v1/apps/static/{app_id}/"

    def upload(rel: str, content: bytes) -> None:
        record("send", file=rel)
        call("POST", f"/api/v1/apps/{app_id}/files/{rel}", base64.b64encode(content).decode("ascii"))

    by_size: list[str] = []

    def differs(rel: str) -> str:
        """What is wrong with a static file as Normal Framework serves it; empty when nothing is."""
        path, size = static + rel.removeprefix("static/"), local[rel].stat().st_size
        try:
            got = request(base, "GET", path, None, token, basic)[1]
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return "as missing"
            if exc.code not in (403, 405, 501):
                raise
            length = request(base, "HEAD", path, None, token, basic)[0].get("Content-Length")
            if length is None:
                raise
            if rel not in by_size:
                by_size.append(rel)
            return "" if int(length) == size else f"with {length} bytes, expected {size}"
        if hashlib.sha256(got).hexdigest() == digest[rel]:
            return ""
        return f"with {len(got)} bytes, expected {size}" if len(got) != size else "with other content of the same size"

    def listed(name: str, empty):
        """One of the two file lists on Normal Framework. Any other answer than "not there" stops before a change."""
        try:
            return json.loads(request(base, "GET", static + name.removeprefix("static/"), None, token, basic)[1])
        except urllib.error.HTTPError as exc:
            if exc.code not in (400, 404):
                raise
        except ValueError:
            print(f"note: {name} on Normal Framework can not be read as a list")
        return empty

    def as_reviewed(rel: str) -> bool:
        """The file is there and may go. Another content ends the release: somebody else wrote it."""
        has = held(rel)
        if has is not None and remove[rel] not in (None, has):
            raise SystemExit(f"FAIL: {rel} is not the file that was reviewed. It was not deleted, and the release ends here")
        return has is not None

    for rel in remove or ():
        as_reviewed(rel)
    apps = call("GET", "/api/v1/apps").get("applications", [])
    stopped, before, owned = "new app", {}, []
    if any(a.get("id") == app_id for a in apps):
        before = listed(MANIFEST, {})  # none after an earlier version of this script: everything is uploaded
        owned = listed(OWNED, [])
        hooks = [(TWIN_HOOK, "eplus_twin.js")]
        if engine == "legacy-boptest":
            hooks.insert(0, (BOPTEST_HOOK, "boptest_twin.js"))
        record("stop")
        states = [stop_session(call, app_id, hook) for hook, file in hooks
                  if f"hooks/{file}" in before or (not before and hook in (BOPTEST_HOOK, TWIN_HOOK))]
        if require_stop and (not states or any(state != "STATE_SUCCESS" for state in states)):
            raise SystemExit(f"FAIL: session stop was not confirmed ({', '.join(states)}). No package files were sent")
        stopped = ", ".join(states)
        record("stopped", ok=bool(states) and all(state == "STATE_SUCCESS" for state in states), states=states)
    else:
        if eplus:
            app_id, stopped = ensure_eplus_app(call, manifest)
        else:
            call("POST", "/api/v1/apps", {k: manifest[k] for k in ("id", "name", "description", "runtime", "auth")})
            for _ in range(30):
                apps = call("GET", "/api/v1/apps").get("applications", [])
                if any(a.get("id") == app_id and a.get("status") == "STATUS_INSTALLED" for a in apps):
                    break
                time.sleep(2)
            stopped = "installed"
    local = {p.relative_to(root).as_posix(): p for p in files if p.name != "app.json"}
    digest = {rel: hashlib.sha256(p.read_bytes()).hexdigest() for rel, p in local.items()}
    extra = [p.relative_to(replaces).as_posix() for p in replaces.rglob("*") if p.is_file() and p.name != "app.json"] if replaces else []
    served = [rel for rel in local if rel.startswith("static/")]
    changed = [rel for rel in local if from_dir or before.get(rel) != digest[rel] or (rel in served and differs(rel))]
    known = set(before) | set(owned) | set(extra) if remove is None else set(remove)
    stale = sorted(known - set(local))
    if changed or stale:
        upload(OWNED, json.dumps(sorted(known | set(local))).encode("utf-8"))  # before anything changes
        upload(MANIFEST, b"{}")  # an interrupted deploy must not leave a list that claims more than is there
    for rel in changed:
        room()
        upload(rel, local[rel].read_bytes())
    for rel in served:
        if rel in changed and differs(rel):
            upload(rel, local[rel].read_bytes())  # once more, then give up
            if problem := differs(rel):
                raise SystemExit(f"FAIL: Normal Framework serves {rel} {problem}; run deploy_nf.py again")
    if by_size:
        print(f"note: Normal Framework did not hand out {len(by_size)} file(s); they were compared by size only")
    for hook in manifest["hooks"]:
        record("hook", hook=hook["id"])
        call("POST", f"/api/v1/apps/{app_id}/hooks", hook)
    if eplus:  # a hook of ours that this package does not have, for example the scheduled one after a rollback. Before its file goes
        for old_hook in sorted({BOPTEST_HOOK, EDGE_HOOK} - {h["id"] for h in manifest["hooks"]}):
            record("unhook", hook=old_hook)
            try:
                call("DELETE", f"/api/v1/apps/{app_id}/hooks/{old_hook}")
            except urllib.error.HTTPError as exc:
                if exc.code not in (400, 404):
                    raise
    removed, left = [], []
    for rel in sorted(set(stale) | (set(LEFTOVERS) - set(local))) if remove is None else stale:
        if remove is not None and not as_reviewed(rel):
            continue
        record("delete", file=rel)
        try:
            call("DELETE", f"/api/v1/apps/{app_id}/files/{rel}")
            removed.append(rel)
        except urllib.error.HTTPError as exc:
            if exc.code not in (400, 404):  # Normal Framework answers 400 for a file that is not there
                print(f"note: could not delete the old file {rel}: HTTP {exc.code}")
                left.append(rel)
    if changed or stale:
        upload(MANIFEST, json.dumps(digest, indent=1).encode("utf-8"))
        if left:
            upload(OWNED, json.dumps(sorted(set(local) | set(left))).encode("utf-8"))  # for the next deploy
        else:
            record("delete", file=OWNED)
            call("DELETE", f"/api/v1/apps/{app_id}/files/{OWNED}")
    record("restart")
    call("PATCH", f"/api/v1/apps/{app_id}/restart", {})
    room(True)
    return {"app_id": app_id, "session_stop": stopped, "files_uploaded": len(changed), "files_unchanged": len(local) - len(changed),
            "old_files_removed": removed, "checked_by_size_only": by_size,
            "viewer": f"{base.rstrip('/')}/api/v1/apps/static/{app_id}/index.html"}


LOOPBACK = ("127.0.0.1", "localhost", "[::1]", "::1")
DEVICE_LAYERS = "hpl:"  # the layers in which the drivers of BACnet, Modbus and other field devices keep their points


def in_place_problem(base: str, token: str, basic: str, app_id: str, disposable: bool) -> str:
    """Why this command may not write to the platform. An app that is there is replaced by edge_release.py only, which looks, asks for an approval
    and keeps the way back. A test instance is one that a person calls disposable, on this computer, without a single point of a field device."""
    apps = api(base, "GET", "/api/v1/apps", token=token, basic=basic).get("applications", [])
    if not any(a.get("id") == app_id for a in apps):
        return ""
    if not disposable:
        return f"{app_id} is installed there already. Replace it with edge_release.py (EDGE_RUNBOOK.md), or say --disposable-instance for a test instance that nobody needs"
    if urllib.parse.urlsplit(base).hostname not in LOOPBACK:
        return "a disposable instance is on this computer, and this address is not"
    layers = {x.get("name"): x.get("pointCount") for x in api(base, "GET", "/api/v1/point/layers", token=token, basic=basic).get("layers") or []}
    field = {name: count for name, count in layers.items() if str(name).startswith(DEVICE_LAYERS)}
    if not field:
        return "it does not say whether it has points of field devices"
    used = sorted(name for name, count in field.items() if str(count) != "0")
    return f"it has points of field devices ({', '.join(used)}), so it is no disposable instance" if used else ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=os.environ.get("NF_URL", "http://127.0.0.1:8090"))
    ap.add_argument("--package-only", action="store_true")
    ap.add_argument("--out", type=Path, help="with --package-only: build into this folder, which must be new or empty")
    ap.add_argument("--engine", choices=("energyplus", "legacy-boptest"), default="energyplus",
                    help="energyplus is the current demo; legacy-boptest packages BOPTEST + Unity for Lesson 10")
    ap.add_argument("--twin", help="address of the Lesson 14 twin server as browser and Normal Framework see it")
    ap.add_argument("--zone-temp", dest="zoneTemp", help="real zone sensor: point name, ai.<n> or UUID")
    ap.add_argument("--duct-temp", dest="ductTemp", help="real discharge air sensor, shown on the HVAC schematic")
    ap.add_argument("--heat-relay", dest="heatRelay", help="binary output for the heating call: name, bo.<n> or UUID")
    ap.add_argument("--cool-relay", dest="coolRelay", help="binary output for the cooling call")
    ap.add_argument("--bindings", type=Path, help="bindings file with real_point filled in (energyplus-twin/bindings)")
    ap.add_argument("--web-weather", dest="web_weather", type=web_place, help='location for the weather from the web (Open-Meteo), as latitude,longitude. "off": no request to the internet. Without it the location of the site in Normal Framework counts, then that of the building model. A linked outdoor sensor is used instead of its part')
    ap.add_argument("--from-package", type=Path, help="send this retained package as it is (rollback)")
    ap.add_argument("--replaces", type=Path, help="with --from-package: the package whose install failed; its extra files are removed")
    ap.add_argument("--memory-command", help=f"command that prints the free memory of the device in MB; the install stops below {MIN_MEMORY_MB}")
    ap.add_argument("--building", type=Path, help="with --package-only: building package of the office app; its page is at site/ in the package. It holds the shape of the building, so keep the result private")
    ap.add_argument("--shadow-only", action="store_true", help="with --package-only: a package without any code that commands an output. This is the one that edge_release.py takes")
    ap.add_argument("--disposable-instance", action="store_true", help="replace an installed app without a review: only on a test instance of this computer that has no points of field devices")
    args = ap.parse_args()
    if args.replaces and not (args.from_package and args.replaces.is_dir()):
        raise SystemExit("FAIL: --replaces needs --from-package and an existing folder")
    if args.from_package and args.package_only:
        raise SystemExit("FAIL: --from-package sends a package; --package-only builds one")
    settings = {k: getattr(args, k) for k in ("twin", "web_weather", *POINT_FLAGS) if getattr(args, k) is not None}
    bindings = json.loads(args.bindings.read_text(encoding="utf-8")) if args.bindings else None
    if args.shadow_only and not args.package_only:
        raise SystemExit("FAIL: --shadow-only builds a package; edge_release.py brings it to a device")
    if args.out and not args.package_only:
        raise SystemExit("FAIL: --out needs --package-only")
    if args.building and (not args.package_only or args.engine != "energyplus"):
        raise SystemExit("FAIL: --building needs --package-only and the energyplus engine")
    if args.package_only:
        out = args.out or folder_of(args.engine)
        files = package(out, engine=args.engine, settings=point_settings({}, settings, bindings), shadow_only=args.shadow_only, building=args.building)
        size = sum(p.stat().st_size for p in files)
        print(f"PASS: packaged {len(files)} files ({size / 1e6:.1f} MB) into {out}")
        return 0
    user, pw = os.environ.get("NF_USER", ""), os.environ.get("NF_PASS", "")
    target = json.loads((args.from_package / "app.json").read_text(encoding="utf-8"))["id"] if args.from_package else EPLUS_APP if args.engine == "energyplus" else LEGACY_APP
    if why := in_place_problem(args.url, os.environ.get("NF_TOKEN", ""), f"{user}:{pw}" if user and pw else "", target, args.disposable_instance):
        raise SystemExit(f"REFUSED, nothing was sent: {why}")
    print(json.dumps(deploy(args.url, os.environ.get("NF_TOKEN", ""), f"{user}:{pw}" if user and pw else "",
                            args.engine, settings, bindings, args.from_package, args.replaces,
                            MemoryGuard(args.memory_command) if args.memory_command else lambda last=False: None), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
