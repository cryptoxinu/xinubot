import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DigestCard } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { DANA } from '../support/fake-slack/index.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type SlackDaemon, call, says, slackCall, slackDaemon } from '../support/slack-daemon.ts';
import { allOf, cardOnPhone, diesAt, ends, programsOf } from '../support/slack-killed.ts';

/** From the firing to the end of its run: each point that a digest comes by. */
const LANES = [
  [
    ...['before_occ_start', 'after_occ_start', 'before_occ_answer', 'after_occ_answer'],
    ...['before_lease_commit', 'after_occ_settle'],
  ],
  [
    'after_lease_commit',
    'before_reserve_commit',
    'after_settle_commit',
    'before_step_begin',
    'after_step_begin',
  ],
  [
    'before_step_end',
    'after_step_end',
    'before_terminal_commit',
    'after_terminal_commit',
    'before_occ_settle',
  ],
];
const SLUG = 'slack';
const OF_CHECK = 'Read it with the tool slack, operation history';

/** The writer of a digest, who goes by what stands in the request alone, as a run may begin again after a kill. */
function writes({ blocks }: Seen): Turn | undefined {
  const at = blocks.findLastIndex((b) => (b.text ?? b.body).includes(OF_CHECK));
  if (at === -1) return undefined;
  const words = blocks.slice(at).map((b) => b.text ?? b.body);
  const id = /"digest":"(dig_[0-9a-f-]+)"/.exec(words[0]?.replaceAll('\\"', '"') ?? '')?.[1] ?? 'none';
  const results = blocks.slice(at + 1).filter((b) => b.type === 'tool_result').length;
  if (results === 0) return slackCall('history', { digest: id });
  if (results > 1) return says('Done.');
  const refs = new Set(words.join('\n').match(/acc_[0-9A-Z]{26}\/C0TEAM\/\d+\.\d+/g) ?? []);
  return call('send_card', {
    ...{ op: 'digest', title: 'From Slack', range: { from: 1, to: 2 }, leftOut: 0 },
    items: [...refs].map((ref) => ({
      ...{ title: 'Dana asks something', summary: 'In one line.', source: { kind: 'slack', ref } },
      ...{ asksOwner: true, actions: ['open', 'dismiss'] },
    })),
  });
}

interface Gathers {
  x: SlackDaemon;
  points: readonly string[];
  start: Awaited<ReturnType<typeof programsOf>>;
}
async function gathers(t: TestContext, points: readonly string[]): Promise<Gathers> {
  const x = await slackDaemon(t, { answers: writes });
  const app = automationApp(x.d.phone);
  const made = await app.put(
    automation({
      ...{ slug: SLUG, name: 'Slack', prompt: 'Make the digest.', tools: ['slack'] },
      // Never by itself while this runs: each time is asked for.
      ...{ trigger: every('25 7 29 2 *'), gate: { builtin: 'slack.unread', params: {} } },
      budget: { perRunMicro: 1_000_000, perDayMicro: 50_000_000 },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  if (!made.free) await app.enable(made.ref);
  return { x, points, start: await programsOf(x) };
}
const names = (card: DigestCard, ts: string): boolean =>
  card.items.some((i) => i.source.ref.endsWith(`/C0TEAM/${ts}`));

async function killed({ x, points, start }: Gathers): Promise<void> {
  const app = automationApp(x.d.phone);
  const said: { point: string; ts: string }[] = [];
  for (const point of points) {
    const { ts } = x.there.say('C0TEAM', DANA, `Is it done (${point.replaceAll('_', ' ')})?`);
    said.push({ point, ts });
    const first = await start(point);
    await diesAt(first, point, app.run(SLUG));

    const next = await start();
    // What had fired before is made up for later, or as soon as the owner asks for it.
    await app.run(SLUG);
    const { id } = await cardOnPhone(x, 'digest', `the message of ${point}`, (c) => names(c.body, ts));
    // The owner opens it, as an automation rests after three results that nobody has opened.
    await x.d.phone.change('POST', `/cards/${id}/seen`);
    await ends(next);
  }
  const cards = x.d
    .rows("SELECT body FROM cards WHERE kind = 'digest'")
    .map((c) => JSON.parse(String(c['body'])) as DigestCard);
  for (const { point, ts } of said)
    assert.equal(cards.filter((c) => names(c, ts)).length, 1, `${point}: it stands on one card`);
  assert.equal(cards.length, points.length, 'one card for each time');
  assert.deepEqual(x.there.writes(), []);
}

test('digest.crash: killed at each point of a digest, each message stands on one card, and none is passed over', async (t) => {
  const all: Gathers[] = [];
  for (const points of LANES) all.push(await gathers(t, points));
  await allOf(all.map(killed));
});
