import { useEffect, useRef, useState, type FormEvent } from "react";
import Icon from "../components/Icon";
import { TimeZoneSelect, WeeklyHoursEditor } from "../components/AvailabilityFields";
import { PreferenceFields } from "../components/PreferenceFields";
import { fromDraftDays, toDraftDays, validateDays, type DraftDay } from "../utils/weeklyHours";
import { fromPreferenceDraft, preferencesError, toPreferenceDraft, type PreferenceDraft } from "../utils/preferenceDraft";
import { useWorkspace } from "../hooks/useWorkspace";
import { authSession, useAuth } from "../services/authSession";
import { workspaceService } from "../services/workspace";
import type { AvailableDay } from "../types/models";
import { normalizeAvailability } from "../utils/availability";
import { normalizeTimeZone } from "../utils/timeZones";
import "./Planning.css";

type Step = "hours" | "pacing";

const week = (enabled: (day: number) => boolean, start: string, end: string): DraftDay[] =>
  Array.from({ length: 7 }, (_, day) => ({ day, enabled: enabled(day), periods: [{ start, end }] }));

/** One-click starting points; every day stays editable below. */
const PRESETS: { label: string; days: () => DraftDay[] }[] = [
  { label: "Weekdays, 9 AM – 5 PM", days: () => week(day => day < 5, "09:00", "17:00") },
  { label: "Every day, 9 AM – 9 PM", days: () => week(() => true, "09:00", "21:00") },
  { label: "Weekday evenings and weekends", days: () => week(() => true, "18:00", "22:00").map(row => (row.day >= 5 ? { ...row, periods: [{ start: "10:00", end: "18:00" }] } : row)) },
];

function weeklyHours(days: AvailableDay[]) {
  const minutes = days.filter(d => d.enabled).flatMap(d => d.periods).reduce((sum, p) => sum + Math.max(0, p.end - p.start), 0);
  return Math.round((minutes / 60) * 10) / 10;
}

