"""
Roles the functional-test hooks bind (Open-FDD 5.0.22 names) to EnergyPlus actuators and output variables, built
from a model bundle (build_bundle.py). Nothing here names a building: every equipment id, object key and design
value comes from the bundle, so a second model is a second bundle.

How a command reaches EnergyPlus (value null releases the actuator and hands control back to the model's sequence):

- supply_fan_command: air loop availability (0 = force off, else cycle on).
- discharge_air_temperature_setpoint: cooling and heating coil outlet node setpoints, less the fan temperature rise.
- cooling_valve_position_command / heating_valve_position_command: 0 disables the DX / heating coil (outlet setpoint
  out of reach); above 0 the coil runs to the discharge setpoint. The feedback is the coil's actual capacity
  fraction from EnergyPlus, not the command.
- outdoor_air_intake_damper_position_command (+ return_damper_position_command): outdoor air mass flow as that
  fraction of the supply mass flow.
- discharge_air_volume_flow_rate_setpoint / purge_operating_mode_command: the terminal's minimum airflow fraction
  schedule. This is an airflow FLOOR: the box flows at least that much, more if its zone asks for it. It is not
  setpoint tracking below the zone's own demand. Purge = 100 % floor.
- terminal_unit_heating_valve_position_command: 0 shuts the reheat coil; above 0 raises the zone heating setpoint
  (REHEAT_BASE_C + REHEAT_K_PER_PCT per %) so the terminal reheats.
- hot_water_pump_command: pump on/off supervisory. hot_water_pump_speed_command below 100 %: pump mass flow capped.
- boiler_enable_command 0: the boiler's outlet setpoint drops to 5 C (LeavingSetpointModulated boilers stop firing).

Not modelled by EnergyPlus (the plugin derives or synthesises them and labels them): duct static pressure, fan
speed, HW differential pressure, the supply fan speed command, the VAV damper command.
"""

from __future__ import annotations

from typing import Any

RHO_WATER = 983.0  # kg/m3 near 60 C
CP_AIR = 1006.0
FAN_ETA = 0.7
REHEAT_BASE_C = 21.0
REHEAT_K_PER_PCT = 0.09

Cmd = dict[str, "float | None"]


def _on(v: float | None) -> bool | None:
    return None if v is None else v >= 0.5


