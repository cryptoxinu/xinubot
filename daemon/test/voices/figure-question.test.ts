import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DraftCard, JsonObject, QuestionCard } from '@xinu/proto';
import { calls, uses } from '../documents/support/talk.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { NOT_LEFT_OVER, upkept } from '../support/upkeep.ts';
import { withChannels } from '../support/voices-with-channels.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { shippedTracker } from '../trackers/support/lab.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const COLLECTION = 'company-metrics';
const PAGE = `/trackers/work/${COLLECTION}/records`;
const PLAN = 'The plan comes tomorrow.';
const TEXT = `Our revenue in November 2026 was €3.9m. ${PLAN}`;
const FIGURE = { metric: 'revenue', period: 'November 2026', value: 3.9, unit: 'EUR m' };
const WRITES = 'Text Nora what we earned in November.';
const LOOKS = 'What was our revenue in November 2026?';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const textOf = (seen: Seen): string =>
  [...seen.head.map((h) => h.body), ...seen.blocks.map((b) => b.text ?? b.body)].join('\n');
/** The bot drafts a text or looks for the figure, by what the owner has said, and the writer states it each time. */
function answers(seen: Seen): Turn {
  if (/^BRIEF /m.test(textOf(seen))) return says(JSON.stringify({ text: TEXT, missing: [] }));
  const last = seen.blocks.at(-1);
  if (last?.type === 'tool_result') return says('That is all that I have.');
  if (last?.text?.includes(WRITES) === true)
    return uses('draft_message', {
      ...{ op: 'draft', channel: 'text', recipients: [{ handle: '+12125550101' }] },
      brief: 'say what the revenue was, and that the plan comes',
    });
  if (last?.text?.includes(LOOKS) !== true) return says('Fine.');
  const { metric, period } = FIGURE;
  const where = Object.entries({ metric, period }).map(([field, value]) => ({ field, op: 'eq', value }));
  return calls('tracker', { op: 'query', collection: COLLECTION, where });
}

