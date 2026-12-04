# Bench simulator (optional)

An optional `sim` hook can create **new** local BACnet objects on a bench Normal Framework station and keep their present values moving, so the functional test graphic and the "what can be tested" panel have something to show without a live plant.

It is **off by default**. Installing the app does not create any objects and does not write to any point. Enable it only on a bench station that should carry fake data.

## Safety

- The hook is a no-op unless both are set in the app options:
  - `enableSimulator` = true
  - `simulatorConfirm` = `CREATE_LOCAL_SIM` (exact phrase)
- It only talks to `GET /api/v1/bacnet/configuration`, `GET|POST|PATCH /api/v1/bacnet/local`, and `POST /api/v1/point/points` for tags of objects it owns.
- `POST /api/v1/bacnet/local` **never includes a uuid**. NF assigns the point id. Passing an existing point uuid to that API would overwrite the point; the hook refuses a body that has one.
- Analog creates include `PROP_UNITS` (NF 3.10.9 returns `You must supply a value for property PROPERTY_IDENTIFIER_UNITS` without it). Units follow BACnet engineering-unit enumerations: `%` = 98, `°C` = 62, `Pa` = 53, `L/s` = 87, otherwise 95 (`noUnits`). Binary values do not send `PROP_UNITS`.
- Scheduled hooks read app options from `ctx.config` (NF passes flat scalars or `{boolean|string}` wrappers there, not `sdk.options`).
- Instance numbers start at 8000 and skip any instance already in use. If an instance is occupied by a different object name, that row is left untouched.
- Names are prefixed `nfft-sim.` and equipment ids `nfft-sim-…`, so they do not collide with a typical site model.
- The hook never writes to a remote BACnet device, never sends a command on an existing point, and does not change Open-FDD, the functional-test trigger, or any other app.
- Leave the functional-test trigger `disabled` or `dry_run`. Do not arm a schedule against a bench sim unless you mean to.

## What it would create (dry-run plan)

The catalog is the same shape as the bundled demo fixture: two air handlers, a hot-water boiler and pump feeding the first AHU, three VAV boxes on AHU-1 (mixed override strategies), eight cooling-only VAV boxes on AHU-2, and one unassigned VAV with no `airRef`.

Approximately:

| Kind | Count (typical) | Notes |
| --- | --- | --- |
| Site record | 1 | id `nfft-sim-site` |
| Equipment (model layer) | 16 | `nfft-sim-ahu-1`, `nfft-sim-ahu-2`, VAVs, `nfft-sim-hw-boiler-1`, `nfft-sim-hw-pump-1`, unassigned VAV |
| Local BACnet objects | ~131 | analog or binary values named `nfft-sim.<point-id>` |
| Haystack tags | same points | markers, `equipRef`, `airRef` / `feeds` rewritten to the prefixed ids |

AHU-1 includes a heating coil and is served by the hot-water plant. AHU-2 has no heating coil. VAV-03 is capacity-starved in the physics (~45%) so a max-cooling run can show a deficiency.

Creates are batched (8 per run). After that, present-value patches and Haystack upserts run in smaller rotating batches (15 and 8) so a 1 GB box stays responsive. While the model layer is still missing point records (the first ticks after install) the point tag batch is 40 instead of 8, so a fresh bench is fully tagged in a few minutes; it drops back to 8 once every record exists. All tag rows, including points, are written to the `model` layer: a point row without `layer: "model"` is accepted by NF 3.10 but tags nothing. The hook runs every 120 seconds with a 20 second invoke timeout, staggered after the 30 second tick hook so the two do not overlap. The hook does not keep an in-memory history.

Haystack upserts include a `SITE` record (`nfft-sim-site`), `EQUIPMENT` records with `airRef` / `feeds` / `isFedBy`, and point tags with `siteRef` and `equipRef`. Every upsert row includes a uuid: NF 3.10 requires one on `POST /api/v1/point/points`. Points use the uuid NF assigned at create when `/api/v1/bacnet/local` has a valid one for that exact `nfft-sim.*` name; site, equipment, and any still-unlisted point use a stable UUID v5 of the id. Foreign names, including Open-FDD weather AVs, are never tagged with a uuid.


