import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, QuestionCard } from '@xinu/proto';
import type { RunContext } from '../../src/engine/types.ts';
import { cardOf, refOf } from '../../src/tools/outcome.ts';
import type { ToolContext, ToolResult, ToolWait } from '../../src/tools/types.ts';
import { rest } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { at } from '../support/race.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { type FakeTool, type ToolTest, fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';

interface Card {
  id: string;
  state: string;
  body: QuestionCard;
}
interface Lab {
  x: ToolTest;
  runId: string;
  /** What the call asks, one after the other. A test may change them. */
  prompts: string[];
  /** What the tool has read on each of its cards. */
  heard: string[];
  /** What the model has read of the call. */
  told: string[];
  cards(): Card[];
  states(): string[];
  /** The owner answers, whether anybody waits for it or not. */
  says(card: Card | undefined, answer: string): void;
}
function said(x: ToolTest, card: Card | undefined, answer: string): void {
  const { id, body } = card ?? assert.fail('there is no such card');
  x.tx((tx) => tx.updateCard(id, { state: 'resolved', resolvedBy: DEVICE, body: { ...body, answer } }));
}

/** One call that asks the owner several things on cards of their own, in a run that ends when the call has. */
async function lab(
  t: TestContext,
  prompts: string[],
  o: { effect?: 'internal_write' | 'external_effect'; before?: (x: ToolTest) => void; names?: false } = {},
): Promise<Lab> {
  const [heard, told]: string[][] = [[], []];
  const ask = (n: number, ctx: ToolContext): ToolResult => {
    const body: QuestionCard = { prompt: prompts[n] ?? '', options: ['Yes', 'No'], allowFreeText: false };
    const card = ctx.cards.create('question', body as unknown as JsonObject);
    const wait = { needs: 'question', expiresAt: 9e12, ...(o.names === false ? {} : { card }) } as ToolWait;
    return words('', { wait });
  };
  const desk: FakeTool = fakeTool('desk', {
    ask: { effect: o.effect ?? 'internal_write', does: (_, ctx) => ask(0, ctx) },
  });
  desk.resume = (_op, _args, ctx, end) => {
    const sql = "SELECT body ->> 'answer' AS answer FROM cards WHERE id = ?";
    const row = x.store.readTx((r) => r.prepare(sql).get([cardOf(end.wait) ?? '']));
    heard?.push(String(row?.['answer']));
    const next = end.asked.length;
    return Promise.resolve(next < prompts.length ? ask(next, ctx) : words('it is done'));
  };
  const x: ToolTest = await toolStart(t, [desk]);
  x.policy.usual = decision(o.effect === 'external_effect' ? 'ask' : 'allow');
  // As a runtime does it: it reads what the owner has said first, and takes nothing more while a call waits.
  x.worker.usual = async (ctx: RunContext) => {
    const isNew = x.steps(ctx.run.id).length === 0;
    if (isNew) ctx.commit((tx) => void ctx.takeInputs(tx));
    const back = await x.executor.resume(ctx);
    const all = isNew ? [await x.call(ctx, 'desk', { op: 'ask' })] : back.map((r) => r.result);
    for (const { stepId, wait } of all)
      if (wait !== undefined)
        return {
          ...{ state: 'needs_owner', needs: wait.needs, ref: refOf(stepId, wait), until: wait.expiresAt },
        };
    ctx.commit((tx) => void ctx.takeInputs(tx));
    told?.push(...all.map(textIn));
    return { state: 'succeeded' };
  };
  o.before?.(x);
  const runId = x.say(x.thread(), 'Tell them');
  await rest();
  const cards = (): Card[] =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT id, state, body FROM cards WHERE kind = 'question' ORDER BY rowid")
        .all([])
        .map((c) => ({
          ...{ id: String(c['id']), state: String(c['state']) },
          body: JSON.parse(String(c['body'])) as QuestionCard,
        })),
    );
  return {
    ...{ x, runId, prompts, cards, heard: heard ?? [], told: told ?? [] },
    states: () => cards().map((c) => c.state),
    says: (card, answer) => said(x, card, answer),
  };
}
/** A wait that forgets its card is an error of the compiler: with none here, the type would take it. */
export const NAMELESS: ToolWait[] = [
  // @ts-expect-error a question names its card
  { needs: 'question', expiresAt: 0 },
  // @ts-expect-error a challenge does
  { needs: 'challenge', expiresAt: 0 },
  // @ts-expect-error an unlock does
  { needs: 'unlock', expiresAt: 0 },
  // @ts-expect-error a sign-in names its card or the account
  { needs: 'sign_in', expiresAt: 0 },
];
const TWO = ['May Sam know?', 'May Kim know?'];

for (const [what, prompts] of Object.entries({
  'another question': TWO,
  'the same words once more': ['May they know?', 'May they know?'],
}))
  test(`card.own_answer: a second card of a call is asked anew, and a yes is no answer to it (${what})`, async (t) => {
    const l = await lab(t, [...prompts]);
    l.says(l.cards()[0], 'Yes');
    await rest();
    assert.deepEqual([l.x.run(l.runId).state, l.states()], ['needs_owner', ['resolved', 'open']]);
    assert.deepEqual(l.heard, ['Yes'], 'nobody has said anything to the second one');
    assert.equal(l.x.run(l.runId).waitRef, l.cards()[1]?.id);
    l.says(l.cards()[1], 'No');
    await rest();
    assert.deepEqual([l.x.run(l.runId).state, l.heard], ['succeeded', ['Yes', 'No']]);
    assert.deepEqual([l.told, l.cards().length], [['it is done'], 2]);
  });

