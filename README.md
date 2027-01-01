# Normal Framework HVAC functional testing

Run a thermostat sequence, inspect the chain from sensor to command and feedback, and compare an HVAC system with an EnergyPlus simulation. The browser displays the operator view. A scheduled hook keeps working when the browser closes. The default demonstration uses simulated outputs.

> **Status: concept.** Tested with simulated buildings and simulated devices. It still needs validation in a real building. Until then, use it to watch and compare, not to control equipment.

![64 rooms of a made-up office: the sensor, EnergyPlus and the difference of each, now](app/images/site_live.jpg)

| The air handler of the same office | A simulated summer day, floor by floor |
| --- | --- |
| ![Air handler with fan, coils and its rooms](app/images/site_system.jpg) | ![Rooms of the fourth floor in the morning](app/images/site_day.jpg) |

The pictures show a made-up building with practice readings. Click a room, and the view flies to the thermostat on its wall.

## The functional tests

![Heat pump drawn with the sensor beside EnergyPlus, both relays as they were read back, and the reason why heating is off](app/images/test_schematic.jpg)

| A relay test with a fault put in | Each link from the setpoint to the contact, with its own evidence |
| --- | --- |
| ![The output reads on, and the contact is open: the test stops at the independent feedback](app/images/test_relay.jpg) | ![Points with their review, then setpoint, decision, command, priority array, present value and feedback](app/images/test_chain.jpg) |

A command is not a closed contact. The test follows each link, stops at the first one that does not follow, and says what to look at. These pictures come from the [local demonstration](app/EDGE_DEMO.md): a simulated house, made points and simulated relays.

## How it works

Two computers, or one. The edge device talks to the equipment and keeps control. EnergyPlus runs beside it or elsewhere, and only ever answers questions.

```mermaid
flowchart LR
  subgraph BLD[Building]
    FEC[BACnet controller<br/>sensors and relays]
  end
  subgraph EDGE[IoT edge device, for example a Raspberry Pi]
    NF[Normal Framework<br/>BACnet, points, schedule]
    HOOK[Edge service, once a minute<br/>CDL thermostat]
    SITE[Site page]
  end
  subgraph SRV[Server: Windows with Docker for a test, Linux in production]
    TWIN[Twin server<br/>HTTP API]
    EP[EnergyPlus]
    OFF[Office page<br/>model and calibration]
  end
  WEB[Open-Meteo<br/>weather]
  FEC <-->|BACnet| NF
  NF <--> HOOK
  WEB -->|every 10 minutes| HOOK
  HOOK -->|readings| TWIN
  TWIN <--> EP
  OFF --> TWIN
  OFF -.->|building package| SITE
  USER((Operator)) --> SITE
  SITE -->|setpoint| HOOK
  SITE -->|compare| TWIN
```

One minute, step by step:

```mermaid
sequenceDiagram
  autonumber
  participant B as BACnet controller
  participant N as Normal Framework
  participant H as Edge service (CDL)
  participant T as Twin server
  participant E as EnergyPlus
  participant P as Site page
  N->>H: start, once a minute
  H->>N: read the points
  N->>B: BACnet read
  B-->>N: temperatures
  N-->>H: values with their times
  H->>H: CDL decides heat or cool
  alt package that only watches (today)
    H->>H: store the decision, write nothing
  else outputs reviewed and switched on by a person
    H->>N: relay command
    N->>B: BACnet write
  end
  H->>T: readings and weather
  T->>E: simulate the next minute
  E-->>T: temperature without the sensor
  T->>T: store the prediction, judge it when the reading comes
  P->>T: sensor, model and difference
  P->>N: status and setpoints of the thermostat
  opt the operator presses an arrow
    P->>H: hold this setpoint
    H->>H: the next minute decides with it
  end
```

When the server or the network is gone, the thermostat on the edge goes on. It keeps up to an hour of readings and sends them later.

**Everything on the edge.** The twin server is a container with an HTTP address, so it can also run beside Normal Framework on the same device. Only `--twin` changes.

```mermaid
flowchart LR
  FEC[BACnet controller] <-->|BACnet| NF
  subgraph PC[One edge computer with Docker, 64-bit Intel or AMD]
    NF[Normal Framework<br/>edge service and site page] <-->|HTTP| TWIN[Twin container<br/>EnergyPlus]
  end
  USER((Operator)) --> NF
```

The twin image is built for 64-bit Intel and AMD processors. A Raspberry Pi 3 has neither the processor for this image nor the memory for EnergyPlus: there, keep the twin on a server.

## Build and test without a device

Use Python 3.12 or 3.14, Git and Node 22. Run these commands from this repository in a fresh Python environment. Choose a new workspace directory outside the checkout.

```sh
python workspace.py ../nf-work
python -m pip install -r ../nf-work/requirements.txt
cd ../nf-work/energyplus-twin/viewer
npm ci
npm test
npm run build
cd ../../demystifying-modelica-boptest-cdl/labs/tutorial10
python deploy_nf.py --engine energyplus --package-only --out ../../../package
```

