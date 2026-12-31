import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { isSeenFirst, openedFor, repliesTo } from '../../src/voices/reply-to.ts';
import { signed } from '../support/engine-start.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, mailDaemon } from '../support/mail-daemon.ts';
import { DANA, knowsDana, mayAnswerDana, says } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

/** What opens a thread that goes on from no other, each with its reason. */
const OF_NO_WORK: Readonly<Record<string, string>> = {
  'policy/mandates/audience.ts':
    'a talk for notices, which the engine opens where the owner has put away every other',
};

test('reply.openers: every place that opens a thread considers what the earlier one was for', () => {
  const root = new URL('../../src/', import.meta.url);
  const openers = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => [file, readFileSync(new URL(file, root), 'utf8')] as const)
    .filter(([, code]) => /INSERT (?:OR \w+ )?INTO threads\b/i.test(code));
  assert.deepEqual(openers.map(([file]) => file).sort(), [
    'bots/delegation/links.ts',
    'bots/designer/opening.ts',
    'gateway/open-thread.ts',
    'policy/mandates/audience.ts',
    'scheduler/delivery.ts',
  ]);
  for (const [file, code] of openers)
    assert.equal(/goesOnThere\(t, /.test(code), OF_NO_WORK[file] === undefined, file);
});

for (const kind of ['spawn', 'handoff'])
  test(`daemon.reply_${kind}: what a reply chat hands on is seen first there too`, async (t) => {
    const job = 'Write the answer about the plan.';
    let account = '';
    let started = false;
    let written = false;
    const call = (name: string, args: JsonObject): Turn => ({
      events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
    });
    const ref = () => ({ channel: 'mail', account, threadId: 't-1', messageId: 'm-1' });
    const x = await mailDaemon(
      t,
      (seen) => {
        const text = textOf(seen);
        if (/^BRIEF /m.test(text)) {
          const reply = 'The plan comes tomorrow, and I will send it to you then.';
          return says(JSON.stringify({ text: reply, missing: [] }));
        }
        if (seen.tools.length === 0) return says('Done.');
        if (!started) {
          started = true;
          return kind === 'spawn'
            ? call('spawn_task', { op: 'spawn', title: 'Reply', instructions: job, tools: ['draft_message'] })
            : call('task', { op: 'handoff', bot: 'ada', body: job });
        }
        if (!written && /has given you this part|has handed this task/.test(text)) {
          written = true;
          return call('draft_message', {
            op: 'draft',
            channel: 'mail',
            brief: 'the plan comes tomorrow',
            intent: 'send_if_allowed',
            recipients: [{ handle: DANA }],
            thread: ref(),
          });
        }
        return says('Done.');
      },
      { spaces: ['personal', 'work'] },
    );
    const { d, mails } = x;
    account = (await x.connect('google', samAtWork, 'work')).mail;
    await allowMail(x, 'google', samAtWork, account);
    knowsDana(d);
    mails.box(samAtWork).put({
      id: 'm-1',
      thread: 't-1',
      at: d.host.clock.now() - 60_000,
      subject: 'Plan',
      text: 'When does the plan come?',
      headers: proofLines('google', 'firm.example'),
    });
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const parent = (thread as { id: string }).id;
    d.store.tx((tx) => {
      if (kind === 'handoff') {
        const at = d.host.clock.now();
        putBot(d.host, tx, {
          slug: 'ada',
          spaces: ['work'],
          soul: 'Ada answers letters.',
          at,
        });
        signed(tx, { kind: 'bot_permission', key: 'ada.tools.allow', value: ['draft_message'], at });
      }
      openedFor(tx, parent, ref(), d.host.clock.now());
    });
    if (kind === 'handoff') await mayAnswerDana(d, account, 't-1', true, 'ada');
    else await mayAnswerDana(d, account, 't-1');
    const answer = await d.ask(parent, 'Get help with this draft.');
    assert.equal(answer, 'succeeded', d.lines.slice(-6).join(''));
    const child = () => d.rows('SELECT thread_id, state FROM runs WHERE link = ?', kind)[0];
    await until('the helper has finished', () =>
      ['succeeded', 'needs_owner', 'failed'].includes(String(child()?.['state'])),
    );
    const id = String(child()?.['thread_id']);
    assert.notEqual(id, parent);
    assert.equal(written, true);
    const [row] = d.rows("SELECT body FROM cards WHERE thread_id = ? AND kind = 'draft'", id);
    assert.ok(row, d.lines.slice(-6).join(''));
    const card = JSON.parse(String(row['body'])) as DraftCard;
    assert.ok(card.grantMaySend, JSON.stringify([card.noGrant, card.flags, card.notes]));
    const states = d.rows('SELECT state FROM drafts WHERE thread_id = ?', id).map((r) => r['state']);
    const actions = d.rows('SELECT id FROM actions');
    const uses = d.rows('SELECT uses FROM grants')[0]?.['uses'];
    assert.deepEqual([states, mails.taken.length, actions.length, uses], [['open'], 0, 0, 0], card.notSent);
    assert.deepEqual(
      d.store.readTx((r) => [repliesTo(r, id), isSeenFirst(r, id)]),
      [ref(), true],
    );
  });
