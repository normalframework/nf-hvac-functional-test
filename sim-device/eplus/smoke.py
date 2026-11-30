"""
Smoke check of a running co-sim server: start (or resume) a session of the bundle's model, step one timestep at a
time, command one box (default: the bundle's first terminal) to its design maximum airflow and show the next steps'
EnergyPlus airflow for that box. Writes nothing but the co-sim.

    python sim-device/eplus/smoke.py --model sim-device/eplus/models/acme_office_cz6a.json --url http://127.0.0.1:8091 [--box <terminal id>]
"""

from __future__ import annotations

import argparse
import json
import urllib.request
from pathlib import Path


def call(url: str, method: str = "GET", body: object | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=900) as r:
        raw = r.read()
        return json.loads(raw) if raw else {}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", type=Path, required=True, help="model bundle JSON")
    ap.add_argument("--url", default="http://127.0.0.1:8091")
    ap.add_argument("--box", default=None, help="terminal equipment id (default: the bundle's first)")
    a = ap.parse_args()
    b = json.loads(a.model.read_text(encoding="utf-8"))
    terms = {t["equipment_id"]: t for ahu in b["ahus"] for t in ahu["terminals"]}
    a.box = a.box or next(iter(terms))
    if a.box not in terms:
        raise SystemExit(f"{a.box} is not a terminal of {b['model_id']}")
    a.max_ls = round(terms[a.box]["max_m3s"] * 1000, 1)
    s = call(f"{a.url}/v1/sessions", "POST", {"model_id": b["model_id"], "timestep_minutes": b["timestep_minutes"]})
    sid = s["session_id"]
    print("session", json.dumps(s))

    def flow() -> tuple[str, float]:
        o = call(f"{a.url}/v1/sessions/{sid}/outputs?roles=discharge_air_volume_flow_rate&equipment={a.box}")
        return o["simulation_time"], o["values"][0]["value"]

    for _ in range(3):
        call(f"{a.url}/v1/sessions/{sid}/step", "POST", {"minutes": 1})
        print("before", *flow())
    call(f"{a.url}/v1/sessions/{sid}/actuators", "POST", {"values": [{"equipment_id": a.box, "role_id": "discharge_air_volume_flow_rate_setpoint", "value": a.max_ls, "unit": "L/s"}]})
    for _ in range(3):
        call(f"{a.url}/v1/sessions/{sid}/step", "POST", {"minutes": 1})
        print("commanded max", *flow())
    call(f"{a.url}/v1/sessions/{sid}/actuators", "POST", {"values": [{"equipment_id": a.box, "role_id": "discharge_air_volume_flow_rate_setpoint", "value": None}]})
    call(f"{a.url}/v1/sessions/{sid}/step", "POST", {"minutes": 2})
    print("released", *flow())


if __name__ == "__main__":
    main()
