import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { CREATORS } from '../../src/store/cards.ts';
import type { CardContent, EventRow, OwnerStateRow } from '../../src/store/index.ts';
import { cardFor } from '../support/fake-gate.ts';
import { sample } from '../support/routes.ts';
import { DEVICE, NO_LABELS, codeIs, fake, tempStore, typed } from '../support/temp-store.ts';

test('owner_state.store: revisions rise, a cleared value stays listed, listeners hear after the commit', (t) => {
  const s = tempStore(t);
  const key = `unsent:${s.thread()}`;
  const put = (value: Json | null, k = key): OwnerStateRow =>
    s.store.tx((tx) => tx.putState({ key: k, value, deviceId: DEVICE }));
  const heard: OwnerStateRow[][] = [];
  s.store.onState((rows) => heard.push(rows));
  const before = s.store.head().seq;
  assert.throws(
    () =>
      s.store.tx((tx) => {
        tx.putState({ key, value: { text: 'lost' }, deviceId: DEVICE });
        assert.equal(heard.length, 0);
        throw new Error('no');
      }),
    /no/,
  );
  assert.equal(heard.length, 0);
  const a = put({ text: 'one' });
  const b = put({ pinned: [] }, 'roster');
  const c = put(null);
  assert.deepEqual(
    [a, b, c].map((r) => [r.rev, r.stateSeq]),
    [
      [1, 1],
      [1, 2],
      [2, 3],
    ],
  );
  assert.deepEqual(heard, [[a], [b], [c]]);
  assert.deepEqual(s.store.ownerState({ after: 0 }), [b, c]);
  assert.deepEqual(s.store.ownerState({ after: 2 }), [c]);
  assert.deepEqual(s.store.ownerState({ key }), [c]);
  assert.equal(c.value, null);
  assert.equal(s.store.head().seq, before);
  assert.throws(() => put({}, 'other'), codeIs('invalid_argument'));
});

test('owner_state.store: sending clears the text it was made of, and leaves a newer one', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const key = `unsent:${threadId}`;
  const put = (text: string): number =>
    s.store.tx((tx) => tx.putState({ key, value: { text }, deviceId: DEVICE })).rev;
  let n = 0;
  const send = (composerRev?: number): void =>
    void s.store.tx((tx) =>
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `op-${n++}`, threadId, blocks: typed('sent') },
        ...(composerRev === undefined ? {} : { composerRev }),
      }),
    );
  const value = (): Json | null | undefined => s.store.ownerState({ key })[0]?.value;
  const first = put('hello');
  const second = put('hello, and more');
  send(first);
  send();
  assert.deepEqual(value(), { text: 'hello, and more' });
  send(second);
  assert.equal(value(), null);
});

test('owner_state.store: a canary is redacted, its ranges move along, and the words are in no other place', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const key = `unsent:${threadId}`;
  const secret = fake('sk-ant-', 40);
  const text = `use ${secret} for zebra`;
  const start = text.indexOf('zebra');
  const value = { text, ranges: [{ start, end: start + 5, kind: 'pasted' }] };
  s.store.tx((tx) => tx.putState({ key, value, deviceId: DEVICE }));
  const kept = s.store.ownerState({ key })[0]?.value as typeof value;
  const range = kept.ranges[0];
  assert.equal(kept.text.slice(range?.start, range?.end), 'zebra');
  assert.ok(!s.everything().includes(secret));
  s.raw((db) => {
    const holds = (table: string): number =>
      db
        .prepare(`SELECT * FROM ${table}`)
        .all()
        .filter((r) => JSON.stringify(r).includes('zebra')).length;
    assert.deepEqual([holds('owner_state'), holds('events'), holds('messages_fts')], [1, 0, 0]);
  });
  assert.ok(!s.lines.join('').includes('zebra'));
});

test('owner_state.store: a file in unsent text is held until the text goes', async (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const key = `unsent:${threadId}`;
  const { sha256 } = await s.blobs.put([Buffer.from('a picture')] as never, {
    ...{ mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: 100 },
  });
  const put = (value: Json | null): void =>
    void s.store.tx((tx) => tx.putState({ key, value, deviceId: DEVICE }));
  const refs = (): unknown => s.store.readTx((r) => r.prepare('SELECT refs FROM blobs').get()?.['refs']);
  put({ text: '', attachments: [{ blob: sha256 }] });
  put({ text: 'more', attachments: [{ blob: sha256 }] });
  assert.equal(refs(), 1);
  put(null);
  assert.equal(refs(), 0);
});

test('inbox.badge: it counts what waits for the owner, no unread answer, and is told only when it changes', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const heard: Json[] = [];
  s.store.onCommit((events: EventRow[]) =>
    heard.push(...events.filter((e) => e.type === 'inbox.changed').map((e) => e.payload)),
  );
  const card = s.store.tx((tx) =>
    tx.putCard({
      ...{ threadId, createdBy: 'bot', labels: NO_LABELS },
      ...{ kind: 'question', body: { prompt: 'Which one?', allowFreeText: true } },
    }),
  );
  s.store.tx((tx) =>
    tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: typed('done') }),
  );
  s.store.tx((tx) =>
    tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: typed('and more') }),
  );
  const seq = s.store.head().seq;
  s.store.tx((tx) => tx.putState({ key: `read:${threadId}`, value: { seq }, deviceId: DEVICE }));
  s.store.tx((tx) => tx.updateCard(card, { state: 'resolved', resolvedBy: DEVICE }));
  assert.deepEqual(heard, [
    { counts: { question: 1 }, badge: 1 },
    { counts: {}, badge: 0 },
  ]);
  assert.throws(
    () => s.store.tx((tx) => tx.updateCard(card, { state: 'resolved', resolvedBy: 'd2' })),
    (e: { details?: { resolvedBy?: string } }) => codeIs('conflict')(e) && e.details?.resolvedBy === DEVICE,
  );
});

