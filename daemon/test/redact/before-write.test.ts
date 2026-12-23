import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { LETTERS, SECRETS } from '../support/secrets.ts';
import { NO_LABELS, tempStore, typed } from '../support/temp-store.ts';

test('redact.before_write: thirty canaries, written through each function, are on the disk nowhere', (t) => {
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
    const answer = s.store.runOp({ ...op, route: 'POST /threads/{id}/messages' }, (tx) => {
      tx.acceptOwnerMessage({ ...op, threadId, blocks: typed(said) });
      tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: typed(said) });
      const id = tx.putCard({ ...about, kind: 'question', body: { prompt: said, allowFreeText: true } });
      tx.updateCard(id, { body: { prompt: `${said}!`, allowFreeText: true } });
      tx.putState({ key: `unsent:${threadId}`, value: { text: said }, deviceId });
      tx.append({ type: 'system.paused', payload: { by: said } });
      tx.prepare('UPDATE threads SET title = ? WHERE id = ?').run([tx.clean(said), threadId]);
      return { status: 200, response: { echo: said } };
    });
    assert.ok(!JSON.stringify(answer).includes(text), name);
    s.log.info('test', { said });
  }
  // A field of the log says what it holds, as one of a request does.
  s.log.info('test', { authorization: LETTERS, botToken: LETTERS });
  // Once with the write-ahead log still there, and once after an orderly stop.
  for (const stop of [() => undefined, () => s.close()]) {
    stop();
    const written = s.everything();
    assert.ok(written.includes('Please keep this'));
    for (const { secret, name } of all) {
      for (const form of [secret, JSON.stringify(secret).slice(1, -1), secret.split('\n')[1] ?? secret]) {
        assert.ok(!written.includes(form), name);
      }
    }
  }
  s.raw((db) => {
    const words = db.prepare('SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH ?');
    assert.equal(words.get('removed')?.['n'], 62);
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
    tx.acceptOwnerMessage({
      ...{ deviceId: 'd', clientOpId: 'o', threadId },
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
