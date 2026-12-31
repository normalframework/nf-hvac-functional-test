"""Lesson 10 runner: package the EnergyPlus NF app (energyplus-twin id), optional BOPTEST FPT when NF_URL is set.

results/runner_status.txt holds RUNNING while the FPT runs and PASS, FAIL, INCONCLUSIVE or SKIP afterwards.
results/runner_status.json adds the reason and the evidence tier:
  skipped  NF_URL is not set, only the packaging was checked        (exit 0)
  mocked   the plant was a test double
  docker   real BOPTEST service, Normal Framework was a test double
  live_nf  real BOPTEST service and a real Normal Framework
A configured Normal Framework that is unreachable or refuses the credentials is a failure, not a skip.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import deploy_nf
from fpt import auth_header

RESULTS = HERE / "results"


def mark(status: str, reason: str = "", tier: str = "none") -> None:
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "runner_status.txt").write_text(status + "\n", encoding="utf-8")
    (RESULTS / "runner_status.json").write_text(
        json.dumps({"status": status, "reason": reason, "evidence_tier": tier}, indent=2), encoding="utf-8")


def preflight(url: str, timeout: float = 10) -> tuple[str, str]:
    """Authenticated read of the app list: unconfigured, unreachable, unauthorized, failed or ready."""
    if not url:
        return "unconfigured", "NF_URL is not set"
    headers = {"Accept": "application/json"}
    if auth_header():
        headers["Authorization"] = auth_header()
    try:
        req = urllib.request.Request(url.rstrip("/") + "/api/v1/apps", headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return "unauthorized", f"HTTP {exc.code}; set NF_TOKEN or NF_USER and NF_PASS"
        return "failed", f"HTTP {exc.code}"
    except ValueError as exc:
        return "failed", f"answer is not the Normal Framework app list ({exc})"
    except OSError as exc:
        return "unreachable", str(exc)
    if not isinstance(body, dict) or not isinstance(body.get("applications"), list):
        return "failed", "answer is not the Normal Framework app list"
    return "ready", "authenticated"


def report_tier() -> str:
    try:
        return json.loads((RESULTS / "fpt_report.json").read_text(encoding="utf-8"))["evidence_tier"]
    except (OSError, ValueError, KeyError):
        return "none"


def main(argv: list[str] | None = None) -> int:
    with tempfile.TemporaryDirectory() as folder:  # never the folder of a package that somebody means to install
        files = deploy_nf.package(Path(folder) / "package")
    print(f"Lesson 10: packaged {len(files)} NF app files (eplus-twin hook + React viewer, app id energyplus-twin)")
    nf = os.environ.get("NF_URL", "")
    state, detail = preflight(nf)
    if state == "unconfigured":
        print("SKIP: Lesson 10 NF_URL not set; deploy with deploy_nf.py and run fpt.py against Normal Framework.")
        mark("SKIP", state, "skipped")
        return 0
    if state != "ready":
        print(f"FAIL: Lesson 10 Normal Framework {state} at {nf} ({detail}).")
        mark("FAIL", f"{state}: {detail}")
        return 1
    mark("RUNNING", "fpt.py started")
    (RESULTS / "fpt_report.json").unlink(missing_ok=True)  # an old report must not supply the tier
    try:
        code = subprocess.run([sys.executable, str(HERE / "fpt.py"), "--nf", nf, *(argv or [])], cwd=HERE).returncode
    except BaseException as exc:
        mark("FAIL", f"fpt.py interrupted: {type(exc).__name__}")
        raise
    status = {0: "PASS", 3: "INCONCLUSIVE"}.get(code, "FAIL")
    if status == "PASS" and report_tier() == "none":
        status, code = "FAIL", 1  # exit 0 without a report is not a pass
    mark(status, f"fpt.py exit code {code}", report_tier())
    print(f"Lesson 10: {status}, evidence tier {report_tier()}")
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
