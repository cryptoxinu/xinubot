import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { cleanCopy } from '../../src/backup/snapshot.ts';
import { type Look, lookAt } from '../../src/export/make.ts';
import { worksOf } from '../../src/export/notes.ts';
import {
  type ExportLab,
  type Files,
  everythingIn,
  exportLab,
  labelled,
  leftOutOf,
  spoil,
} from '../support/export-lab.ts';
import { ACCOUNT, accountRow, insert } from '../support/seed-rows.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';

const OTHER_DEVICE = 'dev_01JZ0000000000000000000009';
const countsOf = (files: Files): Record<string, number | undefined> =>
  Object.fromEntries(leftOutOf(files).map((l) => [l.what, l.n]));
const dataOf = (files: Files): Record<string, unknown[]> =>
  JSON.parse(files.get('data.json') ?? '{}') as Record<string, unknown[]>;

function card(lab: ExportLab, chat: string, kind: string, body: object, labels: Labels = NO_LABELS): string {
  const id = lab.newId('crd');
  insert(lab.store, 'cards', [
    {
      ...{ id, thread_id: chat, kind, state: 'resolved', body: JSON.stringify(body), created_by: 'bot' },
      ...{ labels: JSON.stringify(labels), created_at: lab.clock.now() },
    },
  ]);
  return id;
}
function vaultItem(lab: ExportLab, space: string, title: string, secret: string): void {
  const id = lab.newId('itm');
  insert(lab.store, 'vault_items', [
    {
      ...{ id, space, kind: 'login', title, places: '[]', bots: '[]', version: 1, choice: 'ask' },
      ...{ hint: JSON.stringify({ user: secret }), plain: JSON.stringify({ user: secret }) },
      ...{ state: 'in_force', origin: 'owner', created_at: 0, updated_at: 0 },
    },
  ]);
}

test('export.contents: setting the clock back reverses neither the messages nor the cards of a chat', async (t) => {
  const lab = await exportLab(t);
  const chat = lab.chat('work', 'At the mill');
  const ask = await lab.say(chat, 'When can we visit?');
  lab.clock.set(2_000);
  const first = card(lab, chat, 'notice', { text: 'The mill is open.' });
  lab.clock.set(-1_000);
  const second = card(lab, chat, 'notice', { text: 'The tour is full.' });
  const named = card(lab, chat, 'notice', { text: 'Try tomorrow.' });
  lab.clock.set(3_000);
  const answer = lab.answer(chat, [{ type: 'card', cardId: named }]);
  lab.clock.set(-1_000);
  const next = await lab.say(chat, 'What time tomorrow?');
  lab.clock.set(2_000);
  const last = card(lab, chat, 'notice', { text: 'At noon.' });

  const { files } = await lab.export('work');
  const [out] = dataOf(files)['chats'] as { messages: { id: string }[] }[];
  assert.deepEqual(
    out?.messages.map((m) => m.id),
    [ask, first, second, answer, next, last],
  );
});

test('export.contents: newer cards keep their words without the live computer, file choices or form', async (t) => {
  const lab = await exportLab(t);
  const chat = lab.chat('work', 'At the mill');
  card(lab, chat, 'screen_help', { question: 'Which mill?', computer: 'OUT-COMPUTER', at: 'OUT-TAB' });
  card(lab, chat, 'files', { request: 'Find the map', candidates: [{ name: 'OUT-CANDIDATE' }] });
  card(lab, chat, 'errand', { purpose: 'Book the tour', record: { text: 'OUT-FORM' } });
  card(lab, chat, 'call', {
    business: 'The mill',
    said: 'Nobody answered.',
    sheet: { opening: 'OUT-SHEET' },
  });
  card(lab, chat, 'redact_review', { name: 'OUT-REVIEW.pdf', digest: 'OUT-DIGEST', places: [], pages: [] });
  card(lab, chat, 'file_handoff', { name: 'plan.pdf', wanted: 'A Word file made of it', blob: 'OUT-BLOB' });
  card(lab, chat, 'document', { title: 'The lease', version: 2, pages: ['OUT-PAGE'], findings: [] });
  const { files } = await lab.export('work');
  const said = ['The mill: Nobody answered.', 'plan.pdf', 'A Word file made of it', 'The lease, version 2'];
  for (const words of ['Which mill?', 'Find the map', 'Book the tour', ...said]) {
    assert.ok(files.get('data.json')?.includes(words), words);
  }
  assert.doesNotMatch(everythingIn(files), /OUT-/);
});

