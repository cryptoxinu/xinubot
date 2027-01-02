import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DraftCard, FilesCard, JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { calls } from '../documents/support/talk.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { FakeGoogleDrive, type Stored } from '../support/fake-cloud.ts';
import { textOf } from '../support/loop-lab.ts';
import { type MailDaemon, allowMail, mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

/** What a tap means in the daemon as it ships, with a file in the owner's Google Drive. */

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const call = (args: JsonObject, name = 'find_file'): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const heard = (seen: Seen | undefined): string =>
  seen === undefined ? '' : textOf(seen).replaceAll('\\', '');
/** The last value of this name that the model has read. */
const last = (seen: Seen, name: string): string =>
  [...heard(seen).matchAll(new RegExp(`"${name}":"?([^",}]+)`, 'g'))].at(-1)?.[1] ?? '';
const search = (to: JsonObject): Turn =>
  call({ op: 'search', query: { words: ['harbour', 'lease'] }, for: to });
const handOver = (seen: Seen): Turn => call({ op: 'hand_over', pickId: last(seen, 'pickId') });

const paper = (words: string): Buffer => makePdf([[[50, 800, words]]]);
const LEASE = paper('Rent for the harbour flat is 900 a month.');

interface Day extends MailDaemon {
  /** The mail of the same account. */
  mail: string;
  drive: FakeGoogleDrive;
  /** The paths at Google Drive that were asked for since the last look. */
  since(): string[];
  card(): { id: string; body: FilesCard };
  picks(): Promise<void>;
  /** The state in which the last run of this chat rests now. */
  rests(chat: string, but?: string): Promise<string>;
}
async function dayWith(t: TestContext, ...steps: ((seen: Seen) => Turn)[]): Promise<Day> {
  const x = await mailDaemon(t, (seen) => steps.shift()?.(seen), {
    swap: (m, folder) =>
      m.name === 'documents'
        ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
        : m,
  });
  const { d, web } = x;
  const drive = new FakeGoogleDrive(web, x.auth.google, sam);
  const { mail } = await x.connect('google', sam, 'personal', ['google_files']);
  let from = 0;
  const card = (): { id: string; body: FilesCard } => {
    const [row] = d.rows("SELECT id, body FROM cards WHERE kind = 'files' ORDER BY id DESC LIMIT 1");
    assert.ok(row !== undefined, story(d));
    return { id: String(row['id']), body: JSON.parse(String(row['body'])) as FilesCard };
  };
  return {
    ...{ ...x, mail, drive, card },
    since() {
      const all = web.asked.filter((a) => a.host === 'www.googleapis.com').map((a) => a.path);
      const mine = all.slice(from);
      from = all.length;
      return mine;
    },
    async picks() {
      const { id, body } = card();
      await d.phone.answer(id, { action: 'pick', candidate: body.candidates[0]?.id ?? '' });
    },
    rests(chat, but = 'needs_owner') {
      const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC', chat);
      return d.settled(String(run?.['id']), but);
    },
  };
}
const story = (d: WholeDaemon): string => d.lines.slice(-8).join('');
const isKept = (d: WholeDaemon, bytes: Uint8Array): boolean =>
  d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', sha256(Buffer.from(bytes))).length > 0;

test('daemon.find.printed: a document of Google is printed for the owner’s tap, and lies at the path that the run is told', async (t) => {
  const x = await dayWith(
    t,
    () => search({ kind: 'work' }),
    handOver,
    (seen) => calls('doc', { op: 'read', part: 'text', source: { path: last(seen, 'path') } }),
    () => says('It is 900 a month.'),
  );
  const { d, drive } = x;
  const type = 'application/vnd.google-apps.document';
  drive.add({ id: 'lease-doc', name: 'Harbour lease', type, body: LEASE, text: 'the harbour lease' });
  const chat = await d.thread();
  assert.equal(await d.ask(chat, 'What is the rent in the harbour lease?'), 'needs_owner', story(d));
  await x.picks();
  assert.equal(await x.rests(chat), 'succeeded', story(d));
  const all = d.script.seen.map(heard).join('\n');
  assert.match(all, /"handedOver":true,"name":"Harbour lease\.pdf"/);
  assert.match(heard(d.script.seen.at(-1)), /Rent for the harbour flat is 900 a month/);
});

test('daemon.find.version: what is saved between the last look and the copy is never taken for what was tapped', async (t) => {
  const x = await dayWith(
    t,
    () => search({ kind: 'work' }),
    handOver,
    () => says('It is there now.'),
  );
  const { d, drive } = x;
  const other = paper('Rent for the harbour flat is 100 a month.');
  assert.equal(other.length, LEASE.length, 'only its version tells them apart');
  const f: Stored = drive.add({ id: 'lease', name: 'Harbour lease.pdf', body: LEASE });
  const chat = await d.thread();
  assert.equal(await d.ask(chat, 'What is the rent in the harbour lease?'), 'needs_owner', story(d));
  // The first question about the file itself is the last look. Before the second one somebody has saved it.
  let looks = 0;
  drive.instead = (path, r) => {
    if (path === '/lease' && !r.path.includes('alt=media') && (looks += 1) === 2) {
      f.body = other;
      f.rev += 1;
    }
    return null;
  };
  const first = x.card().id;
  await x.picks();
  const cards = (): number => d.rows("SELECT id FROM cards WHERE kind = 'files'").length;
  const isOver = (): boolean => d.rows("SELECT 1 FROM runs WHERE state = 'succeeded'").length > 0;
  await until('the owner is asked again', () => cards() === 2 || isOver());
  assert.ok(looks >= 2, 'nobody has saved it');
  assert.deepEqual(
    [isKept(d, LEASE), isKept(d, other)],
    [false, false],
    'a version that nobody chose is here',
  );
  const { id, body } = x.card();
  assert.notEqual(id, first);
  assert.match(body.problem ?? '', /has changed since I looked/);
});

test('daemon.find.draft_moved: a draft that the owner has rewritten since gets no file, and none is fetched for it', async (t) => {
  const x = await dayWith(
    t,
    () =>
      call(
        {
          ...{ op: 'draft', channel: 'mail', recipients: [{ handle: 'dana@firm.example' }] },
          ...{ brief: 'here is the lease', subject: 'The lease', verbatim: ['Here is the lease.'] },
        },
        'draft_message',
      ),
    () => says(JSON.stringify({ text: 'Here is the lease.', missing: [] })),
    (seen) => search({ kind: 'draft', draftId: last(seen, 'draftId'), rev: Number(last(seen, 'rev')) }),
    handOver,
    () => says('The draft is another one by now.'),
  );
  const { d, drive } = x;
  // The phone prepares a draft only for an account that may send. Nothing is sent here.
  await allowMail(x, 'google', sam, x.mail);
  drive.add({ id: 'lease', name: 'Harbour lease.pdf', body: LEASE });
  const chat = await d.thread();
  assert.equal(await d.ask(chat, 'Write to Dana and attach the harbour lease.'), 'needs_owner', story(d));
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'draft'");
  const { draftId, rev, target } = JSON.parse(String(row?.['body'])) as DraftCard;
  // In the editor of the phone, while the card with the files is still open.
  await d.phone.change('POST', `/drafts/${draftId}/prepare`, {
    ...{ rev, text: 'Here is the lease that you asked for.', target: target as unknown as JsonObject },
  });
  x.since();
  await x.picks();
  assert.equal(await x.rests(chat), 'succeeded', story(d));
  assert.match(heard(d.script.seen.at(-1)), /"handedOver":false,"why":"The draft has changed since/);
  assert.deepEqual(x.since(), [], 'its place was asked for a file that nobody can use');
  assert.equal(isKept(d, LEASE), false);
  assert.deepEqual(x.mails.writes(), []);
});

test('daemon.find.draft_alone: a run without the owner puts no file in a letter that they chose for another run, and may ask for it', async (t) => {
  const digest = sha256(LEASE);
  const letter = (): Turn =>
    call(
      {
        ...{ op: 'draft', channel: 'mail', recipients: [{ handle: 'dana@firm.example' }] },
        ...{ brief: 'here is the lease', subject: 'The lease', verbatim: ['Here is the lease.'] },
        attachments: [{ name: 'Harbour lease.pdf', sha256: digest, size: LEASE.length }],
      },
      'draft_message',
    );
  const x = await dayWith(
    t,
    () => search({ kind: 'work' }),
    handOver,
    () => says('I have it.'),
    // The same talk goes on, and nobody is there.
    () => {
      d.store.tx((tx) => tx.prepare("UPDATE runs SET attended = 0 WHERE state = 'running'").run());
      return letter();
    },
    () => search({ kind: 'work' }),
    handOver,
    letter,
    () => says(JSON.stringify({ text: 'Here is the lease.', missing: [] })),
    () => says('The letter is written.'),
  );
  const { d, drive } = x;
  drive.add({ id: 'lease', name: 'Harbour lease.pdf', body: LEASE });
  const chat = await d.thread();
  assert.equal(await d.ask(chat, 'Get the harbour lease.'), 'needs_owner', story(d));
  await x.picks();
  assert.equal(await x.rests(chat), 'succeeded', story(d));

  assert.equal(await d.ask(chat, 'Write to Dana tonight and attach it.'), 'needs_owner', story(d));
  const drafts = (): Record<string, unknown>[] => d.rows("SELECT body FROM cards WHERE kind = 'draft'");
  assert.deepEqual(drafts(), [], 'what is stored was enough');
  assert.match(heard(d.script.seen.at(-1)), /not_found: this chat has no such file as attachments\[0\]/);
  // It has asked with a card of its own, and the tap on that is for this run.
  await x.picks();
  assert.equal(await x.rests(chat), 'succeeded', story(d));
  const [row, ...more] = drafts();
  assert.deepEqual(more, []);
  const { target } = JSON.parse(String(row?.['body'])) as DraftCard;
  assert.deepEqual(
    (target as unknown as { attachments: { sha256: string }[] }).attachments.map((a) => a.sha256),
    [digest],
  );
  assert.deepEqual(x.mails.writes(), []);
});
