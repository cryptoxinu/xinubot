import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateEventFrame } from '@xinu/proto/validators';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { LETTERS, SECRETS } from '../support/secrets.ts';
import { NO_LABELS, codeIs, tempStore, typed } from '../support/temp-store.ts';

/** A secret as it is, as JSON writes it, and the inside of a key that is written in lines. */
const formsOf = (secret: string): string[] => [
  secret,
  JSON.stringify(secret).slice(1, -1),
  secret.split('\n')[1] ?? secret,
];

test('redact.before_write: thirty canaries, written through each function, are nowhere on the disk or in the log', (t) => {
  assert.equal(SECRETS.length, 30);
  const s = tempStore(t);
  const threadId = s.thread();
  const deviceId = s.newId('dev');
  const letters = { name: 'letters alone', secret: LETTERS, text: `Authorization: Bearer ${LETTERS}` };
  const all = [...SECRETS, letters];
  for (const [i, { text, name }] of all.entries()) {
    const op = { deviceId, clientOpId: `op-${i}`, bodyDigest: 'd' };
    const about = { threadId, createdBy: 'engine', labels: NO_LABELS } as const;
    const said = `Please keep this: ${text}`;
    // The owner's own words are taken out before the store, which refuses what was missed and writes none of it.
    assert.throws(
      () => s.store.tx((tx) => tx.acceptOwnerMessage({ ...op, threadId, blocks: typed(said) })),
      codeIs('intake_missed'),
      name,
    );
    const answer = s.store.runOp({ ...op, route: 'POST /threads/{id}/messages' }, (tx) => {
      tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: typed(said) });
      const id = tx.putCard({ ...about, kind: 'question', body: { prompt: said, allowFreeText: true } });
      tx.updateCard(id, { body: { prompt: `${said}!`, allowFreeText: true } });
      tx.putState({ key: `unsent:${threadId}`, value: { text: said }, deviceId });
      tx.append({ type: 'system.paused', payload: { by: said } });
      tx.prepare('UPDATE threads SET title = ? WHERE id = ?').run([tx.clean(said, null), threadId]);
      return { status: 200, response: { echo: said } };
    });
    assert.ok(!JSON.stringify(answer).includes(text), name);
    s.log.info('test', { said });
  }
  // A field of the log says what it holds, as one of a request does.
  s.log.info('test', { authorization: LETTERS, botToken: LETTERS });
  // The log is read before it is emptied: a line for each secret, with a stand-in in its place. Only names are told.
  const logged = s.lines.splice(0);
  const lines = logged.map((l) => JSON.parse(l) as Record<string, string>);
  const kept = lines.flatMap((l) => l['said'] ?? []);
  assert.equal(kept.length, all.length);
  for (const [i, { secret, name }] of all.entries()) {
    assert.match(kept[i]?.replaceAll('\n', ' ') ?? '', /^Please keep this: .*\[removed: \w+\]/, name);
    for (const form of formsOf(secret)) assert.ok(!logged.join('').includes(form), `${name}, in the log`);
  }
  const named = lines.at(-1);
  assert.deepEqual([named?.['authorization'], named?.['botToken']], ['[removed: token]', '[removed: token]']);
  s.log.info('test', { otp: 493027, password: 12345678, verificationCode: 4821, size: 493027, count: 4821 });
  const { otp, password, verificationCode, size, count } = JSON.parse(s.lines[0] ?? '') as Record<
    string,
    unknown
  >;
  assert.deepEqual(
    [otp, password, verificationCode, size, count],
    ['[removed: one_time_code]', '[removed: password]', '[removed: one_time_code]', 493027, 4821],
  );
  s.lines.length = 0;
  // Once with the write-ahead log still there, and once after an orderly stop.
  for (const stop of [() => undefined, () => s.close()]) {
    stop();
    const written = s.everything();
    assert.ok(written.includes('Please keep this'));
    for (const { secret, name } of all) {
      for (const form of formsOf(secret)) assert.ok(!written.includes(form), name);
    }
  }
  s.raw((db) => {
    const words = db.prepare('SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH ?');
    assert.equal(words.get('removed')?.['n'], 31);
    assert.equal(words.get(LETTERS)?.['n'], 0);
  });
});

