"""Pacing of the sim device (sim-device/sim_speed.py): 1x, 10x and 20x."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from sim_speed import Pacer, parse_speed  # noqa: E402


class ParseSpeed(unittest.TestCase):
    def test_accepts_the_three_speeds(self):
        for raw, want in [(None, 1), ("", 1), ("1", 1), ("10", 10), ("10x", 10), ("20X", 20), (20, 20), ("1.0", 1)]:
            self.assertEqual(parse_speed(raw), want, raw)

    def test_rejects_anything_else(self):
        for raw in ["5", "2x", "0", "-10", "fast", "100"]:
            with self.assertRaises(ValueError):
                parse_speed(raw)


class PacerTimes(unittest.TestCase):
    def run_steps(self, speed, step_cost, n=10):
        t = 1000.0
        p = Pacer(60.0, speed, t)
        starts = []
        for _ in range(n):
            t += p.wait_s(t)
            starts.append(t)
            t += step_cost
            p.done(t)
        return p, starts, t

    def test_wall_period_is_step_over_speed(self):
        for speed, period in [(1, 60.0), (10, 6.0), (20, 3.0)]:
            p, starts, _ = self.run_steps(speed, 0.5)
            gaps = {round(b - a, 9) for a, b in zip(starts, starts[1:])}
            self.assertEqual(gaps, {period}, speed)
            self.assertEqual(p.overruns, 0)

    def test_step_time_is_not_added_to_the_period(self):
        p, starts, t = self.run_steps(20, 2.9)
        self.assertAlmostEqual(starts[-1] - starts[0], 9 * 3.0)
        self.assertAlmostEqual(p.achieved(starts[-1], 60.0), 20.0, places=6)

    def test_an_overrun_moves_the_schedule_without_a_burst(self):
        t = 0.0
        p = Pacer(60.0, 10, t)
        t += p.wait_s(t)  # first step due at 6 s
        t += 600.0  # warmup fast-forward
        p.done(t)
        self.assertEqual(p.overruns, 1)
        self.assertAlmostEqual(p.wait_s(t), 6.0, msg="next step one period after the overrun, not at once")


if __name__ == "__main__":
    unittest.main()