test('card.own_answer: an answer on another card of the run ends no wait', async (t) => {
  const l = await lab(t, ['May Sam know?']);
  const { threadId } = l.x.run(l.runId);
  l.x.tx((tx) =>
    tx.putCard({
      ...{ kind: 'question', threadId, runId: l.runId, createdBy: 'bot', labels: NO_LABELS },
      body: { prompt: 'Something else?', options: ['Yes', 'No'], allowFreeText: false },
    }),
  );
  l.says(l.cards()[1], 'Yes');
  await rest();
  assert.deepEqual([l.x.run(l.runId).state, l.states()], ['needs_owner', ['open', 'resolved']]);
  assert.deepEqual([l.x.worker.seen.length, l.heard], [1, []], 'the run was not even woken');
  l.says(l.cards()[0], 'No');
  await rest();
  assert.deepEqual([l.x.run(l.runId).state, l.heard], ['succeeded', ['No']]);
});

test('card.own_answer: the yes to an action is no answer to the card that its call shows afterwards', async (t) => {
  const l = await lab(t, ['May Sam know?'], { effect: 'external_effect' });
  const actionId = String(
    l.x.store.readTx((r) => r.prepare('SELECT id FROM actions').get([]))?.['id'] ?? assert.fail('no action'),
  );
  assert.deepEqual([l.x.run(l.runId).needs, l.cards().length], ['approval', 0]);
  l.x.approve(actionId);
  await rest();
  assert.deepEqual(
    [l.x.state(actionId), l.x.run(l.runId).needs, l.states()],
    ['confirmed', 'question', ['open']],
  );
  assert.deepEqual(l.heard, []);
  l.says(l.cards()[0], 'No');
  await rest();
  assert.deepEqual([l.x.run(l.runId).state, l.heard], ['succeeded', ['No']]);
});

test('card.replay: a restart while the second card waits leaves it as it is', async (t) => {
  const l = await lab(t, [...TWO]);
  l.says(l.cards()[0], 'Yes');
  await rest();
  await l.x.crash();
  assert.deepEqual([l.x.run(l.runId).state, l.states()], ['needs_owner', ['resolved', 'open']]);
  l.says(l.cards()[1], 'No');
  await rest();
  assert.deepEqual([l.x.run(l.runId).state, l.heard, l.cards().length], ['succeeded', ['Yes', 'No'], 2]);
});

/** The daemon ends right after the call has made its next card, and before it is written down that it waits for it. */
async function cutOff(l: Lab, go: () => void, meanwhile: () => void = () => undefined): Promise<void> {
  const met: { restart?: Promise<void> } = {};
  at('before_park_commit', () => {
    meanwhile();
    met.restart = l.x.crash();
  });
  go();
  await rest();
  await (met.restart ?? assert.fail('the call never came to its next wait'));
  await rest();
}

test('card.replay: the same card after a restart is the same card, and is asked once', async (t) => {
  const l = await lab(t, [...TWO]);
  await cutOff(l, () => l.says(l.cards()[0], 'Yes'));
  assert.deepEqual([l.x.run(l.runId).state, l.states()], ['needs_owner', ['resolved', 'open']]);
  assert.deepEqual(l.heard, ['Yes', 'Yes'], 'the call went on twice from its first card');
  l.says(l.cards()[1], 'No');
  await rest();
  assert.deepEqual([l.x.run(l.runId).state, l.heard.at(-1), l.cards().length], ['succeeded', 'No', 2]);
});

test('card.replay: what the owner said on it before the restart counts for that card', async (t) => {
  const l = await lab(t, [...TWO, 'May Ada know?']);
  await cutOff(
    l,
    () => l.says(l.cards()[0], 'Yes'),
    () => l.says(l.cards()[1], 'No'),
  );
  assert.deepEqual(l.states(), ['resolved', 'resolved', 'open']);
  assert.deepEqual(l.heard, ['Yes', 'Yes', 'No']);
  assert.equal(l.x.run(l.runId).state, 'needs_owner', 'the third one is asked anew');
});

test('card.replay: a card that says something else after the restart is asked anew', async (t) => {
  for (const answer of [null, 'Yes']) {
    const l = await lab(t, [...TWO]);
    await cutOff(
      l,
      () => l.says(l.cards()[0], 'Yes'),
      () => {
        if (answer !== null) l.says(l.cards()[1], answer);
        l.prompts[1] = 'May Kim and Ada know?';
      },
    );
    const [, before, now, ...more] = l.cards();
    assert.deepEqual([before?.state, now?.state], [answer === null ? 'superseded' : 'resolved', 'open']);
    assert.deepEqual([now?.body.prompt, more, l.heard], ['May Kim and Ada know?', [], ['Yes', 'Yes']]);
    l.says(now, 'No');
    await rest();
    assert.deepEqual([l.x.run(l.runId).state, l.heard.at(-1)], ['succeeded', 'No']);
  }
});

test('card.replay: the card of a call that was cut off before its first wait takes no answer', async (t) => {
  const met: { restart?: Promise<void> } = {};
  const l = await lab(t, [...TWO], {
    before: (x) => at('before_park_commit', () => (met.restart = x.crash())),
  });
  await met.restart;
  await rest();
  assert.deepEqual(l.states(), ['superseded']);
  assert.deepEqual([l.told, l.x.run(l.runId).state], [['interrupted, result unknown'], 'succeeded']);
});

test('card.before: a call that waited before waits named their cards goes on with its own', async (t) => {
  const l = await lab(t, ['May Sam know?'], { names: false });
  const [step] = l.x.steps(l.runId);
  assert.equal(l.x.run(l.runId).waitRef, step?.id);
  await l.x.crash();
  l.says(l.cards()[0], 'No');
  await rest();
  assert.deepEqual([l.x.run(l.runId).state, l.heard], ['succeeded', ['No']]);
});
