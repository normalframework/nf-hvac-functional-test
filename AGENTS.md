# Maintainer guide

Read README.md and the pinned core's energyplus-twin/AGENTS.md. Source edits belong in app, tests or platform here. Update core.lock only to a reviewed full SHA and run workspace.py with --check in a fresh directory. Stage new files before preparing the workspace. Build on a workstation. Never commit generated packages, site inventories, credentials or customer models.

## Where things are

`app/nf_app/hooks/edge_twin.js` starts and connects. Everything that knows Normal Framework is in `platform/energyplus-twin/edge/nf_*.js`, one job in each file; the rest of the service is in the core and knows no platform. A package has the same files in `lib/`, and hooks load them with `require('../lib/...')`, as other apps of Normal Framework do. Add a file to `EDGE_FILES` when a part needs a new one; a test fails when a package lacks one, or when a file gets longer than 500 lines. Split by job before that.

`app/deploy_nf.py` uploads `lib/` before `hooks/` and restarts the app at the end. Keep the old package: it is the way back.

## Control logic: from CDL to the hook

Do not write or edit the logic of a thermostat or a sequence in JavaScript here. It is made:

1. The source is a CDL file in Open Building Twin, for the thermostat `labs/tutorial02/models/HeatingThermostat.mo`.
2. [modelica-json](https://github.com/lbl-srg/modelica-json) turns it into CXF, and [obc](https://github.com/normalframework/obc), the translator of Normal Framework, turns CXF into JavaScript: `node node_modules/tsx/dist/cli.mjs src/index.ts translate -i HeatingThermostat.jsonld -o OUT`. On Windows `npx tsx` may not find its module, so call it by this path.
3. `energyplus-twin/controller/translate_cdl.py` does both steps, puts the sequence and its library blocks into the one file `heating_thermostat.cdl.js`, and with `--check` proves that the committed file is what the tools make. Commands, pinned commits and the steps for a change are in [CDL.md](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/controller/CDL.md).
4. `app/deploy_nf.py` copies that file into `lib/controller/` of the package (`EDGE_FILES`). The device needs neither tool.

The same CDL file also becomes the FMU with which the server simulates a year. Change the `.mo` file, make both again, and commit them together in the core.

Know these limits before you translate a larger sequence. obc writes `require` lines for its library blocks and does not copy the blocks for a single file. Blocks keep their memory in the running program, so it is lost at a restart unless it is stored; the script gives it back for `Hysteresis` and refuses every block that nobody has looked at, such as delays and timers. Safety stays outside of CDL: minimum times, missing sensors, leases, read-back and BACnet are in `energyplus-twin/edge` and `platform`.

## Time steps

The thermostat and the relays run every minute and at once after an order. EnergyPlus runs beside them in the `step_minutes` of the building file, 10 by default. With more than one minute `nf_inputs.js` sends it the setpoints instead of the relay calls, because a call that is held for ten minutes is not what the equipment does.

Build with --outputs only when the owner of the equipment asked for it and named the relays. CI exercises doubles. Do not install, arm outputs, change points or run a hardware test as part of package verification. Physical feedback must be independently observed. Treat simulated commands, requested commands and actual device state as separate evidence.
