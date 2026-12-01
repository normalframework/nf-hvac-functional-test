"""
Wall-clock pacing for the sim device: NFFT_SIM_SPEED runs the plant at 1x, 10x or 20x.

Every step is still one plant step (one EnergyPlus timestep, 1 simulated minute with the co-sim), so the speed only
changes how often a step runs: every NFFT_SIM_STEP_S / speed seconds of wall clock (60 s, 6 s or 3 s at the default
step). Steps are timed from a fixed start, so the time a step takes is not added to the period. A step that overruns
its slot (the first co-sim step fast-forwards EnergyPlus through warmup for minutes) moves the schedule on instead of
firing a burst of catch-up steps.
"""

SPEEDS = (1, 10, 20)


def parse_speed(raw):
    """1, 10 or 20 from an env value or option ('10', '10x', 10); anything else is an error, never a guess."""
    if raw is None or str(raw).strip() == "":
        return 1
    text = str(raw).strip().lower().rstrip("x")
    try:
        value = float(text)
    except ValueError:
        raise ValueError(f"NFFT_SIM_SPEED must be one of {', '.join(f'{s}x' for s in SPEEDS)}, not {raw!r}") from None
    if value not in SPEEDS:
        raise ValueError(f"NFFT_SIM_SPEED must be one of {', '.join(f'{s}x' for s in SPEEDS)}, not {raw!r}")
    return int(value)


class Pacer:
    """Deadlines for the next step on a monotonic clock."""

    def __init__(self, step_s, speed, now):
        if step_s <= 0:
            raise ValueError("NFFT_SIM_STEP_S must be > 0")
        self.period = step_s / speed
        self.speed = speed
        self.deadline = now + self.period
        self.started = now
        self.steps = 0
        self.overruns = 0

    def wait_s(self, now):
        """Seconds to sleep before the next step (0 when it is due)."""
        return max(0.0, self.deadline - now)

    def done(self, now):
        """Record a finished step and set the next deadline; an overrun restarts the schedule from now."""
        self.steps += 1
        self.deadline += self.period
        if self.deadline < now:
            self.overruns += 1
            self.deadline = now + self.period

    def achieved(self, now, step_s):
        """Simulated seconds per wall second since the start (step_s of plant time per step)."""
        wall = now - self.started
        return (self.steps * step_s) / wall if wall > 0 else None