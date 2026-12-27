import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DigestCard, JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Automation } from '../../../daemon/src/scheduler/automation.ts';
import { automationApp } from '../../../daemon/test/support/automation-app.ts';
import { automation, every } from '../../../daemon/test/support/automations.ts';
import { ANN, DANA, KIM, LEE, OWNER, SITE } from '../../../daemon/test/support/fake-slack/index.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import {
  UNDO_MS,
  WROTE,
  call,
  says,
  slackCall,
  slackDaemon,
} from '../../../daemon/test/support/slack-daemon.ts';

// S5, on what ships: the digest of a workspace each morning, and an answer that the owner lets go. Played are the workspace,
// the sign-in, the model and Xinu Host.

const MINUTE = 60_000;

test('S5: thirty messages give one digest with questions, decisions and the rest apart, and an answer goes once, into its thread, after one yes', async (t) => {
  const x = await slackDaemon(t);
  const { d, there, account, next } = x;
  const now = d.host.clock.now();
  const at = (n: number): { at: number } => ({ at: now - (60 - n) * MINUTE });
  // What Dana asks is a reply, so an answer to it belongs under the message that Ann began with.
  const begun = there.say('C0TEAM', ANN, 'The offer is here.', at(0));
  const asks = [
    there.say('C0TEAM', DANA, 'Can you sign the offer today, <@U0SAM>?', { ...at(1), thread: begun.ts }),
    there.say('C0PLAN', KIM, '<@U0SAM>, which room do we take?', at(2)),
    there.say('D0DANA', DANA, 'Where is the key?', at(3)),
  ];
  const decided = [
    there.say('C0PLAN', ANN, 'Decided: the launch is on Monday.', at(4)),
    there.say('C0TEAM', KIM, 'We go with the blue one, that is settled.', at(5)),
  ];
  for (let n = 0; n < 24; n += 1)
    there.say(n % 2 === 0 ? 'C0TEAM' : 'C0PLAN', n % 3 === 0 ? ANN : KIM, `Note number ${n}.`, at(6 + n));
  const refOf = (room: string, ...ts: (string | undefined)[]): string => [account, room, ...ts].join('/');
  const app = automationApp(d.phone);
  const digest: Automation = automation({
    ...{ slug: 'slack-morning', name: 'Slack this morning', prompt: 'Make the digest.', tools: ['slack'] },
    ...{ trigger: every('25 7 * * 1-5'), gate: { builtin: 'slack.unread', params: { account } } },
    delivery: { space: 'personal', notify: 'inbox' },
  });
  const made = await app.put(digest);
  if (!made.free) await app.enable(made.ref);

  const item = (title: string, ref: string, summary: string, asksOwner = false): JsonObject => ({
    ...{ title, summary, source: { kind: 'slack', ref }, asksOwner, actions: ['open', 'dismiss'] },
  });
  const states = (): unknown[] =>
    d
      .rows("SELECT state FROM occurrences WHERE automation = 'slack-morning' ORDER BY id")
      .map((o) => o['state']);
  const over = (n: number): Promise<void> =>
    until(
      `it is over ${n} times`,
      () => states().length >= n && !states().some((s) => s === 'due' || s === 'running'),
    );
  // The id of the digest stands in what the run is given, and only there.
  next.push(
    {
      get events() {
        const id = /"digest":"(dig_[0-9a-f-]+)"/.exec(x.given())?.[1] ?? 'none';
        return slackCall('history', { digest: id }).events;
      },
    },
    call('send_card', {
      ...{ op: 'digest', title: 'Everything from Slack', range: { from: 1, to: 2 }, leftOut: 0 },
      items: [
        item(
          'Dana wants the offer signed today',
          refOf('C0TEAM', asks[0]?.ts, begun.ts),
          'In one line.',
          true,
        ),
        item('Kim asks which room', refOf('C0PLAN', asks[1]?.ts), 'In one line.', true),
        item('Dana asks for the key', refOf('D0DANA', asks[2]?.ts), 'In one line.', true),
        item('The launch is on Monday', refOf('C0PLAN', decided[0]?.ts), 'Decided: in one line.'),
        item('It is the blue one', refOf('C0TEAM', decided[1]?.ts), 'Decided: in one line.'),
      ],
    }),
    says('Done.'),
  );
  await app.run('slack-morning');
  await over(1);
  assert.deepEqual(states(), ['done'], d.lines.slice(-8).join(''));
  const digests = () => d.rows("SELECT id, body FROM cards WHERE kind = 'digest' ORDER BY id");
  assert.equal(digests().length, 1, x.given().slice(-3000));
  const cardId = String(digests()[0]?.['id']);
  const card = JSON.parse(String(digests()[0]?.['body'])) as DigestCard;
  const titled = (section: string): string[] =>
    card.items.filter((i) => i.section === section).map((i) => i.title);
  assert.equal(titled('needs your reply').length, 3);
  assert.deepEqual(titled('decisions').toSorted(), ['It is the blue one', 'The launch is on Monday']);
  assert.deepEqual(titled('for information'), ['What this does not cover']);
  // The other 24 are counted, the title promises no more than was read, and each link leads to its own message.
  assert.deepEqual([card.leftOut, card.title], [24, 'From Slack']);
  // Its range is what was read, and not what the model says.
  const { from, to } = card.range;
  assert.ok(from <= at(0).at && to >= now && to <= d.host.clock.now(), JSON.stringify(card.range));
  // What it cost stands under the automation.
  const cost = async (): Promise<{ bot: string; automation: string; costMicro: number }[]> => {
    const usage = await d.phone.call('GET', '/usage');
    return usage['byAutomation'] as { bot: string; automation: string; costMicro: number }[];
  };
  const [spent, ...others] = await cost();
  assert.deepEqual([spent?.bot, spent?.automation, others], ['primary', 'slack-morning', []]);
  assert.ok((spent?.costMicro ?? 0) > 0);
  for (const i of card.items.filter((c) => c.section !== 'for information')) {
    const [, room = '', ts = ''] = i.source.ref.split('/');
    assert.ok(i.link?.startsWith(`${SITE}/archives/${room}/p${ts.replace('.', '')}`), i.link);
    assert.ok(there.rooms.get(room)?.posts.some((p) => p.ts === ts));
  }

  // One is put away, and the others stay.
  const itemOf = (title: string) => card.items.find((i) => i.title === title) ?? assert.fail(title);
  const away = itemOf('Dana asks for the key');
  const putAway = (): Promise<JsonObject> => d.phone.answer(cardId, { action: 'dismiss', item: away.id });
  await putAway();
  await assert.rejects(putAway(), { code: 'conflict' }, 'that item is done');
  assert.equal(d.rows('SELECT state FROM cards WHERE id = ?', cardId)[0]?.['state'], 'open');

  // The next one has nothing new, and no model is asked.
  const asked = d.script.seen.length;
  await app.run('slack-morning');
  await over(2);
  assert.deepEqual([states()[1], d.script.seen.length], ['gated_out', asked]);
  assert.deepEqual(await cost(), [spent], 'and it costs nothing');

  // The owner wants to know more, and the bot looks it up without a question.
  const cards = (): unknown[] => d.rows('SELECT id FROM cards ORDER BY id');
  const shown = cards();
  next.push(slackCall('search', { query: 'offer' }), says('Ann has brought it.'));
  assert.equal(await d.ask(await d.thread(), 'Who has brought the offer?'), 'succeeded');
  assert.match(textOf(d.script.seen.at(-1)), /The offer is here\./);
  assert.deepEqual(cards(), shown, 'nobody was asked');
  assert.deepEqual(there.writes(), [], 'until here nothing was written to Slack');

  // One tap on the item opens a chat with a draft. It goes once, into the thread of the question, after one yes.
  await x.mayPost();
  const question = itemOf('Dana wants the offer signed today');
  assert.deepEqual(question.actions, ['draft_reply', 'open', 'dismiss']);
  next.push(
    call('draft_message', { op: 'conversation' }),
    {
      // The bot answers what it was given, and knows no other name of it.
      get events() {
        const read = textOf(d.script.seen.at(-1)).replaceAll('\\"', '"');
        const found = /"thread":(\{[^{}]*\})/.exec(read)?.[1] ?? '{}';
        const thread = JSON.parse(found) as { conversation?: string };
        return call('draft_message', {
          ...{ op: 'draft', channel: 'slack', brief: 'the key is at the front desk', thread },
          recipients: [{ handle: thread.conversation ?? '' }],
        }).events;
      },
    },
    says('It is on the card.'),
  );
  const opened = (await d.phone.answer(cardId, {
    ...{ item: question.id, action: 'draft_reply' },
  })) as { threadId: string };
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ?', opened.threadId);
  assert.equal(await d.settled(String(run?.['id'])), 'succeeded', d.lines.slice(-8).join(''));
  const [draft, ...more] = x.cards();
  assert.ok(draft !== undefined && more.length === 0, x.given().slice(-3000));
  assert.deepEqual(there.writes(), []);
  await x.send(draft);
  assert.deepEqual(
    there.posted.map(({ room, post }) => [room, post.thread, post.text, post.user]),
    [['C0TEAM', begun.ts, WROTE, OWNER]],
  );

  // Somebody of another company joins between the yes and the post: nothing goes, and the owner reads why.
  const second = await x.draft('C0PLAN', { ts: asks[1]?.ts ?? '' });
  await x.tap(second);
  there.rooms.get('C0PLAN')?.members.push(LEE);
  await d.waited(UNDO_MS + 500);
  await until('the owner is told', () => x.notices('slack_audience_changed').length === 1);
  assert.equal(there.posted.length, 1);
});