test('redact.before_write: the ranges of a message still cover the same words', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const secret = SECRETS[3]?.text ?? '';
  const text = `before ${secret} after`;
  const at = text.indexOf('after');
  s.store.tx((tx) =>
    tx.putMessage({
      ...{ threadId, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [
        { type: 'text', text, inputKind: 'typed', ranges: [{ start: at, end: at + 5, kind: 'pasted' }] },
      ],
    }),
  );
  const row = s.store.readTx((r) => r.prepare('SELECT blocks FROM messages').get());
  const [block] = JSON.parse(String(row?.['blocks'])) as [
    { text: string; ranges: [{ start: number; end: number }] },
  ];
  assert.equal(block.text.slice(block.ranges[0].start, block.ranges[0].end), 'after');
});

test('log: one JSON object a line, no message of a foreign error, and a broken redactor keeps the words out', (t) => {
  const s = tempStore(t);
  s.lines.length = 0;
  s.log.error('failed', new Error('SELECT the words of the owner'), { size: 3, note: 'two\nlines' });
  assert.equal(s.lines.length, 1);
  assert.deepEqual(JSON.parse(s.lines[0] ?? ''), {
    ...{ at: new Date(s.clock.now()).toISOString(), level: 'error', event: 'failed' },
    ...{ size: 3, note: 'two\nlines', error: 'Error' },
  });
  const lines: string[] = [];
  const redactor = new PatternRedactor();
  redactor.redactJson = () => {
    throw new Error('broken');
  };
  createLogger({ write: (l) => lines.push(l), clock: s.clock, redactor }).info('e', { words: 'private' });
  assert.ok(lines[0]?.includes('[not logged]') && !lines[0].includes('private'));
});

test('redact.before_write: the row, the index and the event of a message hold the same words, and so do those of a card', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const end = 'the end';
  const texts = [
    'login code 4821 and 5678',
    'login code 4821, then the login code 5678',
    `login code 4821 5678 Authorization: Bearer ${LETTERS} and password: hunter2!`,
    `password: hunter2! password: hunter3!${SECRETS[3]?.text ?? ''}`,
    'x'.repeat(99_900) + ' login code 4821 and 5678',
  ];
  for (const words of texts) {
    const said = `${words} ${end}`;
    const start = said.length - end.length;
    const messageId = s.newId('msg');
    const { card } = s.store.tx((tx) => ({
      done: tx.putMessage({
        id: messageId,
        ...{ threadId, role: 'bot', source: 'bot', origin: 'agent' },
        blocks: [
          {
            type: 'text',
            text: said,
            inputKind: 'typed',
            ranges: [{ start, end: said.length, kind: 'pasted' }],
          },
        ],
      }),
      card: tx.putCard({
        ...{ threadId, createdBy: 'bot', labels: NO_LABELS },
        ...{ kind: 'question', body: { prompt: said.slice(-200), allowFreeText: true } },
      }),
    }));
    const read = (sql: string, id: string): string =>
      s.store.readTx((r) => String(Object.values(r.prepare(sql).get([id]) ?? {})[0]));
    const blocks = JSON.parse(read('SELECT blocks FROM messages WHERE id = ?', messageId)) as [
      { text: string; ranges: [{ start: number; end: number }] },
    ];
    const [{ text, ranges }] = blocks;
    assert.equal(text.slice(ranges[0].start, ranges[0].end), end);
    assert.equal(read('SELECT text FROM messages_fts WHERE id = ?', messageId), text);
    const events = s.store.readEvents({ after: 0, limit: 1000 });
    const payloads = events.map((e) => e.payload as unknown as Record<string, { id: string }>);
    const message = payloads.find((p) => p['message']?.id === messageId)?.['message'];
    assert.deepEqual((message as unknown as { blocks: unknown }).blocks, blocks);
    const shown = payloads.find((p) => p['card']?.id === card)?.['card'];
    assert.deepEqual(
      (shown as unknown as { body: unknown }).body,
      JSON.parse(read('SELECT body FROM cards WHERE id = ?', card)),
    );
    for (const e of events) assert.ok(validateEventFrame(e), JSON.stringify(validateEventFrame.faults));
  }
});

test('redact.before_write: an event that no client could read is refused before the commit', (t) => {
  const s = tempStore(t);
  const before = s.store.head();
  const by = 'x'.repeat(2_000_000);
  assert.throws(
    () => s.store.tx((tx) => tx.append({ type: 'system.paused', payload: { by, extra: 1 } as never })),
    codeIs('invalid_argument'),
  );
  assert.deepEqual(s.store.head(), before);
});
