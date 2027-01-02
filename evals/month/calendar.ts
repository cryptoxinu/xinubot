import assert from 'node:assert/strict';

export const zone = 'Europe/Berlin';
const first = Temporal.PlainDate.from('2027-03-12');
export const days = Array.from({ length: 30 }, (_, i) => first.add({ days: i }));
export const local = (day: Temporal.PlainDate, hour: number) =>
  day.toPlainDateTime({ hour }).toString({ smallestUnit: 'minute' });
export const at = (day: Temporal.PlainDate, hour: number) =>
  day.toZonedDateTime({ timeZone: zone, plainTime: { hour } }).epochMilliseconds;
export const still = 12;
export const offline = 8;
export const outages = new Map([
  [3, 2],
  [16, 9],
  [24, 26],
]);
export const reminders = days.flatMap((day, i) => {
  // A still day has no due item. Two extra errands on the preceding day.
  const hours = i === still ? [] : i === still - 1 ? [10, 12, 15, 18] : [10, 18];
  return hours.map((hour) => ({
    text: i < 3 && hour === 10 ? 'Water the herbs' : 'Check delivery ' + (i + 1) + ' at ' + hour,
    at: at(day, hour),
    when: local(day, hour),
  }));
});
export interface Ring {
  text: string;
  at: number;
  heard: number;
}

export function checkRings(rings: Ring[]) {
  assert.equal(rings.length, 60, 'all reminders');
  assert.deepEqual(
    rings.map(({ text, at }) => ({ text, at })).sort((a, b) => a.at - b.at),
    reminders.map(({ text, at }) => ({ text, at })),
    'no reminder lost, changed or doubled',
  );
  for (const r of rings)
    assert.ok(
      r.heard >= r.at && r.heard - r.at <= 60000,
      r.text + ' rang ' + (r.heard - r.at) + ' ms from due',
    );
}
export function checkDays(notices: number[], urgent: number, costs: number[], bytes: number) {
  assert.equal(notices.length, 30);
  assert.ok(Math.max(...notices) <= 5, 'more than five unasked notices in a day');
  assert.ok((notices.toSorted((a, b) => a - b)[15] ?? Infinity) <= 3, 'more than three on the middle day');
  assert.ok(urgent <= 30, 'more than one urgent per day on average');
  assert.equal(costs.length, 30);
  assert.ok(Math.max(...costs) <= 300000, 'daily cost');
  assert.ok(costs.reduce((a, b) => a + b, 0) <= 6000000, 'monthly cost');
  // Test fixture ceiling, including the SQLite journal and workspaces.
  assert.ok(bytes <= 128 * 1024 * 1024, 'month grew by ' + bytes + ' bytes');
}
