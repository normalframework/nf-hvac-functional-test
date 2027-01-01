# Lesson 10 — Normal Framework IoT app: Unity digital twin, BOPTEST, FPT and the split-host bench (optional)

[Course home](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/README.md) | [Previous: Lesson 9](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial09/README.md) | [Next: Lesson 11](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial11/README.md)

**Files:** NF hook [`nf_app/hooks/boptest_twin.js`](nf_app/hooks/boptest_twin.js) · NF app manifest [`nf_app/app.json`](nf_app/app.json) · viewer control bar [`nf_app/static/twin_bar.js`](nf_app/static/twin_bar.js) · in-page Unity bridge [`nf_app/static/unity_bridge.js`](nf_app/static/unity_bridge.js) · shared point binding [`nf_app/static/twin_points.js`](nf_app/static/twin_points.js) · versioned case profile [`profiles/bestest_hydronic_heat_pump.v1.json`](profiles/bestest_hydronic_heat_pump.v1.json) · packager/deployer [`deploy_nf.py`](deploy_nf.py) · functional performance test [`fpt.py`](fpt.py) · bench diagram [`make_bench_diagram.py`](make_bench_diagram.py).

## Purpose

[Lesson 9](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial09/README.md) put a Flask app between BOPTEST and a browser twin. Lesson 10 removes Flask: **Normal Framework serves the default [React Three Fiber twin](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/viewer/README.md)** at `static/index.html`, stores BOPTEST values as NF virtual points, runs commands through the hook, and hosts functional performance test checks. The original **Unity WebGL** viewer remains under `static/unity/` (with `twin_ui.js` / `unity_bridge.js`) so the Unity lesson path stays documented. The same BOPTEST Docker service and Lesson 2 CDL thermostat are reused.

![Split-host bench: Windows BOPTEST, LAN firewall, the edge gateway running Normal Framework, BACnet JCI FEC, browser](images/bench_architecture.svg)

**What you see in the browser.** The temperatures and power come from BOPTEST and pass through Normal Framework. The house on screen is the Lesson 1 house and is there for display only: BOPTEST simulates a different building, and EnergyPlus does not run in this lesson. The bar above the viewer says so. The panels inside the Unity viewer still carry some "EnergyPlus" labels from Lesson 5, because changing them needs a new Unity build.

![The Lesson 10 page served from the edge gateway with live BOPTEST samples](images/boptest_twin_live.jpg)

**Evidence: `live_nf`.** On 2026-12-23 the functional performance test passed 10 of 10 checks on a real Normal Framework server on the Pi, with the real BOPTEST 0.9.0 service as the plant. The [report](evidence/fpt_live_nf_2026-12-23.json) is in the repository. The plant is a simulation; no equipment was commanded.

