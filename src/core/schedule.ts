import type { Schedule } from "./model.ts";

export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The first moment after `from` at which the schedule is due, in local time. */
export function nextRun(schedule: Schedule, from: Date): number {
  if (schedule.kind === "interval")
    return from.getTime() + schedule.minutes * 60_000;
  const [hours, minutes] = schedule.time.split(":").map(Number) as [
    number,
    number,
  ];
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = new Date(
      from.getFullYear(),
      from.getMonth(),
      from.getDate() + ahead,
      hours,
      minutes,
    );
    if (schedule.days.includes(day.getDay()) && day > from)
      return day.getTime();
  }
  throw new Error("The schedule has no days.");
}

export function describeSchedule(schedule: Schedule): string {
  if (schedule.kind === "interval")
    return schedule.minutes === 1
      ? "Every minute"
      : `Every ${schedule.minutes} minutes`;
  const days =
    schedule.days.length === 7
      ? "Every day"
      : schedule.days.map((d) => DAYS[d]).join(", ");
  return `${days} at ${schedule.time}`;
}
