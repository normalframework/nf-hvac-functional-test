'use strict';
/**
 * Occupancy from an NF schedule (ScheduleManager, read only), as the CDL OptimalStart block wants it: whether the
 * zone group is occupied now and the seconds to the start of the next occupied period. Like
 * Buildings.Controls.SetPoints.OccupancySchedule, the time to the next occupancy keeps counting to the next period's
 * start while the current one runs. Minute resolution, in the schedule's timezone.
 */

const Timetable = require('../../../../static/timetable.js');

const MINUTE = 60000;

/**
 * @param {any} schedule normalized (static/timetable.js normalizeSchedule)
 * @param {number} nowMs @param {string} tz IANA timezone of the schedule
 * @param {number} [horizonMin] how far ahead to look (default 3 days). With no start inside it the time to the next
 *   occupancy is reported as the horizon itself: the block only acts within tOptMax (at most 6 h) of a start.
 * @returns {{ occupied: boolean, tNexOcc: number, nextStartMs: number | null, source: string }}
 */
function occupancy(schedule, nowMs, tz, horizonMin = 3 * 1440) {
  const at = (/** @type {number} */ ms) => Timetable.valueAt(schedule, ms, tz);
  const now = at(nowMs);
  const occupied = Timetable.occupied(now.value);
  const base = Math.floor(nowMs / MINUTE) * MINUTE;
  let prev = occupied;
  for (let i = 1; i <= horizonMin; i += 1) {
    const ms = base + i * MINUTE;
    const occ = Timetable.occupied(at(ms).value);
    if (occ && !prev) return { occupied, tNexOcc: Math.round((ms - nowMs) / 1000), nextStartMs: ms, source: now.source };
    prev = occ;
  }
  return { occupied, tNexOcc: horizonMin * 60, nextStartMs: null, source: now.source };
}

module.exports = { occupancy };
