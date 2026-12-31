"""Lesson 10 FPT evidence rules, run identity, cleanup and runner status. No Docker, no Normal Framework."""
from __future__ import annotations

import contextlib
import copy
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import APP as EPLUS_APP, COURSE, LABS

L10 = LABS / "tutorial10"
sys.path.insert(0, str(ROOT / "tests"))
sys.path.insert(0, str(L10))

import fpt  # noqa: E402
from nf_test_util import start_nf_mock  # noqa: E402
import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location("lesson10_runner", L10 / "run_all.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def interval(n, zone, heat=0.0, setpoint=21.2, t0=0.0, **more):
    return {"index": n, "end_time_s": t0 + n * 900.0,
            "result": {"bop_zone_temp_c": zone, "bop_floor_heat_w": heat, "bop_setpoint_c": setpoint}, **more}


def quiet(call, *args, **kwargs):
    with contextlib.redirect_stdout(io.StringIO()):
        return call(*args, **kwargs)


PROFILE = fpt.load_profile()
LIMITS = PROFILE["fpt"]


class ReleaseEvidenceTests(unittest.TestCase):
    good = {"requested": True, "override_was_active": True, "applied": True, "returned_activate": 0,
            "requested_at_s": 0.0, "applied_start_s": 0.0, "applied_end_s": 900.0}

    def setUp(self):
        self.native = [interval(n, 21.2, 6000) for n in range(1, 41)]
        self.held = [interval(n, 21.2 - 0.2 * n, 0, 16.0) for n in range(1, 11)]                      # 19.2 C at release
        self.released = [interval(n, min(21.2, 19.2 + 0.1 * (n - 10)), 9000) for n in range(11, 41)]

    def test_release_stages(self):
        self.assertEqual(fpt.check_release(self.good)[0], fpt.PASS)
        self.assertEqual(fpt.check_release(None)[0], fpt.FAIL)
        self.assertEqual(fpt.check_release({**self.good, "override_was_active": False})[0], fpt.FAIL)
        self.assertEqual(fpt.check_release({**self.good, "applied": False, "returned_activate": 1})[0], fpt.FAIL)
        self.assertEqual(fpt.check_release({**self.good, "applied": False, "returned_activate": None})[0], fpt.INCONCLUSIVE)

    def test_effective_setpoint_needs_the_native_run(self):
        self.assertEqual(fpt.check_effective_setpoint(self.released, self.native)[0], fpt.PASS)
        stale = [interval(r["index"], 20, 9000, 16.0) for r in self.released]
        self.assertEqual(fpt.check_effective_setpoint(stale, self.native)[0], fpt.FAIL)
        missing = [interval(r["index"], 20, 9000, None) for r in self.released]
        self.assertEqual(fpt.check_effective_setpoint(missing, self.native)[0], fpt.INCONCLUSIVE)
        self.assertEqual(fpt.check_effective_setpoint(self.released, [])[0], fpt.INCONCLUSIVE)

    def test_recovery(self):
        verdict = lambda held, rel: fpt.check_recovery(held, rel, self.native, LIMITS)[0]
        self.assertEqual(verdict(self.held, self.released), fpt.PASS)
        self.assertEqual(verdict(self.held, self.released[:4]), fpt.INCONCLUSIVE)               # inside the floor lag
        stuck = [interval(r["index"], 19.2, 0) for r in self.released]
        self.assertEqual(verdict(self.held, stuck), fpt.FAIL)
        frozen_zone = [interval(r["index"], 19.2, 9000) for r in self.released]
        self.assertEqual(verdict(self.held, frozen_zone), fpt.FAIL)
        slow = [interval(r["index"], 19.7, 9000) for r in self.released]
        self.assertEqual(verdict(self.held, slow), fpt.INCONCLUSIVE)
        no_op = [interval(n, 21.2, 6000) for n in range(1, 11)]
        self.assertEqual(verdict(no_op, self.released), fpt.INCONCLUSIVE)
        blind = [interval(r["index"], 21.0, None) for r in self.released]
        self.assertEqual(verdict(self.held, blind), fpt.INCONCLUSIVE)

    def test_inconclusive_is_not_a_pass(self):
        rep = fpt.Report()
        quiet(rep.check, "a", True, "")
        quiet(rep.check, "b", fpt.INCONCLUSIVE, "")
        self.assertEqual((rep.verdict, rep.ok), (fpt.INCONCLUSIVE, False))
        self.assertEqual(fpt.Report().verdict, fpt.FAIL)


class CommandReplayTests(unittest.TestCase):
    def rows(self):
        out = []
        for i, (zone, heat) in enumerate([(20.0, True), (21.2, True), (21.6, False)]):
            out.append({"index": i + 1, "input_temp_k": 273.15 + zone, "input_temp_c": zone, "heat_sp_c": 21, "cool_sp_c": 24,
                        "mode": "cdl", "applied_call": {"heating": heat, "cooling": False},
                        "next_call": {"heating": i == 0, "cooling": False},
                        "actual_override_payload": {"oveTSet_u": 294.15 if heat else 289.15, "oveTSet_activate": 1}})
        return out

    def test_replay(self):
        self.assertEqual(fpt.check_commands(self.rows(), PROFILE)[0], fpt.PASS)
        advisory = self.rows()
        advisory[1]["actual_override_payload"] = {"oveTSet_activate": 0}   # call ON, nothing sent
        self.assertEqual(fpt.check_commands(advisory, PROFILE)[0], fpt.FAIL)
        wrong = self.rows()
        wrong[2]["applied_call"]["heating"] = True
        self.assertEqual(fpt.check_commands(wrong, PROFILE)[0], fpt.FAIL)
        self.assertEqual(fpt.check_commands(self.rows()[:2], PROFILE)[0], fpt.INCONCLUSIVE)  # never switched


class PointEvidenceTests(unittest.TestCase):
    ts = "2026-12-22T20:00:00.123Z"

    def setUp(self):
        values = {label: 1.0 for label in fpt.REQUIRED_POINTS}
        acked = [{"label": k, "uuid": "u-" + k, "value": v} for k, v in {**values, "bop_seq": 7}.items()]
        self.step = {"points": values, "sample_id": 7, "publication": {
            "complete": True, "sample_id_written": True, "ts": self.ts, "acknowledged": acked}}
        self.nf = {a["uuid"]: {"name": a["label"], "value": float(a["value"]), "ts": "2026-12-22T20:00:00.123000Z",
                               "quality": None} for a in acked}

    def problems(self, **changes):
        nf = copy.deepcopy(self.nf)
        nf["u-bop_zone_temp_c"].update(changes)
        return fpt.verify_points(self.step, nf)

    def test_points(self):
        self.assertEqual(self.problems(), {})
        self.assertIn("timestamp", self.problems(ts="2026-12-22T19:45:00.123Z")["bop_zone_temp_c"])  # equal but old
        self.assertIn("timestamp", self.problems(ts=None)["bop_zone_temp_c"])
        self.assertIn("NF 2.0", self.problems(value=2.0)["bop_zone_temp_c"])
        self.assertIn("quality", self.problems(quality="bad")["bop_zone_temp_c"])
        self.assertIn("named", self.problems(name="bop_other")["bop_zone_temp_c"])

    def test_missing_evidence_fails(self):
        self.assertGreaterEqual(len(fpt.verify_points(self.step, {})), len(fpt.REQUIRED_POINTS))
        dropped = copy.deepcopy(self.step)
        dropped["publication"]["acknowledged"].pop(0)
        self.assertIn("bop_zone_temp_c", fpt.verify_points(dropped, self.nf))
        partial = copy.deepcopy(self.step)
        partial["publication"]["complete"] = False
        self.assertIn("publication", fpt.verify_points(partial, self.nf))
        self.assertTrue(fpt.verify_points({}, self.nf))


class NumberTests(unittest.TestCase):
    def test_finite_number(self):
        for good in (0, 1.5, -2):
            self.assertTrue(fpt.finite_number(good))
        for bad in (float("nan"), float("inf"), True, False, None, "1"):
            self.assertFalse(fpt.finite_number(bad))

    def test_whole_steps(self):
        self.assertEqual(fpt.whole_steps(6, 900), 24)
        self.assertEqual(fpt.whole_steps(6, 600), 36)
        for hours in (0, -1, 0.1, float("nan"), True):
            with self.assertRaises(ValueError):
                fpt.whole_steps(hours, 900)


class RunIdentityTests(unittest.TestCase):
    def nf(self, runs, pid=""):
        nf = fpt.NF("http://nf", poll_s=0)
        nf.posts = []

        def call(method, path, body=None):
            if method == "POST":
                nf.posts.append(body)
                return {"pid": pid} if pid else {}
            query = dict(p.split("=") for p in path.split("?")[1].split("&"))
            offset, size = int(query["page_offset"]), int(query["page_size"])
            found = runs(nf.posts[-1]["request_id"]) if callable(runs) else runs
            return {"runs": found[offset:offset + size]}
        nf.call = call
        return nf

    def test_old_success_is_not_accepted_without_pid(self):
        nf = self.nf([{"pid": "3", "state": "STATE_SUCCESS", "results": {"status": "running"}}])
        with self.assertRaises(fpt.HookOutcomeUnknown):
            nf.hook({"action": "step"}, timeout_s=0.05)
        self.assertEqual(len(nf.posts), 1, "the step must not be triggered again")

    def test_request_id_replaces_a_missing_pid(self):
        nf = self.nf(lambda rid: [{"pid": "4", "state": "STATE_SUCCESS", "results": {"request_id": rid, "x": 1}}])
        self.assertEqual(nf.hook({"action": "step"})["x"], 1)

    def test_answer_in_the_log_events_of_the_run(self):
        def run(answer, state, **group):
            text = json.dumps(answer)
            events = [{"message": json.dumps({"twin_answer": "r", "part": i + 1, "parts": 2, "data": d})}
                      for i, d in enumerate((text[:9], text[9:]))]
            return {"pid": "5", "state": state, "results": {"": {"returnValue": "", "events": events[::-1], **group}}}
        self.assertEqual(self.nf([run({"status": "running", "x": 2}, "STATE_SUCCESS")], pid="5").hook({"action": "step"})["x"], 2)
        with self.assertRaisesRegex(fpt.HookFailed, "still running"):
            self.nf([run({"ok": False, "error": "still running"}, "STATE_ERROR")], pid="5").hook({"action": "stop"})
        thrown = {"pid": "5", "state": "STATE_ERROR", "results": {"": {"returnValue": "", "events": [], "error": {"message": "boom"}}}}
        self.assertEqual(fpt.run_answer(thrown), "boom")
        silent = {"pid": "5", "state": "STATE_SUCCESS", "results": {"": {"returnValue": "", "events": []}}}
        with mock.patch.object(fpt, "LOG_GRACE_S", 0), self.assertRaisesRegex(fpt.HookOutcomeUnknown, "no answer"):
            self.nf([silent], pid="5").hook({"action": "step"})

    def test_run_on_a_later_page(self):
        noise = [{"pid": f"n{i}", "state": "STATE_SUCCESS", "results": {}} for i in range(60)]
        nf = self.nf(noise + [{"pid": "77", "state": "STATE_FAILED", "results": "boom"}], pid="77")
        with self.assertRaisesRegex(fpt.HookFailed, "boom"):
            nf.hook({"action": "step"})

    def test_server_without_offset_support_ends_the_search(self):
        nf = fpt.NF("http://nf", poll_s=0)
        nf.call = lambda *a, **k: {"runs": [{"pid": f"n{i}"} for i in range(25)]}
        self.assertIsNone(nf.find_run("nope", "rid"))


class FakeNF:
    """Answers the FPT until a scripted action breaks."""
    test_double, poll_s = True, 0

    def __init__(self, break_on, exc=None, restart=False, stop_exc=None):
        self.break_on, self.exc, self.restart, self.stop_exc = break_on, exc, restart, stop_exc
        self.calls = []

    def hook(self, args, timeout_s=900):
        self.calls.append(args)
        out = {"status": "running", "testid": "T1", "instance_id": "A", "step_s": 900.0,
               "points": {"bop_sim_time_h": 1, "bop_zone_temp_c": 20}}
        if args["action"] == "stop" and self.stop_exc:
            raise self.stop_exc
        if args["action"] == self.break_on:
            if self.restart:
                return {**out, "instance_id": "B"}
            raise self.exc
        return out


class CleanupTests(unittest.TestCase):
    def stops(self, nf):
        return [c for c in nf.calls if c["action"] == "stop"]

    def test_failure_and_cancellation_still_stop_our_session(self):
        for exc in (fpt.HookFailed("model broke"), KeyboardInterrupt(), fpt.HookOutcomeUnknown("no answer")):
            nf = FakeNF("step", exc)
            with self.assertRaises(type(exc)):
                quiet(fpt.fpt, nf, "http://b")
            self.assertEqual(len(self.stops(nf)), 1)
            self.assertEqual(self.stops(nf)[0]["testid"], "T1")
            self.assertEqual(self.stops(nf)[0]["owner"], nf.calls[0]["owner"])
            self.assertEqual(sum(c["action"] == "step" for c in nf.calls), 1, "no blind retry")

    def test_failed_start_is_cleaned_up(self):
        nf = FakeNF("start", fpt.HookFailed("select failed"))
        with self.assertRaisesRegex(fpt.HookFailed, "select failed"):
            quiet(fpt.fpt, nf, "http://b")
        self.assertEqual(len(self.stops(nf)), 1)

    def test_cleanup_failure_does_not_hide_the_first_error(self):
        nf, rep = FakeNF("step", fpt.HookFailed("first"), stop_exc=fpt.HookFailed("second")), fpt.Report()
        with self.assertRaisesRegex(fpt.HookFailed, "first"):
            quiet(fpt.fpt, nf, "http://b", rep=rep)
        self.assertEqual(rep.checks[-1]["result"], fpt.FAIL)
        self.assertIn("second", rep.checks[-1]["detail"])

    def test_worker_restart_is_detected(self):
        nf = FakeNF("step", restart=True)
        with self.assertRaisesRegex(fpt.HookOutcomeUnknown, "restarted"):
            quiet(fpt.fpt, nf, "http://b")
        self.assertEqual(self.stops(nf)[0]["testid"], "T1")

    def test_zero_hours_starts_nothing(self):
        nf = FakeNF("none")
        with self.assertRaises(ValueError):
            quiet(fpt.fpt, nf, "http://b", hours=0)
        self.assertEqual(nf.calls, [])


class ProfileTests(unittest.TestCase):
    def test_same_start(self):
        good = {"steps": 0, "step_s": 900, "points": {"bop_sim_time_h": 1, "bop_zone_temp_c": 20, "bop_outdoor_temp_c": 1,
                                                      "bop_floor_heat_w": 5, "bop_override_active": 0}}
        self.assertEqual(fpt.check_same_start([good] * 3, 900)[0], fpt.PASS)
        for key, value in (("bop_zone_temp_c", 21), ("bop_override_active", 1), ("bop_sim_time_h", None)):
            self.assertEqual(fpt.check_same_start([good, {**good, "points": {**good["points"], key: value}}], 900)[0], fpt.FAIL)
        self.assertEqual(fpt.check_same_start([good, {**good, "step_s": 600}], 900)[0], fpt.FAIL)

    def test_profile_limits_are_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "p.json"
            path.write_text(json.dumps({**PROFILE, "fpt": {**LIMITS, "settle_s": 0}}))
            with self.assertRaisesRegex(ValueError, "settle_s"):
                fpt.load_profile(path)

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_fpt_with_a_second_profile(self):
        from boptest_mock import MockBoptest
        from test_boptest_lessons import free_port
        port = free_port()
        nf = start_nf_mock(port)
        try:
            with MockBoptest() as plant:
                trace, rep = {}, fpt.Report()
                profile = fpt.load_profile(ROOT / "tests" / "fixtures" / "mock_two_name_house.v1.json")
                quiet(fpt.fpt, fpt.NF(f"http://127.0.0.1:{port}", 0.02), plant.url, trace=trace, rep=rep, profile=profile)
            self.assertEqual(rep.verdict, fpt.PASS, rep.checks)
            self.assertEqual(len(trace["cdl"]), 36)                      # 6 h of 600 s steps
            self.assertIn("con_TSetOve_u", trace["cdl"][0]["actual_override_payload"])
        finally:
            nf.terminate()
            nf.wait(timeout=10)


class KpiTests(unittest.TestCase):
    def verdict(self, kpi):
        rep = fpt.Report()
        rows = [interval(n, 20.0, 0.0) for n in range(1, 25)]
        own = mock.Mock()
        own.start.return_value = {"status": "running", "testid": "T", "step_s": 900, "points": {"bop_sim_time_h": 0, "bop_zone_temp_c": 20}}
        own.steps.return_value = (rows, {"points": {}, "publication": {"acknowledged": []}, "sample_id": 1})
        own.nf.points.return_value = {}
        own.do.return_value = {"kpi": kpi}
        with mock.patch.object(fpt, "check_commands", return_value=(fpt.PASS, "")):
            quiet(fpt._checks, own, rep, 6, 6, {}, PROFILE)
        return {c["check"].split()[0]: c["result"] for c in rep.checks}["6"]

    def test_kpi_values(self):
        self.assertEqual(self.verdict({"ener_tot": 1.0, "tdis_tot": 0}), fpt.PASS)
        for bad in (float("nan"), float("inf"), True, None):
            self.assertEqual(self.verdict({"ener_tot": bad, "tdis_tot": 0}), fpt.FAIL)
        self.assertEqual(self.verdict(None), fpt.FAIL)


class RunnerTests(unittest.TestCase):
    @contextlib.contextmanager
    def server(self, code, body="{}"):
        class Handler(BaseHTTPRequestHandler):
            seen = []

            def log_message(self, *args):
                pass

            def do_GET(self):
                self.seen.append(self.headers.get("Authorization"))
                self.send_response(code)
                self.end_headers()
                self.wfile.write(body.encode())
        srv = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            yield f"http://127.0.0.1:{srv.server_address[1]}", Handler.seen
        finally:
            srv.shutdown()
            srv.server_close()

    def run_main(self, url, child=0, report=None):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(runner, "RESULTS", Path(tmp)), \
                mock.patch.object(runner.deploy_nf, "package", return_value=[]), \
                mock.patch.dict(os.environ, {"NF_URL": url, "NF_TOKEN": "t"}), \
                mock.patch.object(runner.subprocess, "run") as run:
            during = []

            def fake(*args, **kwargs):
                during.append((Path(tmp) / "runner_status.txt").read_text().strip())
                if report:
                    (Path(tmp) / "fpt_report.json").write_text(json.dumps(report))
                return mock.Mock(returncode=child)
            run.side_effect = fake
            code = quiet(runner.main)
            return code, json.loads((Path(tmp) / "runner_status.json").read_text()), during

    def test_unconfigured_is_the_only_skip(self):
        code, status, _ = self.run_main("")
        self.assertEqual((code, status["status"], status["evidence_tier"]), (0, "SKIP", "skipped"))

    def test_unauthorized_unreachable_and_failed(self):
        for http in (401, 403):
            with self.server(http) as (url, _):
                code, status, during = self.run_main(url)
            self.assertEqual((code, status["status"], during), (1, "FAIL", []))
            self.assertIn("unauthorized", status["reason"])
        code, status, _ = self.run_main("http://127.0.0.1:9")
        self.assertEqual((code, status["status"]), (1, "FAIL"))
        self.assertIn("unreachable", status["reason"])
        with self.server(200, "<html>login</html>") as (url, _):
            self.assertIn("failed", self.run_main(url)[1]["reason"])

    def test_status_follows_the_child(self):
        with self.server(200, '{"applications": []}') as (url, seen):
            good = self.run_main(url, 0, {"evidence_tier": "docker"})
            self.assertEqual((good[0], good[1]["status"], good[1]["evidence_tier"], good[2]), (0, "PASS", "docker", ["RUNNING"]))
            self.assertEqual(self.run_main(url, 1)[1]["status"], "FAIL")
            self.assertEqual(self.run_main(url, 3, {"evidence_tier": "docker"})[1]["status"], "INCONCLUSIVE")
            self.assertEqual(self.run_main(url, 0)[1]["status"], "FAIL", "exit 0 without a report")
        self.assertEqual(set(seen), {"Bearer t"})

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_configured_run_against_test_doubles(self):
        from boptest_mock import MockBoptest
        from test_boptest_lessons import free_port
        port = free_port()
        nf = start_nf_mock(port, "secret")
        try:
            with MockBoptest() as plant:
                env = {**os.environ, "NF_URL": f"http://127.0.0.1:{port}", "NF_TOKEN": "secret", "BOPTEST_URL": plant.url}
                done = subprocess.run([sys.executable, str(L10 / "run_all.py"), "--poll", "0.05"], env=env,
                                      capture_output=True, text=True, timeout=300)
            self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            self.assertIn("PASS, evidence tier mocked", done.stdout)
            self.assertEqual((L10 / "results" / "runner_status.txt").read_text().strip(), "PASS")
        finally:
            nf.terminate()
            nf.wait(timeout=10)


class CommittedLiveReport(unittest.TestCase):
    def test_live_report_passed_and_names_no_private_address(self):
        import json
        import re
        from pathlib import Path
        paths = list((LABS / "tutorial10" / "evidence").glob("*.json"))
        self.assertTrue(paths)
        for path in paths:
            text = path.read_text(encoding="utf-8")
            report = json.loads(text)
            self.assertEqual((report["verdict"], report["evidence_tier"]), ("PASS", "live_nf"), path.name)
            self.assertEqual({c["result"] for c in report["checks"]}, {"PASS"}, path.name)
            self.assertIsNone(re.search(r"\d+\.\d+\.\d+\.\d+|testid|instance_id", text), path.name)


if __name__ == "__main__":
    unittest.main()