def actuator_specs(bundle: dict[str, Any]) -> list[dict[str, Any]]:
    """Each spec: equipment_id, the roles it reads, EnergyPlus actuators, and apply(roles, session) -> values."""
    specs: list[dict[str, Any]] = []
    for a in bundle["ahus"]:
        n = a["nodes"]
        rise = (a.get("fan_design_pressure_pa") or 0.0) / (FAN_ETA * 1.204 * CP_AIR)

        def fan(c: Cmd, s: Any) -> list[float | None]:
            on = _on(c["supply_fan_command"])
            return [None if on is None else (2.0 if on else 1.0)]

        def coils(c: Cmd, s: Any, rise: float = rise) -> list[float | None]:
            sp = c["discharge_air_temperature_setpoint"]
            clg, htg = c["cooling_valve_position_command"], c["heating_valve_position_command"]
            coil_sp = None if sp is None else sp - rise
            cool = 60.0 if clg is not None and clg <= 0 else (coil_sp if coil_sp is not None else (None if clg is None else 12.8 - rise))
            heat = -30.0 if htg is not None and htg <= 0 else (coil_sp if coil_sp is not None else (None if htg is None else 13.0))
            return [cool, heat]

        def oa(c: Cmd, s: Any, eq: str = a["equipment_id"]) -> list[float | None]:
            o, r = c["outdoor_air_intake_damper_position_command"], c["return_damper_position_command"]
            if o is None:
                return [None]
            frac = o / (o + r) if r is not None and (o + r) > 0 else o / 100.0
            return [max(0.0, min(1.0, frac)) * max(s.supply_kg_s.get(eq, 0.0), 0.0)]

        eq = a["equipment_id"]
        specs.append({"equipment_id": eq, "roles": ["supply_fan_command"], "actuators": [("AirLoopHVAC", "Availability Status", a["air_loop"])], "apply": fan})
        specs.append({
            "equipment_id": eq,
            "roles": ["discharge_air_temperature_setpoint", "cooling_valve_position_command", "heating_valve_position_command"],
            "actuators": [("System Node Setpoint", "Temperature Setpoint", n["cooling_coil_outlet"]), ("System Node Setpoint", "Temperature Setpoint", n["heating_coil_outlet"])],
            "apply": coils,
        })
        specs.append({
            "equipment_id": eq,
            "roles": ["outdoor_air_intake_damper_position_command", "return_damper_position_command"],
            "actuators": [("Outdoor Air Controller", "Air Mass Flow Rate", a["oa_controller"])],
            "apply": oa,
        })
        for t in a["terminals"]:
            def box(c: Cmd, s: Any, t: dict[str, Any] = t) -> list[float | None]:
                if _on(c["purge_operating_mode_command"]):
                    return [1.0]
                sp = c["discharge_air_volume_flow_rate_setpoint"]
                return [None if sp is None else max(0.0, min(1.0, sp / 1000.0 / t["max_m3s"]))]

            def reheat(c: Cmd, s: Any) -> list[float | None]:
                rh = c["terminal_unit_heating_valve_position_command"]
                if rh is None:
                    return [None, None, None]
                if rh <= 0:
                    return [None, None, 0.0]
                heat = REHEAT_BASE_C + REHEAT_K_PER_PCT * min(rh, 100.0)
                return [heat, heat + 2.0, None]

            specs.append({
                "equipment_id": t["equipment_id"],
                "roles": ["discharge_air_volume_flow_rate_setpoint", "purge_operating_mode_command"],
                "actuators": [("Schedule:Constant", "Schedule Value", t["min_frac_schedule"])],
                "apply": box,
            })
            specs.append({
                "equipment_id": t["equipment_id"],
                "roles": ["terminal_unit_heating_valve_position_command"],
                "actuators": [
                    ("Zone Temperature Control", "Heating Setpoint", t["zone"]),
                    ("Zone Temperature Control", "Cooling Setpoint", t["zone"]),
                    ("Plant Component Coil:Heating:Water", "On/Off Supervisory", t["reheat_coil"]),
                ],
                "apply": reheat,
            })
    for p in bundle.get("hw_plants", []):
        design_kg_s = p["pump_design_ls"] / 1000.0 * RHO_WATER

        def pump(c: Cmd, s: Any, design_kg_s: float = design_kg_s) -> list[float | None]:
            on, spd = _on(c["hot_water_pump_command"]), c["hot_water_pump_speed_command"]
            cap = None if spd is None or spd >= 100 else max(0.0, spd) / 100.0 * design_kg_s
            return [0.0 if on is False else None, 0.0 if on is False else cap]

        def boiler(c: Cmd, s: Any) -> list[float | None]:
            return [5.0 if _on(c["boiler_enable_command"]) is False else None]

        specs.append({
            "equipment_id": p["equipment_id"],
            "roles": ["hot_water_pump_command", "hot_water_pump_speed_command"],
            "actuators": [("Plant Component Pump:VariableSpeed", "On/Off Supervisory", p["pump"]), ("Pump", "Pump Mass Flow Rate", p["pump"])],
            "apply": pump,
        })
        specs.append({"equipment_id": p["equipment_id"], "roles": ["boiler_enable_command"], "actuators": [("System Node Setpoint", "Temperature Setpoint", p["boiler_outlet"])], "apply": boiler})
    return specs


def known_roles(specs: list[dict[str, Any]]) -> set[tuple[str, str]]:
    """(equipment_id, role) pairs the actuator specs read; any other command is refused by the server."""
    return {(sp["equipment_id"], r) for sp in specs for r in sp["roles"]}


