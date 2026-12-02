import { useMemo, useState, type FormEvent } from "react";
import ScreenHeading from "../components/ScreenHeading";
import ClearDataDialog from "../components/ClearDataDialog";
import type { ClearedCounts } from "../services/workspaceStore";
import Icon from "../components/Icon";
import { SaveBar, SelectField, SettingsSection, Switch } from "../components/SettingsControls";
import { TimeZoneSelect, WeeklyHoursEditor } from "../components/AvailabilityFields";
import { PreferenceFields } from "../components/PreferenceFields";
import { fromDraftDays, toDraftDays, validateDays, type DraftDay } from "../utils/weeklyHours";
import { fromPreferenceDraft, preferencesError, toPreferenceDraft } from "../utils/preferenceDraft";
import { useWorkspace } from "../hooks/useWorkspace";
import { useSaveStatus } from "../hooks/useSaveStatus";
import { workspaceService } from "../services/workspace";
import { ABOUT_ME_MAX, type AIProfile, type AssistantTone, type Availability, type AvailableDay, type ReplyStyle, type SchedulePreferences } from "../types/models";
import { cloneDays, emptyWeekDays, mondayOf, normalizeAvailability, upsertWeekOverride, weekLabel } from "../utils/availability";
import { dateInZone } from "../utils/calendar";
import { normalizeTimeZone } from "../utils/timeZones";
import { REMINDER_LEADS, leadLabel } from "../utils/reminders";
import { notificationState, requestNotifications, type NotificationState } from "../hooks/useReminders";
import "./Planning.css";

