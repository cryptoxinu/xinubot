import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MORE } from '../../src/connectors/more/open.ts';
import { Imap } from '../../src/connectors/mail/imap/index.ts';
import { writtenOut } from '../../src/connectors/mail/letter.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { cloud } from '../support/mail-cloud.ts';
import { signIn } from '../support/mail-daemon.ts';
import { desk, WROTE, says } from '../support/mail-desk.ts';
import { inTime } from '../support/mcp-start.ts';

test('the IMAP server receives one draft and no sent copy, even beside another folder named Drafts', async (t) => {
  const { x, imap, box, connect } = await cloud(t);
  imap.marks = true;
  imap.made.push('Shared/Drafts');
  const account = await connect();
  const server = new Imap({ clock: x.clock, ca: x.web.ca, dialer: () => x.port('guardedDialer') });
  const bytes = writtenOut({
    from: { address: box.person.email, name: null },
    to: ['one@example.test'],
    cc: [],
    bcc: [],
    subject: 'For later',
    text: Buffer.from('Later'),
    at: x.clock.now(),
    files: [],
    key: 'one',
  });
  const saved = await inTime(
    x,
    x
      .port('connections')
      .use(account, 'work', (c) => server.fileDraft(c, bytes, () => t.signal.throwIfAborted())),
  );
  assert.equal(saved, true);
  assert.equal(box.list((m) => m.folder === 'drafts').length, 1);
  assert.equal(box.list((m) => m.folder === 'sent').length, 0);
  assert.match(imap.said.find((s) => s.startsWith('APPEND')) ?? '', /\\Draft/);
});

test('daemon.mail: a real draft card goes to the connected mailbox without switching on sending', async (t) => {
  MORE.drafts = true;
  t.after(() => {
    MORE.drafts = false;
  });
  const x = await desk(t, 'google');
  const { d } = x;
  await signIn(d, x.auth.google, samAtWork, x.account, { use: 'read_write' });
  const { draftId, rev } = await x.draft();
  const draft = d.host.port('drafts').get(draftId);
  const tool = d.host
    .port('toolRegistry')
    .all()
    .find((t) => t.name === 'mail');
  assert.ok(tool?.operations['save_draft'] && typeof tool.facts === 'function');
  const ctx: ToolContext = {
    threadId: draft.threadId,
    bot: draft.bot,
    space: draft.space,
    runId: draft.runId,
    stepId: 'step',
    clock: d.host.clock,
    attended: true,
    signal: t.signal,
    stopping: t.signal,
    blobs: d.host.port('blobs'),
    cards: { create: () => assert.fail(), update: () => assert.fail() },
    progress: () => undefined,
    commit: () => assert.fail(),
  };
  const args = { draftId, rev };
  await assert.rejects(
    async () => tool.facts?.('save_draft', args, { ...ctx, threadId: 'different' }),
    /conversation/,
  );
  x.web.set('gmail.googleapis.com/gmail/v1/users/me/drafts', { status: 200, body: '{"id":"draft1"}' });
  let called = false;
  d.script.script.answer = () => {
    if (called) return says('Saved.');
    called = true;
    return {
      events: [
        {
          tool_call: { name: 'tool_call', args: { op: 'call', name: 'mail', operation: 'save_draft', args } },
        },
        { stop: 'tool_calls' },
      ],
    };
  };
  assert.equal(
    await d.ask(draft.threadId, 'Save that in my mail drafts.'),
    'succeeded',
    d.lines.slice(-6).join('\n'),
  );
  assert.equal(d.rows("SELECT state FROM actions WHERE operation='save_draft'")[0]?.['state'], 'confirmed');
  const posts = x.web.asked.filter((a) => a.host === 'gmail.googleapis.com' && a.method === 'POST');
  assert.equal(posts.length, 1);
  const { message } = JSON.parse(posts[0]!.body) as { message: { threadId: string; raw: string } };
  assert.equal(message.threadId, 't-1');
  const body = Buffer.from(message.raw, 'base64url').toString();
  assert.match(body, /In-Reply-To: <m-1@mail.example>/);
  assert.ok(body.includes(Buffer.from(WROTE).toString('base64')));
  assert.deepEqual(x.mails.taken, []);
  const approved = await tool.facts('save_draft', args, ctx);
  x.web.set('gmail.googleapis.com/gmail/v1/users/me/drafts', { status: 403 });
  await assert.rejects(
    tool.run('save_draft', args, { ...ctx, key: 'second', approved }),
    /account does not allow/,
  );
  const [account] = d.rows('SELECT config,state FROM accounts WHERE id = ?', x.account);
  assert.equal(account?.['state'], 'ok');
  assert.match(String(account?.['config']), /more_access_needed/);
});
