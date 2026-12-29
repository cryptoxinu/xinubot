import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderedBy } from '../../src/errands/instruction.ts';
import { browserLab } from '../support/browser-lab.ts';
import { formCard, turnsFor } from '../support/form-owner.ts';
import { joins } from '../support/joins.ts';
import { FORMS, playedForms } from '../support/played-forms.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

test('instruction.ordered: what the owner asks for gets its sheet at once, however they call the site', async (t) => {
  for (const words of [
    'Apply for that job for me',
    'Bitte bewirb mich dort',
    'Not the first club, the other one',
  ]) {
    const now: { d?: WholeDaemon } = {};
    const late = (): WholeDaemon => now.d ?? assert.fail('it has not started');
    const d = await wholeDaemon(t, turnsFor(late, `${FORMS}/one`).slice(0, 2), { forms: true });
    now.d = d;
    assert.equal(await d.host.need('errands'), 'ready');
    Object.assign(d.host.port('browser'), playedForms().browser);
    const thread = await d.thread();
    await d.ask(thread, words);
    const { step, record } = formCard(d, thread).body;
    assert.equal(step, 'sheet', words);
    // The sheet says which message the order is.
    const [said] = d.rows("SELECT id FROM messages WHERE role = 'owner' AND thread_id = ?", thread);
    assert.equal(record?.instruction.message, said?.['id']);
    await d.stop();
  }
});

test('instruction.nobody: a run that began by itself is ordered by nobody, whatever stands in its talk', async (t) => {
  const x = await browserLab(t);
  const by = (runId: string) => x.p.read((r) => orderedBy(r, runId));
  const own = await x.p.atWork({ words: 'Apply there for me' });
  assert.ok(by(own.run.id)?.message !== undefined);
  await own.end();
  const thread = x.p.thread();
  await (await x.p.atWork({ thread, words: `Fill in ${FORMS}/one for me` })).end();
  for (const itself of ['automation', 'system'] as const) {
    const w = await x.p.atWork({ thread, itself });
    assert.equal(by(w.run.id), null);
    // What they write while it is at work is an order, and what they are shown is the sheet.
    joins(x.p, w.run, 'Apply there for me as well', null);
    const [said] = x.p.read((r) =>
      r.prepare("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'").all([w.run.id]),
    );
    assert.equal(by(w.run.id)?.message, said?.['id']);
    await w.end();
  }
});
