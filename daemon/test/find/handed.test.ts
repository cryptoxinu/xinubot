import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard, FilesCard, JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { calls, sends } from '../documents/support/talk.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { textOf } from '../support/loop-lab.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { mailDaemon, mayConnect } from '../support/mail-daemon.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { connectSheets, sheetsWorld } from '../support/sheets-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const DANA = 'dana@firm.example';
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const heard = (seen: Seen | undefined): string =>
  seen === undefined ? '' : textOf(seen).replaceAll('\\', '');
/** The last value of this name that the model has read. */
const last = (seen: Seen, name: string): string =>
  [...heard(seen).matchAll(new RegExp(`"${name}":"?([^",}]+)`, 'g'))].at(-1)?.[1] ?? '';
const lease = makePdf([[[50, 800, 'Rent for the harbour flat is 900 a month.']]]);
const cardIn = (d: WholeDaemon): { id: string; body: FilesCard } => {
  const [row] = d.rows("SELECT id, body FROM cards WHERE kind = 'files' ORDER BY id DESC LIMIT 1");
  assert.ok(row !== undefined, d.lines.slice(-8).join(''));
  return { id: String(row['id']), body: JSON.parse(String(row['body'])) as FilesCard };
};
/** Turns that are asked for what the model has seen by then. */
const script =
  (...steps: ((seen: Seen) => Turn)[]) =>
  (seen: Seen): Turn | undefined =>
    steps.shift()?.(seen);

