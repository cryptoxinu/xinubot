import '../../../daemon/test/support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Manifest, digestOf } from '../../../daemon/src/access/manifest.ts';
import { PRESENT } from '../../../daemon/src/access/rows.ts';
import { ROOT } from '../../src/lib.ts';
import { type Checked, faultsOf, installedNamespaces, manifestAt } from '../../src/manifest-check.ts';

const real = manifestAt(ROOT);
/** The real thing with a change, which has its file as the command writes it. */
const withPresent = (present: Manifest, more: Partial<Checked> = {}): Checked => ({
  ...{ ...real, present, files: new Map([[digestOf(present), present]]), ...more },
});
const first = PRESENT.on.find((row) => row.rowId === 'talk.ask');
assert.ok(first?.kind === 'operation');
const others = PRESENT.on.filter((row) => row !== first);

test('manifest.complete: the daemon as it ships', () => {
  assert.deepEqual(faultsOf(real), []);
  assert.ok(real.operations.length > 20);
});

test('manifest.complete: what must fail', async (t) => {
  const extra = { place: 'mail.send', effect: 'external_effect', reach: 'others', deletes: false } as const;
  const faults: Record<string, [Checked, RegExp]> = {
    'an operation without a row': [
      { ...real, operations: [...real.operations, extra] },
      /mail\.send is neither turned on nor kept off/,
    ],
    'a namespace without a row': [{ ...real, namespaces: ['nobody.here'] }, /nobody\.here is neither/],
    'a source of tools without a row': [
      { ...real, operations: [...real.operations, { ...extra, place: 'plugin:*.*' }] },
      /plugin:\*\.\* is neither/,
    ],
    'a row for nothing': [
      withPresent({ ...PRESENT, on: [...PRESENT.on, { ...first, rowId: 'talk.card_text', operation: 'x' }] }),
      /a row names ask_owner\.x, which does not exist/,
    ],
    'two rows for one operation': [
      withPresent({ ...PRESENT, on: [...PRESENT.on, { ...first, rowId: 'talk.card_text' }] }),
      /two rows cover ask_owner\.ask/,
    ],
    'an operation on both lists': [
      withPresent({ ...PRESENT, never: [...PRESENT.never, { what: 'ask_owner.ask', rule: 'R-154' }] }),
      /both turned on and kept off/,
    ],
    'an operation that became wider': [
      {
        ...real,
        operations: real.operations.map((o) =>
          o.place === 'files_write.write' ? { ...o, reach: 'others' as const } : o,
        ),
      },
      /files_write\.write reaches others, and its row says own/,
    ],
    'an operation that does not say whether it deletes': [
      {
        ...real,
        operations: real.operations.map(({ deletes, ...o }) =>
          o.place === 'sheet.edit' || deletes === undefined ? o : { ...o, deletes },
        ),
      },
      /^sheet\.edit does not say whether something is gone after it$/m,
    ],
    'a row without words': [
      withPresent({ ...PRESENT, on: [{ ...first, rowId: 'nobody.said' }, ...others] }),
      /nobody\.said has no words/,
    ],
    'an old file': [{ ...real, files: new Map() }, /run pnpm manifest:write/],
  };
  for (const [name, [given, expected]] of Object.entries(faults))
    await t.test(name, () => assert.match(faultsOf(given).join('\n'), expected));
});

test('manifest.complete: what was shipped', async (t) => {
  const digest = digestOf(PRESENT);
  const shipped = [{ id: 1, digest }];
  const files = new Map([[digest, PRESENT]]);
  await t.test('stands as it was', () => assert.deepEqual(faultsOf({ ...real, shipped }), []));
  await t.test('and is not edited', () => {
    const edited = new Map([[digest, { ...PRESENT, on: others }]]);
    assert.match(
      faultsOf({ ...real, shipped, files: edited }).join('\n'),
      /was shipped is gone or was changed/,
    );
    assert.match(faultsOf({ ...real, shipped, files: new Map() }).join('\n'), /is gone or was changed/);
  });
  const after = (present: Manifest): string =>
    faultsOf({ ...real, present, shipped, files: new Map([...files, [digestOf(present), present]]) }).join(
      '\n',
    );
  await t.test('the next one has an id of its own', () => {
    assert.match(after({ ...PRESENT, never: PRESENT.never.slice(1) }), /two manifests have the id 1/);
    assert.equal(after({ ...PRESENT, id: 2, never: PRESENT.never.slice(1) }), '');
    assert.match(after({ ...PRESENT, id: 3, never: PRESENT.never.slice(1) }), /needs the id 2/);
  });
  await t.test('and an id of a row is not used for another content', () => {
    const present = { ...PRESENT, id: 2, on: [{ ...first, reach: 'others' as const }, ...others] };
    assert.match(after(present), /the row talk\.ask was shipped with another content/);
  });
});

test('manifest.deletes: every operation of ours that changes something says whether something is gone after it', () => {
  const says = new Map(real.operations.map((o) => [o.place, o.deletes]));
  const changes = real.operations.filter((o) => o.effect !== 'read' && !o.place.endsWith('.*'));
  assert.ok(changes.length > 60, 'the whole registry, not a part of it');
  assert.deepEqual(
    changes.filter((o) => o.deletes === undefined).map((o) => o.place),
    [],
  );
  // Those that take something away, always or by what they are told. A new one belongs here, or says `false`.
  assert.deepEqual(
    changes.flatMap((o) => (o.deletes === false ? [] : [`${o.place}: ${String(o.deletes)}`])).sort(),
    [
      ...['browser.act: by_call', 'calendar.delete: true', 'calendar.update: by_call'],
      ...['chrome_tab.click: by_call', 'chrome_tab.type: by_call', 'computer.act: by_call'],
      ...[
        'doc.create: by_call',
        'doc.edit: by_call',
        'doc.pdf: by_call',
        'files_write.edit: by_call',
        'files_write.move: by_call',
      ],
      ...['files_write.trash: by_call', 'files_write.write: by_call', 'mail.trash: true'],
      ...['sheet.create: by_call', 'sheet.edit: by_call', 'sheet.undo: by_call', 'slack.delete_own: true'],
      ...['system.remove: true', 'tool_call.call: by_call', 'tracker.aim: by_call', 'tracker.fill: by_call'],
      ...['tracker.remove: true', 'tracker.upsert: by_call', 'vault.use: by_call', 'x.delete_own: true'],
    ],
  );
  assert.equal(says.get('plug_in.add'), false, 'it only offers a plug-in');
  assert.equal(says.get('memory.forget_request'), false, 'it only asks the owner');
});

test('manifest.namespaces: read from the assembly of Xinu Host', () => {
  const list = (inside: string): string => `let handlers: [String: any NamespaceHandling] = [${inside}]`;
  assert.deepEqual(installedNamespaces(list(':')), []);
  assert.deepEqual(installedNamespaces(list('\n "apple.messages": Texts(),\n "files": Files(a: 1)\n')), [
    'apple.messages',
    'files',
  ]);
  assert.throws(() => installedNamespaces('nothing'));
});
