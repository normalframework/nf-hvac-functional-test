# Co-simulation contract and adapter

How the Runner talks to a plant simulator, what counts as evidence, and what each supported service can and cannot
do. The plugin side owns the translation; no service is expected to know plugin role names.

## Pieces

| Piece | File | Role |
|---|---|---|
| Binding schema | `schema/cosim-binding.schema.json` (`nf-hvac-ft-cosim-binding/1`) | Validated configuration: contract, model, every control and output the plugin may use |
| Bindings | `sim-device/bindings/<model>.<contract>.json` | One file per model and service contract |
| Adapter | `hooks/lib/sim/cosim_adapter.js` | Pure translation: plugin rows to service rows, release, observation quality, capability report |
| Client | `sim-device/cosim-client.js` | HTTP, timeouts, warmup, command and step correlation, release verification |
| Observation | `hooks/lib/sim/sim_eplus.js` `observe()` | Service outputs to sim points with a quality per point; nothing is carried over |
| Fakes | `sim-device/fake-cosim.js` | `startFakeCosim` (plugin-cosim/1) and `startFakeWorker` (cosim-http/1.0). Test doubles, not EnergyPlus |

Pick the binding with `NFFT_COSIM_BINDING=<path>`; the default is the `plugin-cosim-v1` file of the layout's model. Two
bindings run through the same Runner with no source edit (`tests/eplus-cosim.test.mjs`).

## Contracts

`plugin-cosim/1` is `sim-device/eplus/cosim_server.py`: `POST /v1/sessions`, `POST .../actuators {values}`,
`POST .../step {minutes}`, `GET .../outputs`, `DELETE`. Unknown equipment or role is rejected. The client checks the
step count and that outputs are not older than the step. It cannot prove when a command was applied inside
EnergyPlus beyond "accepted before this step".

`cosim-http/1.0` is alfalfa-energyplus-worker `docs/cosim-http-contract.md` (energyplus-prototype, db9633d):

- `GET /v1/capabilities` must report `contract_version` `cosim-http/1.0`, otherwise the client fails `contract_mismatch`.
- `POST /v1/sessions` may take many minutes (IDF build, transitions, warmup); the client waits up to 15 min for
  create and for `running`, and uses a 120 s timeout for every other call.
- `GET .../io` lists the writable controls. A binding control with `status: intended` is supported only when it is listed.
- `POST .../actuators {values}` answers `{accepted, rejected, pending}`; 422 `unknown_role_id` is a `command_rejected`
  error. `value: null` resets the actuator; a refused null is `release_refused`.
- `POST .../step` (no body) answers `step_index`, `outputs`, `command_id`, `request_command_id`, `commands_applied`,
  `applied_at_step_index`, `completed_at_step_index`, `actuator_resets_acknowledged`, `simulation_time`. The client
  requires the step index to advance, the applied commands to equal the pending batch, an `applied_at_step_index`, and
  every null to be in `actuator_resets_acknowledged`; anything else is an error, not a pass.

## Translation kinds (binding `controls[].kind`)

| Kind | Meaning |
|---|---|
| `passthrough` | Value sent as is (optionally unit-converted) |
| `zero_only` | Only 0 can be carried (e.g. OA damper 0 as a 0 kg/s OA mass flow); any other value is unsupported |
| `disable_only` | Only "off" can be carried (coil availability 0) |
| `max_forcing` | Only "go to maximum" can be carried (VAV minimum-flow fraction 1) |
| `implied` | Follows from another control (return damper 100 when OA is 0) |
| `unsupported` | No actuator; the plan marks the step or box `unsupported` with `downstream_unsupported:<role>:<reason>` |

## Evidence rules

- An output with quality other than `ok`/`valid` is not a value. A point EnergyPlus did not report this step is
  absent, never the previous value or a teaching value; the fake NF's sample stays old and the Runner's stale check fires.
- Only `ok` (EnergyPlus) and `derived` (computed from valid outputs) are eligible for scoring. `synthetic`, `held`,
  `command` and `engine` are never scored.
- The plan asks the adapter what the plant can carry (`buildPlan(..., {downstream})`). No coil-off control means
  `ahu.recirc` is `unsupported`, not passed.
- The Runner waits for the plant acknowledgement (`target.applied`) before a hold starts; hold counts from the
  acknowledgement plus `settle_ms`; no acknowledgement within `applyTimeoutMs` (5 min) releases with `apply_timeout`.
- `COMPLETE` means the sequence ran and released; it is not a physics pass. Each step gets a verdict
  (`passed`, `failed`, `unsupported`, `inconclusive`) in the manifest `step_outcomes`, and every served box is listed
  as reached, not reached or not commanded (`boxCoverage`).
