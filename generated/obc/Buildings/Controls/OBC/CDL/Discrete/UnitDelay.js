/**
 * UnitDelay block that outputs the input signal with a unit delay at discrete intervals.
 *
 * Matches Buildings.Controls.OBC.CDL.Discrete.UnitDelay:
 *
 *   when sampleTrigger then
 *     u_internal = u;
 *     y = pre(u_internal);
 *   end when;
 *
 * Latched state updates only at sample instants. Inter-sample changes to `u` (for example a TrueDelay
 * edge that moves a trim/respond sum while UnitDelay is holding) must not rewrite `u_internal`; otherwise
 * the next sample's pre(u_internal) sees a value that Modelica never latched (the 62/83 OCE/OpenModelica
 * TrimAndRespond reseed counterexample).
 *
 * `peek()` returns the output of the coming call without changing state so the translator can close
 * feedback loops through this block.
 */
const TimeManager = require("../../../../../TimeManager");

function unitDelay({ samplePeriod, y_start = 0 } = {}) {
  const EPS = 1e-9;
  let first = true;
  let nextSample = Math.round(TimeManager.time / samplePeriod) * samplePeriod;
  // Discrete latch: input from the previous sampleTrigger (pre(u_internal) at the next sample).
  let u_internal = y_start;
  let y = y_start;

  const due = () => TimeManager.time >= nextSample - EPS;

  const fn = ({ u = 0 } = {}) => {
    u = u ?? 0;
    if (first || due()) {
      // y = pre(u_internal); u_internal = u;  — only inside sampleTrigger.
      y = first ? y_start : u_internal;
      u_internal = u;
      first = false;
      while (nextSample <= TimeManager.time + EPS) {
        nextSample += samplePeriod;
      }
    }
    return { y };
  };
  fn.peek = () => ({ y: first ? y_start : due() ? u_internal : y });
  return fn;
}

module.exports = unitDelay;