## Operating point extras

For the Operating point tab the catalog also carries (code-defined in `hooks/lib/sim/sim_opoint.js`, so the demo fixture is unchanged): `chw-pump-1` with speed, flow, loop DP, DP setpoint, kW and run points; `hw-pump-1` with the same set; AHU-1 with fan speed feedback, static setpoint, supply airflow and fan kW; nameplate attributes (`designFlow`, `designHead` or `designPressure`, `designPower`) on those; and two deliberately incomplete items, `chw-pump-2` (setpoint, kW and run only, no nameplate) and AHU-2 (no new points), which demo the "Missing data" text. Readings follow the valve demand and the fan speed on every tick. All points are `nfft-sim.` objects like the rest.

## Enabling on a bench station

1. Install this app. Leave `enableSimulator` false and `simulatorConfirm` empty. Confirm the Open-FDD app (if present) is unchanged and the functional-test trigger is `disabled` or `dry_run`.
2. Set `enableSimulator` to true and `simulatorConfirm` to `CREATE_LOCAL_SIM`.
3. Wait for the `sim` hook ticks. New local objects appear under NF's BACnet server; the graphic tab of this app should list the two simulated air handlers.
4. To stop creating or updating, clear `simulatorConfirm` or set `enableSimulator` to false. Existing `nfft-sim.*` local objects are left in place (the hook does not delete them).

The page is at `/api/v1/apps/static/nf-hvac-functional-test/` on the station (Graphic tab). `?demo=1` still runs the in-browser fixture and does not need this hook.

## Related issue

Tracked as part of the functional test graphic work in the repository issues (demo fixture and optional bench-station install plan).

## ACME building layout (default)

`simulatorLayout: office` (the default) builds the **ACME building**: a generic two-floor office with the same
shape as the ACME reference model tagged for Open-FDD 5.0.22 (one rooftop unit, a hot-water boiler plant, 36 VAV
boxes). Point roles and controller families mirror a real office site's NF model. ACME is a public placeholder name;
no real names, addresses or hosts are used.

| Equipment | Count | Notes |
|---|---|---|
| Packaged rooftop VAV unit `rtu-1` | 1 | DX cooling (capacity %), staged gas heat, OA damper, VFD supply fan; serves all 36 boxes |
| Hot-water plant `hw-plant-1` | 1 | one boiler, one VFD pump |
| Single-duct VAV with hot-water reheat | 36 | 18 per floor in three zone groups (perimeter north, perimeter east, core, tagged `zoneGroup`); two controller families tag reheat differently, as on the real site |

The layout is `hooks/lib/sim/sim_layout_office.json`; points are built by `hooks/lib/sim/sim_office.js` (366 objects,
names `nfft-sim.<equip>.<point>`). Points the functional tests need but the real site does not have (fan status and
speed feedback, damper feedback, modulating cooling/heating valve commands, writable airflow setpoints on vendor-a
boxes, box maximum airflow, purge points on five vendor-b boxes) carry `nfftSimOnly: "true"` and are marked "sim"
in the page. Vendor-b boxes keep the real site's read-only airflow setpoint, so one max-cooling run picks a different
strategy per box: `airflow_setpoint` (28 boxes), `flush_point` / toggle_boolean (5) and unsupported (3).

