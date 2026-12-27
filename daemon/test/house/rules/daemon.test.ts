import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseCard, ProposalCard } from '@xinu/proto';
import { textOf } from '../../../src/house/rules/pills.ts';
import { nextSun } from '../../../src/house/rules/sun.ts';
import { finds, says } from '../../kept/talk.ts';
import { until } from '../../support/model-lab.ts';
import { type Turn, nothingToKeep } from '../../support/scripted-provider/script.ts';
import { act, now, pair, view, withHouse } from '../support/with-daemon.ts';

test('daemon.house_rule: "turn the hall light on at sunset" is a card of code, a tap without a signature turns it on, the sun does it, and "why" is answered without a model', async (t) => {
  let turns: Turn[] = [];
  const { d, home } = await withHouse(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'));
  const lamp = await home.lamp('Hall light');
  await pair(d, lamp.code);
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);
  await d.phone.change('PATCH', `/house/parts/${part.id}`, { name: 'Hall light' });
  await d.host.need('houseRules');

  const berlin = { label: 'Berlin', latTenths: 525, lonTenths: 134, tz: 'Europe/Berlin' };
  const rule = {
    when: { sun: 'set', offset: 0 },
    do: [{ part: part.id, ability: 'power', value: 'on' }],
  };
  turns = [
    finds('house', 'place', berlin),
    finds('house', 'rule', { name: 'Evening light', rule }),
    says('It is on the card.'),
  ];
  const thread = await d.thread();
  assert.equal(
    await d.ask(thread, 'Turn the hall light on at sunset. We live in Berlin.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  const card = JSON.parse(String(row?.['body'])) as ProposalCard;
  assert.ok(card.rule !== undefined, 'the card holds no rule');
  assert.equal(textOf(card.rule.spans), 'At sunset, turn on Hall light.');
  assert.equal(card.rule.isTapEnough, true);
  assert.notEqual(card.rule.tested, '');
  assert.equal(lamp.is('onOff')['onOff'], false);

  // "Turn it on": a tap, and no signature.
  await d.phone.change('POST', `/proposals/${card.proposalId}/resolve`, { decision: 'accept' });
  const asked = d.server.calls().length;
  const place = { lat: berlin.latTenths, lon: berlin.lonTenths, tz: berlin.tz };
  const clock = d.host.clock;
  const sunset = nextSun({ sun: 'set', offset: 0 }, place, clock.now())?.at ?? 0;
  assert.ok(sunset > clock.now());
  await d.waited(sunset - clock.now() + 1_000);
  await until('the sun has turned the lamp on', () => lamp.is('onOff')['onOff'] === true, 30_000);
  await until('the house has heard it', () => now(d).parts[0]?.state[0]?.value === 'on');
  const did = d.rows("SELECT * FROM house_log WHERE cause LIKE 'rule:%'");
  assert.equal(did.length, 1);

  const { runId } = await d.phone.send(thread, 'Why is the hall light on?');
  assert.equal(await d.settled(runId as string), 'succeeded');
  const said = d
    .rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id")
    .map((c) => (JSON.parse(String(c['body'])) as HouseCard).line);
  assert.match(said.at(-1) ?? '', /went on at \d\d:\d\d because “Evening light” ran at sunset\.$/);
  assert.equal(d.server.calls().length, asked, 'a model was asked after the proposal');
});

test('daemon.house_rule: in a start without the scheduler the house goes on by hand, and no rule is asked', async (t) => {
  const { d, home } = await withHouse(t, [], undefined, { missing: 'scheduler' });
  assert.equal(await d.host.need('houseRules'), 'ready');
  const lamp = await home.lamp('Hall light');
  await pair(d, lamp.code);
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);
  await act(d, { part: part.id, ability: 'power', value: 'on' });
  await until('the lamp is on, and the house has heard it', () => now(d).parts[0]?.state[0]?.value === 'on');
  assert.equal(lamp.is('onOff')['onOff'], true);
  assert.deepEqual(
    d.lines.filter((l) => l.includes('house.rules.')),
    [],
  );
});
