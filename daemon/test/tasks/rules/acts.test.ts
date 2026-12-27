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
    shown(doingOf(call({ tool: 'sign_in', operation: 'sign_in', effect: 'external_effect' }))),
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
    shown(doingOf(call({ tool: 'bank', operation: 'move', effect: 'external_effect', reach: 'money' }))),
    'book buy | -',
  );
});

test('acts: our own tools do what their operations say, and an unknown one may do anything', () => {
  const does = (tool: string, operation: string, effect: Proposed['effect'] = 'external_effect'): string =>
    shown(doingOf(call({ tool, operation, effect })));
  assert.equal(does('files_write', 'write'), '- | -');
  assert.equal(does('files_write', 'trash'), 'delete | -');
  const moved = (to: string): string =>
    shown(
      doingOf(call({ tool: 'files_write', operation: 'move', effect: 'external_effect', target: { to } })),
    );
  assert.deepEqual(['/disk/.Trash/a.txt', '/disk/.Trashes/501/a.txt', '/disk/Trash talk/a.txt'].map(moved), [
    'delete | -',
    'delete | -',
    '- | -',
  ]);
  // In the workspace lies only what the bot itself made.
  assert.equal(does('files_write', 'trash', 'internal_write'), '- | -');
  assert.equal(does('tracker', 'remove', 'internal_write'), 'delete | -');
  assert.equal(does('tracker', 'upsert', 'internal_write'), '- | -');
  assert.equal(does('house', 'act'), '- | -');
  assert.equal(does('mail', 'trash'), 'delete | -');
  assert.equal(does('mail', 'label'), '- | -');
  assert.equal(does('calendar', 'create'), '- | -');
  assert.equal(does('computer', 'act'), '- | any');
});
