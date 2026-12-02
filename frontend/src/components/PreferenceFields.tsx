import { END_OPTIONS, START_OPTIONS, clockLabel } from "../utils/weeklyHours";
import type { PreferenceDraft } from "../utils/preferenceDraft";
import { NumberField, SelectField, Switch } from "./SettingsControls";

export function PreferenceFields({ value, onChange, hints = false }: {
  value: PreferenceDraft; onChange: (value: PreferenceDraft) => void; hints?: boolean;
}) {
  const set = <K extends keyof PreferenceDraft>(key: K) => (next: PreferenceDraft[K]) => onChange({ ...value, [key]: next });
  return (
    <>
      <div className="settings-grid three">
        <NumberField label="Focus length" unit="minutes" min={10} max={240} value={value.focus} onChange={set("focus")}
          hint={hints ? "The longest stretch of work before a break." : undefined} />
        <NumberField label="Break length" unit="minutes" min={5} max={120} value={value.rest} onChange={set("rest")}
          hint={hints ? "The rest between work sessions." : undefined} />
        <NumberField label="Daily task limit" unit="hours" min={0.25} max={24} step={0.25} value={value.daily} onChange={set("daily")}
          hint={hints ? "The most task work planned on one day." : undefined} />
      </div>
      <Switch label="Protect a lunch break" description={hints ? "No work is planned during lunch." : undefined}
        checked={value.lunchOn} onChange={set("lunchOn")} />
      {value.lunchOn && (
        <div className="settings-grid two lunch-times">
          <SelectField label="Lunch starts" value={value.lunchStart} onChange={set("lunchStart")}>
            {START_OPTIONS.map(o => <option key={o} value={o}>{clockLabel(o)}</option>)}
          </SelectField>
          <SelectField label="Lunch ends" value={value.lunchEnd} onChange={set("lunchEnd")}>
            {END_OPTIONS.map(o => <option key={o} value={o}>{clockLabel(o)}</option>)}
          </SelectField>
        </div>
      )}
    </>
  );
}