test('export.contents: the picture that the owner gave a bot of this space goes along, and that of another bot does not', async (t) => {
  const lab = await exportLab(t);
  const [mine, others] = ['IN-FACE', 'OUT-FACE'].map((data) =>
    lab.store.tx((tx) => {
      const file = lab.blobs.putIn(tx, Buffer.from(data), {
        ...{ mediaType: 'image/jpeg', origin: 'owner', labels: NO_LABELS },
      });
      // As whoever gives a bot its picture does. A file that nobody holds is in no copy.
      lab.blobs.addRef(tx, file.sha256);
      return file;
    }),
  );
  // The second one works in no space.
  for (const bot of ['primary', 'ada']) await lab.edit({ path: `bots/${bot}/BOT.yaml`, text: 'name: One\n' });
  insert(lab.store, 'meta', [
    { key: 'bot_picture:primary', value: mine?.sha256 ?? '', created_at: 0 },
    { key: 'bot_picture:ada', value: others?.sha256 ?? '', created_at: 0 },
  ]);
  const { files } = await lab.export('work');
  const [path, ...more] = [...files.keys()].filter((name) => name.startsWith('Files/'));
  assert.match(path ?? '', /Picture of primary\.jpg$/);
  assert.deepEqual(more, []);
  assert.equal(files.get(path ?? ''), 'IN-FACE');
  assert.doesNotMatch(everythingIn(files), /OUT-FACE/);
});

