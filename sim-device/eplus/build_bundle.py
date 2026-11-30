"""
Build a co-sim model bundle: the EnergyPlus object keys the co-sim needs for every air handler, VAV terminal and
hot-water plant, found in a prepared IDF (prepare_idf.py) and matched to a plugin layout's equipment ids.

Matching uses only the layout's data model: each AHU names its EnergyPlus air loop (`eplus.ahus.<id>.eplus_air_loop`),
each plant its plant loop (`eplus.hw_plants.<id>.eplus_plant_loop`), each zone its EnergyPlus zone and co-sim id
(`eplus_zone`, `eplus_vav`). Everything else (fan, OA controller, coils, nodes, terminals, reheat coils, minimum
airflow schedules, boiler, pump, design flows) is read from the IDF by node connections.

    python sim-device/eplus/build_bundle.py --layout hooks/lib/sim/sim_layout_office.json --idf acme_cosim.idf \
        --epw <weather.epw> --out sim-device/eplus/models/acme_office_cz6a.json [--start-at 08:00]

The bundle stores the IDF and EPW as paths; relative paths resolve from the bundle file. Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any

from idf_objects import by_type, num, read_idf


def norm(s: str) -> str:
    return s.strip().lower()


def find(rows: list[list[str]], idx: int, value: str) -> list[str] | None:
    for r in rows:
        if len(r) > idx and norm(r[idx]) == norm(value):
            return r
    return None


def node_list(objs: list[tuple[str, list[str]]], name: str) -> list[str]:
    nl = find(by_type(objs, "NodeList"), 0, name)
    return nl[1:] if nl else [name]


def air_loop(objs: list[tuple[str, list[str]]], loop_name: str) -> dict[str, Any]:
    loop = find(by_type(objs, "AirLoopHVAC"), 0, loop_name)
    if not loop:
        raise SystemExit(f"AirLoopHVAC {loop_name!r} not in the IDF")
    supply_in, demand_in, supply_out = loop[6], loop[8], loop[9]
    fan_types = ["Fan:VariableVolume", "Fan:SystemModel", "Fan:ConstantVolume", "Fan:OnOff"]
    fan = next(((t, r) for t in fan_types for r in by_type(objs, t) if any(norm(x) == norm(supply_out) for x in r[1:])), None)
    if not fan:
        raise SystemExit(f"no supply fan on {supply_out!r}")
    oac = find(by_type(objs, "Controller:OutdoorAir"), 2, supply_in)
    if not oac:
        raise SystemExit(f"no Controller:OutdoorAir with return node {supply_in!r}")
    mixed = oac[3]
    dx = find(by_type(objs, "CoilSystem:Cooling:DX"), 2, mixed)
    if not dx:
        raise SystemExit(f"no CoilSystem:Cooling:DX after {mixed!r} (only DX cooling systems are mapped so far)")
    ccoil_type, ccoil, ccoil_out = dx[5], dx[6], dx[3]
    crow = find(by_type(objs, ccoil_type), 0, ccoil) or []
    rated_cooling = num(crow[2]) if len(crow) > 2 else None
    hrow = None
    htype = ""
    for t in ("Coil:Heating:Fuel", "Coil:Heating:Gas", "Coil:Heating:Electric"):
        hrow = find(by_type(objs, t), 5 if t != "Coil:Heating:Electric" else 4, ccoil_out)
        if hrow:
            htype = t
            break
    if not hrow:
        raise SystemExit(f"no heating coil after {ccoil_out!r}")
    hnom = num(hrow[4]) if htype != "Coil:Heating:Electric" else num(hrow[3])
    hout = hrow[6] if htype != "Coil:Heating:Electric" else hrow[5]
    splitter = find(by_type(objs, "AirLoopHVAC:ZoneSplitter"), 1, demand_in)
    if not splitter:
        raise SystemExit(f"no AirLoopHVAC:ZoneSplitter on {demand_in!r}")
    return {
        "air_loop": loop[0], "supply_fan": fan[1][0], "supply_fan_type": fan[0], "oa_controller": oac[0],
        "nodes": {"return": supply_in, "mixed": mixed, "cooling_coil_outlet": ccoil_out, "heating_coil_outlet": hout, "supply": supply_out},
        "cooling_coil": ccoil, "cooling_rated_capacity_w": rated_cooling, "heating_coil": hrow[0], "heating_nominal_w": hnom,
        "design_supply_m3s": num(loop[3]), "terminal_inlets": splitter[2:],
    }


def terminals(objs: list[tuple[str, list[str]]], inlets: list[str]) -> list[dict[str, Any]]:
    conns = by_type(objs, "ZoneHVAC:EquipmentConnections")
    out = []
    for t in by_type(objs, "AirTerminal:SingleDuct:VAV:Reheat"):
        if not any(norm(t[3]) == norm(i) for i in inlets):
            continue
        zone = next((c[0] for c in conns if any(norm(n) == norm(t[13]) for n in node_list(objs, c[2]))), None)
        if not zone:
            raise SystemExit(f"terminal {t[0]!r}: no zone has inlet {t[13]!r}")
        if norm(t[5]) != "scheduled" or not t[8]:
            raise SystemExit(f"terminal {t[0]!r}: minimum airflow is not Scheduled (run prepare_idf.py first)")
        out.append({"terminal": t[0], "zone": zone, "outlet": t[13], "reheat_coil": t[10], "max_m3s": num(t[4]), "min_frac_schedule": t[8]})
    return out


def hw_plant(objs: list[tuple[str, list[str]]], loop_name: str) -> dict[str, Any]:
    loop = find(by_type(objs, "PlantLoop"), 0, loop_name)
    if not loop:
        raise SystemExit(f"PlantLoop {loop_name!r} not in the IDF")
    supply_in, supply_out = loop[10], loop[11]
    pump = find(by_type(objs, "Pump:VariableSpeed"), 1, supply_in)
    if not pump:
        raise SystemExit(f"no Pump:VariableSpeed on {supply_in!r}")
    boilers = by_type(objs, "Boiler:HotWater")
    if len(boilers) != 1:
        raise SystemExit(f"expected one Boiler:HotWater, found {len(boilers)}")
    b = boilers[0]
    return {
        "plant_loop": loop[0], "supply_inlet": supply_in, "supply_outlet": supply_out, "pump": pump[0],
        "pump_design_ls": (num(pump[3]) or 0) * 1000, "pump_design_head_pa": num(pump[4]),
        "boiler": b[0], "boiler_outlet": b[11], "boiler_nominal_w": num(b[2]),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--layout", type=Path, required=True)
    ap.add_argument("--idf", type=Path, required=True)
    ap.add_argument("--epw", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--start-at", default="08:00")
    a = ap.parse_args()
    layout = json.loads(a.layout.read_text(encoding="utf-8"))
    ep = layout["eplus"]
    objs = read_idf(a.idf)
    ts = by_type(objs, "Timestep")
    timestep = 60 // int(ts[0][0]) if ts else None
    if timestep != ep.get("timestep_minutes", 1):
        raise SystemExit(f"IDF timestep is {timestep} min, layout says {ep.get('timestep_minutes')}")
    zones = {norm(z["eplus_zone"]): z for z in layout["zones"] if z.get("eplus_zone")}
    ahus, seen = [], set()
    for ahu_id, d in ep["ahus"].items():
        al = air_loop(objs, d["eplus_air_loop"])
        boxes = []
        for t in terminals(objs, al.pop("terminal_inlets")):
            z = zones.get(norm(t["zone"]))
            if not z:
                raise SystemExit(f"EnergyPlus zone {t['zone']!r} is not in the layout (eplus_zone)")
            boxes.append({"equipment_id": z["eplus_vav"], **t})
            seen.add(norm(t["zone"]))
        ahus.append({"equipment_id": ahu_id, **al, "fan_design_pressure_pa": d.get("fan_design_pressure_pa"), "terminals": boxes})
    missing = sorted(set(zones) - seen)
    if missing:
        raise SystemExit(f"layout zones with no EnergyPlus terminal: {missing[:5]}")
    plants = [{"equipment_id": pid, **hw_plant(objs, d["eplus_plant_loop"])} for pid, d in ep.get("hw_plants", {}).items()]
    base = a.out.resolve().parent
    bundle = {
        "schema": "nfft-eplus-bundle/1",
        "model_id": ep["model_id"],
        "title": layout["building"]["name"],
        "energyplus_version": ep["energyplus_version"],
        "timestep_minutes": timestep,
        "start_at": a.start_at,
        "idf": os.path.relpath(a.idf.resolve(), base),
        "epw": os.path.relpath(a.epw.resolve(), base),
        "source": ep.get("source", ""),
        "ahus": ahus,
        "hw_plants": plants,
    }
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(bundle, indent=1) + "\n", encoding="utf-8")
    n = sum(len(x["terminals"]) for x in ahus)
    print(f"wrote {a.out}: model {bundle['model_id']}, {len(ahus)} air loop(s), {n} terminals, {len(plants)} HW plant(s)")


if __name__ == "__main__":
    main()