/** Weekly hours are wall-clock times in the account timezone, which is chosen here and nowhere else. */
function AvailabilityForm({ initial }: { initial: Availability }) {
  const seed = useMemo(() => normalizeAvailability(initial), [initial]);
  const [saved, setSaved] = useState(seed);
  const [activeWeek, setActiveWeek] = useState<"default" | string>("default");
  const [defaultDays, setDefaultDays] = useState(() => cloneDays(seed.days));
  const [overrides, setOverrides] = useState(() =>
    seed.weekOverrides.map((week) => ({
      weekStart: week.weekStart,
      days: cloneDays(week.days),
    })),
  );
  const [draftDays, setDraftDays] = useState<DraftDay[]>(() =>
    toDraftDays(seed.days),
  );
  const [timeZone, setTimeZone] = useState(normalizeTimeZone(seed.timeZone));
  const today = dateInZone(timeZone);
  const [addWeekDate, setAddWeekDate] = useState(today);
  const [notice, setNotice] = useState("");
  const save = useSaveStatus();

  const current = useMemo(() => {
    const days = fromDraftDays(draftDays);
    return normalizeAvailability({
      days: activeWeek === "default" ? days : defaultDays,
      weekOverrides: activeWeek === "default" ? overrides : upsertWeekOverride(overrides, activeWeek, days),
      timeZone: normalizeTimeZone(timeZone),
      // Reminders have their own section and Save button; keep whatever is saved for them.
      reminders: saved.reminders,
      reminderMinutes: saved.reminderMinutes,
    });
  }, [draftDays, activeWeek, defaultDays, overrides, timeZone, saved.reminders, saved.reminderMinutes]);
  const dirty = JSON.stringify(current) !== JSON.stringify(saved);
  const zoneChanged = normalizeTimeZone(timeZone) !== saved.timeZone;

  function edited() {
    save.edited();
    setNotice("");
  }

  function persistDraft():
    | { defaultDays: AvailableDay[]; overrides: typeof overrides }
    | null {
    const days = fromDraftDays(draftDays);
    const issue = validateDays(days);
    if (issue) {
      save.fail(issue);
      return null;
    }
    const nextDefault = activeWeek === "default" ? days : defaultDays;
    const nextOverrides =
      activeWeek === "default"
        ? overrides
        : upsertWeekOverride(overrides, activeWeek, days);
    setDefaultDays(nextDefault);
    setOverrides(nextOverrides);
    return { defaultDays: nextDefault, overrides: nextOverrides };
  }

  function loadWeek(next: "default" | string) {
    const persisted = persistDraft();
    if (!persisted) return;
    if (next === "default") {
      setDraftDays(toDraftDays(persisted.defaultDays));
    } else {
      const source = persisted.overrides.find((week) => week.weekStart === next)?.days;
      setDraftDays(toDraftDays(source ?? emptyWeekDays()));
    }
    setActiveWeek(next);
    setNotice("");
  }

  function addWeek() {
    const persisted = persistDraft();
    if (!persisted) return;
    const monday = mondayOf(addWeekDate);
    const nextOverrides = persisted.overrides.some(
      (week) => week.weekStart === monday,
    )
      ? persisted.overrides
      : upsertWeekOverride(
          persisted.overrides,
          monday,
          cloneDays(persisted.defaultDays),
        );
    setOverrides(nextOverrides);
    setDraftDays(
      toDraftDays(
        nextOverrides.find((week) => week.weekStart === monday)?.days ??
          persisted.defaultDays,
      ),
    );
    setActiveWeek(monday);
    edited();
    setNotice(`Editing ${weekLabel(monday)} only.`);
  }

  function removeActiveWeek() {
    if (activeWeek === "default") return;
    setOverrides((weeks) =>
      weeks.filter((week) => week.weekStart !== activeWeek),
    );
    setDraftDays(toDraftDays(defaultDays));
    setActiveWeek("default");
    edited();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const issue = validateDays(fromDraftDays(draftDays));
    if (issue) return save.fail(issue);
    await save.run(async () => {
      // Send the latest saved reminder settings, in case they were saved in their own section since this form loaded.
      const live = workspaceService.getSnapshot().availability;
      const result = normalizeAvailability(await workspaceService.saveAvailability(
        live ? { ...current, reminders: live.reminders, reminderMinutes: live.reminderMinutes } : current,
      ));
      setSaved(result);
      setDefaultDays(cloneDays(result.days));
      setOverrides(result.weekOverrides.map((week) => ({ weekStart: week.weekStart, days: cloneDays(week.days) })));
      const shown = activeWeek === "default" ? result.days : result.weekOverrides.find((week) => week.weekStart === activeWeek)?.days;
      setDraftDays(toDraftDays(shown ?? emptyWeekDays()));
      setTimeZone(normalizeTimeZone(result.timeZone));
      setNotice("");
    });
  }

  return (
    <SettingsSection title="Availability" description="When the scheduler may plan work." onSubmit={submit}>
      <div className="settings-grid two">
        <TimeZoneSelect value={normalizeTimeZone(timeZone)} onChange={zone => { setTimeZone(zone); edited(); }} />
      </div>
      {zoneChanged && <p className="field-hint zone-hint">Events keep their actual times and show in the new time zone.</p>}

      <div className="week-tools">
        <div className="week-chips" role="group" aria-label="Week to edit">
          <button
            type="button"
            className={activeWeek === "default" ? "is-active" : ""}
            aria-pressed={activeWeek === "default"}
            onClick={() => loadWeek("default")}
          >
            Every week
          </button>
          {overrides.map((week) => (
            <button
              key={week.weekStart}
              type="button"
              className={activeWeek === week.weekStart ? "is-active" : ""}
              aria-pressed={activeWeek === week.weekStart}
              onClick={() => loadWeek(week.weekStart)}
            >
              {weekLabel(week.weekStart)}
            </button>
          ))}
        </div>
        <div className="week-add">
          <label className="sr-only" htmlFor="add-week-date">Week to customize</label>
          <input
            id="add-week-date"
            type="date"
            value={addWeekDate}
            onChange={(event) => setAddWeekDate(event.target.value || today)}
          />
          <button type="button" className="button secondary small" onClick={addWeek}>
            Customize week
          </button>
          {activeWeek !== "default" && (
            <button type="button" className="button ghost small" onClick={removeActiveWeek}>
              Use usual hours
            </button>
          )}
        </div>
      </div>
      {notice && <p className="field-hint">{notice}</p>}

      <WeeklyHoursEditor days={draftDays} onChange={days => { setDraftDays(days); edited(); }} />

      <SaveBar status={save.status} error={save.error} dirty={dirty} label="Save availability" />
    </SettingsSection>
  );
}

