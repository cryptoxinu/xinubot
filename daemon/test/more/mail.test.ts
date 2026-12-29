import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import { fileDraft } from '../../src/connectors/mail/file-draft.ts';
import type { Letter } from '../../src/connectors/mail/letter.ts';
import { localDraft } from '../../src/connectors/more/mac.ts';
import type { Ask } from '../../src/web/http.ts';

const c: Credentials = { token: () => Promise.resolve('mock'), entry: () => undefined, claims: () => null };
const letter: Letter = {
  from: { address: 'mail@example.test', name: null },
  to: ['other@example.test'],
  cc: [],
  bcc: ['copy@example.test'],
  subject: 'Re: Documents',
  key: 'sample',
  at: 0,
  text: Buffer.from('Here it is.'),
  answers: { id: 'answer@example.test', references: ['first@example.test'] },
  files: [{ name: 'file.txt', mediaType: 'text/plain', data: Buffer.from('contents') }],
};
const reply = { messageId: 'original', threadId: 'thread' };
test('Mail receives just the selected account, reply, text, recipients and named files', async (t) => {
  await localDraft(letter, t.signal, (q, signal) => {
    assert.equal(signal, t.signal);
    assert.deepEqual(q, {
      kind: 'mail',
      from: letter.from.address,
      reply: letter.answers?.id,
      to: letter.to,
      cc: letter.cc,
      bcc: letter.bcc,
      subject: letter.subject,
      text: 'Here it is.',
      files: [{ name: 'file.txt', bytes: Buffer.from('contents').toString('base64') }],
    });
    return Promise.resolve({ saved: true });
  });
});
for (const provider of ['imap', 'gmail', 'graph'] as const) {
  test(`draft only, in the right thread at ${provider}`, async (t) => {
    let body = '';
    const http = {
      ask(q: Ask) {
        assert.equal(q.method, 'POST');
        if (provider === 'graph') {
          assert.equal(q.url.pathname, '/v1.0/me/messages/original/createReply');
          body = Buffer.from(String(q.body), 'base64').toString();
        } else {
          assert.equal(q.url.pathname, '/gmail/v1/users/me/drafts');
          const { message } = JSON.parse(String(q.body)) as { message: { raw: string; threadId: string } };
          assert.equal(message.threadId, reply.threadId);
          body = Buffer.from(message.raw, 'base64url').toString();
        }
        q.onLine?.();
        return Promise.resolve({ status: 201, headers: {}, body: Buffer.from('{"id":"saved"}') });
      },
    };
    await fileDraft(
      {
        http,
        imap: {
          fileDraft: (_c, raw, check) => {
            check();
            body = raw.toString();
            return Promise.resolve(true);
          },
        },
        local: () => assert.fail(),
      },
      provider,
      c,
      letter,
      reply,
      t.signal,
      () => t.signal.throwIfAborted(),
    );
    assert.match(body, /In-Reply-To: <answer@example.test>/);
    assert.match(body, /References: <first@example.test>\s+<answer@example.test>/);
    assert.match(body, /filename="file.txt"/);
    assert.ok(body.includes(Buffer.from('contents').toString('base64')));
    assert.match(body, /Bcc: copy@example.test/);
  });
}
test('only an absent Drafts mailbox leads to Mail, never an uncertain append', async (t) => {
  let calls = 0;
  const p = {
    http: { ask: () => assert.fail() },
    imap: { fileDraft: () => Promise.resolve(false) },
    local: () => {
      calls++;
      return Promise.resolve();
    },
  };
  await fileDraft(p, 'imap', c, letter, reply, t.signal, () => undefined);
  assert.equal(calls, 1);
  await assert.rejects(
    fileDraft(
      { ...p, imap: { fileDraft: () => Promise.reject(new Error('lost reply')) } },
      'imap',
      c,
      letter,
      reply,
      t.signal,
      () => undefined,
    ),
    /lost reply/,
  );
  assert.equal(calls, 1);
});