- A run log keeps the chain per step: requested, accepted, applied, observed, verdict, reset, recovered.

## Model and version

The plugin bundle `acme_office_cz6a` is EnergyPlus 24.2 (IDF generated, gitignored). alfalfa-energyplus-worker db9633d
runs EnergyPlus 26.1.0 and converts with the official `IDFVersionUpdater` transitions when the IDF is older; the
latest EnergyPlus release is 26.2.0, which neither side has run. The IDF `Version` field is never relabelled by hand.

## Model download (Download IDF button)

The simulator dashboard offers a Download IDF button when the engine point reports live EnergyPlus co-sim. What the
plugin expects from the worker (cosim-http/1.0, optional; the worker change is pending on its side):

| Request | Answer |
| --- | --- |
| `GET /v1/capabilities` | `capabilities.model_download: true` when the two routes below exist. |
| `GET /v1/sessions/{id}/model` | `{ model_id, bundle, energyplus_version, idf_version, idf_sha256, idf_bytes, idf_url }` |
| `GET /v1/models/{bundle}/idf` | The IDF text, with headers `X-EnergyPlus-Version` and `X-IDF-SHA256`. |

Path of the bytes: the page's CSP allows `connect-src 'self'`, so the page never calls the worker. It asks the admin
hook (`action: cosim_model`, op `info` or `idf`, read-only, `writes: 0`), which fetches from the worker named by the
`cosimUrl` app option (`hooks/lib/sim/cosim_model.js`, `relayIdf`). The hook computes SHA-256 over the bytes and
refuses a mismatch with the reported hash; the page shows the version and that hash. The IDF is capped at 8 MB per
relay. The sim device's `CosimClient.modelInfo()` and `downloadIdf()` use the session route and the same check.

When the button is not offered, the page says why instead: JS teaching plant or fake engine (no IDF), empty
`cosimUrl`, a worker without `model_download`, an unreachable worker, a hash mismatch, or demo mode (no worker).
Tests use the fake worker's `modelDownload` option; its IDF is a fake, not an EnergyPlus model.

## Remaining alignment with alfalfa-energyplus-worker db9633d

- One step request can advance up to 4 timesteps while waiting for commands to apply; the client records
  `steps_advanced`, so wall-clock minutes and EnergyPlus minutes can differ.
- `submit_actuators` replaces the pending batch rather than merging; the client sends one batch per step.
- `request_command_id` is generated by the server; a client token cannot be correlated end to end.
- `GET .../outputs` returns `simulation_time: null`; the client uses the step reply's outputs.
- `rtu-1.dat` reads the supply fan outlet node at db9633d, but it stayed at 18.00 °C with both coils' availability off
  and acknowledged (live run below), so coil-off is not proven on the worker.
- VAV `airflow` is labelled m³/s but reads a node mass flow (kg/s) with no conversion.
- Only OA mass flow (0), coil availability (off) and VAV minimum-flow fraction (1) are writable. There is no reheat
  valve, pump, boiler or fan speed control, so `hw.reheat_max` and fan checks are unsupported on that worker.
- `rtu-1.oa_damper_position` and the hot-water temperatures can report `missing`; checks that need them are inconclusive.

## Live run against alfalfa-energyplus-worker db9633d (2026-11-30)

Image built from `Dockerfile.cosim` at db9633d, EnergyPlus 26.1.0-6f2e40d102, `mode: live_pyenergyplus`, binding
`acme_office_cz6a.worker-cosim-http-1.0.json`, unmodified `tests/eplus-cosim.test.mjs`. The live test **failed**:

- Command chain worked: every step was acknowledged through `commands_applied` (applied one or two timesteps after the
  request), and the 36 VAV minimum-flow releases were in `actuator_resets_acknowledged`. Run phase `COMPLETE`.
- `ahu.recirc` **failed**: OA fraction 0 % and MAT = RAT passed; DAT − MAT = −4.78 K (DAT constant 18.00 °C).
- `vav.max_cool` **failed**: 33 boxes below 90 % of design maximum (about 31 vs 152.7 L/s for a first-floor box),
  3 untestable (no purge point). Static, headroom and total-flow checks unsupported (synthetic or not modelled).
- `hw.reheat_max` skipped: the worker has no reheat, pump or boiler control.
- The session clock started at 07-21 00:01, not at the documented run-period noon.

Not a Runner pass. The failures are in the worker's plant response, not thresholds; nothing was relaxed.