For the full automated check after installing dependencies, run `python workspace.py ../nf-check --check` from this repository. It prepares another disposable directory, runs the shared viewer tests, builds the package, and exercises the platform adapter, mock server, commissioning, release and recovery tests. No platform credentials are needed. Delete disposable workspaces after retaining any package or evidence you need.

- [Local demonstration with real EnergyPlus and simulated I/O](app/EDGE_DEMO.md)
- [Release, verification and recovery](app/EDGE_RUNBOOK.md)
- [Lesson 10, functional testing and the legacy BOPTEST example](app/README.md)
- [Platform adapter](platform/energyplus-twin/edge/nf_ports.js), its [output commands](platform/energyplus-twin/edge/nf_outputs.js), which a package that only watches leaves out, and [hooks](app/nf_app/hooks)
- [Open Building Twin](https://github.com/bbartling/open-building-twin) owns the physics server, shared React viewer, portable control logic and engineering tools.

## The page of a building

The office app of Open Building Twin ends with a building package. This puts its page into the package for the device, at `site/`: the building in 3D, its system, and once a minute the sensor, the simulated value and the difference of every room.

```sh
python deploy_nf.py --package-only --shadow-only --twin http://<twin-host>:5010 --bindings points.json --building my.building --out ../../../package
```

`points.json` is the point list of the office app with the real points filled in and reviewed. It names no relay, and a point that the building package does not know is refused. A room has the id `room:<name>`, a coil or loop temperature `temp:<name>`, a valve `valve:<name>` and a damper `damper:<name>` (both percent) and a running state `status:<name>` (0 or 1). The page has one drawing for each kind of system, with every reading beside the value of EnergyPlus. Its thermostat has arrows: they call the hook `eplus-twin` with `hold`, which hands it to the edge service, the CDL thermostat decides at its next minute, and `resume` ends it. The page itself writes no relay. It says *BACnet* and shows this thermostat only when every room came from the edge service of this package for 15 minutes; when somebody else sends to the same twin server too, it says *Linked sensor*. `site/` is the one address for operators; the page beside it is for engineering and commissioning.

**The weather always comes from here:** temperature, humidity, sun and wind. A reviewed outdoor sensor is used for its part: `outdoor_temp`, `outdoor_humidity` (%), `sun_direct` and `sun_diffuse` (W/m²), `wind_speed` (m/s) or `wind_direction` (degrees). Another name of weather is refused when the package is built. For the rest the edge service asks [Open-Meteo](https://open-meteo.com/) every ten minutes, without a key, in the way of the weather hook of the [Open-FDD app](https://github.com/normalframework/nf-open-fdd). Its location is `--web-weather 41.98,-87.92`, else the one site with coordinates in Normal Framework, else the place of the building model. The status of the twin says which one (`web_weather`). What leaves the device is this location, rounded to about 1 km. A value keeps the time of the service, is marked as `web` and counts for an hour; a sensor counts for 15 minutes. When the outdoor temperature gets older than that, the thermostat goes on, rooms keep their readings, and the pages show no difference and no verdict but the reason. What nobody sends is a constant in EnergyPlus (no sun, 50 % humidity, a light wind), not the weather file, and the pages name it. `--web-weather off` asks nobody. A sensor that is linked and fails is not replaced by the web.

The edge service reads those points once a minute and sends them to the twin server, which may be a container beside it or another computer. With `--shadow-only` it sends no command and reads no relay. After an outage it sends what waited, oldest first and at most 1,000 readings in a request, for up to 20 seconds of each minute. What waited longer than an hour or was refused is counted in the status. The ordinary package also reads back the two relays of the thermostat and sends their state, so that EnergyPlus does what they do; writing them stays off in the code until a person changes that after a review.

Before anybody lets it write a relay, a person has to show on the real controller, with a feedback that does not come from the command:

- nobody else writes that output at the same priority, and what happens when somebody does;
- the output is released when the device, the network or the platform is gone, and how long that takes;
- the page keeps what was asked, what stands in the priority slot and what the equipment does apart.

A building package holds the shape and the names of the rooms: keep it and the built package out of Git.

## How the two repositories fit

The full Git revision in [core.lock](core.lock) pins the shared sources. The build places tracked files from `app/`, `platform/` and `tests/` into their expected paths in a clean checkout. It refuses to reuse an existing destination. The historical Lesson 10 paths in the guides refer to that workspace. Make edits in the source repositories. For a local build, pass `--core /path/to/open-building-twin` containing the pinned commit.

A passing package test proves neither physical feedback nor device capacity. Keep real commands disabled during demonstrations. Before installation verify the device inventory, retained rollback package, available memory, active simulation and explicit approval. Stopping a session can publish virtual point samples.

The previous implementation remains in Git history at `bc1168d`. See [LICENSE](LICENSE) and the [MIT license for imported Open Building Twin sources](LICENSE-MIT).