test('export.contents: all of one space, and nothing of the other, of the vault or of what was forgotten', async (t) => {
  const lab = await exportLab(t);
  const mill = Buffer.from('the plan of the mill');
  const trip = lab.chat('work', 'Trip to the mill');
  await lab.say(trip, 'Look at IN-WORDS', { name: 'mill.txt', data: mill });
  const table = card(lab, trip, 'table', { title: 'IN-TABLE', columns: ['Place'], rows: [['IN-CELL']] });
  lab.answer(trip, [
    { type: 'text', text: 'IN-ANSWER', inputKind: 'typed' },
    { type: 'card', cardId: table },
  ]);
  card(lab, trip, 'reminder', { bot: 'main', slug: 'mill', firingId: 'f', text: 'IN-REMINDER', dueAt: 0 });
  const mine = lab.chat('work', 'IN-MINE', { privateTo: DEVICE });
  await lab.say(mine, 'IN-MINE-WORDS');
  lab.fact({ value: 'IN-FACT', space: 'work' });
  const fromTrip = await lab.say(trip, 'my desk is IN-DESK');
  lab.fact({ value: 'IN-DESK', from: fromTrip });
  insert(lab.store, 'entities', [
    {
      ...{ id: lab.newId('ent'), space: 'work', kind: 'person', name: 'IN-PERSON', handles: '[]' },
      ...{ audience_confirmed: 0, origin: 'owner', labels: JSON.stringify(NO_LABELS), created_at: 0 },
    },
  ]);
  insert(lab.store, 'records', [
    {
      ...{ id: lab.newId('rec'), space: 'work', collection: 'visits', data: '{"place":"IN-RECORD"}', rev: 1 },
      ...{ origin: 'owner', labels: JSON.stringify(NO_LABELS), created_at: 0 },
    },
  ]);

  // The other space, and what names it.
  const home = lab.chat('personal', 'OUT-TITLE');
  await lab.say(home, 'OUT-WORDS', { name: 'OUT-NAME.txt', data: Buffer.from('OUT-BYTES') });
  lab.fact({ value: 'OUT-FACT', space: 'personal' });
  await lab.edit({ path: 'spaces/personal/notes/home.md', text: 'OUT-NOTE\n' });
  const both = lab.chat('work', 'OUT-BOTH', { labels: labelled('work', 'personal') });
  await lab.say(both, 'OUT-BOTH-WORDS');
  card(lab, trip, 'notice', { text: 'OUT-CARD' }, labelled('personal'));
  await lab.say(trip, 'here it is', {
    ...{ name: 'OUT-SHARED.txt', data: Buffer.from('OUT-SHARED-BYTES'), labels: labelled('personal') },
  });
  lab.fact({ value: 'OUT-MIXED', space: 'work', labels: labelled('personal') });
  lab.fact({ value: 'OUT-OF-NONE' });
  const closed = lab.chat('work', 'OUT-CLOSED', { privateTo: OTHER_DEVICE });
  await lab.say(closed, 'OUT-CLOSED-WORDS');

  // What never leaves this Mac, or was to be forgotten.
  vaultItem(lab, 'work', 'The door', 'OUT-VAULT');
  vaultItem(lab, 'personal', 'The gate', 'OUT-VAULT-2');
  insert(lab.store, 'accounts', [
    accountRow(ACCOUNT.mail, 'mail', { token: 'OUT-TOKEN' }, { space: 'work' }),
  ]);
  card(lab, trip, 'sign_in', { url: 'https://example.com/OUT-SIGN-IN' });
  card(lab, trip, 'challenge', { prompt: 'OUT-CHALLENGE' });
  card(lab, trip, 'mandate', { offers: [{ purpose: 'OUT-MANDATE' }] });
  insert(lab.store, 'audit_log', [
    {
      ...{
        n: 1,
        prev_hash: '',
        hash: 'h',
        kind: 'tool',
        body: '{"did":"OUT-LOG"}',
        salt: '',
        body_digest: '',
      },
      ...{ at: 0, created_at: 0 },
    },
  ]);
  const old = lab.fact({ value: 'the harbour street', space: 'work' });
  await lab.say(trip, 'I live in the harbour street, OUT-REPEATED', {
    ...{ name: 'OUT-ATTACHED.txt', data: Buffer.from('OUT-ATTACHED-BYTES') },
  });
  await lab.edit({
    path: 'spaces/work/notes/street.md',
    text: 'IN-LINE\nOUT-LINE is in the harbour street\n',
  });
  lab.forget(old);

  const { made, files } = await lab.export('work');
  const all = everythingIn(files);
  for (const word of [
    ...['IN-WORDS', 'IN-ANSWER', 'IN-TABLE', 'IN-CELL', 'IN-MINE', 'IN-MINE-WORDS', 'IN-FACT', 'IN-DESK'],
    ...['IN-LINE', 'IN-REMINDER', 'the plan of work', 'the plan of the mill'],
  ]) {
    assert.ok(all.includes(word), word);
    // Both for the eye and for a program; a file and a note stand there once, as themselves.
    if (word.startsWith('IN-') && word !== 'IN-LINE')
      assert.ok((files.get('data.json') ?? '').includes(word), `${word} in data.json`);
  }
  assert.ok((files.get('What I Know.html') ?? '').includes('IN-PERSON'));
  assert.deepEqual(dataOf(files)['lists'], [{ name: 'visits', rows: [{ place: 'IN-RECORD' }] }]);
  assert.deepEqual([...new Set(all.match(/OUT-[A-Z-]+/g))], []);
  assert.ok(!all.includes('harbour street'));

  // Both spaces of the vault are counted by themselves: a number of the other one is a word about it too.
  assert.deepEqual(countsOf(files), {
    ...{
      vault_values: 1,
      other_spaces: 4,
      not_known_of_which: 1,
      private_chats: 1,
      forgotten: 3,
      sign_ins: 1,
    },
    ...{ permissions: undefined, log: undefined, working_copies: undefined },
  });
  assert.deepEqual(made.counts, { threads: 2, messages: 6, files: 1, facts: 2, notes: 2 });
  assert.deepEqual(leftOutOf(files), made.leftOut);
  assert.deepEqual(dataOf(files)['leftOut'], made.leftOut);
  const start = files.get('Start Here.html') ?? '';
  assert.match(start, /What your vault keeps \(1 item\)/);
  assert.match(start, /4 things that also belong to another space/);
  // Of what is not in it there is no name either: a digest says which file it was.
  const inventory = JSON.parse(files.get('inventory.json') ?? '{}') as { files: { path: string }[] };
  assert.deepEqual(
    inventory.files.map((f) => f.path).toSorted(),
    [...files.keys()].filter((p) => p !== 'inventory.json'),
  );
});

