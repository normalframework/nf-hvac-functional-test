# Example: EnergyPlus co-sim session

One box driven to its maximum on the `acme_office_cz6a` model, by hand, against
`sim-device/eplus/cosim_server.py`. It is what `sim-device/eplus/smoke.py` does. Run it on an office or local
machine only, never against a live station. The bundle's IDF and weather must be built first
(`sim-device/eplus/README.md`); `$EPLUS` is an EnergyPlus 24.2 install directory.

## Start the server

```bash
python sim-device/eplus/cosim_server.py --model sim-device/eplus/models/acme_office_cz6a.json --energyplus $EPLUS --port 8091
curl -s http://127.0.0.1:8091/v1/health
```

## Session, actuator, step, outputs

The server assigns `session_id` (a UUID). Values below in angle brackets are whatever the run returns.

```bash
U=http://127.0.0.1:8091

# 1. Start a session (warmup, then the model's own control to the bundle's start_at, 13:00 on 7/21)
curl -s -X POST $U/v1/sessions -H 'Content-Type: application/json' \
  -d '{"model_id": "acme_office_cz6a", "timestep_minutes": 1}'
# {"session_id": "<uuid>", "model_id": "acme_office_cz6a", "title": "ACME building", "engine": "energyplus",
#  "mode": "live", "energyplus_version": "<reported by pyenergyplus>", "timestep_minutes": 1,
#  "simulation_time": "<MM-DDTHH:MM, at start_at>", "steps": 0, "ended": false, "error": null}
S=PASTE_SESSION_ID

# 2. Command one box's airflow setpoint to its design maximum (152.7 L/s in the bundle).
#    This sets the box's minimum-flow floor; it is not setpoint tracking.
curl -s -X POST $U/v1/sessions/$S/actuators -H 'Content-Type: application/json' \
  -d '{"values": [{"equipment_id": "vav-f1-north-01", "role_id": "discharge_air_volume_flow_rate_setpoint", "value": 152.7, "unit": "L/s"}]}'
# {"accepted": 1, "rejected": []}

# 3. Advance EnergyPlus one 1-minute timestep (the clock does not move without this call)
curl -s -X POST $U/v1/sessions/$S/step -H 'Content-Type: application/json' -d '{"minutes": 1}'
# {"simulation_time": "<one minute later>", "completed": true, "steps": 1}

# 4. Read the box's airflow after the step
curl -s "$U/v1/sessions/$S/outputs?roles=discharge_air_volume_flow_rate&equipment=vav-f1-north-01"
# {"simulation_time": "<same>", "values": [{"equipment_id": "vav-f1-north-01",
#   "role_id": "discharge_air_volume_flow_rate", "value": <L/s>, "unit": "L/s", "source": "energyplus"}]}

# 5. Release (null hands the box back to the model's own control), then end the session
curl -s -X POST $U/v1/sessions/$S/actuators -H 'Content-Type: application/json' \
  -d '{"values": [{"equipment_id": "vav-f1-north-01", "role_id": "discharge_air_volume_flow_rate_setpoint", "value": null}]}'
curl -s -X DELETE $U/v1/sessions/$S
```

An unknown `model_id` returns 400. An `equipment_id` not in the bundle is listed in `rejected`. A second
`POST /v1/sessions` for the same model resumes the running session; for another model it returns 409.

This contract is the plugin's (`sim-device/cosim-client.js`). alfalfa-energyplus-worker PR #18 uses
`PUT /v1/sessions/{id}/actuators` with an `actuators` array instead; the two are not interchangeable.

## Plugin hook loop

```bash
node --test tests/eplus-cosim.test.mjs                                              # fake co-sim, as in CI
NFFT_EPLUS_COSIM_URL=http://127.0.0.1:8091 node --test tests/eplus-cosim.test.mjs   # live EnergyPlus
```

## Sim device on the co-sim

```bash
NFFT_SIM_ENGINE=cosim NFFT_COSIM_URL=http://127.0.0.1:8091 NFFT_SIM_STEP_S=60 \
  python sim-device/device.py --name nfft-sim-device --instance 3990001 --address <free-address>/<prefix>
```

For a local test NF only. The sim device has not been run on a real BACnet network.

The engine point `nfft-sim.rtu-1.sim-engine` then reads 1 and the page shows
"EnergyPlus 24.2 live 1-min co-sim, model acme_office_cz6a". Without `NFFT_SIM_ENGINE` it reads 0,
"JS teaching plant (not EnergyPlus)".
