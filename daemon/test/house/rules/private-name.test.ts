import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { id } from '../../support/scheduler-lab.ts';
import { NO_LABELS } from '../../support/temp-store.ts';
import { prt } from '../support/fake-house.ts';
import { rulesLab } from '../support/rules-lab.ts';

const [HALL, SENSOR] = [1, 2] as const;

test('house.rules.apart: a rule of a shared talk with the name of a private one is another rule, and shows nothing of that', async (t) => {
  const l = await rulesLab(t, (d) => {
    d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off', level: 80 } });
    d.has(SENSOR, { name: 'Hall sensor', kind: 'sensor', told: { sensor: { motion: false } } });
  });
  const { b, thread: open } = l;
  const own = b.thread('personal');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, own]));
  const rule = (value: 'on' | 'off'): HouseRule => ({
    when: { sensor: prt(SENSOR), what: 'motion', value: true },
    do: [{ part: prt(HALL), ability: 'power', value }],
  });
  const make = (threadId: string, value: 'on' | 'off'): string => {
    const made = b.tx((x) =>
      b
        .port('houseRules')
        .make(
          x,
          { name: 'Night light', rule: rule(value) },
          { bot: 'primary', space: 'personal', threadId, labels: NO_LABELS, provenance: 'bot' },
        ),
    );
    return 'slug' in made ? made.slug : assert.fail(JSON.stringify(made.faults));
  };
  const waits = (slug: string) => b.proposals('automation').filter((p) => p.target.includes(`/${slug}/`));
  const mine = make(own, 'off');
  await b.accept(waits(mine)[0]?.id ?? assert.fail('nothing waits'), { plain: true });
  const latest = (slug: string): string =>
    JSON.stringify(b.read((r) => b.port('automations').latest(r, id(slug), () => true)));
  const before = latest(mine);

  const shared = make(open, 'on');
  assert.notEqual(shared, mine);
  assert.equal(latest(mine), before, 'the private one stays as it was');
  const [card] = waits(shared);
  assert.match(card?.diff ?? '', /"on"|turn on/i);
  assert.doesNotMatch(card?.diff ?? '', /"off"|turn off/i, 'no line of the private one is on its card');
  assert.equal(make(open, 'on'), shared, 'in its own talk the same name is the same rule');
  assert.equal(make(own, 'off'), mine);
});
