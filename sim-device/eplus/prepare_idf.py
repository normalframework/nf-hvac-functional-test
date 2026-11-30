"""
Build a 1-minute co-simulation IDF from an alfalfa-energyplus-worker generic-office run (first instance: the ACME
office model, preset acme_office_cz6a).

Source of truth: normalframework/alfalfa-energyplus-worker PR #16 (branch cursor/generic-office-vav-idf-b585, 96a2c572),
`models/run_functional_test.py --preset <preset>` (ACME: acme_office_cz6a), which writes the annual sizing run
(`ep-annual/eplusout.expidf`, `ep-annual/eplusout.eio`). This script reuses that PR's own hard-sizing and run
period helpers, then makes three co-sim changes:

- 60 timesteps per hour, no sizing runs, a run period from --start to Dec 31 (the clock is held by the caller,
  one step per request, so the run period length only bounds how long a session can last);
- each VAV terminal's minimum airflow becomes `Scheduled` with its own `Schedule:Constant` "<zone> VAV Min Frac"
  at the model's 0.2, so the co-sim can move a box's airflow floor from a BACnet airflow setpoint command;
- each terminal's maximum hot water flow is set to its reheat coil's own maximum water flow (the PR #16 hard-size
  step writes the terminal's maximum airflow, in m3/s of air, into that water field);
- the supply air SetpointManager:WarmestTemperatureFlow becomes SetpointManager:Warmest with the same 12.8 to 18 C
  range: the SAT reset stays, but the manager no longer caps every terminal's airflow with a loop turndown
  fraction, so a box's airflow follows its own terminal (pressure-independent VAV) and a max-airflow command
  reaches the box;
- nothing else: the model's own sequences (SAT reset, economizer, DCV, HW loop setpoint) stay as built.

    python sim-device/eplus/prepare_idf.py --alfalfa <checkout> --run-dir <preset out dir> --out acme_cosim.idf
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from idf_objects import by_type, parse_idf  # noqa: E402


def patch_vav_min_schedules(text: str) -> tuple[str, int]:
    pat = re.compile(
        r"(AirTerminal:SingleDuct:VAV:Reheat,\s*\n\s*(?P<name>[^,\n]+?) VAV Reheat,[^\n]*\n(?:[^\n]*\n){4})"
        r"(?P<method>\s*)Constant,(?P<m_c>[^\n]*\n)"
        r"(?P<frac>\s*)(?P<fv>[0-9.]+),(?P<f_c>[^\n]*\n)"
        r"(?P<fixed>[^\n]*\n)"
        r"(?P<sched>\s*),(?P<s_c>[^\n]*\n)",
        re.IGNORECASE,
    )
    zones: list[tuple[str, str]] = []

    def repl(m: re.Match[str]) -> str:
        zone = m.group("name").strip()
        zones.append((zone, m.group("fv")))
        return (
            f"{m.group(1)}{m.group('method')}Scheduled,{m.group('m_c')}"
            f"{m.group('frac')}{m.group('fv')},{m.group('f_c')}"
            f"{m.group('fixed')}"
            f"{m.group('sched')}{zone} VAV Min Frac,{m.group('s_c')}"
        )

    text = pat.sub(repl, text)
    blocks = [f"Schedule:Constant,\n  {z} VAV Min Frac,\n  ,\n  {fv};\n" for z, fv in zones]
    return text + "\n! nfft co-sim: per-terminal minimum airflow fraction schedules\n" + "\n".join(blocks), len(zones)


def patch_reheat_water_max(text: str) -> tuple[str, int]:
    coil = dict(
        (m.group(1).strip(), m.group(2))
        for m in re.finditer(
            r"Coil:Heating:Water,\s*\n\s*([^,\n]+?) Reheat Coil,[^\n]*\n[^\n]*\n[^\n]*\n\s*([0-9.Ee+-]+),\s*!- Maximum Water Flow Rate",
            text,
        )
    )
    n = 0
    out = []
    lines = text.split("\n")
    for i, line in enumerate(lines):
        if "!- Maximum Hot Water or Steam Flow Rate" in line and i > 0 and "Reheat Coil," in lines[i - 1]:
            zone = lines[i - 1].strip().split(" Reheat Coil,")[0]
            if zone in coil:
                indent = line[: len(line) - len(line.lstrip())]
                line = f"{indent}{coil[zone]},{' ' * 40}!- Maximum Hot Water or Steam Flow Rate {{m3/s}}"
                n += 1
        out.append(line)
    return "\n".join(out), n


def patch_warmest_spm(text: str) -> tuple[str, int]:
    pat = re.compile(
        r"SetpointManager:WarmestTemperatureFlow,\s*\n"
        r"(?P<name>\s*[^\n]+\n)(?P<cv>\s*[^\n]+\n)(?P<loop>\s*[^\n]+\n)(?P<lo>\s*[^\n]+\n)(?P<hi>\s*[^\n]+\n)"
        r"\s*TemperatureFirst,[^\n]*\n(?P<node>\s*[^,\n]+),[^\n]*\n\s*[0-9.]+;[^\n]*\n",
        re.IGNORECASE,
    )

    def repl(m: re.Match[str]) -> str:
        return (
            "SetpointManager:Warmest,\n" + m.group("name") + m.group("cv") + m.group("loop") + m.group("lo") + m.group("hi")
            + "  MaximumTemperature,                                      !- Strategy\n"
            + m.group("node") + ";                     !- Setpoint Node or NodeList Name\n"
        )

    return pat.subn(repl, text)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--alfalfa", type=Path, required=True, help="alfalfa-energyplus-worker checkout (PR #16 or later)")
    ap.add_argument("--run-dir", type=Path, required=True, help="run_functional_test.py output dir of the preset")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--start", default="7/21", help="first simulated day, M/D (default 7/21, the PR #16 test day)")
    args = ap.parse_args()
    sys.path.insert(0, str(args.alfalfa / "models"))
    from generic_office.eio_hard_size import autosize_report, hard_size_idf_from_eio  # noqa: E402
    from generic_office.scenario_idf import (  # noqa: E402
        _patch_run_period,
        _patch_simulation_control,
        _patch_timestep,
    )

    exp = args.run_dir / "ep-annual" / "eplusout.expidf"
    eio = args.run_dir / "ep-annual" / "eplusout.eio"
    text = hard_size_idf_from_eio(exp.read_text(encoding="utf-8"), eio.read_text(encoding="utf-8", errors="replace"))
    left = autosize_report(text, eio.read_text(encoding="utf-8", errors="replace"))["remaining_autosize_fields"]
    if left:
        raise SystemExit(f"hard-size incomplete: {left} Autosize fields remain")
    month, day = (int(x) for x in args.start.split("/"))
    text = _patch_simulation_control(text)
    text = _patch_timestep(text, 60)
    text = _patch_run_period(text, {"name": "CoSim", "begin_month": month, "begin_day": day, "end_month": 12, "end_day": 31})
    terminals = len(by_type(parse_idf(text), "AirTerminal:SingleDuct:VAV:Reheat"))
    if not terminals:
        raise SystemExit("no AirTerminal:SingleDuct:VAV:Reheat in the model")
    text, fixed = patch_reheat_water_max(text)
    if fixed != terminals:
        raise SystemExit(f"expected {terminals} reheat water maxima (one per terminal), patched {fixed}")
    text, spm = patch_warmest_spm(text)
    text, n = patch_vav_min_schedules(text)
    if n != terminals:
        raise SystemExit(f"expected {terminals} VAV terminals, patched {n}")
    args.out.write_text(text, encoding="utf-8")
    print(f"wrote {args.out}: 1-minute timestep, run period {month}/{day}-12/31, {n} scheduled VAV minimums, {spm} warmest-SPM swap(s)")


if __name__ == "__main__":
    main()