**Setpoints and bench relays.** One zone setpoint (heat 1 degree below, cool 1 degree above), or separate heating and cooling setpoints, can be changed in the bar and on the wall thermostat while the simulation runs. The page can also switch one or two relay outputs of a bench controller with the CDL call. It is off unless the page address names the outputs and you press **Arm**; [the viewer README](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/viewer/README.md#bench-relays-that-follow-the-cdl-call) lists the rules.

Two names used below: **Caddy** is a reverse proxy, a web server that sits in front of another one, often to add HTTPS. **Open-FDD** is a separate open-source fault-detection project.

## EnergyPlus twin (current demo)

The Normal Framework app **`energyplus-twin`** (display name **EnergyPlus digital twin**) serves the React 3D viewer and the [`eplus-twin`](nf_app/hooks/eplus_twin.js) hook for the [Lesson 14 twin server](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/README.md#run-the-energyplus-twin-server). EnergyPlus runs only on the twin host; the edge device runs the viewer and the CDL hook.

### Migrating from `boptest-twin`

Earlier releases used app id **`boptest-twin`** for the same static URL shape. Redeploy with `deploy_nf.py` (default `energyplus` engine). The script registers **`energyplus-twin`**, uploads the viewer and hook, and restarts that app. Other installed apps are preserved. Open the viewer at `/api/v1/apps/static/energyplus-twin/index.html`. Saved settings in `twin_config.json` are recreated from deploy flags (`--twin`, `--bindings`, …) on first deploy to the new id. The twin server HTTP API no longer uses a `/v1` prefix; clients call `/api/runs`, `/api/demo`, and `/health` on the twin host. Historical Lesson 9/10 BOPTEST benches still use app id `boptest-twin` only with `--engine legacy-boptest`.

~~~text
Browser  <-->  Normal Framework (edge): React viewer + eplus-twin hook  --HTTP JSON-->  twin server :5010 (EnergyPlus + Chicago EPW)
~~~

[Lesson 14](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/README.md#who-runs-what) has the full topology table. The BOPTEST + Unity split-host bench below is a **separate teaching path** (`deploy_nf.py --engine legacy-boptest`).

| Part | Where it runs |
| --- | --- |
| House, heat pump, Chicago weather | Twin server (Docker on a separate host). It knows nothing about Normal Framework |
| CDL thermostat, unit-follows-call check (Lesson 8) | Normal Framework `eplus-twin` hook on the edge device — shared [`thermostat_core.js`](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/controller/thermostat_core.js) ([Lesson 14](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/README.md#one-controller-shared-by-every-client)) |
| Real zone temperature, bench relays | BACnet points on Normal Framework (optional) |
| React 3D viewer | Normal Framework static app; talks to the twin server over HTTP |

Deploy it from a PC:

~~~powershell
$env:NF_URL = "http://<edge-host>:8090"
python labs\tutorial10\deploy_nf.py --twin http://<twin-server>:5010 --zone-temp ai.<n> --duct-temp av.<n> --heat-relay bo.<n> --cool-relay bo.<n>
~~~

This works where the app is not installed yet. `deploy_nf.py` refuses to replace an installed app, except on a test instance of this computer without points of field devices (`--disposable-instance`).

For a real device, follow the [edge runbook](EDGE_RUNBOOK.md): preflight, backup, checks, when to stop and rollback, with a local rehearsal that deploys nothing.

The default deploy packages the EnergyPlus React viewer and the `eplus-twin` hook only (no BOPTEST hook or Unity page), which keeps memory use low on a small edge device. Use `--engine legacy-boptest` for the BOPTEST + Unity teaching bench. Saved settings stay in `twin_config.json` under **`/api/v1/apps/static/energyplus-twin/`**. Bindings follow [Lesson 14](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/bindings/README.md); `--bindings <file>` reads a file instead of the flags. Query parameters still work: `?twin=`, `?zoneTemp=`, `?heatRelay=`, `?coolRelay=`.

- **Live 1-min** moves the house with the real clock. The page shows the real and the simulated zone temperature and their difference.
- **Fast 24 h** runs one day. Relays never follow the fast clock, and no difference is shown, because the two times of day do not match.
- **App description:** Normal Framework takes it from `app.json` at the first install only. Its API has no call to change it later.
- **HVAC schematic** shows the same run as return duct, furnace and discharge duct. It is drawn from `schematic.json`, so another system is another file.
- **Status** answers "why is the heating off?" beside the thermostat and beside the schematic. It keeps five things apart: requested, called, leased output, BACnet value, and a separate physical measurement. A BACnet value alone never counts as proof that a contact closed.
- **Commissioning** brings the device into service in five steps: is everything there (platform, simulator, controller, memory, processor, owner), is each point the reviewed one, the path from the setpoint to separate physical feedback, relay tests with made relays and seven made faults, and what still stands before a real output. It sends no command. See [EDGE_DEMO.md](EDGE_DEMO.md).
- **Models, calibration and forecasts** are on the engineering page of the twin server, `http://<twin-server>:5010/viewer/`. Put `"combined": true` into `twin_config.json` to show them on the device as well.
- After a reload the page only watches its run. Press **Resume control** to let it decide again.
- **Relays** do nothing until **Arm relays** is pressed, and only outputs with a reviewed [`pin`](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/bindings/README.md) can be armed. Then a call writes priority 12, the page reads value and priority back from the device and shows **confirmed** with the time. Stop, Disarm, a closed page or a lost network releases them. The simulated house is light, so in cold weather its calls can change every few minutes; do not connect a real compressor to these relays.

The rest of this lesson is about the BOPTEST engine.

## Split-host architecture at a glance

```mermaid
flowchart LR
    BR["Browser<br/>Unity WebGL twin + control bar"]
    subgraph PI ["edge gateway: 1 GB Raspberry Pi"]
        NF["Normal Framework :8090<br/>static Unity files: unity_bridge.js,<br/>plain Build/webgl.framework.js,<br/>compressed webgl.wasm.gz and webgl.data.gz<br/>bop_* virtual points<br/>boptest-twin hook"]
    end
    subgraph PC ["Desktop or WSL2: x86"]
        BOP["BOPTEST 0.9.0 Docker stack :5000<br/>web API, Modelica/FMU worker,<br/>Redis, MinIO"]
    end
    BR <-->|"plain HTTP, no Caddy,<br/>no service worker, no SSH tunnel"| NF
    NF <-->|"BOPTEST REST<br/>http://&lt;desktop-ip&gt;:5000"| BOP
```

```text
Browser  <-- plain HTTP :8090 -->  Normal Framework on the edge gateway  <-- REST :5000 -->  BOPTEST 0.9.0 on desktop/WSL2
           (LAN IP, no Caddy,       serves Unity + unity_bridge.js,                 web API, FMU worker,
            no service worker,      bop_* points, boptest-twin hook                 Redis, MinIO
            no SSH tunnel)                                                         (never runs on the Pi)
```

- **Browser to the edge gateway.** The browser opens `http://<edge-host>:8090/api/v1/apps/static/energyplus-twin/index.html` over plain HTTP. Normal Framework serves the Unity files, and the in-page bridge `unity_bridge.js` answers Unity's `api/live` from the `bop_*` points. No reverse proxy, service worker or tunnel is needed.
- **Edge gateway to the desktop.** The `boptest-twin` hook calls the BOPTEST REST API at `http://<desktop-ip>:5000`. The heavy simulation (Modelica/FMU worker, Redis, MinIO) stays on the x86 desktop or WSL2, because BOPTEST 0.9.0 is linux/amd64 only.
- **Path through the course.** [Lesson 9](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial09/README.md) is the single-host setup: Flask serves Unity and talks to BOPTEST on one computer. Lesson 10 is this split-host setup with Normal Framework on the edge gateway. [Lesson 14](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial14/README.md) walks through the root [`energyplus-twin`](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/README.md) container (external control, agent IDF workspace); the same README documents the longer-term Postgres worker design.
- **Memory on the 1 GB Pi.** Only `boptest-twin` runs on the edge gateway now; the Lesson 8 app `cdl-fpt-demo` was removed from it on 2026-12-24 (its files stay in [Lesson 8](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial08/README.md)). With both apps installed available RAM was mostly 120–180 MB. It fell to 105 MB just after a browser loaded the Unity files and took several minutes to recover. This works for one viewer at a time on a test bench; use a larger machine for anything more.
- **What was checked on the edge gateway (2026-12-23).** The functional test passed 10 of 10 checks in 58 s. In headless Chrome on the Windows PC, the Unity viewer loaded the house geometry, showed live BOPTEST samples with **Live** ticked, and Start, Live play and Stop worked.

## Lesson 9 vs Lesson 10

| | Lesson 9 | Lesson 10 |
| --- | --- | --- |
| Serves the Unity viewer | `labs/tutorial09/flask_app.py` | Normal Framework static app hosting: `/api/v1/apps/static/energyplus-twin/index.html` |
| Talks to BOPTEST | Python `boptest_client.py` inside Flask | NF Node.js hook `boptest-twin`, from the edge gateway over the LAN |
| Steps the simulation | Flask timer thread | Browser "Live play" or `fpt.py` triggers hook `step` actions |
| Data for Unity `/api/live` | Flask memory | NF virtual points `bop_*`, mapped by an in-page bridge script |
| Commands | Flask `/api/boptest/command` | `POST /api/v1/apps/boptest-twin/hooks/boptest-twin` |
| Verification | CSV + KPI summary | `fpt.py` PASS/FAIL checks through the NF API |
| Platform features | none | NF point history, auth, BACnet to the bench FEC, remote access |

## Run on the split-host bench

### A. Windows PC: BOPTEST on the LAN

~~~powershell
cd labs\tutorial09
$env:BOPTEST_BIND = "0.0.0.0"
docker compose up -d --build
docker compose --profile provision run --rm provision

# Allow the edge gateway (LAN subnet) to reach the BOPTEST REST port. Run PowerShell as Administrator.
New-NetFirewallRule -DisplayName "BOPTEST REST 5000 from LAN" -Direction Inbound -Protocol TCP -LocalPort 5000 -RemoteAddress LocalSubnet -Profile Private -Action Allow

# WSL2 without mirrored networking: forward the Windows LAN port into WSL2 (replace <WSL_IP> from `wsl hostname -I`).
# netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=5000 connectaddress=<WSL_IP> connectport=5000

ipconfig   # note the Windows LAN IPv4 address
~~~

From the edge gateway, verify: `curl http://<WINDOWS_LAN_IP>:5000/version`.

### B. Edge gateway: deploy the NF app that serves Unity

~~~powershell
# On the Windows PC, from the repository root
$env:NF_URL = "http://<edge-host>:8090"
.\.venv\Scripts\python.exe labs\tutorial10\deploy_nf.py --package-only   # builds results/nf_app; rebuilds energyplus-twin/viewer when dist/ is stale
.\.venv\Scripts\python.exe labs\tutorial10\deploy_nf.py
~~~

`deploy_nf.py` creates the `boptest-twin` app if needed, uploads the hook and the Lesson 5 prebuilt Unity viewer with the control bar and the in-page Unity bridge, registers the hook with its `bop_*` virtual points, and restarts the app. Credentials come from `NF_TOKEN` or `NF_USER`/`NF_PASS`.

Open `http://<edge-host>:8090/api/v1/apps/static/energyplus-twin/index.html?boptest=http://<WINDOWS_LAN_IP>:5000` directly in the browser, press **Start peak heat day**, then **Live play**, and tick **Live** in the viewer.

### C. Functional performance test

~~~powershell
$env:NF_URL = "http://<edge-host>:8090"
.\.venv\Scripts\python.exe labs\tutorial10\fpt.py --boptest http://<WINDOWS_LAN_IP>:5000
~~~

`fpt.py` calls only the NF API; NF calls BOPTEST. It runs three sessions from the same initial state: CDL (6 h), setback then release (6 h + 6 h), and native (12 h). Each check is **PASS**, **FAIL** or **INCONCLUSIVE**, and an inconclusive check keeps the whole test from passing.

| # | Check | Evidence |
| --- | --- | --- |
| 1 | NF hook starts a BOPTEST 0.9 session on the peak heating day | session id and first sample |
| 1b | The three runs really start from the same state | scenario, model time, step, initialization and every initial measurement |
| 2 | Every applied thermostat call and overwrite payload is right | replay of each 15 min interval through the Python port |
| 3 | After 6 h the CDL run is more than 1 K warmer than a 16 °C setback run | zone temperature at the same model time |
| 4a | Release is requested, then applied | next advance sent `oveTSet_activate = 0` and BOPTEST returned 0 |
| 4b | The effective setpoint is native again | overwrite block output `oveTSet_u` against the native run |
| 4c | The plant recovers | floor heat comes back and the zone gap to the native run at least halves |
| 5 | NF points match the sample | separate NF read: UUID, value, quality and sample timestamp |
| 6 | BOPTEST KPIs `ener_tot` and `tdis_tot` are finite numbers | NaN, infinity and booleans fail |
| 7 | Every session of this test is stopped | also after an error or Ctrl+C |

Two things are easy to get wrong here. `reaTSetHea_y` is the native *schedule*, so comparing two copies of it proves nothing about a release; `oveTSet_u` is the output of the overwrite block and does change. The radiant floor is slow, so recovery is not judged before 4 h.

**Measured on the edge gateway, 2026-12-23 (evidence tier `live_nf`):** 10/10 PASS with a real Normal Framework and the real Docker BOPTEST 0.9.0. After 6 h the CDL zone was 21.11 °C and the setback zone 19.05 °C. After release the overwrite block output was 20.50 °C in both runs, the zone gap went from 2.14 K below native to 0.50 K above it in 6 h, and mean floor heat went from 0 W to 8.6 kW. An earlier run through a local stand-in for the NF API (tier `docker`) gave the same numbers, as it should: the plant and the start are the same.

### What the hook promises

- `status` only reads. It never writes points, clears an error or lets a second action in.
- One action at a time, from the BOPTEST call until its NF points are written. The sample id `bop_seq` is written last.
- If the points cannot be written after an advance, the next `step` or `publish` retries the write. It does not advance again.
- If BOPTEST does not answer an advance, nobody knows whether the model moved. The hook then refuses to step; stop and start again.
- The BOPTEST test id is kept until BOPTEST confirms the stop.
- Every interval records the input temperature, earlier memory, applied call, actual payload, result and next decision. In baseline and setback modes the call is marked advisory.

### Moving to another case or building

Point names, limits, units, step length and scenarios live in one versioned [case profile](profiles/bestest_hydronic_heat_pump.v1.json), not in the control code. Before the first advance the hook asks BOPTEST for its inputs and measurements and stops if a point is missing, a unit differs or a limit is outside what the case allows. Pass another profile with `fpt.py --profile`. `tests/fixtures/mock_two_name_house.v1.json` is a small second case with other point names and a 600 s step; it is a test double, not a second building result.

| Rule | Why |
| --- | --- |
| Points are bound by site, equipment and UUID | A display name can exist twice; an ambiguous match is refused |
| One owner per session; a second owner needs an explicit `takeover` | Two browsers, or a browser and `fpt.py`, must not step the same model |
| Model time, wall time and NF publish time are stored separately | A simulated January sample is not a January measurement |
| Missing data shows as missing, with the age of the last good sample | A made-up 0 °C or 0 W looks like a real reading |
| Cooling is reported `unsupported` for this case | It has no cooling equipment; the CDL cooling call is advisory |

The thermostat runs by one of these routes, and each result names its route:

| Route | Used by | Checked against the compiled FMU |
| --- | --- | --- |
| Compiled CDL FMU | Lessons 2, 3 and 7 | it is the reference |
| Python port | Lesson 9, `fpt.py` | every step of [`thermostat_trace.json`](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial02/models/thermostat_trace.json) |
| Generated JavaScript | Lesson 4 | the same trace |
| Hand-ported JavaScript | this NF hook | the same trace |

### D. BACnet FEC

The edge gateway's Normal Framework keeps its existing BACnet/IP connection to the Johnson Controls FEC on the bench (UDP 47808). The hook does not write to the FEC. The page can: once armed, it lets the CDL call command two relay outputs, as described in the [twin viewer README](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/viewer/README.md). Optionally, the `boptest-sdk` BACnet bridge can expose a BOPTEST test case as a BACnet device.

### E. Shared twin overlay and the live bench zone temperature

Lessons 9 and 10 share one overlay, [`labs/tutorial09/twin_ui.js`](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial09/twin_ui.js): the same header, status chip,
controls and telemetry cards. `deploy_nf.py` packages it into this app, and the Lesson 9 Flask app serves the same file.

The cards show the **bench sensor** (live zone temperature), the **BOPTEST digital twin** zone temperature and the
**delta** (bench minus twin, in kelvin). The bench point is chosen when the page is opened, so no site point name is
stored in the repository:

```
http://<edge-host>:8090/api/v1/apps/static/energyplus-twin/index.html?boptest=http://<WINDOWS_LAN_IP>:5000&bench=<ZONE_TEMP_POINT>
```

`bench_unit=F` or `bench_unit=C` overrides the unit; otherwise the point's Normal Framework units decide, and °F is
converted to °C. `bench_layer` defaults to `default`, where BACnet points discovered by Normal Framework live. The page
reads the point from `/api/v1/point/points` every 10 s and marks it stale after 5 minutes without a new timestamp.
Without `bench=`, the card says "No live bench sensor configured", as it always does in Lesson 9.

The Unity WebGL build is unchanged. Its panels inside the canvas are compiled into the build, so labels there still say
"EnergyPlus"; only the HTML page around the canvas (title, footer caption, background) is restyled by the overlay.

## Normal Framework hosting details

- NF serves an app's `static/` folder at `/api/v1/apps/static/<app-id>/` on the console origin, with `cache-control: max-age=300`. `deploy_nf.py` adds `?v=<hash>` to every script address, so a changed script is fetched at once.
- The Unity player polls `api/live` relative to its own folder. NF has no such route, so the in-page bridge [`unity_bridge.js`](nf_app/static/unity_bridge.js) wraps `window.fetch` (and `XMLHttpRequest` as a guard) and answers those requests from the `bop_*` NF points. It needs no service worker, so it works on plain `http://<edge-host>:8090/...` as well as on `localhost` or HTTPS, with no SSH tunnel, HTTPS front end or browser flags.
- `deploy_nf.py` loads `twin_points.js` and `unity_bridge.js` in `<head>`, before the inline script that starts `webgl.loader.js`, so the bridge is in place before Unity fetches its `.gz` build files.
- The bridge also decompresses Unity's `.gz` build files if the static server sends them without `Content-Encoding: gzip` (`DecompressionStream` works on plain HTTP). If the server already sends `Content-Encoding: gzip`, the browser decompresses them and the bridge leaves them alone.
- That covers `webgl.wasm.gz` and `webgl.data.gz`, which Unity loads with `fetch`. The loader adds `webgl.framework.js.gz` with a `<script>` tag instead, which never goes through `fetch`, so `deploy_nf.py` unpacks it and ships plain `Build/webgl.framework.js` (about 0.44 MB) with `frameworkUrl` pointing at it. Otherwise a server that omits `Content-Encoding: gzip`, such as Normal Framework, makes the browser report `Unable to parse Build/webgl.framework.js.gz`.
- Unity refuses plain `http://` addresses other than localhost ("Insecure connection not allowed"), which kept the house from loading from the Pi. This viewer build cannot change that setting, so the package gives Unity an `https://` name for its own files and the bridge turns each request back into plain HTTP. **Nothing is encrypted by this.** Use it on a trusted LAN only. The clean fix is a Unity build that allows HTTP.
- The Normal Framework runs API does not return a hook's return value. The hook therefore writes each answer to the run log as numbered `twin_answer` events, and the control bar and `fpt.py` put them back together.
- `deploy_nf.py` stops a running session first, uploads only files that changed, deletes files that no longer belong to the app and compares the size of each static file on the server.
- The page starts and stops live play with `POST api/live/start` and `POST api/live/stop`; `GET` only reads. The bar shows **simulated**, **paused**, **stopped**, **STALE** or **unavailable**, with the age of the last sample.
- A browser that opened an earlier Lesson 10 build may still have the old `unity_bridge_sw.js` service worker registered. The bridge unregisters it when the page loads.
- The hook keeps the BOPTEST session id in hook memory; `minInstances: 1` keeps that instance warm. If NF restarts the hook, start a new session.

## Audit of `normalframework/boptest-sdk`

Read at commit `32ae540` ("Document independent standalone thermostat trial for Claude Code"). Findings:

1. **It is not an installable SDK.** There is no Python or npm package, no `nf-boptest-sdk` module to import. It is a repository with a pinned BOPTEST submodule (v0.9.0, `9b1610b`), Docker bench compose files, a BACnet/IP bridge (`boptest_bridge/`, `app.py`), a graph binding helper (`project_model/graph.py`) and examples. Lesson 10 therefore follows its documented client contract instead of importing it.
2. **Its own architecture says BOPTEST REST stays the session owner.** `docs/BOPTEST_NF_ARCHITECTURE.md` places the NF adapter in the NF repository as a thin binding over upstream endpoints and warns against a second session API. The Lesson 10 hook does exactly that.
3. **`docs/CLIENT_CONTRACT.md` rules used here:** async select plus status polling, bounded timeouts, one advance at a time, check that model time advances by exactly one step, treat missing/non-finite observations as faults, `_activate = 1` for an active command and `_activate = 0` to release, stop the session you own, and accept plain-text answers from stop.
4. **linux/amd64 only.** The README states arm64 is unsupported because the worker image and FMUs ship x86_64 binaries. A Raspberry Pi edge gateway cannot run BOPTEST itself; this is the reason for the split-host bench.
5. **MinIO images.** The SDK notes public `minio/minio` images could not be pulled (2026-12-01) and uses the `ghcr.io/natlabrockies/alfalfa` mirror. We confirmed upstream v0.9.0 `docker-compose.yml` fails with "pull access denied for minio/mc"; the Lesson 9 compose file uses the same mirror.
6. **Bench API is localhost-only.** `docker-compose.bench.yml` publishes the REST API on `127.0.0.1:18080`. That is right for a single host but blocks the edge gateway from reaching it over the LAN; bind `0.0.0.0` (Lesson 9 compose: `BOPTEST_BIND=0.0.0.0`) and scope the firewall.
7. **One worker, one test at a time.** A session that is never stopped holds the worker until `BOPTEST_TIMEOUT` (900 s) and later selects queue behind it. Always stop sessions.
8. **Default test case differs.** The SDK single-zone example uses `bestest_air`; the BACnet bridge default is also `bestest_air`. Lesson 10 uses the heat-pump case `bestest_hydronic_heat_pump`.
9. **Status and stop responses are not enveloped.** `GET /status/{testid}` is a JSON string and `PUT /stop/{testid}` may be plain text. The clients accept both.
10. **Bridge fixes worth knowing:** the SDK BACnet bridge documents that the previous bridge published the prior advance response (one interval lag), ignored `AUTO_ADVANCE=false`, and had no HTTP timeouts. If you expose BOPTEST as a BACnet device, use the SDK bridge, not the older upstream proxy.
11. **Not a Python client library for NF hooks:** NF hooks are JavaScript, so the Lesson 10 hook re-implements the small REST subset in `fetch`.

## Course runner

`python labs/tutorial10/run_all.py` packages the NF app and prints `SKIP` when `NF_URL` is not set. When it is set, an unreachable NF, a 401/403 answer or a failed FPT is a **FAIL**. `results/runner_status.json` records the result and its evidence tier: `skipped`, `mocked` (plant test double), `docker` (real BOPTEST, NF test double) or `live_nf`.

## Next

[Lesson 11 — EnergyPlus BAS points list](https://github.com/bbartling/open-building-twin/blob/main/demystifying-modelica-boptest-cdl/labs/tutorial11/README.md)