test('daemon.find.work: the run waits for the tap, reads the file that was tapped, and the inbox shows it meanwhile', async (t) => {
  const d = await wholeDaemon(
    t,
    script(
      () => says('I keep it.'),
      () =>
        call('find_file', { op: 'search', query: { words: ['harbour', 'lease'] }, for: { kind: 'work' } }),
      (seen) => call('find_file', { op: 'hand_over', pickId: last(seen, 'pickId') }),
      (seen) => calls('doc', { op: 'read', part: 'text', source: { path: last(seen, 'path') } }),
      () => says('It is 900 a month.'),
    ),
    {
      // The real sandbox where there is one.
      swap: (m, folder) =>
        m.name === 'documents'
          ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
          : onOneDisk(m, folder),
    },
  );
  await d.settled(await sends(d.phone, await d.thread(), 'Keep this.', 'Lease Harbour Street.pdf', lease));

  const chat = await d.thread();
  assert.equal(
    await d.ask(chat, 'What is the rent in the harbour lease?'),
    'needs_owner',
    d.lines.slice(-8).join(''),
  );
  const { cards } = (await d.phone.call('GET', '/inbox')) as { cards: { kind: string }[] };
  assert.deepEqual(
    cards.map((c) => c.kind),
    ['files'],
  );
  const card = cardIn(d);
  assert.equal(card.body.waits, true);
  await d.phone.answer(card.id, { action: 'pick', candidate: card.body.candidates[0]?.id ?? '' });
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC', chat);
  assert.equal(await d.settled(String(run?.['id']), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const all = d.script.seen.map(heard).join('\n');
  assert.match(all, /"handedOver":true,"name":"Lease Harbour Street\.pdf"/);
  assert.match(heard(d.script.seen.at(-1)), /Rent for the harbour flat is 900 a month/);
  assert.equal(d.lines.join('').includes('Lease Harbour'), false, 'no name in the log');
});

test('daemon.find.online: a sheet of Google that was tapped stays there, and the run reads it where it lies', async (t) => {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  world.sheets.add({ id: 'costs-2026', name: 'Harbour costs' }).page('Data', [
    ['Item', 'Price'],
    ['Paint', 40],
    ['Lamp', 25],
  ]);
  const d = await wholeDaemon(
    t,
    script(
      () =>
        call('find_file', { op: 'search', query: { words: ['harbour', 'costs'] }, for: { kind: 'work' } }),
      (seen) => call('find_file', { op: 'hand_over', pickId: last(seen, 'pickId') }),
      (seen) =>
        calls('sheet', {
          op: 'describe',
          source: { fileId: last(seen, 'fileId'), account: last(seen, 'account') },
        }),
      () => says('It has two items.'),
    ),
    {
      web,
      rules: mayConnect,
      swap: (m, folder) =>
        m.name === 'documents'
          ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
          : m,
    },
  );
  await connectSheets(d, world);
  const chat = await d.thread();
  assert.equal(
    await d.ask(chat, 'How many items are in the harbour costs?'),
    'needs_owner',
    d.lines.slice(-8).join(''),
  );
  const card = cardIn(d);
  await d.phone.answer(card.id, { action: 'pick', candidate: card.body.candidates[0]?.id ?? '' });
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC', chat);
  assert.equal(await d.settled(String(run?.['id']), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const all = d.script.seen.map(heard).join('\n');
  assert.match(all, /"handedOver":false,"why":"That is no file but a sheet/);
  assert.match(all, /"source":\{"account":"[^"]+","fileId":"costs-2026"\}/);
  assert.match(heard(d.script.seen.at(-1)), /"name":"Price"/);
});

test('daemon.find.draft: the file that was tapped lies with the draft, whose card says so, and nothing was sent', async (t) => {
  const x = await mailDaemon(
    t,
    script(
      () => says('I keep it.'),
      () =>
        call('draft_message', {
          ...{ op: 'draft', channel: 'mail', recipients: [{ handle: DANA }], brief: 'here is the lease' },
          ...{ subject: 'The lease', verbatim: ['Here is the lease.'] },
        }),
      () => says(JSON.stringify({ text: 'Here is the lease.', missing: [] })),
      (seen) =>
        call('find_file', {
          ...{ op: 'search', query: { words: ['harbour', 'lease'] } },
          for: { kind: 'draft', draftId: last(seen, 'draftId'), rev: Number(last(seen, 'rev')) },
        }),
      (seen) => call('find_file', { op: 'hand_over', pickId: last(seen, 'pickId') }),
      () => says('It is attached.'),
    ),
  );
  const { d, mails } = x;
  await x.connect('google', sam);
  await d.settled(await sends(d.phone, await d.thread(), 'Keep this.', 'Lease Harbour Street.pdf', lease));
  const chat = await d.thread();
  assert.equal(
    await d.ask(chat, 'Write to Dana and attach the harbour lease.'),
    'needs_owner',
    d.lines.slice(-8).join(''),
  );
  const card = cardIn(d);
  assert.equal(card.body.for, 'draft');
  // The owner sees which draft it is and to whom it goes before they tap a file for it.
  assert.deepEqual(
    [card.body.draft?.channel, card.body.draft?.subject, card.body.draft?.recipients, card.body.draft?.more],
    ['mail', 'The lease', [{ handle: DANA, kind: 'to' }], 0],
  );
  const [{ fallback } = {}] = d.rows('SELECT fallback FROM cards WHERE id = ?', card.id);
  assert.match(String(fallback), /goes into the draft “The lease” to dana@firm\.example/);
  await d.phone.answer(card.id, { action: 'pick', candidate: card.body.candidates[0]?.id ?? '' });
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC', chat);
  assert.equal(await d.settled(String(run?.['id']), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'draft' ORDER BY id DESC LIMIT 1");
  const draft = JSON.parse(String(row?.['body'])) as DraftCard;
  const { attachments } = draft.target as unknown as { attachments: { name: string; size: number }[] };
  assert.deepEqual(
    attachments.map((a) => [a.name, a.size]),
    [['Lease Harbour Street.pdf', lease.length]],
  );
  assert.deepEqual([draft.rev, draft.state], [2, 'open']);
  assert.deepEqual([mails.writes(), d.rows('SELECT id FROM actions')], [[], []]);
});