async function preview(lab: ExportLab): Promise<Look> {
  const database = join(lab.outside, 'copy.sqlite');
  await lab.store.snapshotInto(database);
  cleanCopy(database);
  const works = lab.store.readTx((r) => worksOf(r, lab.home.view(r)));
  return lookAt({ database, root: lab.dir.root, space: 'work', device: DEVICE, works, at: lab.clock.now() });
}

test('export.look: what is shown before the signature is what the export then holds', async (t) => {
  const lab = await exportLab(t);
  const chat = lab.chat('work', 'Plans');
  const id = lab.chat('work', 'Other', { privateTo: OTHER_DEVICE });
  await lab.say(id, 'closed');
  await lab.say(chat, 'words', { name: 'a.txt', data: Buffer.alloc(300_000, 'a') });
  lab.fact({ value: 'a fact of work', space: 'work' });
  const look = await preview(lab);
  const { made } = await lab.export('work');
  assert.deepEqual([look.counts, look.leftOut], [made.counts, made.leftOut]);
  assert.ok(look.size >= made.size, `${look.size} is not less than ${made.size}`);
});

test('export.every_fact: the exports of all spaces together hold every fact, and none holds one of another space', async (t) => {
  const lab = await exportLab(t);
  const [work, home] = [lab.chat('work', 'A'), lab.chat('personal', 'B')];
  lab.fact({ value: 'W-own', space: 'work' });
  lab.fact({ value: 'W-learnt', from: await lab.say(work, 'one') });
  lab.fact({ value: 'P-own', space: 'personal' });
  lab.fact({ value: 'P-learnt', from: await lab.say(home, 'two') });
  lab.fact({ value: 'P-typed' });
  lab.fact({ value: 'P-of-a-message-that-is-gone', from: 'msg_01JZ0000000000000000000000' });
  const gone = lab.fact({ value: 'X-forgotten', space: 'work' });
  lab.forget(gone);
  const factsOf = (files: Files): string[] =>
    (dataOf(files)['facts'] as { value: string }[]).map((f) => f.value).toSorted();

  const [ofWork, ofHome] = [await lab.export('work'), await lab.export('personal')];
  assert.deepEqual(factsOf(ofWork.files), ['W-learnt', 'W-own']);
  assert.deepEqual(factsOf(ofHome.files), ['P-learnt', 'P-of-a-message-that-is-gone', 'P-own', 'P-typed']);
  // The export of work says that there are some more, and where they are.
  assert.equal(countsOf(ofWork.files)['not_known_of_which'], 2);
  assert.match(ofWork.files.get('Start Here.html') ?? '', /The export of Personal has them/);
  assert.equal(countsOf(ofHome.files)['not_known_of_which'], undefined);
});

