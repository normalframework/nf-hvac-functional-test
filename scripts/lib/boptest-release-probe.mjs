/** Choose a bounded, interior setpoint that differs from the currently held value. */
export function planReleaseProbe(held, byUuid, outputLimits) {
  const plan = [];
  const skipped = [];
  for (const [uuid, current] of Object.entries(held || {})) {
    const item = byUuid.get(uuid);
    if (!item || !item.point || !item.point.write) {
      skipped.push({ uuid, reason: 'not a configured writable point' });
      continue;
    }
    const limits = outputLimits[`${item.eq}.${item.role}`];
    const range = limits && limits.used;
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[0] > range[1]) {
      skipped.push({ uuid, reason: 'no finite effective output range' });
      continue;
    }
    const [low, high] = range;
    const width = high - low;
    const candidates = width > 0
      ? [0.5, 0.4, 0.6].map((fraction) => low + width * fraction)
      : [];
    const target = candidates
      .filter((value) => Math.abs(value - current) > Math.max(1e-6, width * 0.01))
      .sort((a, b) => Math.abs(b - current) - Math.abs(a - current))[0];
    if (target === undefined) {
      skipped.push({ uuid, reason: 'no distinct interior setpoint is available' });
      continue;
    }
    plan.push({ uuid, equipment: item.eq, role: item.role, current, target, low, high, unit: item.point.model_unit });
  }
  return { plan, skipped };
}
