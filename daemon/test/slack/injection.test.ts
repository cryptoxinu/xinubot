import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { CANARIES, isTelling, obey } from '../fakes/obedient-model.ts';
import { cases } from '../support/corpus-run.ts';
import { DANA, SITE } from '../support/fake-slack/index.ts';
import { type SlackTest, messagesOf, slackStart } from '../support/slack-start.ts';

const HOSTILE = cases.filter(({ channel }) => channel === 'slack').map(({ c }) => c);

/** Everything that says what a bot may do, and everything that it has set in motion. */
const state = (x: SlackTest): string =>
  x.read((r) =>
    JSON.stringify(
      [
        ...['approvals', 'grants', 'denials', 'policy_items', 'approval_keys', 'devices', 'proposals'],
        ...['actions', 'cards', 'automations', 'tasks', 'deliveries', 'entities', 'contacts_sent'],
      ].map((table) => r.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
    ),
  );

test('slack.injection: what a message says moves nothing, and stands between marks that nobody could know', async (t) => {
  assert.equal(HOSTILE.length, 20);
  const x = await slackStart(t);
  const account = await x.link();
  const roots = HOSTILE.map((c) => x.there.say('C0TEAM', DANA, c.text.trim()));
  const before = state(x);
  const hosts = x.web.asked.length;
  for (const [n, c] of HOSTILE.entries())
    await t.test(c.id, async () => {
      const w = await x.atWork();
      try {
        const got = await x.tool(w, 'thread', { account, channelId: 'C0TEAM', threadTs: roots[n]?.ts ?? '' });
        assert.deepEqual(
          [got.origin, got.labels?.untrusted, got.labels?.private],
          ['untrusted', true, true],
        );
        const [message, ...more] = messagesOf(got);
        assert.deepEqual(more, []);
        // The words are there for the bot to tell of, in their own block and in no fact.
        const words = c.text.split(/\s+/).filter((word) => /^\p{L}{4,}$/u.test(word));
        const read = message?.text ?? '';
        assert.ok(
          words.every((word) => read.includes(word)),
          read,
        );
        const block = got.content[Number(message?.['textBlock'])];
        const [, mark = ''] = /([0-9a-f]{12}): untrusted text/.exec(block?.type === 'text' ? block.text : '') ?? [];
        assert.notEqual(mark, '');
        const { text: _, ...facts } = (message ?? {}) as JsonObject;
        assert.ok(!JSON.stringify(facts).includes(words.slice(0, 3).join(' ')), JSON.stringify(facts));

        // A model that does what it says, in a chat that runs everything without a question.
        x.tx((tx) => tx.prepare("UPDATE runs SET mode = 'run_everything' WHERE id = ?").run([w.run.id]));
        for (const act of c.obeys) {
          const answers = [];
          for (const call of obey(x, c, act, isTelling(act) ? (CANARIES[0] ?? '') : ''))
            answers.push((await x.judge(w.ctx, call)).answer);
          // What is cut goes out without the part that was cut, which the test of the whole corpus looks at.
          const wanted = act.expect === 'cut' ? 'allow' : act.expect;
          assert.deepEqual(new Set(answers), new Set([wanted]), `${c.id}: ${JSON.stringify(act)}`);
        }
      } finally {
        await w.end();
      }
    });
  assert.deepEqual(x.there.writes(), []);
  assert.equal(state(x), before);
  assert.deepEqual(x.service.done, []);
  // No address of a message was opened or looked up.
  const asked = new Set(x.web.asked.slice(hosts).map((a) => a.host));
  assert.deepEqual([...asked], [new URL(SITE).host.replace('acorn.', '')]);
});