function hoursLabel(hours: number) {
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

/** What the pacing settings mean for a real task, in one sentence. */
function pacingExample(draft: PreferenceDraft) {
  const prefs = fromPreferenceDraft(draft);
  if (preferencesError(prefs)) return null;
  const sessions = Math.ceil(180 / prefs.focusMinutes);
  return `For example, a 3-hour task becomes ${sessions === 1 ? "one session" : `${sessions} sessions of up to ${prefs.focusMinutes} minutes with ${prefs.breakMinutes}-minute breaks between them`}, and no day gets more than ${hoursLabel(prefs.maxDailyWorkMinutes / 60)} of task work.`;
}

/**
 * First-run setup for a new account: working hours, then focus & breaks. The app opens once both are saved and
 * the server marks setup complete. Everything here can be changed later in Settings.
 */
export default function Setup() {
  const { user } = useAuth();
  const { availability, preferences } = useWorkspace();
  const seed = normalizeAvailability(availability!);
  const [step, setStep] = useState<Step>("hours");
  // A brand-new account has no days on, so start from the most common pattern instead of an empty week.
  const [days, setDays] = useState<DraftDay[]>(() => (seed.days.some(d => d.enabled) ? toDraftDays(seed.days) : PRESETS[0].days()));
  const [timeZone, setTimeZone] = useState(() => normalizeTimeZone(seed.timeZone));
  const [pacing, setPacing] = useState(() => toPreferenceDraft(preferences));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);

  // Move focus to the new step's heading so keyboard and screen-reader users land at its start.
  useEffect(() => {
    if (firstStep.current) { firstStep.current = false; return; }
    heading.current?.focus();
    window.scrollTo({ top: 0 });
  }, [step]);

  const available = fromDraftDays(days);
  const total = weeklyHours(available);
  const openDays = available.filter(d => d.enabled).length;

  function edit<T>(setter: (value: T) => void) {
    return (value: T) => { setter(value); setError(""); };
  }

  async function saveHours(event: FormEvent) {
    event.preventDefault();
    if (!openDays) return setError("Turn on at least one day so AutoPlan has time to plan your work.");
    const issue = validateDays(available);
    if (issue) return setError(issue);
    setBusy(true); setError("");
    try {
      const live = workspaceService.getSnapshot().availability ?? seed;
      await workspaceService.saveAvailability(normalizeAvailability({ ...live, days: available, timeZone: normalizeTimeZone(timeZone) }));
      setStep("pacing");
    } catch (e) {
      setError((e as Error).message || "Couldn’t save your hours. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function finish(event: FormEvent) {
    event.preventDefault();
    const prefs = fromPreferenceDraft(pacing);
    const issue = preferencesError(prefs);
    if (issue) return setError(issue);
    setBusy(true); setError("");
    try {
      await workspaceService.savePreferences(prefs);
      await authSession.completeSetup();  // the app opens as soon as this is confirmed
      window.location.replace("#/home");
    } catch (e) {
      setError((e as Error).message || "Couldn’t finish setup. Try again.");
      setBusy(false);
    }
  }

  const firstName = user?.name.split(" ")[0] ?? "";
  const example = pacingExample(pacing);

  return (
    <div className="setup-page">
      <header className="setup-top">
        <span className="brand"><span className="brand-mark" aria-hidden="true">✦</span> AutoPlan</span>
        <button type="button" className="button ghost small" onClick={() => void authSession.logout()}>Log out</button>
      </header>

      <main id="main-content" className="setup-main" tabIndex={-1}>
        <div className="setup-intro">
          <p className="eyebrow">WELCOME{firstName ? `, ${firstName.toUpperCase()}` : ""}</p>
          <h1>Let’s set up how you plan.</h1>
          <p className="muted">Two quick steps. AutoPlan uses these to place your work, and you can change them any time in Settings.</p>
        </div>

        <ol className="setup-steps" aria-label="Setup steps">
          <li className={step === "hours" ? "is-current" : "is-done"} aria-current={step === "hours" ? "step" : undefined}>
            <span className="setup-step-mark" aria-hidden="true">{step === "hours" ? "1" : <Icon name="check" size={13} />}</span>
            Availability
          </li>
          <li className={step === "pacing" ? "is-current" : ""} aria-current={step === "pacing" ? "step" : undefined}>
            <span className="setup-step-mark" aria-hidden="true">2</span>
            Focus &amp; breaks
          </li>
        </ol>

        {step === "hours" ? (
          <form className="settings-card setup-card" onSubmit={saveHours} aria-labelledby="setup-heading" noValidate>
            <header className="settings-card-head">
              <h2 id="setup-heading" ref={heading} tabIndex={-1}>When can you work?</h2>
              <p className="muted small">AutoPlan only plans task work inside these hours. Classes and meetings you add later are worked around.</p>
            </header>
            <div className="settings-grid two">
              <TimeZoneSelect value={timeZone} onChange={edit(setTimeZone)} />
            </div>
            <div className="setup-presets" role="group" aria-label="Start from">
              <span className="muted small">Start from:</span>
              {PRESETS.map(preset => (
                <button key={preset.label} type="button" className="chip" onClick={() => { setDays(preset.days()); setError(""); }}>{preset.label}</button>
              ))}
            </div>
            <WeeklyHoursEditor days={days} onChange={edit(setDays)} />
            <div className="setup-footer">
              <p className="setup-summary muted small" aria-live="polite">
                {openDays ? `${openDays} day${openDays === 1 ? "" : "s"} · ${hoursLabel(total)} a week` : "No days turned on yet"}
              </p>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="button" type="submit" disabled={busy} aria-busy={busy || undefined}>
                {busy ? <><span className="spinner" aria-hidden="true" /> Saving…</> : <>Continue <Icon name="chevronRight" size={15} /></>}
              </button>
            </div>
          </form>
        ) : (
          <form className="settings-card setup-card" onSubmit={finish} aria-labelledby="setup-heading" noValidate>
            <header className="settings-card-head">
              <h2 id="setup-heading" ref={heading} tabIndex={-1}>How do you like to work?</h2>
              <p className="muted small">AutoPlan splits long tasks into focused sessions and plans breaks between them.</p>
            </header>
            <PreferenceFields value={pacing} onChange={edit(setPacing)} hints />
            {example && <p className="setup-example"><Icon name="assistant" size={15} /> {example}</p>}
            <div className="setup-footer">
              {error && <p className="form-error" role="alert">{error}</p>}
              <button type="button" className="button secondary" disabled={busy} onClick={() => { setStep("hours"); setError(""); }}>Back</button>
              <button className="button" type="submit" disabled={busy} aria-busy={busy || undefined}>
                {busy ? <><span className="spinner" aria-hidden="true" /> Finishing…</> : "Finish setup"}
              </button>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}
