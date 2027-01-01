# Maintainer guide

Read README.md and the pinned core's energyplus-twin/AGENTS.md. Source edits belong in app, tests or platform here. Update core.lock only to a reviewed full SHA and run workspace.py with --check in a fresh directory. Stage new files before preparing the workspace. Build on a workstation. Never commit generated packages, site inventories, credentials or customer models.

## Control logic: from CDL to the hook

Do not write or edit the logic of a thermostat or a sequence in JavaScript here. It is made:

1. The source is a CDL file in Open Building Twin, for the thermostat `labs/tutorial02/models/HeatingThermostat.mo`.
2. [modelica-json](https://github.com/lbl-srg/modelica-json) turns it into CXF, and [obc](https://github.com/normalframework/obc), the translator of Normal Framework, turns CXF into JavaScript: `node node_modules/tsx/dist/cli.mjs src/index.ts translate -i HeatingThermostat.jsonld -o OUT`. On Windows `npx tsx` may not find its module, so call it by this path.
3. `energyplus-twin/controller/translate_cdl.py` does both steps, puts the sequence and its library blocks into the one file `heating_thermostat.cdl.js`, and with `--check` proves that the committed file is what the tools make. Commands, pinned commits and the steps for a change are in [CDL.md](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/controller/CDL.md).
4. `app/deploy_nf.py` bundles that file into the hook (`EDGE_FILES`). Normal Framework loads one file and needs neither tool.

Know these limits before you translate a larger sequence. obc writes `require` lines for its library blocks and does not copy the blocks for a single file. Blocks keep their memory in the running program, so it is lost at a restart unless it is stored; the script gives it back for `Hysteresis` and refuses every block that nobody has looked at, such as delays and timers. Safety stays outside of CDL: minimum times, missing sensors, leases, read-back and BACnet are in `energyplus-twin/edge` and `platform`.

## Time steps

The thermostat and the relays run every minute and at once after an order. EnergyPlus runs beside them in the `step_minutes` of the building file, 10 by default. With more than one minute `nf_ports.js` sends it the setpoints instead of the relay calls, because a call that is held for ten minutes is not what the equipment does.

Build with --outputs only when the owner of the equipment asked for it and named the relays. CI exercises doubles. Do not install, arm outputs, change points or run a hardware test as part of package verification. Physical feedback must be independently observed. Treat simulated commands, requested commands and actual device state as separate evidence.