**Design numbers** come from the ACME EnergyPlus model (alfalfa-energyplus-worker PR #16, layout `eplus` block):
box maximum airflow per box (EnergyPlus autosized, 7193 L/s in all), the supply fan at 600 Pa rated rise and
7.19 m³/s, the HW pump at 179.4 kPa and 0.893 L/s.

**Plant engines.** Two plants can produce the values; the `nfft-sim.rtu-1.sim-engine` point says which one ran
(0 JS teaching plant, 1 live EnergyPlus co-sim, 2 external co-sim that did not report live EnergyPlus, 3 fake co-sim
test double) and `nfft-sim.rtu-1.sim-clock` is the simulated minute of the year. The page shows the engine label,
for example "EnergyPlus 24.2 live 1-min co-sim · model acme_office_cz6a" or "JS teaching plant (not EnergyPlus)".

- **JS teaching plant** (default, `hooks/lib/sim/sim.js`, one step per sim hook run or device step): fan law fan
  (`p = s² p0 − a Q²`, p0 800 Pa, 600 Pa at 7.19 m³/s) with a built-in duct static loop that plays the BAS; box
  capacity from duct static; OA/RA mixing with a 0.2 K mixed-air sensor offset; fan heat `ΔT = Δp / (η ρ cp)`; DX
  and gas heat; zone drift; plant ΔP, boiler firing and HW return. Illustrative, not EnergyPlus, and labelled so.
- **EnergyPlus co-sim** (the BACnet sim device with `NFFT_SIM_ENGINE=cosim`, below): every minute the commanded
  points go to `sim-device/eplus/cosim_server.py` as actuators, EnergyPlus runs one 1-minute timestep, and its outputs
  become the sensor values. See "EnergyPlus co-simulation" below for what is a model output and what is not.

`simulatorFaults: starved_box` turns on the far-box starvation deficiency (teaching plant only).

The six boxes added to reach 36 (`vav-1-18`, `vav-2-14` to `vav-2-18`) are marked `appended` in the layout: their
points come after the plant test points, so a BACnet sim device built before them keeps its object instances. Re-run
the unicast object scan of the sim device to pick up the new objects.

**Many boxes on the page.** With more than 8 boxes per air handler or plant, the Airside, Waterside and Simulator
schematics draw each floor's zone groups as one node (box count, roll-up airflow or valve position, cold/warm and
under-test counts, a chip per box). Click a group to open it, a floor name to open the floor, a box for its detail card.

![ACME, 36 VAV boxes, airside](screenshots/acme_36_vav_airside_light.gif)

Dark and waterside captures: `docs/screenshots/acme_36_vav_{airside,waterside}_{light,dark}.gif` (page in `?demo=1`
mode, simulated values).

**Open-FDD roles.** Every point also gets `roleRef`, the Open-FDD role id (catalog pinned in
`vendor/roles/openfdd-roles.json`, Open-FDD 5.0.22) matched from the same Haystack tags Open-FDD binds on
(`hooks/lib/core/openfdd_roles.js`). 326 of 366 points carry an Open-FDD role (a few through Open-FDD extension roles where
223P has no class yet). Gaps: supply fan speed feedback, cooling capacity, heating stage command, HW pump speed
command and boiler firing rate have no Open-FDD role; vendor-a reheat (`heat,cmd`) only matches the catch-all; the HW
differential pressure would bind as `hot_water_reset_request_count` (no hot-water pressure role in the catalog yet).

## Test target: Simulation or Live

`testTarget` selects where the same hooks and plan run:

- **simulation** (default): the config the sim hook writes for its own objects (`local/sim-site-config.json`,
  `hooks/lib/sim/sim_site_config.js`); the `siteConfig` option is ignored. Roles come from nfft's own Haystack map.
- **live**: only the reviewed `siteConfig` option. A run with live writes is refused (`sim_signoff_required`)
  unless a passed simulation run with the **same plan fingerprint** was signed off (`admin` action `signoff`). The
  fingerprint (`hooks/lib/core/evidence.js` `planFingerprint`) covers plan steps, limits, interlocks, write policy, VAV test
  settings and per-equipment role coverage, not uuids or ids. Dry-run on live needs no sign-off. Every interlock,
  the priority check and the dry-run default are unchanged.

## Hook validation and evidence

