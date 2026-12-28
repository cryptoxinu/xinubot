import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Doing, type Proposed, doingOf } from '../../../src/tasks/rules/acts.ts';

// What a call does is read from its facts. What code cannot tell may be any act, so that a rule asks and never lets it by.

const call = (o: Partial<Proposed>): Proposed => ({
  ...{
    tool: 'files',
    operation: 'read',
    effect: 'read',
    risks: [],
    subject: null,
    target: {},
    account: null,
  },
  ...{ payload: new Uint8Array(), ...o },
});
const ofServer = (name: string, args: JsonObject = {}): Proposed =>
  call({
    ...{ tool: `mcp:shop:${name}`, operation: 'call', effect: 'external_effect', account: 'acc_1' },
    ...{ target: { account: 'acc_1', server: 'mcp:shop' }, payload: Buffer.from(JSON.stringify(args)) },
  });
const onPage = (control: string, o: Partial<Proposed> = {}): Proposed =>
  call({
    ...{ tool: 'browser', operation: 'act', effect: 'external_effect' },
    ...{ target: { origin: 'https://kestrel.example', control, class: 'write' }, ...o },
  });
const shown = ({ is, maybe }: Doing): string =>
  `${is.join(' ') || '-'} | ${maybe.length === 5 ? 'any' : maybe.join(' ') || '-'}`;
const check = (rows: readonly (readonly [string, string])[], of: (name: string) => Proposed): void => {
  assert.deepEqual(
    rows.map(([name]) => [name, shown(doingOf(of(name)))]),
    rows.map((row) => [...row]),
  );
};

test('acts: the name of a tool of a server says what it does, or it may be anything', () => {
  check(
    [
      ['send_message', 'send | -'],
      ['gmail.sendEmail', 'send | -'],
      ['slack_post_message', 'send | -'],
      ['reply-to-thread', 'send | -'],
      ['create_draft_message', '- | -'],
      ['send_draft', 'send | -'],
      ['delete_event', 'delete | -'],
      ['deleteComment', 'delete | -'],
      ['move_to_trash', 'delete | -'],
      ['remove_label', '- | delete'],
      ['cancel_event', '- | delete'],
      ['purchase_ticket', 'buy | book'],
      ['create_payment', 'buy | book'],
      ['send_payment', 'buy send | book'],
      ['place_order', 'buy | book'],
      ['transfer_funds', '- | buy'],
      ['book_table', 'book | buy'],
      ['create_booking', 'book | buy'],
      ['reserveSeat', 'book | buy'],
      ['search_and_book', '- | book buy'],
      ['submit_form', 'submit | send'],
      ['share_file', '- | send'],
      ['create_page', '- | -'],
      ['update_row', '- | -'],
      ['rename_folder', '- | -'],
      ['run_workflow', '- | any'],
      ['do_it', '- | any'],
      ['x', '- | any'],
    ],
    ofServer,
  );
});

test('acts: what one tool does by an argument, and whom it invites, counts too', () => {
  assert.equal(
    shown(doingOf(ofServer('manage_event', { action: 'delete' }))),
    'delete | book buy send submit',
  );
  assert.equal(shown(doingOf(ofServer('update_event', { action: 'delete' }))), 'delete | -');
  assert.equal(shown(doingOf(ofServer('create_event', { title: 'Lunch' }))), '- | -');
  assert.equal(shown(doingOf(ofServer('create_event', { attendees: ['a@example.org'] }))), '- | send');
  assert.equal(shown(doingOf(ofServer('move_thread', { id: '7', to: 'a@example.org' }))), '- | send');
});