/** Saved with availability on the server, but edited and saved here on its own. */
function ReminderForm({ initial }: { initial: Availability }) {
  const [saved, setSaved] = useState({ reminders: initial.reminders, reminderMinutes: initial.reminderMinutes });
  const [reminders, setReminders] = useState(saved.reminders);
  const [reminderMinutes, setReminderMinutes] = useState(saved.reminderMinutes);
  const [permission, setPermission] = useState(notificationState);
  const save = useSaveStatus();
  const dirty = reminders !== saved.reminders || reminderMinutes !== saved.reminderMinutes;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const live = workspaceService.getSnapshot().availability;
    if (!live) return save.fail("Your settings are still loading. Try again in a moment.");
    await save.run(async () => {
      // Only the reminder fields change; hours and time zone stay as last saved.
      const result = await workspaceService.saveAvailability({ ...live, reminders, reminderMinutes });
      setSaved({ reminders: result.reminders, reminderMinutes: result.reminderMinutes });
    });
  }

  return (
    <SettingsSection title="Reminders" description="When AutoPlan reminds you about what's coming up." onSubmit={submit}>
      <Switch
        label="Reminders"
        description="Before work sessions and events, and on the day a task is due."
        checked={reminders}
        onChange={(on) => {
          setReminders(on);
          save.edited();
          // Ask while handling the click; browsers ignore permission requests made later.
          if (on) void requestNotifications().then(setPermission);
        }}
      />
      {reminders && (
        <div className="settings-grid two">
          <SelectField
            label="Remind me"
            value={String(reminderMinutes)}
            onChange={value => { setReminderMinutes(Number(value)); save.edited(); }}
            hint={permissionHint(permission)}
          >
            {REMINDER_LEADS.map(minutes => <option key={minutes} value={minutes}>{minutes ? leadLabel(minutes) : "When it starts"}</option>)}
          </SelectField>
        </div>
      )}
      <SaveBar status={save.status} error={save.error} dirty={dirty} label="Save reminders" />
    </SettingsSection>
  );
}

function permissionHint(permission: NotificationState) {
  if (permission === "granted") return "You'll also get system notifications while AutoPlan is open in a tab.";
  if (permission === "denied") return "Notifications are blocked for this site, so reminders show inside AutoPlan only. Allow them in your browser's site settings to get them in the background.";
  if (permission === "unsupported") return "This browser can't show system notifications, so reminders show inside AutoPlan only.";
  return "Reminders show inside AutoPlan. Allow notifications when your browser asks to get them in the background too.";
}

/** Focus length, break length, daily cap and an optional protected lunch. The scheduler and validator both use these. */
function PreferencesForm({ initial }: { initial: SchedulePreferences }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => toPreferenceDraft(initial));
  const save = useSaveStatus();
  const current = fromPreferenceDraft(draft);
  const dirty = JSON.stringify(current) !== JSON.stringify({ ...saved, lunch: saved.lunch ? { start: saved.lunch.start, end: saved.lunch.end } : null });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const issue = preferencesError(current);
    if (issue) return save.fail(issue);
    await save.run(async () => {
      await workspaceService.savePreferences(current);
      setSaved(current);
    });
  }

  return (
    <SettingsSection title="Focus & breaks" description="How the scheduler paces your work." onSubmit={submit}>
      <PreferenceFields value={draft} onChange={next => { setDraft(next); save.edited(); }} />
      <SaveBar status={save.status} error={save.error} dirty={dirty} label="Save focus & breaks" />
    </SettingsSection>
  );
}

const REPLY_STYLES: { value: ReplyStyle; label: string; hint: string }[] = [
  { value: "concise", label: "Concise", hint: "1–3 short sentences" },
  { value: "balanced", label: "Balanced", hint: "Short, with a list when it helps" },
  { value: "detailed", label: "Detailed", hint: "Fuller explanations with reasons" },
];
const TONES: { value: AssistantTone; label: string }[] = [
  { value: "friendly", label: "Friendly" },
  { value: "professional", label: "Professional" },
  { value: "motivating", label: "Motivating" },
];