`node scripts/sim-validate.mjs [--tests ahu.recirc,vav.max_cool] [--hold-recirc 20] [--hold-max-cool 5] [--signoff]`
runs the existing sequences through the app's own admin and tick hooks on a **local** NF only (it refuses any host
other than localhost), samples every minute and writes `evidence/evidence-<time>.json`, `.html` (standalone, inline
SVG trends, per-box strategy table, fan operating point on the fan curve) and one CSV of minute trends per sequence.
Checks: `ahu.recirc` OA damper closed, MAT = RAT within 1 K, DAT − MAT within 0–2 K fan heat; `vav.max_cool` duct
static within ±10% (min 25 Pa) of setpoint, fan speed below 95%, summed box airflow 85–110% of design, each tested box
at 90% of its maximum; plus hook checks (completed, wrote, released, no attention) and the Open-FDD app's hook runs
and FDD rows on the same model.

## Waterside functional test (test 2 of 2)

Airside first, then waterside, as in test and balance. The waterside test is its own sequence set, plan, state
machine and evidence report, run on the plant (equipment type `plant`):

| Step | Writes | Checks |
|---|---|---|
| `hw.pump_dp` | pump command on | pump status proves on, loop DP on setpoint (±10 %, min 2 kPa), pump speed < 95 %, flow proven |
| `hw.reheat_max` | pump on, every capable box's reheat valve to 100 % | DP and headroom as above, loop flow 85–110 % of the pump's design flow, each tested box's discharge air ≥ 5 K above the AHU supply air, HWS > HWR |
| `hw.boiler_enable` | pump on, boiler enable on | boiler status follows the enable, boiler fires, HWS on setpoint (± 3 K), HWS > HWR |

- The plan (`hooks/lib/apps/functional-test/waterside/plan_water.js`) is chosen when the enabled steps are only `hw.*` (admin `plan_preview`
  with `{ test: "waterside" }` previews it). Interlocks: HWS above `hot_water_supply_temperature_max_c` (90 °C),
  DP above `hot_water_differential_pressure_max_pa`, zone out of band, stale data, override conflict.
- **Airside first:** `start` of a waterside test is refused with `airside_first` unless a completed run with a
  non-skipped `ahu.*` or `vav.*` step ended in the last 14 days (`water_test.require_airside_first: false` turns
  that off).
- Waterside roles (pump command, status and speed, HW flow, DP and setpoint, HWS setpoint, boiler enable, status
  and firing rate, VAV reheat valve) are an nfft extension in `hooks/lib/core/model/water_roles.js`; the vendored Open-FDD
  role file is unchanged. One controller family tags reheat `heat,cmd`; those boxes bind through fallback tags
  (`bound_by: fallback_tags`) and the report says so per box.
- The ACME building adds eight sim-only plant points after the original 30 boxes (device instances 303–310, so nothing
  already scanned moves): pump command, status and speed feedback, DP setpoint, HW flow, HWS setpoint, boiler enable
  and status. The six appended boxes follow (311–364), then the two engine points (365–366). The plant equipment carries its pump nameplate (`designFlow`, `designHead`), and the RTU its fan
  nameplate, which the page and the reports use for the design point.
- **Physics:** a closed-form loop (`dp = h0 s² / (1 + (a + k) C²)`, C the summed valve conductance plus bypass) with
  a built-in DP loop that sets pump speed, the boiler firing to hold HWS when enabled and flow is proven, and box
  reheat scaled by hot-water availability.
- `node scripts/sim-validate.mjs --suite waterside [--hold-water 10]` writes `evidence/evidence-waterside-<time>.*`
  with DP, pump speed and flow, HW temperature and boiler trends, the pump operating point on its curve, and a
  per-box reheat table. `--suite airside` (the default) is the airside report.

**Why a sim device:** NF local BACnet objects live on the `hpl:bacnet:local` layer, which has no HPL driver, so
`/api/v2/command` cannot command them (`layer has no hpl driver`). The office simulator therefore also ships as a
small BACnet/IP device (below); NF scans it like any controller and the unchanged `nf_command` writer reaches it.

