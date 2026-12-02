import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromDraftDays, toDraftDays, validateDays } from '../src/utils/weeklyHours.ts';
import { fromPreferenceDraft, preferencesError, toPreferenceDraft } from '../src/utils/preferenceDraft.ts';

const DEFAULTS = { focusMinutes: 50, breakMinutes: 10, maxDailyWorkMinutes: 240, lunch: null };

test('weekly hours round-trip between minutes and the clock strings the editor shows', () => {
  const days = [{ day: 0, enabled: true, periods: [{ start: 540, end: 1020 }, { start: 1080, end: 1440 }] }];
  const draft = toDraftDays(days);
  assert.deepEqual(draft[0].periods, [{ start: '09:00', end: '17:00' }, { start: '18:00', end: '24:00' }]);
  assert.deepEqual(fromDraftDays(draft), days);
});

test('weekly hours reject backwards and overlapping periods on days that are on', () => {
  assert.match(validateDays([{ day: 2, enabled: true, periods: [{ start: 600, end: 540 }] }])!, /Wednesday: each period must end after it starts/);
  assert.match(validateDays([{ day: 0, enabled: true, periods: [{ start: 540, end: 720 }, { start: 600, end: 800 }] }])!, /Monday: periods can’t overlap/);
  assert.equal(validateDays([{ day: 0, enabled: false, periods: [{ start: 600, end: 540 }] }]), null);
});

test('focus and break settings round-trip and keep the server limits', () => {
  const draft = toPreferenceDraft({ ...DEFAULTS, lunch: { start: 720, end: 780 } });
  assert.deepEqual(draft, { focus: '50', rest: '10', daily: '4', lunchOn: true, lunchStart: '12:00', lunchEnd: '13:00' });
  assert.deepEqual(fromPreferenceDraft(draft), { ...DEFAULTS, lunch: { start: 720, end: 780 } });
  assert.equal(preferencesError(DEFAULTS), null);
  assert.match(preferencesError(fromPreferenceDraft({ ...draft, focus: '' }))!, /Focus length/);
  assert.match(preferencesError({ ...DEFAULTS, breakMinutes: 2 })!, /Break length/);
  assert.match(preferencesError({ ...DEFAULTS, maxDailyWorkMinutes: 0 })!, /Daily task limit/);
  assert.match(preferencesError({ ...DEFAULTS, lunch: { start: 780, end: 720 } })!, /Lunch must end/);
});
