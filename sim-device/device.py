"""
nfft-sim-device: a BACnet/IP device that hosts the ACME building simulator's objects for a LOCAL test NF.

Writable points (commands, setpoints the functional test overrides) are commandable objects with a priority array,
so NF's command service writes them exactly as it would on a real controller. Every minute the present values go
through the same physics the sim hook uses (sim-device/step.js -> hooks/lib/sim/sim.js) and the sensor objects are
updated. Only this device's own objects are ever changed. It answers Who-Is but never sends one.

    python device.py --name nfft-sim-device --instance 3990001 --address <free-address>/<prefix>
"""

import asyncio
import json
import os
import subprocess

from bacpypes3.argparse import SimpleArgumentParser
from bacpypes3.app import Application
from bacpypes3.local.analog import AnalogValueObject, AnalogValueObjectCmd
from bacpypes3.local.binary import BinaryValueObject, BinaryValueObjectCmd
from bacpypes3.basetypes import EngineeringUnits

HERE = os.path.dirname(os.path.abspath(__file__))
STEP_S = float(os.environ.get("NFFT_SIM_STEP_S", "60"))

UNITS = {
    "°C": EngineeringUnits.degreesCelsius,
    "%": EngineeringUnits.percent,
    "Pa": EngineeringUnits.pascals,
    "kPa": EngineeringUnits.kilopascals,
    "L/s": EngineeringUnits.litersPerSecond,
    "m³/s": EngineeringUnits.cubicMetersPerSecond,
    "%RH": EngineeringUnits.percentRelativeHumidity,
    "kW": EngineeringUnits.kilowatts,
}


def node(args, payload=None):
    out = subprocess.run(
        ["node", os.path.join(HERE, "step.js"), *args],
        input=json.dumps(payload) if payload is not None else None,
        capture_output=True, text=True, check=True, timeout=30,
    )
    return json.loads(out.stdout)


def make(point):
    binary = point["objectType"] == "OBJECT_BINARY_VALUE"
    kw = {
        "objectIdentifier": ("binaryValue" if binary else "analogValue", point["instance"]),
        "objectName": point["name"],
        "description": point["dis"],
    }
    init = point["initial"]
    if binary:
        val = "active" if init in (True, 1, "1", "true") else "inactive"
        cls = BinaryValueObjectCmd if point["writable"] else BinaryValueObject
        obj = cls(presentValue=val, **kw)
        if point["writable"]:
            obj.relinquishDefault = val
    else:
        val = float(init or 0)
        cls = AnalogValueObjectCmd if point["writable"] else AnalogValueObject
        obj = cls(presentValue=val, units=UNITS.get(point["unit"], EngineeringUnits.noUnits), **kw)
        if point["writable"]:
            obj.relinquishDefault = val
    return obj


def read(obj):
    pv = obj.presentValue
    if isinstance(obj, (BinaryValueObject, BinaryValueObjectCmd)):
        return 1 if str(pv) == "active" else 0
    return float(pv)


def write_sensor(obj, value):
    if isinstance(obj, (BinaryValueObject, BinaryValueObjectCmd)):
        obj.presentValue = "active" if value else "inactive"
    else:
        obj.presentValue = float(value)


async def main():
    args = SimpleArgumentParser().parse_args()
    app = Application.from_args(args)
    catalog = node(["catalog"])
    objs = {}
    for p in catalog:
        obj = make(p)
        app.add_object(obj)
        objs[p["sourceId"]] = (p, obj)
    print(f"nfft-sim-device: {len(objs)} objects, step {STEP_S:.0f} s", flush=True)
    while True:
        await asyncio.sleep(STEP_S)
        try:
            values = {sid: read(o) for sid, (p, o) in objs.items()}
            nxt = node(["step"], {"values": values})
            changed = 0
            for sid, (p, o) in objs.items():
                if p["writable"] or sid not in nxt or nxt[sid] is None:
                    continue
                v = nxt[sid]
                if abs(float(v) - values[sid]) >= 0.01:
                    write_sensor(o, v)
                    changed += 1
            print(f"step: {changed} sensors updated", flush=True)
        except Exception as err:  # keep serving BACnet even if one step fails
            print(f"step failed: {err}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
