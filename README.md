# Normal Framework HVAC functional testing

A thermostat that runs on the edge device, and one page to watch it. The page shows the building in 3D and its HVAC system, with the BACnet value of every point beside what EnergyPlus predicts.

> **Status: concept.** Tested with simulated buildings and simulated devices. It still needs validation in a real building. Until then, use it to watch and compare, not to control equipment.

![Rooms of a made-up office: BACnet in green, EnergyPlus in purple](app/images/3d.jpg)

| HVAC | The thermostat on the wall |
| --- | --- |
| ![The heat pump of a made-up house with both values of each point](app/images/hvac.jpg) | ![Inside temperature, EnergyPlus and one setpoint with two arrows](app/images/thermostat.jpg) |

The pictures show made-up buildings with practice readings.

## How it works

[![One CDL file becomes an FMU for the EnergyPlus server and JavaScript for the edge. The server sends one building file and then predictions; the edge sends readings](https://raw.githubusercontent.com/bbartling/open-building-twin/main/energyplus-twin/images/steps.svg)](https://github.com/bbartling/open-building-twin)

This repository is step 4. Steps 1 to 3 are in [Open Building Twin](https://github.com/bbartling/open-building-twin), which depends on no IoT framework.

- **The thermostat** has one setpoint, 72 °F at first. It heats and cools 1 °F to each side of it. It needs no browser, no weather and no EnergyPlus.
- **Its logic** is CDL, translated to JavaScript with [obc](https://github.com/normalframework/obc), the translator of Normal Framework. Nobody writes it by hand ([how](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/controller/CDL.md)).
- **EnergyPlus** runs beside it in steps of ten minutes. Relays do not wait for it.
- **The page** reads only what the thermostat stored. If the EnergyPlus server is switched off, the real values stay and the predictions disappear.
- **The building file** comes from the EnergyPlus app of [Open Building Twin](https://github.com/bbartling/open-building-twin), once its model fits the bills. It holds the rooms, the systems and the points, so this app draws any system without code for it.

A package only watches or commands relays, and that is decided when it is built. With relays, a press on the arrows switches them within seconds. A package that only watches has no code that could write.

### The files on the device

~~~text
hooks/edge_twin.js                       starts every minute and connects the parts
lib/controller/heating_thermostat.cdl.js the control, translated from CDL. Never edited
lib/controller/thermostat_core.js        setpoints and limits around it
lib/edge/service.js                      the work of one minute
         sequence_core.js                the decision: sensor checks, schedule, minimum times
         ownership.js                    takes and frees the relays, with proof
         operator_orders.js, records.js  what people ask for, and what is remembered
         nf_points.js, nf_inputs.js      find BACnet points and read them
         nf_relays.js, nf_outputs.js     read relays, command relays
         web_weather.js, twin_link.js    weather, and the EnergyPlus server
lib/settings.json                        the points and addresses of this site
static/                                  the page
~~~

## Make the package

Python 3.12 or 3.14, Git and Node 22. Nothing is built on the device.

```sh
python workspace.py ../nf-work
python -m pip install -r ../nf-work/requirements.txt
cd ../nf-work/demystifying-modelica-boptest-cdl/labs/tutorial10
python deploy_nf.py --package-only --shadow-only --building my.building.json --bindings points.json --twin http://<server>:5010 --out ../../../package
```

`my.building.json` is **Download for the edge** in the EnergyPlus app, or `GET /api/pages/building-file`. `points.json` says which device point is which point of the building:

```json
{
  "version": 1,
  "name": "House",
  "devices": {"5007": "FEC"},
  "bindings": [{"id": "zone_temp", "role": "zone_temp", "sim_point": "zone_temp_c", "real_point": "ai.1", "unit": "degC", "zone": "house"}]
}
```

`devices` are the names in the menu of the page. In a building with several rooms, a room has the id `room:<name>`, a coil or loop temperature `temp:<name>`, a valve `valve:<name>` and a damper `damper:<name>` (both percent), and a running state `status:<name>` (0 or 1). A point that the building does not know is refused. An AI agent can write this file; a person checks it against the device.

## Let it command relays

Add the outputs and the review to `points.json`, each point with its `pin` (UUID, object, device, unit), and build with `--outputs` and not `--shadow-only`:

```json
"bindings": [
  {"id": "fan_call", "real_point": "FAN-C", "pin": {"uuid": "...", "object": "bo.1", "device": {"id": "11", "mac": "..."}, "unit": ""}},
  {"id": "heat_call", "real_point": "HEAT-C", "pin": {"uuid": "...", "object": "bo.2", "device": {"id": "11", "mac": "..."}, "unit": ""}}
],
"outputs": {"by": "who reviewed it", "valid_until": "2028-01-01T00:00:00Z"}
```

Without `cool_call` the equipment only heats: a call for cooling moves nothing, and EnergyPlus is not told to cool. On a test bench, `"pretend_cooling": true` in `outputs` lets it cool on paper, with the real fan running. `limits` in `outputs` changes the minimum times; only a bench with bare relays may set them to 0. Such a package starts switched off: add `--switch-on <your name>` when you install it. To switch off: `POST /api/v1/apps/energyplus-twin/hooks/thermostat` with `{"action": "disable", "by": "<you>"}`.

The code on the device is in Normal Framework under Applications, energyplus-twin, Hooks, edge-twin, Edit. Change it here and not there: the next install replaces it.

## Install it

```sh
python deploy_nf.py --url http://<edge>:8090 --from-package ../../../package --replace
```

Keep the package that is installed now: installing it again is the way back. Without `--replace` an installed app is left alone. Credentials come from `NF_TOKEN`, or `NF_USER` and `NF_PASS`.

## Weather

A reviewed outdoor sensor is used for its part: `outdoor_temp`, `outdoor_humidity` (%), `sun_direct` and `sun_diffuse` (W/m²), `wind_speed` (m/s) or `wind_direction` (degrees). For the rest the service asks [Open-Meteo](https://open-meteo.com/) every ten minutes, without a key. Its location is `--web-weather <lat>,<lon>`, else the one site with coordinates in Normal Framework, else the place of the building; it is rounded to about 1 km, and nothing else leaves the device. `--web-weather off` asks nobody.

## Before a relay is written

A person has to show on the real controller, with a feedback that does not come from the command:

- nobody else writes that output at the same priority, and what happens when somebody does;
- the output is released when the device, the network or the platform is gone, and how long that takes;
- what was asked, what stands in the priority slot and what the equipment does are three things.

The [edge service](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/edge/README.md) has what the thermostat guarantees.

## Test

`python workspace.py ../nf-check --check` prepares a clean folder, builds the package and runs all tests on doubles. No device and no credentials are needed. To see the page with made readings: `node tests/js/edge_demo.js <package>` in that folder.

[core.lock](core.lock) pins the revision of Open Building Twin, which owns the page, the thermostat and the EnergyPlus server. This repository owns what knows Normal Framework: [`platform/`](platform/energyplus-twin/edge/nf_ports.js), the [hook](app/nf_app/hooks/edge_twin.js) and the [packager](app/deploy_nf.py). The older [BOPTEST lesson](app/README.md) is here too.

A building file and the built package hold the shape and the names of the rooms: keep them out of Git. See [LICENSE](LICENSE) and the [MIT license for imported Open Building Twin sources](LICENSE-MIT).
