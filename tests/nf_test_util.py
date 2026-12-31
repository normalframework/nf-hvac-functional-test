"""Start nf_mock.js and fail fast when it does not listen."""
from __future__ import annotations

import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NF_MOCK = ROOT / "tests" / "nf_mock.js"


def start_nf_mock(port: int, token: str = "") -> subprocess.Popen:
    cmd = ["node", str(NF_MOCK), str(port)]
    if token:
        cmd.append(token)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    deadline = time.monotonic() + 8.0
    url = f"http://127.0.0.1:{port}/api/v1/apps"
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            err = (proc.stderr.read() if proc.stderr else "") or (proc.stdout.read() if proc.stdout else "")
            raise RuntimeError(f"nf_mock.js exited before listen ({proc.returncode}): {err[:2000]}")
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=1) as resp:
                if resp.status == 200 or (token and resp.status == 401):
                    return proc
        except OSError:
            time.sleep(0.05)
    proc.terminate()
    try:
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        proc.kill()
    err = (proc.stderr.read() if proc.stderr else "") or ""
    raise RuntimeError(f"nf_mock.js did not answer on port {port} within 8s: {err[:2000]}")