"""
Live EnergyPlus co-simulation served over the co-sim HTTP contract from normalframework/alfalfa-energyplus-worker PR #17
(`nf_bridge/docs/cosim-http-contract.md`), with one additive field: every actuator and output row may carry
`equipment_id`, because a building has many boxes with the same roles.

Models come from bundles (build_bundle.py): IDF, weather, timestep and the EnergyPlus object keys per equipment.
Load one or more with --model; POST /v1/sessions picks one by model_id and rejects any other id. Nothing about a
particular building is coded here.

EnergyPlus runs in-process through its Python API (pyenergyplus, shipped with EnergyPlus). The simulation thread
blocks at the end of every zone timestep until a client asks for the next step, so the simulation clock only moves
on POST /v1/sessions/{id}/step: a caller that steps once per timestep of wall time holds EnergyPlus to wall time.
Before a new session is handed out the model runs on its own control up to the bundle's `start_at` time of the first
day (no commands). Actuator values persist until released (value null), which hands control back to the model's
own sequence. One session at a time per server process (EnergyPlus state is process-global).

    python sim-device/eplus/cosim_server.py --model sim-device/eplus/models/acme_office_cz6a.json \
        --energyplus /usr/local/EnergyPlus-24-2-0 --port 8091

Stdlib only, plus pyenergyplus from the EnergyPlus install. Python 3.10 to 3.13.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from eplus_map import actuator_specs, known_roles, output_specs  # noqa: E402


def load_bundle(path: Path) -> dict[str, Any]:
    b = json.loads(path.read_text(encoding="utf-8"))
    if b.get("schema") != "nfft-eplus-bundle/1":
        raise SystemExit(f"{path}: not an nfft-eplus-bundle/1 file")
    base = path.resolve().parent
    for k in ("idf", "epw"):
        p = Path(b[k])
        b[k] = str(p if p.is_absolute() else (base / p).resolve())
        if not Path(b[k]).is_file():
            raise SystemExit(f"{path}: {k} not found: {b[k]}")
    return b


class EplusSession:
    """One EnergyPlus run of one bundle, held at one timestep per step request."""

    def __init__(self, energyplus: Path, bundle: dict[str, Any], out_dir: Path) -> None:
        sys.path.insert(0, str(energyplus))
        from pyenergyplus.api import EnergyPlusAPI  # type: ignore

        self.bundle = bundle
        self.acts = actuator_specs(bundle)
        self.outs = output_specs(bundle)
        self.api = EnergyPlusAPI()
        self.version = str(self.api.functional.ep_version()) if hasattr(self.api.functional, "ep_version") else "unknown"
        self.state = self.api.state_manager.new_state()
        self.api.runtime.set_console_output_status(self.state, False)
        self.out_dir = out_dir
        self.id = str(uuid.uuid4())
        self.steps = 0
        self.lock = threading.Lock()
        self.go = threading.Semaphore(0)
        self.done = threading.Event()
        self.ready = threading.Event()
        self.ended = False
        self.exit_code: int | None = None
        self.error: str | None = None
        self.sim_time = ""
        self.handles_ok = False
        self.act_handles: dict[tuple[str, str, str], int] = {}
        self.out_handles: dict[tuple[str, str], int] = {}
        self.commands: dict[tuple[str, str], float | None] = {}
        self.outputs: list[dict[str, Any]] = []
        self.supply_kg_s: dict[str, float] = {}
        for spec in self.outs:
            for var, key in spec["variables"]:
                self.api.exchange.request_variable(self.state, var, key)
        rt = self.api.runtime
        rt.callback_after_predictor_after_hvac_managers(self.state, self._apply)
        rt.callback_end_zone_timestep_after_zone_reporting(self.state, self._end_step)
        self.thread = threading.Thread(target=self._run, daemon=True)

    # simulation thread -------------------------------------------------------------------------------------------
    def _run(self) -> None:
        try:
            self.exit_code = self.api.runtime.run_energyplus(
                self.state, ["-w", self.bundle["epw"], "-d", str(self.out_dir), self.bundle["idf"]]
            )
        except Exception as err:  # pragma: no cover - reported on the session
            self.error = str(err)
        finally:
            self.ended = True
            self.ready.set()
            self.done.set()

    def _resolve(self) -> bool:
        if self.handles_ok:
            return True
        ex = self.api.exchange
        if not ex.api_data_fully_ready(self.state):
            return False
        missing = []
        for spec in self.acts:
            for comp, ctrl, key in spec["actuators"]:
                h = ex.get_actuator_handle(self.state, comp, ctrl, key)
                if h < 0:
                    missing.append(f"actuator {comp}/{ctrl}/{key}")
                self.act_handles[(comp, ctrl, key)] = h
        for spec in self.outs:
            for var, key in spec["variables"]:
                h = ex.get_variable_handle(self.state, var, key)
                if h < 0:
                    missing.append(f"variable {var}/{key}")
                self.out_handles[(var, key)] = h
        if missing:
            self.error = "EnergyPlus handles not found: " + "; ".join(missing[:8])
            self.api.runtime.stop_simulation(self.state)
            return False
        self.handles_ok = True
        return True

    def _apply(self, state: Any) -> None:
        if not self._resolve() or self.api.exchange.warmup_flag(state):
            return
        with self.lock:
            cmds = dict(self.commands)
        ex = self.api.exchange
        for spec in self.acts:
            got = {r: cmds.get((spec["equipment_id"], r)) for r in spec["roles"]}
            for act, value in zip(spec["actuators"], spec["apply"](got, self)):
                h = self.act_handles[act]
                if value is None:
                    ex.reset_actuator(state, h)
                else:
                    ex.set_actuator_value(state, h, float(value))

    def _end_step(self, state: Any) -> None:
        if not self._resolve() or self.api.exchange.warmup_flag(state):
            return
        ex = self.api.exchange
        vals = {k: ex.get_variable_value(state, h) for k, h in self.out_handles.items()}
        rows: list[dict[str, Any]] = []
        kg: dict[str, float] = {}
        for spec in self.outs:
            for role, (value, unit) in spec["read"](vals).items():
                rows.append({"equipment_id": spec["equipment_id"], "role_id": role, "value": value, "unit": unit, "source": "energyplus"})
                if role == "supply_air_mass_flow_rate":
                    kg[spec["equipment_id"]] = value
        total = ex.hour(state) * 60 + ex.minutes(state)  # minutes() is the end of the timestep, 1..60
        t = f"{ex.month(state):02d}-{ex.day_of_month(state):02d}T{total // 60:02d}:{total % 60:02d}"
        with self.lock:
            self.outputs = rows
            self.sim_time = t
            self.supply_kg_s = kg
        self.ready.set()
        self.go.acquire()  # hold the EnergyPlus clock here until the next step request

    # client side --------------------------------------------------------------------------------------------------
    def start(self, timeout: float) -> None:
        self.thread.start()
        if not self.ready.wait(timeout):
            raise TimeoutError("EnergyPlus did not reach its first timestep")
        if self.error or self.ended:
            raise RuntimeError(self.error or f"EnergyPlus exited with {self.exit_code}")

    def step(self, n: int, timeout: float = 60.0) -> None:
        for _ in range(n):
            if self.ended:
                raise RuntimeError(self.error or "EnergyPlus run period finished")
            self.ready.clear()
            self.go.release()
            if not self.ready.wait(timeout):
                raise TimeoutError("EnergyPlus step timed out")
            self.steps += 1

    def fast_forward(self, hhmm: str) -> None:
        """Before the session is handed out: the model's own control (no commands) up to hh:mm of the first day."""
        h, m = (int(x) for x in hhmm.split(":"))

        def now() -> int:
            hh, mm = self.sim_time.split("T")[1].split(":")
            return int(hh) * 60 + int(mm)

        while not self.ended and now() < h * 60 + m:
            self.step(1)
        self.steps = 0

    def stop(self) -> None:
        if not self.ended:
            self.api.runtime.stop_simulation(self.state)
            self.go.release()
            self.done.wait(30)


