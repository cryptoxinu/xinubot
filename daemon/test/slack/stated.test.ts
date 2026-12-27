import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftFact, JsonObject } from '@xinu/proto';
import { setAccess } from '../../src/connectors/slack/access.ts';
import { slackStated } from '../../src/connectors/slack/stated.ts';
import { DANA, LEE, OWNER } from '../support/fake-slack/index.ts';
import { until } from '../support/model-lab.ts';
import { type Shown, UNDO_MS, WROTE, slackDaemon } from '../support/slack-daemon.ts';
import { slackStart } from '../support/slack-start.ts';

const kinds = (facts: readonly DraftFact[] = []): string[] => facts.map((f) => f.kind);

test('slack.stated: code says whom a post calls, who else reads it and that it is the first one there', async (t) => {
  const x = await slackStart(t);
  const account = await x.link();
  const { there } = x;
  const { targets } = x.slackPort;
  const voice = { id: account, kind: 'slack', label: 'Acorn' };
  const stated = async (id: string, text: string) => {
    const target = await x.soon(targets.build(voice, [{ handle: id }] as never));
    return x.read((r) => slackStated(r, target as unknown as JsonObject, text));
  };
  const first = await stated('C0TEAM', 'It is done.');
  assert.deepEqual(first.to, [{ handle: 'C0TEAM', name: '#team' }]);
  assert.deepEqual(first.facts, [
    {
      ...{ kind: 'first_post', place: '#team' },
      text: 'This is the first post from Xinu Bot in #team. It also lets your bots draft and, after your approval, post there from now on.',
    },
    { kind: 'readers', place: '#team', count: 2, text: '2 other people read #team.' },
  ]);

  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'write'));
  assert.deepEqual(kinds((await stated('C0TEAM', 'It is done.')).facts), ['readers']);
  const [calls] = (await stated('C0TEAM', '@here and @channel: it is done. Write to me@everyone.example'))
    .facts;
  assert.deepEqual(calls, {
    ...{ kind: 'calls_everyone', place: '#team', words: ['@here', '@channel'] },
    text: '@here and @channel call everyone in #team.',
  });

  there.rooms.get('C0TEAM')?.members.push(LEE);
  const [other, readers] = (await stated('C0TEAM', 'It is done.')).facts;
  assert.deepEqual(
    [other?.kind, other?.count, other?.text],
    ['other_company', 1, '1 person from another company reads #team.'],
  );
  assert.equal(readers?.count, 3);

  // Shared with a company of whom nobody has come yet.
  there.room('C0JOIN', 'joint', [OWNER, DANA], { external: true });
  const [shared] = (await stated('C0JOIN', 'Done.')).facts;
  assert.deepEqual(shared, {
    ...{ kind: 'other_company', place: '#joint' },
    text: '#joint is shared with another company.',
  });
  // Of a direct message nobody has to hear how many read it.
  const talk = await stated('D0DANA', 'It is done.');
  assert.deepEqual([kinds(talk.facts), talk.to], [['first_post'], [{ handle: 'D0DANA', name: 'Dana Reed' }]]);
  // A draft whose words are gone names no place.
  assert.deepEqual(
    x.read((r) => slackStated(r, { purged: 'tmb_1' }, '')),
    { facts: [] },
  );
});

test('daemon.slack: what the owner has to know stands on the card and on the sheet, and when it has changed nothing is posted and they are asked anew', async (t) => {
  const x = await slackDaemon(t);
  const { d, there } = x;
  await x.mayPost();
  const said = there.say('C0TEAM', DANA, 'Where is the key?');
  const thread = { ts: said.ts };
  const words = (s: Shown): string[] => (s.warnings ?? []).filter((w) => w.includes('#team'));

  const one = await x.draft('C0TEAM', thread);
  assert.deepEqual(kinds(one.facts), ['first_post', 'readers']);
  assert.deepEqual(one.recipients, [{ handle: 'C0TEAM', name: '#team' }]);
  // An app from before this reads the grave ones among the warnings, and how many read it is none.
  assert.deepEqual(words(one), [one.facts?.[0]?.text]);

  // The yes opens the conversation, so by the time of the post it is the first one no more. For that nobody is asked again.
  const asked = await x.tap(one);
  assert.deepEqual([asked.facts, asked.warnings], [one.facts, one.warnings]);
  await d.waited(UNDO_MS + 500);
  await until('it has gone', () => x.now(one).state === 'sent');
  assert.equal(there.posted.length, 1);

  // It becomes the first one again between the yes and the post, as the owner takes the right to write there back.
  await x.sign({ in: 'C0TEAM' }, 'write');
  const again = await x.draft('C0TEAM', thread);
  assert.deepEqual(kinds(again.facts), ['readers']);
  await x.tap(again);
  await x.sign({ in: 'C0TEAM' }, null);
  await d.waited(UNDO_MS + 500);
  await until('it is the owner’s again', () => x.now(again).state === 'open');
  assert.equal(there.posted.length, 1);
  assert.deepEqual(kinds(x.now(again).facts), ['first_post', 'readers']);
  assert.match(x.now(again).notSent ?? '', /has changed since/);
  await x.sign({ in: 'C0TEAM' }, 'write');

  // Somebody of another company comes before the next yes: the card says so first, and the yes to that one counts.
  there.rooms.get('C0TEAM')?.members.push(LEE);
  await assert.rejects(x.tap(x.now(again)), /changed/);
  assert.deepEqual(kinds(x.now(again).facts), ['other_company', 'readers']);
  assert.match(words(x.now(again)).join(), /1 person from another company reads #team/);
  await x.send(x.now(again));
  assert.deepEqual(
    there.posted.map((p) => p.post.text),
    [WROTE, WROTE],
  );
  await until('the card says so', () => x.now(again).state === 'sent');
  assert.equal(x.now(again).facts, undefined, 'of what is over nothing is stated');

  // The owner adds a call to everybody, and the sheet says what that does.
  const two = await x.draft('C0TEAM', thread);
  const call = await x.send(two, `@channel ${WROTE}`);
  assert.deepEqual(kinds(call.facts), ['calls_everyone', 'other_company', 'readers']);
  assert.match(call.warnings?.[0] ?? '', /^@channel calls everyone in #team/);
  assert.equal(there.posted[2]?.post.text, `<!channel> ${WROTE}`);
});