## BACnet/IP sim device (`sim-device/`)

`sim-device/` is a BACpypes3 container that serves the same 366 office points as real BACnet objects, with the same
names (`nfft-sim.*`), and steps a plant every 60 s through `sim-device/step.js`: the JS teaching plant
(`NFFT_SIM_ENGINE=js`, default) or a co-sim service (`NFFT_SIM_ENGINE=cosim`, `NFFT_COSIM_URL`).

- Points the plan may write (OA damper, valves, VAV airflow setpoints, purge commands, ...) are **commandable**
  analog / binary values with a 16-slot priority array and a relinquish default; NF commands land in the priority
  array and the physics reads the effective value. Relinquishing restores the default.
- Sensors are plain analog / binary values the physics updates each step.
- It never sends Who-Is or any broadcast, and only answers on its own address.
- Speed: `NFFT_SIM_SPEED` (or `--speed`) is `1` (default, real time), `10` or `20`; anything else stops the device
  at start. A step then runs every `NFFT_SIM_STEP_S / speed` s of wall clock (60, 6 or 3 s), still one plant step
  (one simulated minute with the co-sim), timed from a fixed start so the step's own run time is not added; a step
  that overruns its slot (the first co-sim step fast-forwards warmup) moves the schedule on without a catch-up burst.
  The log prints the achieved speed and overruns. NF hooks keep the wall clock, so at 10x or 20x a hook sees 10 or
  20 plant minutes per run: use the faster speeds to watch the plant and trends, and judge control timing at 1x.

Run it on the Docker network the NF container uses, with its own device instance and a fixed address:

```bash
docker build -t nfft-sim-device -f sim-device/Dockerfile .
docker run -d --name nfft-sim-device --restart unless-stopped --network <nf-network> --ip <free-address> \
  nfft-sim-device --name nfft-sim-device --instance 3990001 --address <free-address>/<prefix>
```

Add it to NF with a **unicast object scan of that one device only** (no network sweep, no broadcast), with import and
polling on: `POST /api/v1/bacnet/scan` with
`{"object":{"target":{"mac":"<base64 of IPv4 + port>","deviceId":3990001}},"autoImport":true,"autoPoll":"60s"}`.
The points appear on `hpl:bacnet:1`. Then set the app option `simulatorBackend` to `device`: the sim hook stops
creating local objects, tags the device's points in the model layer (by object name, only points of the device named
`nfft-sim-device`) and writes the simulation site config bound to them. Delete any old `nfft-sim.*` local objects
and retire their model rows so roles are not bound twice.

Fixes found on the first device run, now in the hooks:

- A tick-paced run waits in precheck (up to the 5 min fan-proof time plus 2 min) instead of failing `fan_not_stable`
  at once; each tick hook was a fresh process, so the fan could never be seen running long enough.
- Port 0 is NF's first BACnet interface: priority-array reads no longer refuse `portId` 0 (they failed `comm_loss`).
- `sim-validate.mjs` samples the device's polled values, and detects the end of its own run by run id.

## EnergyPlus co-simulation

`sim-device/eplus/` runs an EnergyPlus model live, one 1-minute timestep per request, behind the co-sim HTTP contract
of alfalfa-energyplus-worker PR #17 (`nf_bridge/docs/cosim-http-contract.md`) with `equipment_id` added to every row.
The server holds the EnergyPlus clock between steps (pyenergyplus callback blocks), so the model advances only when
the sim device steps it. It is not a replay: nothing is read from a finished run. Details and setup:
`sim-device/eplus/README.md`.

- **Model bundle, not code.** The server loads `--model <bundle.json>` (IDF, weather, timestep, start time, the
  EnergyPlus object keys per air handler, terminal and plant) and refuses any other `model_id`. The bundle is built by
  `build_bundle.py` from the prepared IDF and the layout's `eplus` block and zone `eplus_vav` keys. ACME
  (`acme_office_cz6a`) is the first and only proven instance.
