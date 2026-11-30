# Safety classes

Two kinds of hooks write to equipment. They share the core writers and release path but not their limits.

## Functional test

- Short and attended. An operator starts it; a run has a fixed step list and a total timeout.
- Dry-run by default. A live write needs `dry_run: false` in the site config, `confirm_live` on the start request and
  a passed, signed-off simulation run of the same plan.
- BACnet priority 3 to 16, default 8; 1 and 2 are rejected.
- NF command contexts with a short lease and keepalive, a persisted override ledger, and release on end, abort,
  timeout and restart. Every override it wrote is released.

## Optimization (supervisory)

- Continuous and unattended: trim and respond resets, staging, condenser water reset, optimal start.
- Writes setpoints only, never equipment commands that bypass the local controller's safeties.
- Lower BACnet priority than any functional test on the same point. The default is 13 and the config refuses a
  priority numerically at or below the functional-test priority.
- Every output is clamped to the configured minimum and maximum before it is written.
- Stale-data watchdog: when a required input is missing, faulted or older than its limit, the sequence stops writing
  and relinquishes its slot, so the BAS's own value applies again. It does not hold a last value.
- Supervisory lock: one lock per equipment. A functional test takes the lock and pre-empts any optimization on that
  equipment; the optimization relinquishes and waits until the lock is free and its inputs are fresh again.
- Dry-run and simulator targets first, like functional tests.

## Scope

Both classes act only on equipment enabled for them in the per-site scope, with parent gating; everything else stays
on its local control. Scope is OFF by default. See [SCOPE.md](SCOPE.md).

## One supervisor per equipment

NF ships its own Guideline 36 applications. Two supervisors on one AHU or plant would fight. The Guideline 36 code
here is an open, testable reference implementation and can verify another implementation's behaviour in the
simulator. Do not run it as a writer on equipment that another supervisor already controls.