interface Lab {
  d: WholeDaemon;
  /** The owner says this in a chat of its own. Gives the run, which rests. */
  asks(text: string): Promise<{ runId: string; threadId: string; state: string }>;
  /** A draft with the figure that nobody has approved. Its card. */
  drafts(): Promise<string>;
  card(id: string): { state: string; body: DraftCard };
  /** What the card of the draft says of an open figure. */
  says(id: string): string | undefined;
  /** The question for the figure, whatever became of it, the newest first. */
  questions(): { id: string; state: string; prompt: string }[];
  /** So much time passes, and the upkeep that puts away what is left over has run after it. */
  passes(ms: number): Promise<void>;
  /** The owner writes the row on the phone, and says yes to it. */
  approves(): Promise<void>;
}
async function lab(t: TestContext): Promise<Lab> {
  const d = await wholeDaemon(t, answers, {
    swap: (m) => (m.name === 'voices' ? withChannels(m) : m),
    spaces: ['personal', 'work'],
    without: ['mail', 'slack', 'apple-messages'],
  });
  for (const part of ['bots', 'voices', 'trackers'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((tx) => {
    FixtureChannel.connect(tx, 'work', 'sam@work.example');
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
      files: Object.entries(shippedTracker('work', COLLECTION)).map(([path, text]) => ({ path, text })),
    });
  });
  const write = (values: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', PAGE, { op: { type: 'upsert', ...values } });
  // Of a metric without a row nobody could say what a text means by it.
  const recordId = (await write({ values: { ...FIGURE, status: 'draft' } }))['id'] as string;
  const x: Lab = {
    d,
    async asks(text) {
      const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
      const { id: threadId } = thread as { id: string };
      const runId = (await d.phone.send(threadId, text))['runId'] as string;
      return { runId, threadId, state: await d.settled(runId) };
    },
    async drafts() {
      const { threadId, state } = await x.asks(WRITES);
      assert.equal(state, 'succeeded', d.lines.slice(-8).join(''));
      const [card] = d.rows("SELECT id FROM cards WHERE kind = 'draft' AND thread_id = ?", threadId);
      return String(card?.['id']);
    },
    card(id) {
      const [card] = d.rows('SELECT state, body FROM cards WHERE id = ?', id);
      return { state: String(card?.['state']), body: JSON.parse(String(card?.['body'])) as DraftCard };
    },
    says: (id) => x.card(id).body.notes?.find((n) => n.flag === 'claim_open')?.text,
    questions: () =>
      d
        .rows(
          `SELECT id, state, body FROM cards WHERE kind = 'question' AND ${NOT_LEFT_OVER} ORDER BY rowid DESC`,
        )
        .map((c) => ({
          ...{ id: String(c['id']), state: String(c['state']) },
          prompt: (JSON.parse(String(c['body'])) as QuestionCard).prompt,
        })),
    passes: (ms) => upkept(d, ms),
    async approves() {
      const [now] = d.rows('SELECT rev FROM records WHERE id = ?', recordId);
      const values = { status: 'approved', as_of: '2026-11-30' };
      await write({ recordId, rev: Number(now?.['rev']), values });
    },
  };
  await x.asks('Good morning.');
  return x;
}
const stateOf = (x: Lab): string | undefined => x.questions()[0]?.state;

test('daemon.figure: the question of a draft stays while its figure is open, and ends with the text or the draft', async (t) => {
  const x = await lab(t);
  const first = await x.drafts();
  assert.match(x.questions()[0]?.prompt ?? '', /no approved figure for revenue for November 2026/);
  await x.passes(70 * MINUTE);
  await x.passes(DAY);
  assert.equal(stateOf(x), 'open', 'the owner looks a day later, and is still asked');
  assert.match(x.says(first) ?? '', /revenue €3\.9m has no approved figure behind it/);

  // Another text that states the same figure needs it as much.
  const edit = async (text: string): Promise<void> => {
    await x.d.phone.answer(first, { action: 'edit', rev: x.card(first).body.rev, text });
  };
  await edit(`${TEXT} See you there.`);
  await x.passes(20 * MINUTE);
  assert.equal(stateOf(x), 'open');
  assert.notEqual(x.says(first), undefined);
  await edit(PLAN);
  await until('nobody needs it', () => stateOf(x) !== 'open');
  assert.deepEqual([stateOf(x), x.says(first)], ['superseded', undefined]);

  // Two drafts share one, so it ends with the second.
  const [second, third] = [await x.drafts(), await x.drafts()];
  assert.deepEqual([x.questions().length, stateOf(x)], [2, 'open']);
  await x.d.phone.answer(second, { action: 'discard', rev: 1 });
  await x.passes(20 * MINUTE);
  assert.equal(stateOf(x), 'open');
  await x.d.phone.answer(third, { action: 'discard', rev: 1 });
  await until('both are gone', () => stateOf(x) !== 'open');
  assert.equal(stateOf(x), 'superseded');
});

test('daemon.figure: an answer after two days, an approval, and a week without a touch each end the question', async (t) => {
  const x = await lab(t);
  const first = await x.drafts();
  await x.passes(2 * DAY);
  await x.d.phone.answer(x.questions()[0]?.id ?? '', { option: 'Check again' });
  await x.passes(20 * MINUTE);
  assert.deepEqual([x.questions().length, stateOf(x)], [1, 'resolved']);
  assert.notEqual(x.says(first), undefined, 'the card goes on saying it');

  const second = await x.drafts();
  await x.passes(6 * DAY);
  assert.deepEqual([x.questions().length, stateOf(x)], [2, 'open']);
  await x.passes(2 * DAY);
  await until('the draft is over', () => x.card(second).state === 'expired');
  await until('its question is too', () => stateOf(x) !== 'open');

  const third = await x.drafts();
  await x.passes(DAY);
  assert.deepEqual([x.questions().length, stateOf(x)], [3, 'open']);
  await x.approves();
  await until('the figure is there', () => stateOf(x) !== 'open');
  assert.deepEqual([stateOf(x), x.says(third)], ['superseded', undefined]);
});

test('daemon.figure: a run that waits for a figure goes on when it is approved, and tells it', async (t) => {
  const x = await lab(t);
  const { runId, state } = await x.asks(LOOKS);
  assert.deepEqual([state, stateOf(x)], ['needs_owner', 'open']);
  const before = x.d.script.seen.length;
  await x.approves();
  await until('it goes on', () => x.d.script.seen.length > before);
  assert.equal(await x.d.settled(runId, 'needs_owner'), 'succeeded');
  assert.equal(stateOf(x), 'superseded');
  const told = JSON.stringify(x.d.script.seen.at(-1)?.blocks.at(-1) ?? null).replaceAll('\\', '');
  assert.match(told, /"value":3\.9/);
  assert.doesNotMatch(told, /Leave the figure out/);
});

test('daemon.figure: a draft that was left to the question of a run asks for itself when that one ends unanswered', async (t) => {
  const x = await lab(t);
  const { runId, threadId } = await x.asks(LOOKS);
  const draft = await x.drafts();
  assert.equal(x.questions().length, 1, 'one question for one figure');
  await x.d.phone.send(threadId, 'Never mind.');
  assert.equal(await x.d.settled(runId, 'needs_owner'), 'succeeded');
  await until('the draft asks', () => x.questions().length === 2);
  const [own, old] = x.questions();
  assert.deepEqual([own?.state, old?.state], ['open', 'superseded']);
  assert.match(own?.prompt ?? '', /this draft again/);
  await x.passes(DAY);
  assert.deepEqual([stateOf(x), x.questions().length], ['open', 2]);
  assert.notEqual(x.says(draft), undefined);
});
