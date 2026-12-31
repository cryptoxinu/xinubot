import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sam } from '../support/fake-auth/profiles.ts';
import { ownerRoot } from '../support/folders.ts';
import { type MailWorld, connectMail, mailWorld, mayConnect, switchMail } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { answers, builds, logOf, signed, systemDay, tries } from './day.ts';
import { type Sample, byHand } from './samples.ts';

// What starts a step from outside: a file that appears, and a message that comes in.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Time passes, with room for a look between two steps of it, until this holds. */
async function passes(y: Awaited<ReturnType<typeof systemDay>>, what: string, holds: () => boolean) {
  let last = performance.now();
  await until(
    what,
    () => {
      if (holds()) return true;
      if (performance.now() - last > 1500) {
        last = performance.now();
        void y.d.waited(MINUTE + 1000);
      }
      return false;
    },
    90_000,
  ).catch((e: unknown) => {
    throw new Error(`${what}: ${y.failed()}`, { cause: e });
  });
}

test('file.journey: a file that appears starts the step with that file, and what lies in another folder does not', async (t) => {
  const next: Turn[] = [];
  const y = await systemDay(t, () => next.shift(), { swap: onOneDisk });
  const { d } = y;
  assert.equal(await d.host.need('core-tools'), 'ready');
  const root = ownerRoot(t);
  for (const name of ['post', 'other']) mkdirSync(join(root, name));
  writeFileSync(join(root, 'post/old.csv'), 'old');
  await openFolder(d, join(root, 'post'));
  const [folder] = d.rows('SELECT id FROM folders');
  const id = String(folder?.['id']);
  const s: Sample = byHand(
    `import { readdirSync } from 'node:fs';
const lying = readdirSync(input.folders['${id}']).length;
const said = (input.event?.files ?? []).map((f) => f.name + ' has ' + readFileSync(f.path, 'utf8'));
gives({ result: 'report', text: 'Of ' + lying + ': ' + (said.join('; ') || 'none') });`,
    { reads: { folders: [id] } },
    { trigger: { kind: 'file', path: { folderId: id, relPath: '' } } },
  );
  const strange: Sample = {
    ...s,
    manifest: JSON.parse(JSON.stringify(s.manifest).replaceAll(id, 'fol_none')) as Sample['manifest'],
  };
  next.push(tries(strange), ...builds(s));
  const sheet = await signed(y, await d.thread(), 'Tell me when a file comes.');
  assert.doesNotMatch(
    answers(y, 1)[0] ?? '',
    /kept as a draft/,
    'a folder that nobody has opened starts nothing',
  );
  assert.match(sheet, /It reads the files in your folder “Papers”/);
  assert.match(y.cards()[0] ?? '', /Of 1: none/);
  writeFileSync(join(root, 'other/no.csv'), 'no');
  writeFileSync(join(root, 'post/new.csv'), 'a line of a stranger');
  await passes(y, 'the file has started it', () => y.runs().length > 0);
  await y.kept(1);
  assert.equal(y.runs()[0]?.['result'], 'report', y.failed());
  assert.match(y.cards().at(-1) ?? '', /Of 2: new\.csv has a line of a stranger/);
  const [card] = d.rows("SELECT labels FROM cards WHERE kind = 'text' ORDER BY rowid DESC LIMIT 1");
  const labels = JSON.parse(String(card?.['labels'])) as { untrusted: boolean; privateSources: string[] };
  assert.deepEqual([labels.untrusted, labels.privateSources], [true, [`folder:${id}`]]);
});

test('message.journey: a mail starts the step with its files alone, and its words are told to nobody', async (t) => {
  const next: Turn[] = [];
  const world: { mail?: MailWorld } = {};
  const y = await systemDay(t, () => next.shift(), {
    sites: (web) => void (world.mail = mailWorld(web)),
    rules: mayConnect,
  });
  const { d } = y;
  const at = world.mail ?? assert.fail();
  const box = at.mails.box(sam);
  box.put({ at: Date.now() - DAY, subject: 'Of old' });
  const { mail: account } = await connectMail(d, at, 'google', sam);
  await switchMail(d, account, 'starts_work');
  const s = byHand(
    `const said = (input.event?.files ?? []).map((f) => f.name + ' has ' + readFileSync(f.path, 'utf8'));
gives({ result: 'report', text: (said.join('; ') || 'none') + ' ' + Object.keys(input.event ?? {}).join() });`,
    {},
    {
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'authenticated', op: 'equals', value: 'false' }],
      },
    },
  );
  next.push(...builds(s));
  const sheet = await signed(y, await d.thread(), 'Read the bills that come by mail.');
  assert.match(sheet, /it gets the files, at most 5, and never the text/);
  const looked = (): number => {
    const [w] = d.rows("SELECT state FROM watches WHERE source = 'message:mail'");
    return typeof w?.['state'] === 'string' ? ((JSON.parse(w['state']) as { at?: number }).at ?? 0) : 0;
  };
  await until('it knows its place', () => looked() > 0, 60_000);
  box.put({
    ...{ at: d.host.clock.now() + 10_000, subject: 'A secret subject', text: 'Words of a stranger.' },
    files: [
      { name: '../bill.csv', type: 'text/csv', data: Buffer.from('gas,40') },
      { name: 'big.bin', type: 'application/octet-stream', data: Buffer.alloc(10) },
    ],
  });
  await passes(y, 'the mail has started it', () => y.runs().length > 0);
  await y.kept(1);
  assert.equal(y.runs()[0]?.['result'], 'report', y.failed());
  const last = (y.cards().at(-1) ?? '').replaceAll('\\', '');
  assert.match(last, /bill\.csv has gas,40; big\.bin has/);
  assert.match(last, /kind,files/);
  assert.doesNotMatch(JSON.stringify([y.cards(), y.runs()]), /secret subject|Words of a stranger/);
  const [card] = d.rows("SELECT labels FROM cards WHERE kind = 'text' ORDER BY rowid DESC LIMIT 1");
  assert.match(
    String(card?.['labels']),
    new RegExp(`"untrusted":true.*${account}|${account}.*"untrusted":true`),
  );
  assert.equal(d.script.seen.length, 3, logOf(d));
});
