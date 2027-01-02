import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { checkView } from '../../src/views/check.ts';
import { context, viewOf } from './support.ts';

/** The minutes booked by these events, as they are drawn once the names of their fields are read. */
function booked(...events: object[]): unknown {
  const raw = viewOf([
    { type: 'stat', id: 'sum', label: 'Booked', value: { rule: 'booked', of: 'plan' } },
    { type: 'timeline', id: 'plan', title: 'Plan', events: events.map((e) => ({ title: 'Shift', ...e })) },
  ]);
  const { view, faults } = checkView(JSON.parse(JSON.stringify(raw)) as Json, context());
  assert.deepEqual(faults, []);
  const [sum] = view?.blocks ?? [];
  return sum?.type === 'stat' && typeof sum.value === 'object' ? sum.value.result : undefined;
}
const date = '2027-03-11';

test('view.overnight: an event with one date and an earlier end goes on after midnight', () => {
  assert.equal(booked({ date, time: '23:30–00:30' }), 60);
  assert.equal(booked({ date, start: '23:30', end: '0:30' }), 60);
  assert.equal(booked({ date, time: '22:00–06:00' }, { date: '2027-03-12', time: '05:00–07:00' }), 540);
});

test('view.overnight: one that ends on its day, and one without a date, are counted as before', () => {
  assert.equal(booked({ date, time: '9:30–10:15' }), 45);
  assert.equal(booked({ time: '23:30–00:30' }), 60);
  assert.equal(booked({ at: '2027-03-11T23:30', until: '2027-03-12T00:30' }), 60);
});
