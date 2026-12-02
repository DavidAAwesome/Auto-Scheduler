import { WEEKDAYS } from "../utils/calendar";
import { normalizeTimeZone, timeZoneChoices, timeZoneLabel } from "../utils/timeZones";
import { END_OPTIONS, START_OPTIONS, clockLabel, type DraftDay } from "../utils/weeklyHours";
import Icon from "./Icon";
import { SelectField } from "./SettingsControls";

function TimeSelect({ label, value, options, onChange, disabled }: {
  label: string; value: string; options: string[]; onChange: (value: string) => void; disabled?: boolean;
}) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option} value={option}>{clockLabel(option)}</option>)}
    </select>
  );
}

export function TimeZoneSelect({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const { common, all } = timeZoneChoices();
  const known = common.some(z => z.value === value) || all.some(z => z.value === value);
  return (
    <SelectField label="Time zone" value={value} onChange={zone => onChange(normalizeTimeZone(zone))}>
      {!known && <option value={value}>{timeZoneLabel(value)}</option>}
      <optgroup label="Common">
        {common.map(zone => <option key={zone.value} value={zone.value}>{zone.label}</option>)}
      </optgroup>
      <optgroup label="All time zones">
        {all.map(zone => <option key={zone.value} value={zone.value}>{zone.label}</option>)}
      </optgroup>
    </SelectField>
  );
}

/** One row per weekday: an on/off switch and one or more periods. Every change goes through `onChange`. */
export function WeeklyHoursEditor({ days, onChange }: { days: DraftDay[]; onChange: (days: DraftDay[]) => void }) {
  const update = (day: number, change: (row: DraftDay) => DraftDay) =>
    onChange(days.map(row => (row.day === day ? change(row) : row)));

  // Turning a day off deletes its hours; turning it back on starts from the default 9 AM – 5 PM.
  const setEnabled = (day: number, enabled: boolean) =>
    update(day, row => ({ ...row, enabled, ...(enabled ? {} : { periods: [{ start: "09:00", end: "17:00" }] }) }));
  const changePeriod = (day: number, index: number, patch: Partial<{ start: string; end: string }>) =>
    update(day, row => ({ ...row, periods: row.periods.map((period, i) => (i === index ? { ...period, ...patch } : period)) }));
  const addPeriod = (day: number) =>
    update(day, row => ({ ...row, enabled: true, periods: [...row.periods, { start: "18:00", end: "21:00" }] }));
  const removePeriod = (day: number, index: number) =>
    update(day, row => {
      const periods = row.periods.filter((_, i) => i !== index);
      return { ...row, periods: periods.length ? periods : [{ start: "09:00", end: "17:00" }], enabled: periods.length ? row.enabled : false };
    });

  return (
    <fieldset className="day-list">
      <legend className="sr-only">Weekly hours</legend>
      {days.map((row) => (
        <div className={`day-row ${row.enabled ? "" : "is-off"}`} key={row.day}>
          <label className="day-toggle">
            <input type="checkbox" role="switch" className="switch" checked={row.enabled}
              onChange={(event) => setEnabled(row.day, event.target.checked)} />
            <span>{WEEKDAYS[row.day]}</span>
          </label>
          {row.enabled ? (
            <div className="day-periods">
              {row.periods.map((period, index) => (
                <div className="period" key={`${row.day}-${index}`}>
                  <TimeSelect label={`${WEEKDAYS[row.day]} period ${index + 1} start`} value={period.start} options={START_OPTIONS}
                    onChange={(start) => changePeriod(row.day, index, { start })} />
                  <span className="period-dash" aria-hidden="true">–</span>
                  <TimeSelect label={`${WEEKDAYS[row.day]} period ${index + 1} end`} value={period.end} options={END_OPTIONS}
                    onChange={(end) => changePeriod(row.day, index, { end })} />
                  <button type="button" className="icon-button ghost small" disabled={row.periods.length === 1}
                    aria-label={`Remove period ${index + 1} on ${WEEKDAYS[row.day]}`} title="Remove period"
                    onClick={() => removePeriod(row.day, index)}>
                    <Icon name="close" size={15} />
                  </button>
                </div>
              ))}
              <button type="button" className="add-period" aria-label={`Add a period on ${WEEKDAYS[row.day]}`} onClick={() => addPeriod(row.day)}>
                <Icon name="plus" size={14} /> Add period
              </button>
            </div>
          ) : (
            <span className="day-off">Unavailable</span>
          )}
        </div>
      ))}
    </fieldset>
  );
}