/** How the AI assistant talks to you. Changes wording only; the scheduler never reads these. */
function AIProfileForm({ initial }: { initial: AIProfile }) {
  const [saved, setSaved] = useState(initial);
  const [replyStyle, setReplyStyle] = useState<ReplyStyle>(initial.replyStyle);
  const [tone, setTone] = useState<AssistantTone>(initial.tone);
  const [aboutMe, setAboutMe] = useState(initial.aboutMe);
  const save = useSaveStatus();
  const dirty = replyStyle !== saved.replyStyle || tone !== saved.tone || aboutMe.trim() !== saved.aboutMe;
  const nearLimit = aboutMe.length > ABOUT_ME_MAX * 0.9;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (aboutMe.length > ABOUT_ME_MAX) return save.fail(`Keep “About me” under ${ABOUT_ME_MAX} characters.`);
    const next = { replyStyle, tone, aboutMe: aboutMe.trim() };
    await save.run(async () => {
      await workspaceService.saveAIProfile(next);
      setSaved(next);
      setAboutMe(next.aboutMe);
    });
  }

  return (
    <SettingsSection title="Assistant" description="How the assistant talks to you." onSubmit={submit}>
      <div className="settings-grid two">
        <SelectField label="Reply style" value={replyStyle} hint={REPLY_STYLES.find(o => o.value === replyStyle)?.hint}
          onChange={value => { setReplyStyle(value as ReplyStyle); save.edited(); }}>
          {REPLY_STYLES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </SelectField>
        <SelectField label="Tone" value={tone} onChange={value => { setTone(value as AssistantTone); save.edited(); }}>
          {TONES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </SelectField>
      </div>
      <div className="field">
        <label htmlFor="about-me">About me</label>
        <div className="textarea-wrap">
          <textarea id="about-me" rows={4} maxLength={ABOUT_ME_MAX} value={aboutMe} aria-describedby="about-me-count"
            placeholder="e.g. Grad student. I focus best at night. Classes Tue/Thu afternoons."
            onChange={e => { setAboutMe(e.target.value); save.edited(); }} />
          <span id="about-me-count" className={`char-count ${nearLimit ? "is-near" : ""}`}>
            {aboutMe.length}/{ABOUT_ME_MAX}<span className="sr-only"> characters</span>
          </span>
        </div>
      </div>
      <SaveBar status={save.status} error={save.error} dirty={dirty} label="Save assistant" />
    </SettingsSection>
  );
}

/** Start over: delete every task, event and session (and so the analytics), keeping the account and settings. */
function DataSection() {
  const { tasks, events, sessions } = useWorkspace();
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<ClearedCounts | null>(null);
  const empty = !tasks.length && !events.length && !sessions.length;
  return (
    <section className="settings-card" aria-labelledby="data-title">
      <header className="settings-card-head">
        <h2 id="data-title">Your data</h2>
        <p className="muted small">Start fresh without deleting your account.</p>
      </header>
      <div className="danger-zone">
        <div>
          <h3>Delete all tasks, events and analytics</h3>
          <p className="muted small">Removes every task, planned session, break and event, and resets your analytics. Your settings stay.</p>
        </div>
        <button type="button" className="button danger-outline" disabled={empty} title={empty ? "There is nothing to delete" : undefined} onClick={() => setConfirming(true)}>
          <Icon name="trash" size={15} /> Delete all data
        </button>
      </div>
      {done && (
        <p className="clear-done" role="status"><Icon name="check" size={15} />
          Deleted {done.tasks} task{done.tasks === 1 ? "" : "s"}, {done.sessions} session{done.sessions === 1 ? "" : "s"} and {done.events} event{done.events === 1 ? "" : "s"}.
        </p>
      )}
      {confirming && <ClearDataDialog onClose={() => setConfirming(false)} onCleared={setDone} />}
    </section>
  );
}

export default function Settings() {
  const { availability, preferences, aiProfile } = useWorkspace();
  return (
    <div className="settings-page">
      <ScreenHeading eyebrow="SETTINGS" title="Planning, on your terms." />
      {availability && <AvailabilityForm initial={normalizeAvailability(availability)} />}
      {availability && <ReminderForm initial={normalizeAvailability(availability)} />}
      <PreferencesForm initial={preferences} />
      <AIProfileForm initial={aiProfile} />
      <DataSection />
    </div>
  );
}