test('export.unsettled: two things that may not both hold name each other, and none that is not in the export', async (t) => {
  const lab = await exportLab(t);
  const [old, now] = [
    lab.fact({ value: 'the grey door', space: 'work' }),
    lab.fact({ value: 'the red door', space: 'work' }),
  ];
  const gone = lab.fact({ value: 'the oak door', space: 'work' });
  insert(lab.store, 'fact_rivals', [
    { older: old, newer: now, created_at: 1 },
    { older: old, newer: gone, created_at: 1 },
  ]);
  lab.forget(gone);
  const { files } = await lab.export('work');
  const facts = dataOf(files)['facts'] as { id: string; unsettledWith?: string[] }[];
  const of = (id: string) => facts.find((f) => f.id === id)?.unsettledWith;
  assert.deepEqual([of(old), of(now)], [[now], [old]]);
  const page = files.get('What I Know.html') ?? '';
  assert.match(page, /the grey door[^]*Not settled, as you also said: the red door/);
  assert.ok(!everythingIn(files).includes('oak door'));
});

test('export.lost: a file that is damaged or gone is named in its chat, and does not stop the export', async (t) => {
  const lab = await exportLab(t);
  const chat = lab.chat('work', 'Pictures');
  const send = async (name: string): Promise<string> => {
    await lab.say(chat, `this is ${name}`, { name, data: Buffer.from(`the bytes of ${name}`) });
    const rows = lab.store.readTx((r) => r.prepare('SELECT sha256 FROM blobs ORDER BY rowid DESC').get());
    return String(rows?.['sha256']);
  };
  const [bent, gone] = [await send('bent.txt'), await send('gone.txt')];
  await send('good.txt');
  spoil(lab, bent);
  rmSync(join(lab.dir.blobs, gone), { force: true });

  const look = await preview(lab);
  const { files, made } = await lab.export('work');
  assert.deepEqual(look.counts, made.counts);
  assert.deepEqual(look.leftOut, made.leftOut);
  assert.deepEqual(leftOutOf(files), look.leftOut);
  assert.match(files.get('Start Here.html') ?? '', /2 files that were damaged/);
  assert.deepEqual(
    [...files.keys()].filter((p) => p.startsWith('Files/')).map((p) => p.slice(-8)),
    ['good.txt'],
  );
  assert.equal(countsOf(files)['lost_files'], 2);
  assert.equal(made.counts.files, 1);
  const page = files.get('Chats/Pictures.html') ?? '';
  for (const name of ['bent.txt', 'gone.txt']) assert.ok(page.includes(`${name}\nThis file was lost.`), name);
  assert.match(page, /href="\.\.\/Files\/[^"]*good\.txt"/);
});

test('export.journal: of a journal that names its spaces, each line goes with its own', async (t) => {
  const lab = await exportLab(t);
  const path = 'bots/main/journal/2026-12-24.md';
  await lab.edit({
    path,
    text: '# Thursday\n\n- 09:30 [work] W-line\n  W-more\n- 10:00 [personal] P-line\n- 11:00 N-line\n',
  });
  const [work, home] = [await lab.export('work'), await lab.export('personal')];
  const [ofWork, ofHome] = [work, home].map((e) => e.files.get(`Notes/${path}`) ?? '');
  assert.deepEqual(ofWork?.match(/[WPN]-\w+/g), ['W-line', 'W-more']);
  assert.deepEqual(ofHome?.match(/[WPN]-\w+/g), ['P-line', 'N-line']);
  assert.equal(countsOf(work.files)['not_known_of_which'], 1);
});

test('export.meetings: a meeting is a page beside the notes, and one of the other space is not there', async (t) => {
  const lab = await exportLab(t);
  const take = (space: string, title: string, words: string): void => {
    const id = lab.newId('mtg');
    const at = lab.clock.now();
    insert(lab.store, 'meetings', [
      {
        ...{ id, thread_id: lab.chat(space, title), device_id: DEVICE, bot: 'main', space, title },
        ...{ state: 'ended', sound: 'microphone', told: 1, started_at: at, ended_at: at, created_at: at },
      },
    ]);
    insert(lab.store, 'meeting_lines', [
      { meeting_id: id, n: 1, at: 65_000, who: 'room', text: words, created_at: at },
    ]);
  };
  take('work', 'The pier', 'IN-SAID');
  take('personal', 'OUT-MEETING', 'OUT-SAID');
  const { files } = await lab.export('work');
  assert.match(files.get('Notes/Meetings/The pier.md') ?? '', /1:05.*IN-SAID/);
  assert.doesNotMatch(everythingIn(files), /OUT-/);
});

