import type { SchedulePreferences } from "../types/models.ts";
import { parseClock } from "./calendar.ts";
import { clock } from "./weeklyHours.ts";

/** Focus & breaks as typed: strings, so a half-typed number isn't rewritten while the user edits. */
export interface PreferenceDraft {
  focus: string;
  rest: string;
  daily: string;
  lunchOn: boolean;
  lunchStart: string;
  lunchEnd: string;
}

export function toPreferenceDraft(prefs: SchedulePreferences): PreferenceDraft {
  return {
    focus: String(prefs.focusMinutes),
    rest: String(prefs.breakMinutes),
    daily: String(prefs.maxDailyWorkMinutes / 60),
    lunchOn: prefs.lunch !== null,
    lunchStart: clock(prefs.lunch?.start ?? 720),
    lunchEnd: clock(prefs.lunch?.end ?? 780),
  };
}

const asNumber = (value: string) => (value.trim() === "" ? NaN : Number(value));

export function fromPreferenceDraft(draft: PreferenceDraft): SchedulePreferences {
  return {
    focusMinutes: asNumber(draft.focus),
    breakMinutes: asNumber(draft.rest),
    maxDailyWorkMinutes: Math.round(asNumber(draft.daily) * 60),
    lunch: draft.lunchOn ? { start: parseClock(draft.lunchStart), end: parseClock(draft.lunchEnd) } : null,
  };
}

/** The same limits the server enforces, worded for the form. */
export function preferencesError({ focusMinutes, breakMinutes, maxDailyWorkMinutes, lunch }: SchedulePreferences): string | null {
  if (!Number.isInteger(focusMinutes) || focusMinutes < 10 || focusMinutes > 240) return "Focus length must be 10 to 240 minutes.";
  if (!Number.isInteger(breakMinutes) || breakMinutes < 5 || breakMinutes > 120) return "Break length must be 5 to 120 minutes.";
  if (!Number.isFinite(maxDailyWorkMinutes) || maxDailyWorkMinutes < 15 || maxDailyWorkMinutes > 1440) return "Daily task limit must be 0.25 to 24 hours.";
  if (lunch && !(lunch.end > lunch.start)) return "Lunch must end after it starts.";
  return null;
}