- **Commands.** A point with an active priority slot is sent as an actuator; a point with none is sent as released,
  and the model's own sequence (SAT reset, economizer, box control, HW loop) runs. Fan command: air loop
  availability. OA/RA damper commands: OA controller mass flow. Cooling/heating commands 0: coil outlet setpoints out of
  reach (coil off). Supply air setpoint: coil outlet setpoints. VAV airflow setpoint and purge: the box's minimum-flow
  fraction schedule. This is an airflow **floor**: commanding the design maximum drives the box to its maximum (proven),
  but a setpoint below what the box's own control wants does not pull flow down, so it is not setpoint tracking.
  Reheat valve: zone heating setpoint raise (0 shuts the coil); it also lifts the zone cooling setpoint, and the
  model's warmest-zone SAT reset then raises the supply air temperature. Pump command and speed: pump supervisory and
  flow cap. Boiler enable 0: boiler outlet setpoint 5 °C.
- **Not actuated** (the model runs its own): supply fan speed command, VAV damper command, heating stage command
  (folded into the heating command as 30 %).
- **Synthetic** (computed by the plugin from EnergyPlus airflow and the fan or pump design point, labelled
  `nfftSimSource: synthetic` and listed on the page): duct static, fan speed feedback, HW loop differential pressure,
  pump speed feedback. **Derived** from model outputs: fan and pump status, boiler status, OA and RA damper positions
  (from the OA fraction), read-only vendor-b airflow setpoints (shown as the box's airflow). **Design**: box maximum
  airflow. Every other sensor is an EnergyPlus output (`nfftSimSource: energyplus`).
- **Units.** SI on the wire and in NF; imperial is display only on the page.
- **Proof.** `tests/eplus-cosim.test.mjs` runs the plugin's Runner (the same sequence logic the tick hook runs) on a
  fake NF bound to the 366 sim points, stepping the plant one minute per tick: `ahu.recirc` (OA fraction 0 and
  MAT = RAT on the step after the command), `vav.max_cool` (boxes at ≥ 90 % of maximum on the step after the command),
  `hw.reheat_max` (HW flow and boiler firing within two steps). CI runs it on `sim-device/fake-cosim.js` (not
  EnergyPlus); with `NFFT_EPLUS_COSIM_URL` it runs on live EnergyPlus (manual `eplus-cosim` workflow).

## Optimal start on the simulator

The sim hook rewrites `sim-site-config.json` from the catalog on every tick, so a hand edit there does not last. To
try optimal start on the simulator, put the block in `sim-site-overlay.json` in the same app state folder:

```json
{ "optimization": { "optimal_start": {
  "schedule_uuid": "<a local NF schedule>", "timezone": "America/Chicago",
  "outputs": [
    { "equipment": "rtu_1", "role": "supply_fan_command" },
    { "equipment": "rtu_1", "role": "outdoor_air_intake_damper_position_command" }
  ],
  "zone_sample_fraction": 0.3, "dry_run": false
} } }
```

Only `optimization.optimal_start` is taken from the overlay; everything else stays as the catalog builds it. The
next sim tick writes it into `sim-site-config.json`. Delete the overlay to take it out again.
### Recovering a BOPTEST startup between simulator ticks

The sim device saves selection intent in `NFFT_BOPTEST_STATE` before requesting an allocation. If the response is lost before the client receives an ID, the next tick stops with an unknown-selection error. Keep the checkpoint until the bench administrator confirms the allocation has expired or reconciles it. This avoids allocating another worker on each tick.

When the checkpoint contains an owned ID from interrupted startup, a recovery tick attempts to stop that allocation. A failed stop retains the ID for another cleanup attempt. A confirmed stop permits a fresh selection on the following tick. A ready checkpoint resumes its existing session. An uncertain advance still needs explicit reconciliation because the worker may already have moved the model clock.
