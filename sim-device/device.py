"""
nfft-sim-device: a BACnet/IP device that hosts the ACME building simulator's objects for a LOCAL test NF.

Writable points (commands, setpoints the functional test overrides) are commandable objects with a priority array,
so NF's command service writes them exactly as it would on a real controller. Every step (NFFT_SIM_STEP_S, 60 s) the
present values and the list of points with an active priority slot go to sim-device/step.js, and the sensor objects
are updated from its answer. The plant behind step.js is NFFT_SIM_ENGINE: `js` (default, the JS teaching plant the
sim hook uses, not EnergyPlus) or `cosim` (a co-sim service at NFFT_COSIM_URL, e.g. sim-device/eplus/cosim_server.py
running live EnergyPlus one timestep per step). Only this device's own objects are ever changed; it never writes
another BACnet device. It answers Who-Is but never sends one.

NFFT_SIM_SPEED (1x default, 10x or 20x; also --speed) runs a step every NFFT_SIM_STEP_S / speed seconds of wall clock,
each still one plant step (one simulated minute with the co-sim), see sim_speed.py. NF hooks keep running on the wall
clock, so at 10x or 20x a hook sees 10 or 20 plant minutes between runs: use it to watch the plant and trends, and
judge control timing (trim-and-respond delays, optimal start) at 1x.

    python device.py --name nfft-sim-device --instance 3990001 --address <free-address>/<prefix>
"""

import asyncio
import json
import os
import subprocess
import time

from bacpypes3.argparse import SimpleArgumentParser
from bacpypes3.app import Application
from bacpypes3.local.analog import AnalogValueObject, AnalogValueObjectCmd
from bacpypes3.local.binary import BinaryValueObject, BinaryValueObjectCmd
from bacpypes3.basetypes import EngineeringUnits

from sim_speed import Pacer, parse_speed

HERE = os.path.dirname(os.path.abspath(__file__))
STEP_S = float(os.environ.get("NFFT_SIM_STEP_S", "60"))
ENGINE = os.environ.get("NFFT_SIM_ENGINE", "js")
# The first co-sim step starts EnergyPlus and steps it through warmup to the operational start (about 16 000 one-minute
# steps on alfalfa-energyplus-worker, roughly 10 to 15 minutes), so it gets a long timeout.
STEP_TIMEOUT_S = float(os.environ.get("NFFT_SIM_STEP_TIMEOUT_S", "1800" if ENGINE == "cosim" else "30"))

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
        capture_output=True, text=True, check=True, timeout=STEP_TIMEOUT_S,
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


def commanded(obj):
    """True when some priority slot is active (an operator, NF or a hook command), not just the relinquish default."""
    pa = getattr(obj, "priorityArray", None)
    if not pa:
        return False
    for slot in pa:
        if slot is not None and getattr(slot, "null", ()) is None:
            return True
    return False


def write_sensor(obj, value):
    if isinstance(obj, (BinaryValueObject, BinaryValueObjectCmd)):
        obj.presentValue = "active" if value else "inactive"
    else:
        obj.presentValue = float(value)


async def main():
    parser = SimpleArgumentParser()
    parser.add_argument("--speed", default=os.environ.get("NFFT_SIM_SPEED", "1"), help="1x, 10x or 20x (NFFT_SIM_SPEED)")
    args = parser.parse_args()
    speed = parse_speed(args.speed)
    app = Application.from_args(args)
    catalog = node(["catalog"])
    objs = {}
    for p in catalog:
        obj = make(p)
        app.add_object(obj)
        objs[p["sourceId"]] = (p, obj)
    pacer = Pacer(STEP_S, speed, time.monotonic())
    print(f"nfft-sim-device: {len(objs)} objects, step {STEP_S:.0f} s, speed {speed}x (a step every {pacer.period:g} s), engine {ENGINE}", flush=True)
    while True:
        await asyncio.sleep(pacer.wait_s(time.monotonic()))
        try:
            values = {sid: read(o) for sid, (p, o) in objs.items()}
            cmd = [sid for sid, (p, o) in objs.items() if p["writable"] and commanded(o)]
            # In a worker thread: the first co-sim step runs for minutes and BACnet must keep answering NF meanwhile.
            nxt = await asyncio.to_thread(node, ["step"], {"values": values, "commanded": cmd})
            changed = 0
            for sid, (p, o) in objs.items():
                if p["writable"] or sid not in nxt or nxt[sid] is None:
                    continue
                v = nxt[sid]
                if abs(float(v) - values[sid]) >= 0.01:
                    write_sensor(o, v)
                    changed += 1
            pacer.done(time.monotonic())
            rate = pacer.achieved(time.monotonic(), STEP_S)
            print(f"step: {changed} sensors updated, {len(cmd)} commanded, {rate:.1f}x achieved, {pacer.overruns} overruns" if rate else f"step: {changed} sensors updated, {len(cmd)} commanded", flush=True)
        except Exception as err:  # keep serving BACnet even if one step fails
            pacer.done(time.monotonic())
            print(f"step failed: {err}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
