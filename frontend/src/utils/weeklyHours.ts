import type { AvailableDay } from "../types/models.ts";
import { timeOptions } from "./availability.ts";
import { WEEKDAYS, clock12, parseClock } from "./calendar.ts";

/** Shared by Settings and the first-run setup screen: weekly hours, edited as "HH:MM" strings. */
export type DraftDay = {
  day: number;
  enabled: boolean;
  periods: { start: string; end: string }[];
};

export const START_OPTIONS = timeOptions(false);
export const END_OPTIONS = timeOptions(true);

export function clock(minutes: number) {
  if (minutes >= 1440) return "24:00";
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** "09:00" → "9 AM", "24:00" → "Midnight". The stored value stays 24-hour. */
export function clockLabel(value: string) {
  return value === "24:00" ? "Midnight" : clock12(parseClock(value));
}

export function toDraftDays(days: AvailableDay[]): DraftDay[] {
  return days.map((row) => ({
    day: row.day,
    enabled: row.enabled,
    periods: (row.periods.length ? row.periods : [{ start: 540, end: 1020 }]).map((period) => ({
      start: clock(period.start),
      end: clock(period.end),
    })),
  }));
}

export function fromDraftDays(days: DraftDay[]): AvailableDay[] {
  return days.map((row) => ({
    day: row.day,
    enabled: row.enabled,
    periods: row.periods.map((period) => ({
      start: parseClock(period.start),
      end: parseClock(period.end),
    })),
  }));
}

export function validateDays(days: AvailableDay[]): string | null {
  for (const day of days) {
    if (!day.enabled) continue;
    if (!day.periods.length) return "Enabled days need at least one period.";
    for (const period of day.periods) {
      if (!Number.isFinite(period.start) || !Number.isFinite(period.end) || period.end <= period.start) {
        return `${WEEKDAYS[day.day]}: each period must end after it starts.`;
      }
    }
    const ordered = [...day.periods].sort((a, b) => a.start - b.start);
    for (let index = 1; index < ordered.length; index += 1) {
      if (ordered[index].start < ordered[index - 1].end) {
        return `${WEEKDAYS[day.day]}: periods can’t overlap.`;
      }
    }
  }
  return null;
}