def output_specs(bundle: dict[str, Any]) -> list[dict[str, Any]]:
    """Each spec: equipment_id, EnergyPlus variables to request, and read(values) -> {role: (value, unit)}."""
    T, M, V = "System Node Temperature", "System Node Mass Flow Rate", "System Node Standard Density Volume Flow Rate"
    specs: list[dict[str, Any]] = []
    for a in bundle["ahus"]:
        n = a["nodes"]
        av = [
            ("Site Outdoor Air Drybulb Temperature", "Environment"),
            (T, n["return"]), ("System Node Relative Humidity", n["return"]), (T, n["mixed"]), (T, n["supply"]),
            ("System Node Setpoint Temperature", n["supply"]), (V, n["supply"]), (M, n["supply"]),
            ("Fan Electricity Rate", a["supply_fan"]),
            ("Cooling Coil Total Cooling Rate", a["cooling_coil"]), ("Heating Coil Heating Rate", a["heating_coil"]),
            ("Air System Outdoor Air Flow Fraction", a["air_loop"]),
        ]

        def ahu(v: dict[tuple[str, str], float], a: dict[str, Any] = a, n: dict[str, str] = n) -> dict[str, tuple[float, str]]:
            clg = a.get("cooling_rated_capacity_w") or 1.0
            htg = a.get("heating_nominal_w") or 1.0
            return {
                "outdoor_air_intake_temperature": (v[("Site Outdoor Air Drybulb Temperature", "Environment")], "C"),
                "return_air_temperature": (v[(T, n["return"])], "C"),
                "return_air_humidity": (v[("System Node Relative Humidity", n["return"])], "%"),
                "mixed_air_temperature": (v[(T, n["mixed"])], "C"),
                "discharge_air_temperature": (v[(T, n["supply"])], "C"),
                "discharge_air_temperature_setpoint": (v[("System Node Setpoint Temperature", n["supply"])], "C"),
                "supply_air_volume_flow_rate": (v[(V, n["supply"])], "m3/s"),
                "supply_air_mass_flow_rate": (v[(M, n["supply"])], "kg/s"),
                "supply_fan_electric_power": (v[("Fan Electricity Rate", a["supply_fan"])], "W"),
                "outdoor_air_flow_fraction": (100.0 * v[("Air System Outdoor Air Flow Fraction", a["air_loop"])], "%"),
                "cooling_valve_position": (100.0 * v[("Cooling Coil Total Cooling Rate", a["cooling_coil"])] / clg, "%"),
                "heating_valve_position": (100.0 * v[("Heating Coil Heating Rate", a["heating_coil"])] / htg, "%"),
            }

        specs.append({"equipment_id": a["equipment_id"], "variables": av, "read": ahu})
        for t in a["terminals"]:
            z, out = t["zone"], t["outlet"]
            tv = [
                ("Zone Mean Air Temperature", z), ("Zone Thermostat Cooling Setpoint Temperature", z),
                ("Zone Thermostat Heating Setpoint Temperature", z), (V, out), (T, out),
                ("Zone Air Terminal VAV Damper Position", t["terminal"]), ("Heating Coil Heating Rate", t["reheat_coil"]),
            ]

            def box(v: dict[tuple[str, str], float], t: dict[str, Any] = t, z: str = z, out: str = out) -> dict[str, tuple[float, str]]:
                return {
                    "zone_air_temperature": (v[("Zone Mean Air Temperature", z)], "C"),
                    "zone_air_temperature_setpoint": (v[("Zone Thermostat Cooling Setpoint Temperature", z)], "C"),
                    "zone_heating_temperature_setpoint": (v[("Zone Thermostat Heating Setpoint Temperature", z)], "C"),
                    "discharge_air_volume_flow_rate": (1000.0 * v[(V, out)], "L/s"),
                    "discharge_air_temperature": (v[(T, out)], "C"),
                    "damper_position": (100.0 * v[("Zone Air Terminal VAV Damper Position", t["terminal"])], "%"),
                    "reheat_heating_rate": (v[("Heating Coil Heating Rate", t["reheat_coil"])], "W"),
                }

            specs.append({"equipment_id": t["equipment_id"], "variables": tv, "read": box})
    for p in bundle.get("hw_plants", []):
        pv = [
            (T, p["supply_outlet"]), (T, p["supply_inlet"]), (M, p["supply_outlet"]), ("Boiler Heating Rate", p["boiler"]),
            ("Pump Mass Flow Rate", p["pump"]), ("System Node Setpoint Temperature", p["supply_outlet"]),
        ]

        def plant(v: dict[tuple[str, str], float], p: dict[str, Any] = p) -> dict[str, tuple[float, str]]:
            return {
                "supply_hot_water_temperature": (v[(T, p["supply_outlet"])], "C"),
                "return_hot_water_temperature": (v[(T, p["supply_inlet"])], "C"),
                "hot_water_flow": (1000.0 * v[(M, p["supply_outlet"])] / RHO_WATER, "L/s"),
                "boiler_firing_rate": (100.0 * v[("Boiler Heating Rate", p["boiler"])] / (p["boiler_nominal_w"] or 1.0), "%"),
                "pump_flow_fraction": (100.0 * 1000.0 * v[("Pump Mass Flow Rate", p["pump"])] / RHO_WATER / (p["pump_design_ls"] or 1.0), "%"),
                "supply_hot_water_temperature_setpoint": (v[("System Node Setpoint Temperature", p["supply_outlet"])], "C"),
            }

        specs.append({"equipment_id": p["equipment_id"], "variables": pv, "read": plant})
    return specs
