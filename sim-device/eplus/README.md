# EnergyPlus co-simulation for the sim device

Live EnergyPlus, one timestep (1 minute) per request, for the BACnet sim device (`NFFT_SIM_ENGINE=cosim`). The first
and only proven model is the ACME office (`acme_office_cz6a`) from alfalfa-energyplus-worker PR #16. Python 3.10 to
3.13, stdlib plus `pyenergyplus` from the EnergyPlus install (tested with EnergyPlus 24.2.0).

Version situation: this bundle's IDF is EnergyPlus 24.2. alfalfa-energyplus-worker (db9633d) runs 26.1.0 and uses the
official IDFVersionUpdater transitions; 26.2.0 is the current release and untested here. Do not edit the IDF `Version`
line to make an older IDF load; transition it. Service contracts and bindings: `docs/COSIM_CONTRACT.md`.

| File | What it does |
|---|---|
| `prepare_idf.py` | Co-sim IDF from a PR #16 `run_functional_test.py` run: 60 timesteps/h, no sizing, run period from `--start`, scheduled VAV minimums, reheat water maxima fixed, warmest-temperature-flow SAT manager swapped for warmest (same range, no terminal turndown cap). |
| `build_bundle.py` | Model bundle JSON from the prepared IDF and the plugin layout: finds every air loop, terminal, coil, node, pump and boiler key by node connections, starting from the layout's `eplus.ahus.<id>.eplus_air_loop`, `eplus.hw_plants.<id>.eplus_plant_loop` and each zone's `eplus_vav` / `eplus_zone`. |
| `eplus_map.py` | Actuators and output variables per equipment, generic over the bundle. |
| `cosim_server.py` | HTTP co-sim service (`--model` bundles, repeatable; unknown `model_id` is refused). |
| `smoke.py` | Commands one box to its maximum and prints the next steps' airflow. |
| `test_eplus_map.py` | Unit tests, no EnergyPlus needed. |
| `models/acme_office_cz6a.json` | The ACME bundle. Its IDF and weather sit in `models/acme_office_cz6a/` (git-ignored, rebuilt as below). |

## Build and run the ACME model

```bash
# 1. PR #16 model (EnergyPlus 24.2; ENERGYPLUS_BIN points at the energyplus binary)
git clone https://github.com/normalframework/alfalfa-energyplus-worker /tmp/alfalfa
git -C /tmp/alfalfa checkout 96a2c5720090420864e5b66e07ee5f6bac7a9a88
ENERGYPLUS_BIN=$EPLUS/energyplus python /tmp/alfalfa/models/run_functional_test.py --preset acme_office_cz6a --out-dir /tmp/run
# 2. co-sim IDF and weather next to the bundle
mkdir -p sim-device/eplus/models/acme_office_cz6a
python sim-device/eplus/prepare_idf.py --alfalfa /tmp/alfalfa --run-dir /tmp/run --out sim-device/eplus/models/acme_office_cz6a/acme_cosim.idf
cp $EPLUS/WeatherData/USA_WI_Madison-Dane.County.Rgnl.AP.726410_TMY3.epw sim-device/eplus/models/acme_office_cz6a/
# 3. serve it (the bundle in git already matches; rebuild it with build_bundle.py if the layout or IDF changes)
python sim-device/eplus/cosim_server.py --model sim-device/eplus/models/acme_office_cz6a.json --energyplus $EPLUS --port 8091
python sim-device/eplus/smoke.py --model sim-device/eplus/models/acme_office_cz6a.json
NFFT_EPLUS_COSIM_URL=http://127.0.0.1:8091 node --test tests/eplus-cosim.test.mjs
```

A new session runs warmup and then the model's own control from midnight to the bundle's `start_at` (13:00 on
7/21 for ACME) before it is handed out (about 7 s on a desktop-class machine). Each step after that takes 10 to 20 ms. One session per server.

Point the sim device at it: `NFFT_SIM_ENGINE=cosim NFFT_COSIM_URL=http://<host>:8091` (and keep `NFFT_SIM_STEP_S=60`
so EnergyPlus time follows wall time). The engine point then reads 1 and the page shows
"EnergyPlus 24.2 live 1-min co-sim · model acme_office_cz6a".

## Adding another model

Nothing about ACME is coded in the server, the map or the plugin binding; a second building needs data only:

1. A simulator layout with an `eplus` block (`model_id`, `energyplus_version`, `timestep_minutes`, per air handler
   `eplus_air_loop` and design numbers, per HW plant `eplus_plant_loop` and design numbers) and `eplus_vav` /
   `eplus_zone` on each zone, mapped to that IDF's object names.
2. A co-sim IDF with a 1-minute timestep and a `Schedule:Constant "<zone> VAV Min Frac"` minimum-flow schedule per
   terminal (`prepare_idf.py` does this for models from the PR #16 generator; other IDFs need the same edits).
3. `build_bundle.py --layout <layout> --idf <idf> --epw <epw> --out models/<model_id>.json`, then
   `cosim_server.py --model models/<model_id>.json` (repeat `--model` to serve several).

Still tied to the current plugin: the plugin builds one simulator layout (`sim_layout_office.json`), and the point
suffix tables in `hooks/lib/sim/sim_eplus.js` follow the plugin's own catalog point names (`dat`, `flow-sp`, ...).
The air loop shape the bundle builder understands is one OA mixer, a cooling coil, a heating coil, a supply fan and
single-duct VAV reheat terminals on one hot-water loop.
