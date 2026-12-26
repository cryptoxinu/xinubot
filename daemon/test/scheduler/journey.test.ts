import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { HOUR, MINUTE, schedulerLab, tells } from '../support/scheduler-lab.ts';

const gate = { language: 'sh', source: 'the version on the page' } as const;
const watch = automation({
  ...{ name: 'The new version', prompt: 'Say what is new for the owner.', gate, stopAfterResults: 1 },
  trigger: every('0 * * * *'),
});

test('journey.S7: a watch that looks each hour asks a model twice and tells once', async (t) => {
  const lab = await schedulerLab(t);
  let page = 'v1';
  lab.scripts.answer = (j) => {
    const seen = j.input.state;
    return { wake: seen !== null && seen !== page, context: `It says ${page} now.`, state: page };
  };
  await lab.make(watch);
  await lab.pass(24 * HOUR, HOUR);
  assert.deepEqual([lab.states().length, lab.runs().length], [24, 0], 'nothing has changed');
  page = 'v1 with another footer';
  lab.b.worker.next.push((ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    return { state: 'nothing_to_do' };
  });
  await lab.pass(HOUR);
  page = 'v2';
  lab.b.worker.next.push(tells('Version 2 is out.'));
  await lab.pass(HOUR);
  await rest();
  assert.deepEqual([lab.states().length, lab.runs().length, lab.pushes.sent.length], [26, 2, 1]);
  assert.deepEqual(lab.told('text'), ['Version 2 is out.']);
  assert.equal(lab.stored().enabled, false, 'it was for one result');
  await lab.pass(5 * HOUR, HOUR);
  assert.equal(lab.states().length, 26);
});

test('journey.S7: a page that cannot be read three times is one notice, and five hours down are one look', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => Promise.reject(new Error('no page'));
  await lab.make(watch);
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual([lab.notices('automation_failed').length, lab.runs().length], [1, 0]);
  lab.scripts.answer = () => ({ wake: false, state: 'v1' });
  lab.b.clock.set(5 * HOUR);
  await lab.b.crash();
  await lab.pass(3 * MINUTE, MINUTE);
  const looks = lab.states().slice(3);
  assert.deepEqual(looks.filter((s) => s === 'gated_out').length, 1);
  assert.deepEqual([looks.length, looks.filter((s) => s === 'coalesced').length], [5, 4]);
});
