import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { ScriptedDevice } from '../../../daemon/test/support/scripted-client.ts';
import { calls, posting, says } from '../../src/world/story.ts';
import { Refused, newWorld } from '../../src/world/world.ts';

type Say = 'once' | 'deny';
const HOUR_MS = 61 * 60_000;
/** Past the time in which the owner can take a send back. */
const UNDO_MS = 11_000;

async function race(t: TestContext, first: 'phone' | 'mac', says: [Say, Say]): Promise<void> {
  const w = await newWorld(t, { turns: posting() });
  const run = await w.ask('Tell them when lunch is.');
  await w.runIs(run, 'needs_owner');
  const action = await w.actionOf(run);
  const both = first === 'phone' ? [w.phone, w.mac] : [w.mac, w.phone];
  // Signed before, so that nothing lies between the two requests.
  const bodies: JsonObject[] = [];
  for (const [i, by] of both.entries())
    bodies.push(says[i] === 'once' ? await w.approval(by, action) : { decision: 'deny' });
  const sent = both.map((by, i) => by.change('POST', `/actions/${action}/decision`, bodies[i] ?? {}));
  const answers = await Promise.allSettled(sent);

  const taken = answers.findIndex((a) => a.status === 'fulfilled');
  const lost = answers.find((a) => a.status === 'rejected');
  assert.equal(answers.filter((a) => a.status === 'fulfilled').length, 1);
  const winner = both[taken] as ScriptedDevice;
  assert.ok(lost?.reason instanceof Refused, String(lost?.reason));
  assert.equal(lost.reason.code, 'conflict');
  const { resolvedBy, resolvedAt } = (lost.reason.answer.body['details'] ??
    lost.reason.answer.body) as JsonObject;
  assert.equal(resolvedBy, winner.id);
  assert.equal(typeof resolvedAt, 'number');

  await w.runIs(run, 'succeeded');
  assert.equal(w.outside.done.length, says[taken] === 'once' ? 1 : 0);
  assert.equal((await w.action(action))['state'], says[taken] === 'once' ? 'confirmed' : 'refused');
  const card = String((await w.cardOf(action))['id']);
  for (const by of both) {
    await by.sync();
    const shown = by
      .applied()
      .filter((e) => e.type === 'card.updated')
      .map((e) => e.payload as unknown as { id?: string; card?: JsonObject } & JsonObject)
      .map((p) => p.card ?? p)
      .findLast((c) => c['id'] === card);
    assert.deepEqual(
      [shown?.['state'], shown?.['resolvedBy'], shown?.['resolvedAt']],
      ['resolved', winner.id, resolvedAt],
      by.kind,
    );
  }
  assert.deepEqual(await w.faults(), []);
}

for (const says of [
  ['once', 'once'],
  ['once', 'deny'],
  ['deny', 'once'],
] as [Say, Say][])
  for (const first of ['phone', 'mac'] as const)
    test(`composition.first_answer_wins: ${first} first, ${says.join(' against ')}`, (t) =>
      race(t, first, says));

test('composition.draft_stands: a mail that did not go out is still on its card, and the bot reads that and writes no second one', async (t) => {
  const w = await newWorld(t, {
    mac: false,
    turns: (seen) =>
      JSON.stringify(seen.blocks).includes('See you there')
        ? says('It waits on your card.')
        : calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: 'See you there' }),
  });
  const cases: Record<string, (mail: string) => Promise<unknown>> = {
    async undone(mail) {
      await w.approve(w.phone, mail);
      await w.onDraft(w.phone, mail, 'undo');
    },
    edited: (mail) => w.onDraft(w.phone, mail, 'edit', { text: 'See you there at one' }),
    async failed(mail) {
      await w.daemon.arm({ fault: 'after_dispatch_commit:1' });
      await w.approve(w.phone, mail);
      await w.later(UNDO_MS).catch(() => undefined);
      await w.died();
      await w.start();
      await w.actionIs(mail, 'failed');
    },
    // Nobody writes: the wait of the run ends with the approval.
    expired: () => w.later(HOUR_MS),
  };
  for (const [how, happens] of Object.entries(cases)) {
    const thread = await w.thread();
    const run = (await w.phone.send(thread, 'Write to Sam.'))['runId'] as string;
    await w.runIs(run, 'needs_owner');
    const mail = await w.actionOf(run);
    await happens(mail);
    if (how !== 'expired') await w.phone.send(thread, 'And now?');
    await w.runIs(run, 'succeeded');
    const heard = w.provider.seen.at(-1)?.blocks.filter((b) => b.type === 'tool_result') ?? [];
    const [text = ''] = heard.map((b) => String((JSON.parse(b.body) as { content: unknown }).content));
    assert.match(
      text,
      /this send did not happen.* still on a card of the owner.* do not write it again/,
      how,
    );
    const { state, body } = await w.one(
      "SELECT state, body FROM cards WHERE run_id = ? AND kind = 'draft'",
      run,
    );
    assert.deepEqual([state, (JSON.parse(String(body)) as { state: string }).state], ['open', 'open'], how);
  }
  assert.equal(w.outside.done.length, 0);
  assert.equal((await w.rows('SELECT 1 FROM drafts')).length, Object.keys(cases).length, 'one each');
});
