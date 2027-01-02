import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiffLine } from '../../src/documents/edits.ts';
import type { EditAsk } from '../../src/documents/editor.ts';
import type { OnlineEditAsk } from '../../src/documents/online/asks.ts';
import { takesAway } from '../../src/documents/takes-away.ts';
import { isTrash } from '../../src/policy/trash.ts';
import { lossIn } from '../../src/tools/files/loss.ts';

// Whether something of the owner is gone after a write is read from what stood there and what stands there then.

test('loss.text: what is taken out or emptied is gone, what is changed is not, and the rest nobody can tell', () => {
  const rows: [string, string, boolean | undefined][] = [
    ['', 'a', false],
    ['a\nb\nc', 'a\nb\nc\nd', false],
    ['a\nb\nc', 'c\n\na\nb', false],
    ['a\nb\nc', 'a\nB\nc', false],
    ['a', 'something else', false],
    ['a\nb\nc', 'a\nc', true],
    ['a\nb\nc', ' \n', true],
    ['a\na', 'a', true],
    ['a\nb\nc', 'a\nB and C', undefined],
    ['a\nb\nc', 'x\ny\nz', undefined],
  ];
  for (const [before, after, is] of rows)
    assert.equal(lossIn(before, after), is, JSON.stringify([before, after]));
});

const line = (ref: string, before: string, after: string): DiffLine => ({
  sheet: 'Data',
  ref,
  before,
  after,
});
const cells = (changes: Extract<EditAsk, { op: 'cells' }>['changes'], lines: DiffLine[] = []): boolean =>
  takesAway({ op: 'cells', path: 'a.xlsx', baseTag: '', changes, isCopy: false }, lines);
test('loss.tables: rows that go and cells that are emptied, by whatever operation', () => {
  const rows = (kind: 'insert_rows' | 'delete_rows'): boolean =>
    takesAway(
      {
        ...{ op: 'online', given: {}, baseTag: '' },
        changes: [{ op: 'structure', kind, sheet: 'Data', at: '3' }],
      } as unknown as OnlineEditAsk,
      [],
    );
  assert.deepEqual([rows('insert_rows'), rows('delete_rows')], [false, true]);
  const table = 'Data!A1:B4';
  const sort = [{ field: 'Day', dir: 'asc' as const }];
  const remove = [{ field: 'State', op: 'eq' as const, value: 'paid' }];
  assert.equal(cells([{ op: 'arrange', table, sort }]), false);
  assert.equal(cells([{ op: 'arrange', table, sort, remove }]), true);
  assert.equal(cells([{ op: 'append', table, rows: [{ Day: null }] }]), false);
  const set = (value: null | string) =>
    cells([{ op: 'set', sheet: 'Data', cells: [{ ref: 'A2', value }] }], [line('A2', 'Tea', value ?? '')]);
  assert.deepEqual([set('Coffee'), set(''), set(null)], [false, true, true]);
  // Nothing stood there.
  assert.equal(
    cells([{ op: 'set', sheet: 'Data', cells: [{ ref: 'A9', value: null }] }], [line('A9', '', '')]),
    false,
  );
});

test('loss.places: a Trash by its name on any disk or service, and no folder that is only called like one', () => {
  for (const place of [
    ...[
      '/disk/.Trash/a.txt',
      '/disk/.Trashes/501/a.txt',
      '~/.local/share/Trash/files',
      'C:\\$Recycle.Bin\\a',
    ],
    ...['Trash', 'TRASH', 'bin', '[Gmail]/Bin', '[Google Mail]/Trash', 'Deleted Items', 'deleteditems'],
    ...['Papierkorb', 'Corbeille', 'Gelöschte Elemente', 'My%20Drive/Trash'],
  ])
    assert.ok(isTrash(place), place);
  for (const place of ['/disk/bin/run', '/disk/Trash talk/a.txt', 'Cabinet', 'trash.txt', 'Archive', '/'])
    assert.ok(!isTrash(place), place);
});