test('export.goes_on: a chat that goes on from another one names it, or says that it is not there', async (t) => {
  const lab = await exportLab(t);
  const next = async (title: string, chat: string): Promise<void> => {
    const from = await lab.say(chat, `words of ${title}`);
    await lab.say(lab.chat('work', title, { from: [chat, from] }), 'and on');
  };
  await next('Plan B', lab.chat('work', 'Plan <A>'));
  await next('Alone', lab.chat('work', 'OUT-BOTH', { labels: labelled('work', 'personal') }));
  const { files } = await lab.export('work');
  const line = (title: string): string | undefined =>
    /It goes on from .*/.exec(files.get(`Chats/${title}.html`) ?? '')?.[0];
  const [, to = ''] =
    /^It goes on from <a href="\.\.\/([^"]+)">Plan &lt;A&gt;<\/a>\./.exec(line('Plan B') ?? '') ?? [];
  assert.match(files.get(decodeURIComponent(to)) ?? '', /words of Plan B/);
  assert.equal(line('Alone'), 'It goes on from a chat that is not in this export.</p>');
  const chats = dataOf(files)['chats'] as { id: string; title: string; goesOnFrom: string | null }[];
  const [a, b] = ['Plan <A>', 'Plan B'].map((title) => chats.find((c) => c.title === title));
  assert.deepEqual([a?.goesOnFrom, b?.goesOnFrom], [null, a?.id]);
  assert.ok(!everythingIn(files).includes('OUT-BOTH'));
});

test('export.same: the same moment gives the same files', async (t) => {
  const lab = await exportLab(t);
  await lab.say(lab.chat('work', 'Plans'), 'words', { name: 'a.txt', data: Buffer.from('a') });
  lab.fact({ value: 'a fact of work', space: 'work' });
  const [one, two] = [await lab.export('work'), await lab.export('work')];
  assert.deepEqual([...one.files], [...two.files]);
});

test('export.doubt: a value brought back by forgetting is uncertain in both copies', async (t) => {
  const lab = await exportLab(t);
  const id = lab.fact({ value: 'the green gate', space: 'work' });
  insert(lab.store, 'memory_audit', [
    { id: 'mark', op: 'in_doubt', target: id, origin: 'system', created_at: 1 },
  ]);
  const { files } = await lab.export('work');
  const facts = dataOf(files)['facts'] as { id: string; unsure?: boolean }[];
  assert.equal(facts.find((f) => f.id === id)?.unsure, true);
  assert.match(files.get('What I Know.html') ?? '', /the green gate[^]*Not settled/);
});

test('export.contents: a picture that a model made has the words for it beside its file', async (t) => {
  const lab = await exportLab(t);
  const chat = lab.chat('work', 'At the mill');
  await lab.say(chat, 'Draw the mill.');
  const made = card(lab, chat, 'file', { blob: 'c'.repeat(64), name: 'The mill.png' });
  card(lab, chat, 'file', { blob: 'd'.repeat(64), name: 'Plan.png' });
  insert(lab.store, 'made_pictures', [
    {
      ...{ id: lab.newId('mpc'), space: 'work', thread_id: chat, run_id: 'r', root_id: 'r', step_id: 's' },
      ...{ op: 'make', prompt: 'A mill by a stream', provider: 'openai', model: 'm', state: 'made' },
      ...{
        blob: 'c'.repeat(64),
        card_id: made,
        labels: JSON.stringify(NO_LABELS),
        after_n: 0,
        created_at: 0,
      },
    },
  ]);
  const all = everythingIn((await lab.export('work')).files);
  assert.equal(all.split('Made by a model: ').length - 1 >= 1, true, 'the words are not there');
  assert.match(all, /Made by a model: A mill by a stream/);
});