test('acts: a control of a page is read by its name, and by what code found out about it', () => {
  check(
    [
      ['Jetzt buchen', 'book | buy'],
      ['Reserve now', 'book | buy'],
      ['Löschen', 'delete | -'],
      ['Move to the Trash', 'delete | -'],
      ['In den Papierkorb', 'delete | -'],
      ['Send', 'send | -'],
      ['Submit', 'submit | send'],
      ['Confirm', '- | any'],
      ['Continue', '- | any'],
      ['Weiter', '- | any'],
      ['', '- | any'],
    ],
    onPage,
  );
  assert.equal(shown(doingOf(onPage('Continue', { risks: ['purchase'] }))), 'book buy | send submit delete');
  assert.equal(shown(doingOf(onPage('Save', { risks: ['unclassified_control'] }))), '- | any');
  assert.equal(shown(doingOf(onPage('Book now', { effect: 'read' }))), '- | -');
  // Opening a page is no act, whatever its address says.
  assert.equal(
    shown(doingOf(onPage('', { operation: 'open', target: { url: 'https://a.example/book' } }))),
    '- | -',
  );
});

test('acts: what only looks something up on a page is none of them, whatever it is called (R-540)', () => {
  const as = (is: string, o: Partial<Proposed> = {}): string =>
    shown(
      doingOf(
        onPage('Select', {
          target: { origin: 'https://kestrel.example', control: 'Select', class: is },
          ...o,
        }),
      ),
    );
  assert.deepEqual([as('lookup'), as('read'), as('write')], ['- | -', '- | -', '- | any']);
  // What is filled in goes nowhere before something is pressed.
  assert.equal(as('write', { typed: { origin: 'https://kestrel.example', text: 'Lisbon' } }), '- | -');
  assert.equal(as('sign', { risks: ['sign'] }), 'submit | book buy send delete');
  assert.equal(as('lookup', { risks: ['unclassified_control'] }), '- | any');
  assert.equal(
    shown(
      doingOf(call({ tool: 'sign_in', operation: 'sign_in', effect: 'external_effect', deletes: false })),
    ),
    '- | -',
  );
});

test('acts: a message is a message, wherever it goes, and money is money', () => {
  const target = { channel: 'mail', account: 'acc_1', to: ['a@example.org'], cc: [], bcc: [] };
  const draft = { tool: 'draft_message', operation: 'send', effect: 'external_effect' } as const;
  assert.equal(shown(doingOf(call({ ...draft, target }))), 'send | -');
  const people = [{ account: 'acc_1', handle: 'a@example.org' }];
  const inApp = {
    tool: 'computer',
    operation: 'act',
    effect: 'external_effect',
    risks: ['desktop_commit'],
  } as const;
  assert.equal(
    shown(doingOf(call({ ...inApp, risks: [...inApp.risks], recipients: people }))),
    'send | book buy submit delete',
  );
  assert.equal(
    shown(
      doingOf(
        call({ tool: 'bank', operation: 'move', effect: 'external_effect', reach: 'money', deletes: false }),
      ),
    ),
    'book buy | -',
  );
});

test('acts: what one of ours deletes it states, and its name is no proof either way', () => {
  const does = (tool: string, operation: string, o: Partial<Proposed> = {}): string =>
    shown(doingOf(call({ tool, operation, effect: 'external_effect', ...o })));
  const [gone, stays] = [{ deletes: true }, { deletes: false }];
  assert.equal(does('files_write', 'write', stays), '- | -');
  assert.equal(does('files_write', 'trash', gone), 'delete | -');
  // Moved into a Trash, rows taken out, a cell emptied: none of these is called a deletion.
  for (const [tool, operation] of [
    ...[['files_write', 'move'] as const, ['files_write', 'write'] as const, ['sheet', 'edit'] as const],
    ...[['doc', 'edit'] as const, ['calendar', 'update'] as const, ['mail', 'archive'] as const],
  ]) {
    assert.equal(does(tool, operation, gone), 'delete | -', `${tool}.${operation}`);
    assert.equal(does(tool, operation, stays), '- | -', `${tool}.${operation}`);
    assert.equal(does(tool, operation), '- | delete', `${tool}.${operation} did not say`);
  }
  // In the workspace lies only what the bot itself made.
  assert.equal(does('files_write', 'trash', { effect: 'internal_write', ...stays }), '- | -');
  assert.equal(does('tracker', 'remove', { effect: 'internal_write', ...gone }), 'delete | -');
  assert.equal(does('tracker', 'upsert', { effect: 'internal_write', ...stays }), '- | -');
  assert.equal(does('house', 'act', stays), '- | -');
  assert.equal(does('mail', 'trash', gone), 'delete | -');
  assert.equal(does('mail', 'label', stays), '- | -');
  assert.equal(does('calendar', 'create', stays), '- | -');
  assert.equal(does('computer', 'act'), '- | any');
});