test('inbox.badge: a thread that is archived no longer counts', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  s.store.tx((tx) =>
    tx.putCard({
      ...{ threadId, createdBy: 'bot', labels: NO_LABELS },
      ...{ kind: 'question', body: { prompt: 'Which one?', allowFreeText: true } },
    }),
  );
  const archivedAt = s.clock.now();
  const id = { id: threadId, bot: 'main', space: 'work', title: 'A thread', sessionNo: 1 };
  s.store.tx((tx) => {
    tx.prepare('UPDATE threads SET archived_at = ? WHERE id = ?').run([archivedAt, threadId]);
    const thread = { ...id, labels: NO_LABELS, archivedAt, createdAt: archivedAt };
    tx.append({ type: 'thread.updated', threadId, payload: { thread } });
  });
  const last = s.store.readEvents({ after: 0, limit: 100 }).at(-1);
  assert.deepEqual([last?.type, last?.payload], ['inbox.changed', { counts: {}, badge: 0 }]);
});

test('inbox.screen_help: only a bot asks, and the badge clears on hand-back', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const ask = (createdBy: 'bot' | 'engine') =>
    s.store.tx((tx) =>
      tx.putCard({
        kind: 'screen_help',
        threadId,
        createdBy,
        labels: NO_LABELS,
        body: { computer: 'cmp_scripted_work', question: 'Which seat?' },
      }),
    );
  assert.throws(() => ask('engine'), /only the bot makes a card/);
  const id = ask('bot');
  s.store.tx((tx) => tx.updateCard(id, { state: 'resolved', resolvedBy: null }));
  const told = s.store.readEvents({ after: 0, limit: 100 }).filter((e) => e.type === 'inbox.changed');
  assert.deepEqual(
    told.map((e) => e.payload),
    [
      { counts: { screen_help: 1 }, badge: 1 },
      { counts: {}, badge: 0 },
    ],
  );
});

test('inbox.file_cards: the places to look at and a file to work on wait for the owner, a document does not', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const { sha256 } = s.store.tx((tx) =>
    s.blobs.putIn(tx, Buffer.from('a page'), {
      ...{ mediaType: 'image/png', origin: 'agent' as const, labels: NO_LABELS },
    }),
  );
  const jobId = 'fjb_01JZ0000000000000000000001';
  const put = (card: CardContent): string =>
    s.store.tx((tx) => tx.putCard({ ...card, threadId, createdBy: 'bot', labels: NO_LABELS }));
  put({
    kind: 'redact_review',
    body: { jobId, name: 'a.pdf', digest: 'b'.repeat(64), pages: [{ page: 1, picture: sha256 }], places: [] },
  });
  put({
    kind: 'file_handoff',
    body: { jobId, blob: sha256, name: 'a.pdf', wanted: 'A Word file made of it', opens: true },
  });
  put({
    kind: 'document',
    body: {
      ...{ docId: 'doc_01JZ0000000000000000000001', version: 1, title: 'The lease', finished: false },
      ...{ pages: [], findings: [], fields: [] },
    },
  });
  assert.deepEqual(s.store.inbox(null), { counts: { redact_review: 1, file_handoff: 1 }, badge: 2 });
});

test('inbox.quiet: what was changed and can be taken back counts nowhere, and any other notice does', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const quiet = ['files_changed', 'reminder_made', 'reminder_changed', 'daypart_changed'];
  for (const code of [...quiet, 'attention_less', 'attention_held', 'files_put_back'])
    s.store.tx((tx) =>
      tx.putCard({
        ...{ kind: 'notice', threadId, createdBy: 'engine', labels: NO_LABELS },
        body: { code, text: 'x', actions: ['ack'] },
      }),
    );
  const told = s.store.readEvents({ after: 0, limit: 100 }).filter((e) => e.type === 'inbox.changed');
  assert.deepEqual(
    told.map((e) => e.payload),
    [{ counts: { notice: 1 }, badge: 1 }],
  );
});

test('cards.makers: only its makers make a card, and the apps know the same ones', (t) => {
  const file = join(import.meta.dirname, '../../../proto/fixtures/card-creators.json');
  assert.deepEqual(CREATORS, JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>);
  const s = tempStore(t);
  const threadId = s.thread();
  const put = (createdBy: 'bot' | 'engine', card: CardContent): string =>
    s.store.tx((tx) => tx.putCard({ threadId, createdBy, labels: NO_LABELS, ...card }));
  const approval: CardContent = { kind: 'approval', body: cardFor(`act_${'0'.repeat(26)}`) };
  assert.throws(() => put('bot', approval), /only the engine makes a card of kind approval/);
  assert.match(put('engine', approval), /^crd_/);
  const progress: CardContent = { kind: 'progress', body: sample('ProgressCard') };
  assert.throws(() => put('engine', progress), /only the bot makes a card of kind progress/);
  assert.match(put('bot', progress), /^crd_/);
  const text: CardContent = { kind: 'text', body: { markdown: 'It rains.' } };
  for (const by of ['bot', 'engine'] as const) assert.match(put(by, text), /^crd_/);
});
