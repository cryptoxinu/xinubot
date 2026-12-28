import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, TermDraft } from '@xinu/proto';
import { questionsOf } from '../../support/asked.ts';
import { mandateLab } from '../../support/mandate-lab.ts';

const NEWS: TermDraft = {
  ...{ tool: 'fixture_other', operation: 'do' },
  subject: { kind: 'job', bot: 'primary', name: 'news' },
};
/** Two mandates allow the same work, so it is asked which one it uses. */
async function asked(t: TestContext) {
  const lab = await mandateLab(t);
  const { p } = lab;
  const threadId = p.thread();
  p.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count, failure_count,
           budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
         VALUES ('primary', 'news', 's', 1, 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 1000000000, 1000000000, 0)`,
      )
      .run([]),
  );
  const [one, two] = [
    await lab.made({ purpose: 'One.', add: [NEWS] }),
    await lab.made({ purpose: 'Two.', add: [NEWS] }),
  ];
  const work = { automation: { bot: 'primary', slug: 'news' } };
  p.tx((tx) => lab.m.choose(tx, work, { bot: 'primary', space: 'work', threadId, job: 'news' }));
  const q = questionsOf(() => ({ tx: (fn) => p.tx(fn), readTx: (fn) => p.read(fn) }));
  assert.deepEqual(q.upkeep(), ['open']);
  const [card] = p.cards('question');
  return {
    ...{ lab, q, one, two },
    option: ((card?.body as JsonObject)['options'] as string[]).find((o) => o.startsWith('Two')) ?? '',
    run: (sql: string): void => void p.tx((tx) => tx.prepare(sql).run([])),
  };
}

test('mandate.late_choice: the question ends when the work is gone or has its mandate, and when no mandate is left', async (t) => {
  const gone = await asked(t);
  gone.run('DELETE FROM automations');
  assert.deepEqual(gone.q.upkeep(), ['superseded']);

  const left = await asked(t);
  await left.lab.stop(left.one);
  assert.deepEqual(left.q.upkeep(), ['open'], 'the other one counts still');
  await left.lab.stop(left.two);
  assert.deepEqual(left.q.upkeep(), ['superseded']);
});

test('mandate.late_choice: a mandate that has ended is not taken, and the owner reads so', async (t) => {
  const x = await asked(t);
  await x.lab.stop(x.two);
  x.q.answer(x.option);
  assert.equal(
    x.q.said(),
    'That mandate has ended, so the work does not stand under it. I ask again when the work is due.',
  );
});