const ID = '1AbC9xYz0QrS7tUv';
test('acts: a tool of a server deletes by where it puts a thing, whatever it is called', () => {
  const gone: [string, JsonObject][] = [
    ['move_file', { source: '/disk/a.txt', destination: '/disk/.Trash/a.txt' }],
    ['move_file', { path: 'Notes/a.txt', to: '~/.Trash' }],
    ['relocate', { items: ['a'], target_folder: 'Papierkorb' }],
    ['move_messages', { ids: ['7'], mailbox: '[Gmail]/Trash' }],
    ['move_message', { id: '7', destinationId: 'deleteditems' }],
    ['modify_message', { id: '7', addLabelIds: ['TRASH'] }],
    ['move_item', { id: '7', parent: { name: 'Trash' } }],
    ['update_file', { fileId: ID, trashed: true }],
    ['update_page', { id: ID, properties: { is_deleted: true } }],
    ['batch_update', { requests: [{ deleteDimension: { range: { startIndex: 3, endIndex: 9 } } }] }],
    ['edit_rows', { changes: [{ type: 'delete_row', row: 3 }] }],
  ];
  for (const [name, args] of gone)
    assert.equal(shown(doingOf(ofServer(name, args))), 'delete | -', `${name} ${JSON.stringify(args)}`);
  const open: [string, JsonObject][] = [
    ['move_file', { fileId: ID, folderId: 'zY9xWv8UtS7r' }],
    ['move_file', { path: '/disk/a.txt', destination: '$TARGET/a.txt' }],
    ['move_file', { path: '/disk/a.txt' }],
    ['update_file', { fileId: ID, addParents: 'zY9xWv8UtS7r' }],
    ['write_file', { path: '/disk/a.txt', content: '' }],
    ['update_values', { range: 'A2:C9', values: [] }],
  ];
  for (const [name, args] of open)
    assert.equal(shown(doingOf(ofServer(name, args))), '- | delete', `${name} ${JSON.stringify(args)}`);
});

/** What anybody asks for on an ordinary day. A rule against deleting has nothing to say to any of it. */
const ORDINARY: [string, JsonObject][] = [
  ['move_file', { source: '/disk/In/a.txt', destination: '/disk/Archive/2026/a.txt' }],
  ['move_file', { source: '/disk/In/a.txt', destination: '/disk/Trash talk/bin/a.txt' }],
  ['move_file', { path: 'In/a.txt', to: 'My Drive/Archive/2026' }],
  ['move_message', { id: '7', from: 'Trash', mailbox: 'Invoices-2026' }],
  ['relocate', { items: ['a'], target_folder: 'Rechnungen' }],
  ['move_card', { card: ID, list: 'Done', position: 1 }],
  ['rename_file', { path: '/disk/a.txt', new_name: 'Trash.txt' }],
  ['edit_file', { path: '/disk/a.txt', edits: [{ oldText: 'Bin', newText: 'Trash' }] }],
  ['read_file', { path: '/disk/.Trash/a.txt' }],
  ['search_files', { query: 'deleted', folder: 'Trash', include_deleted: true }],
  ['copy_file', { fileId: ID, destinationFolderId: 'zY9xWv8UtS7r' }],
  ['create_folder', { name: 'Trips', parentId: 'zY9xWv8UtS7r' }],
  ['append_row', { sheet: 'Costs', values: ['', '12'] }],
  ['update_row', { row: 3, values: { status: 'Paid', note: 'the bin was full' } }],
  ['modify_message', { id: '7', addLabelIds: ['Label_7'], removeLabelIds: ['TRASH'] }],
  ['archive_message', { id: '7' }],
];
test('acts: plain moves, edits and reads delete nothing', () => {
  assert.ok(ORDINARY.length >= 10);
  for (const [name, args] of ORDINARY)
    assert.equal(shown(doingOf(ofServer(name, args))), '- | -', `${name} ${JSON.stringify(args)}`);
});
