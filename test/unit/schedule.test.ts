import assert from "node:assert/strict";
import { test } from "node:test";
import type { Schedule } from "../../src/core/model.ts";
import { describeSchedule, nextRun } from "../../src/core/schedule.ts";

const at = (
  schedule: Parameters<typeof nextRun>[0],
  ...from: [number, number, number, number, number]
) => {
  const next = new Date(nextRun(schedule, new Date(...from)));
  return [
    next.getFullYear(),
    next.getMonth(),
    next.getDate(),
    next.getHours(),
    next.getMinutes(),
  ];
};

test("weekly times in local time", () => {
  // 28 December 2026 is a Monday.
  const weekdays = {
    kind: "weekly",
    days: [1, 2, 3, 4, 5],
    time: "09:00",
  } satisfies Schedule;
  assert.deepEqual(at(weekdays, 2026, 11, 28, 8, 59), [2026, 11, 28, 9, 0]);
  assert.deepEqual(at(weekdays, 2026, 11, 28, 9, 0), [2026, 11, 29, 9, 0]);
  assert.deepEqual(at(weekdays, 2027, 0, 1, 10, 0), [2027, 0, 4, 9, 0]);
  const mondays = {
    kind: "weekly",
    days: [1],
    time: "09:00",
  } satisfies Schedule;
  assert.deepEqual(at(mondays, 2026, 11, 28, 9, 0), [2027, 0, 4, 9, 0]);
});

test("intervals and descriptions", () => {
  assert.equal(
    nextRun({ kind: "interval", minutes: 5 }, new Date(1000)),
    301_000,
  );
  assert.equal(
    describeSchedule({ kind: "interval", minutes: 1 }),
    "Every minute",
  );
  assert.equal(
    describeSchedule({ kind: "weekly", days: [0, 6], time: "07:30" }),
    "Sun, Sat at 07:30",
  );
});
