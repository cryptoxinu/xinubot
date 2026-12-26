import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserAct } from '../../src/browser/classify.ts';
import { refuseUnclear } from '../../src/tools/browser/payload.ts';

const of = (is: string) => ({ target: { class: is } });
const isUnknown = (e: unknown): boolean =>
  (e as { details?: { applied?: unknown } }).details?.applied === 'unknown';
const click: BrowserAct = { kind: 'click', ref: 'e1' };
const type: BrowserAct = { kind: 'type', ref: 'e1', text: 'dry coats' };

test('act.unclear: of an approved press without an answer nobody says "done", also when it is a link', () => {
  const presses: BrowserAct[] = [
    click,
    { kind: 'key', key: 'Enter', ref: 'e1' },
    { kind: 'hover', ref: 'e1' },
  ];
  for (const act of presses)
    for (const is of ['read', 'write', 'unclassified'])
      assert.throws(() => refuseUnclear('unverified', act, of(is)), isUnknown, `${act.kind} ${is}`);
  assert.throws(() => refuseUnclear('unverified', type, of('write')), isUnknown);
  // A text stands in its field, and what the page answered is known.
  assert.doesNotThrow(() => refuseUnclear('unverified', type, of('read')));
  assert.doesNotThrow(() =>
    refuseUnclear('unverified', { kind: 'select', ref: 'e1', values: ['a'] }, of('read')),
  );
  assert.doesNotThrow(() => refuseUnclear('navigated', click, of('write')));
  assert.doesNotThrow(() => refuseUnclear('unverified', click, undefined));
});
