import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProposalCard } from '@xinu/proto';
import { systemClock } from '../../../src/clock.ts';
import { HouseProgram } from '../../../src/house/local/program.ts';
import { houseModule } from '../../../src/house/module.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { finds, says } from '../../kept/talk.ts';
import { until } from '../../support/model-lab.ts';
import { nothingToKeep } from '../../support/scripted-provider/script.ts';
import { wholeDaemon } from '../../support/whole-daemon.ts';
import { FakeDriver, FakeHost, prt } from '../support/fake-house.ts';
import { lines } from '../support/program.ts';
import { now, view } from '../support/with-daemon.ts';

test('daemon.house_danger: the phone accepts a rule and a leak after a long silence lights the hall', async (t) => {
  const driver = new FakeDriver(systemClock);
  driver.has(1, { name: 'Hall light', kind: 'light', told: { power: 'off' } });
  driver.has(2, { name: 'Cellar sensor', kind: 'sensor', told: { sensor: { leak: false } } });
  const rule = {
    when: { sensor: prt(2), what: 'leak' },
    do: [{ part: prt(1), ability: 'power', value: 'on' }],
  };
  const turns = [finds('house', 'rule', { name: 'Water', rule }), says('It is on the card.')];
  const d = await wholeDaemon(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'), {
    swap(m, root) {
      if (m.name !== 'house') return m;
      const nothing = () => () => undefined;
      const signs = { open: nothing, ask: () => Promise.resolve(), hear: nothing };
      const host = new FakeHost(
        'home',
        systemClock,
        ({ stream }) =>
          new HouseProgram({ stream, signs, drivers: [driver], clock: systemClock, log: lines() }),
      );
      return houseModule({ dir: dataDir(root), host });
    },
  });
  await d.host.need('houseRules');
  const house = d.host.port('house');
  d.store.tx((x) => house.confirm(x, 'home'));
  await house.keeper.settle();
  await d.phone.change('POST', '/house/find', {});
  await until('both devices are known', () => now(d).parts.length === 2);

  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'When there is a leak, turn on the hall light.'), 'succeeded');
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  assert.ok(row);
  const card = JSON.parse(String(row['body'])) as ProposalCard;
  assert.equal(card.rule?.isTapEnough, true);
  await d.phone.change('POST', `/proposals/${card.proposalId}/resolve`, { decision: 'accept' });
  const asked = d.server.calls().length;

  driver.isNow(2, 'no_answer', { heardAt: systemClock.now() - 3_600_000 });
  driver.isNow(2, 'ok');
  driver.tells(2, 'sensor', { leak: true });
  const light = () => now(d).parts.find((p) => p.id === prt(1));
  await until('the rule has lit the hall', () => light()?.state[0]?.value === 'on');
  const hall = (await view(d)).parts.find((p) => p.id === prt(1));
  assert.equal(hall?.state[0]?.value, 'on');
  assert.equal(d.rows("SELECT id FROM house_log WHERE cause LIKE 'rule:%'").length, 1);
  const notices = d.rows(
    "SELECT id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?",
    'house_danger',
  );
  assert.equal(notices.length, 1);
  assert.equal(d.server.calls().length, asked);
});
