import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Host } from '../../src/host.ts';
import type { Automation } from '../../src/scheduler/automation.ts';
import { registerJob, registerTrigger } from '../../src/scheduler/registries.ts';
import { automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, MINUTE, id, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

test('trigger.immediate: each event begins its own work at once, while a pass waits for something else', async (t) => {
  const done: string[] = [];
  let gate = Promise.withResolvers<undefined>();
  gate.resolve(undefined);
  const lab = await schedulerLab(t, {
    wire(h: Host) {
      h.extend('hostSample', (probe) => {
        const own = probe.sample.bind(probe);
        probe.sample = async () => {
          await gate.promise;
          return own();
        };
      });
      registerTrigger('webhook', {
        ...{ check: () => undefined, arm: () => undefined, disarm: () => undefined },
        ...{ describe: () => 'when the button is pressed', firedBy: 'others' as const, immediate: true },
      });
      registerJob('lamp', (i) => {
        done.push(i.key);
        return Promise.resolve({ result: 'nothing' });
      });
    },
  });
  const lamp: Automation = automation({
    ...{ slug: 'lamp', name: 'The lamp', trigger: { kind: 'webhook', hook: 'button' } },
    job: { runner: 'lamp', params: {} },
  });
  await lab.make(lamp);
  await lab.make(automation({ trigger: every('0 * * * *') }));
  const press = (...keys: string[]): string[] =>
    lab.b.tx((x) => keys.map((key) => lab.b.port('fire')(x, id('lamp'), { key, labels: NO_LABELS })));

  gate = Promise.withResolvers();
  await lab.pass(HOUR);
  assert.deepEqual(lab.states(), ['due'], 'it waits for the look at the host');
  assert.deepEqual(press('one'), ['created']);
  await rest();
  assert.deepEqual(done, ['one']);
  gate.resolve(undefined);
  await rest();
  assert.deepEqual(lab.states(), ['nothing_to_do']);

  assert.deepEqual(press('two', 'three', 'two'), ['created', 'created', 'repeat']);
  await rest();
  assert.deepEqual(done, ['one', 'two', 'three']);
  assert.deepEqual(lab.states('lamp'), ['nothing_to_do', 'nothing_to_do', 'nothing_to_do'], 'none is folded');

  // What nobody took up in a minute is over.
  lab.b.tx((x) => {
    lab.b.port('fire')(x, id('lamp'), {
      key: 'old',
      labels: NO_LABELS,
      dueAt: lab.b.clock.now() - 2 * MINUTE,
    });
  });
  await rest();
  assert.deepEqual([done.length, lab.states('lamp').filter((s) => s === 'skipped').length], [3, 1]);
});

test('run_log: a line for each firing that is over, without its text, and a new file each night', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ result: 'report', text: 'Three lamps are left.' });
  await lab.make(automation());
  await lab.pass(DAY);
  const path = join(lab.b.f.dir.root, 'logs/automations/primary/shop.jsonl');
  const lines = () =>
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x) as Record<string, unknown>);
  await rest();
  const [line, ...more] = lines();
  assert.deepEqual(more, []);
  assert.deepEqual(
    [line?.['id'], line?.['result'], line?.['costMicro'], line?.['due']],
    [lab.all()[0]?.id, 'done', 0, '2027-01-19T08:00:00.000Z'],
  );
  assert.ok(!readFileSync(path, 'utf8').includes('lamps'));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  lab.b.tx((x) => x.prepare('UPDATE automations SET unread_count = 0').run([]));
  for (let i = 0; i < 9; i++) {
    await lab.pass(DAY, HOUR);
    lab.b.tx((x) => x.prepare('UPDATE automations SET unread_count = 0').run([]));
  }
  assert.equal(lab.all().length, 10);
  assert.equal(lines().length, 8, 'the week before the last night, this morning, and no line twice');
  assert.equal(new Set(lines().map((x) => x['id'])).size, 8);
});