class Handler(BaseHTTPRequestHandler):
    server_version = "nfft-eplus-cosim/1"
    session: EplusSession | None = None
    models: dict[str, dict[str, Any]] = {}
    cfg: argparse.Namespace

    def log_message(self, fmt: str, *args: Any) -> None:
        if getattr(self.cfg, "verbose", False):
            super().log_message(fmt, *args)

    def _json(self, code: int, body: Any = None) -> None:
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> Any:
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def _session(self, sid: str) -> EplusSession | None:
        s = Handler.session
        if not s or s.id != sid:
            self._json(404, {"error": "unknown session"})
            return None
        return s

    @staticmethod
    def _info(s: EplusSession) -> dict[str, Any]:
        b = s.bundle
        return {
            "session_id": s.id, "model_id": b["model_id"], "title": b.get("title", ""), "engine": "energyplus", "mode": "live",
            "energyplus_version": s.version, "timestep_minutes": b["timestep_minutes"], "simulation_time": s.sim_time,
            "steps": s.steps, "ended": s.ended, "error": s.error,
        }

    def do_GET(self) -> None:
        u = urlparse(self.path)
        parts = [p for p in u.path.split("/") if p]
        if u.path == "/v1/health":
            s = Handler.session
            self._json(200, {"ok": True, "engine": "energyplus", "models": sorted(Handler.models), "session": self._info(s) if s else None})
            return
        if len(parts) == 3 and parts[:2] == ["v1", "sessions"]:
            s = self._session(parts[2])
            if s:
                self._json(200, self._info(s))
            return
        if len(parts) == 4 and parts[:2] == ["v1", "sessions"] and parts[3] == "outputs":
            s = self._session(parts[2])
            if not s:
                return
            q = parse_qs(u.query)
            roles = {r for r in ",".join(q.get("roles", [])).split(",") if r}
            equips = {e for e in ",".join(q.get("equipment", [])).split(",") if e}
            with s.lock:
                rows = [r for r in s.outputs if (not roles or r["role_id"] in roles) and (not equips or r["equipment_id"] in equips)]
                t = s.sim_time
            self._json(200, {"simulation_time": t, "values": rows})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self) -> None:
        parts = [p for p in urlparse(self.path).path.split("/") if p]
        body = self._body()
        if parts == ["v1", "sessions"]:
            model = Handler.models.get(str(body.get("model_id", "")))
            if not model:
                self._json(400, {"error": f"unknown model_id; this server has {sorted(Handler.models)}"})
                return
            if int(body.get("timestep_minutes", model["timestep_minutes"])) != model["timestep_minutes"]:
                self._json(400, {"error": f"model {model['model_id']} runs at timestep_minutes {model['timestep_minutes']}"})
                return
            cur = Handler.session
            if cur and not cur.ended:
                if cur.bundle["model_id"] == model["model_id"]:
                    self._json(200, self._info(cur))  # resume the running session
                else:
                    self._json(409, {"error": f"a session of {cur.bundle['model_id']} is running; DELETE it first"})
                return
            s = EplusSession(self.cfg.energyplus, model, Path(tempfile.mkdtemp(prefix="nfft-eplus-")))
            try:
                s.start(self.cfg.start_timeout)
                s.fast_forward(model.get("start_at") or "00:00")
            except Exception as err:
                self._json(500, {"error": str(err)})
                return
            Handler.session = s
            self._json(200, self._info(s))
            return
        if len(parts) == 4 and parts[:2] == ["v1", "sessions"]:
            s = self._session(parts[2])
            if not s:
                return
            if parts[3] == "actuators":
                known = {sp["equipment_id"] for sp in s.acts}
                roles = known_roles(s.acts)
                accepted, rejected = 0, []
                with s.lock:
                    for v in body.get("values", []):
                        eq = v.get("equipment_id")
                        if eq not in known:
                            rejected.append({"equipment_id": eq, "role_id": v.get("role_id"), "reason": "unknown equipment_id"})
                            continue
                        if (eq, v.get("role_id")) not in roles:
                            # An unknown role is refused, never accepted and silently dropped.
                            rejected.append({"equipment_id": eq, "role_id": v.get("role_id"), "reason": "unknown role_id"})
                            continue
                        val = v.get("value")
                        s.commands[(eq, v["role_id"])] = None if val is None else float(val)
                        accepted += 1
                self._json(200, {"accepted": accepted, "rejected": rejected})
                return
            if parts[3] == "step":
                minutes = int(body.get("minutes", s.bundle["timestep_minutes"]))
                try:
                    s.step(max(1, minutes // s.bundle["timestep_minutes"]))
                except Exception as err:
                    self._json(409, {"error": str(err), "completed": False})
                    return
                self._json(200, {"simulation_time": s.sim_time, "completed": True, "steps": s.steps})
                return
        self._json(404, {"error": "not found"})

    def do_DELETE(self) -> None:
        parts = [p for p in urlparse(self.path).path.split("/") if p]
        if len(parts) == 3 and parts[:2] == ["v1", "sessions"]:
            s = self._session(parts[2])
            if s:
                s.stop()
                Handler.session = None
                self._json(204)
            return
        self._json(404, {"error": "not found"})


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", type=Path, action="append", required=True, help="model bundle JSON (repeat for more models)")
    ap.add_argument("--energyplus", type=Path, required=True, help="EnergyPlus install dir (has pyenergyplus/)")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8091)
    ap.add_argument("--start-timeout", type=float, default=600.0)
    ap.add_argument("--start-at", default=None, help="override every bundle's start_at (hh:mm)")
    ap.add_argument("--verbose", action="store_true")
    Handler.cfg = ap.parse_args()
    for path in Handler.cfg.model:
        b = load_bundle(path)
        if Handler.cfg.start_at:
            b["start_at"] = Handler.cfg.start_at
        Handler.models[b["model_id"]] = b
    srv = ThreadingHTTPServer((Handler.cfg.host, Handler.cfg.port), Handler)
    print(f"nfft EnergyPlus co-sim on http://{Handler.cfg.host}:{Handler.cfg.port}, models {sorted(Handler.models)}", flush=True)
    try:
        srv.serve_forever()
    finally:
        if Handler.session:
            Handler.session.stop()


if __name__ == "__main__":
    main()
