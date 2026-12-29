import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseCard, ProposalCard } from '@xinu/proto';
import { ownerZone } from '../../../src/engine/zone.ts';
import { textOf } from '../../../src/house/rules/pills.ts';
import { nextSun } from '../../../src/house/rules/sun.ts';
import { writeLog } from '../../../src/house/values.ts';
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

test('daemon.house_rule: a bot that puts something else in the place of a rule waits for the owner, and one that stops it says so with a way back', async (t) => {
  let turns: Turn[] = [];
  const { d, home } = await withHouse(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'));
  const lamp = await home.lamp('Hall light');
  await pair(d, lamp.code);
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);
  await d.host.need('houseRules');
  const rule = {
    when: { state: part.id, ability: 'power', is: 'on', for: 600 },
    do: [{ part: part.id, ability: 'power', value: 'off' }],
  };
  turns = [finds('house', 'rule', { name: 'Forgotten', rule }), says('It is on the card.')];
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Turn the lamp off when it was on for ten minutes.'), 'succeeded');
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  const { proposalId, rule: shown } = JSON.parse(String(row?.['body'])) as ProposalCard;
  assert.ok(shown !== undefined, 'the card holds no rule');
  await d.phone.change('POST', `/proposals/${proposalId}/resolve`, { decision: 'accept' });
  const stored = () => d.rows('SELECT * FROM automations WHERE slug = ?', shown.slug)[0];
  assert.deepEqual([stored()?.['enabled'], stored()?.['authority']], [1, '{"by":"free"}']);

  turns = [finds('schedule', 'disable', { slug: shown.slug }), says('It is off.')];
  assert.equal(await d.ask(thread, 'What do you think of it?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(stored()?.['enabled'], 0);
  const told = (): string[] =>
    d
      .rows("SELECT body FROM cards WHERE kind = 'notice'")
      .map((c) => JSON.parse(String(c['body'])) as { code: string; text: string; actions?: string[] })
      .filter((c) => c.code === 'automation_stopped' && c.actions?.includes('undo') === true)
      .map((c) => c.text);
  assert.deepEqual(told(), ['“Forgotten” was stopped by your bot.']);

  const automation = {
    ...{ name: 'Forgotten', slug: shown.slug, trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' } },
    script: { language: 'sh', source: 'echo \'{"result":"nothing"}\'' },
  };
  turns = [finds('schedule', 'update', { slug: shown.slug, automation }), says('It waits for you.')];
  assert.equal(await d.ask(thread, 'And now?'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.equal(stored()?.['version'], shown.version);
  // What a phone said of where it is goes at once when the owner sends that phone away.
  await d.phone.change('POST', '/house/presence', { state: 'home', at: d.host.clock.now() });
  assert.equal(d.rows('SELECT 1 FROM house_presence').length, 1);
  d.host.port('devices').revoke(d.phone.id, d.phone.id);
  assert.equal(d.rows('SELECT 1 FROM house_presence').length, 0);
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

test('daemon.house_repeat: what the owner taps on for the third day is a card with a question, and "Do not offer again" is kept; no model is asked', async (t) => {
  const { d, home } = await withHouse(t);
  const lamp = await home.lamp('Hall light');
  await pair(d, lamp.code);
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);
  await d.phone.change('PATCH', `/house/parts/${part.id}`, { name: 'Hall light' });
  await d.thread();
  await d.host.need('houseRules');
  await d.host.need('scheduler');
  const at = d.host.clock.now();
  // The two days before this one that are of its kind, as the log has them.
  d.store.tx((x) => {
    const zone = ownerZone(x);
    const isWeekend = (ms: number): boolean =>
      Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).dayOfWeek > 5;
    for (let back = 1, found = 0; found < 2; back++) {
      const then = at - back * 86_400_000;
      if (isWeekend(then) !== isWeekend(at)) continue;
      found += 1;
      const row = { part: part.id, ability: 'power', from: 'off', to: 'on', at: then } as const;
      writeLog(x, { ...row, cause: `you:${d.phone.id}`, result: 'told' });
    }
  });
  const asked = d.server.calls().length;
  await act(d, { part: part.id, ability: 'power', value: 'on' });
  const open = () => d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  await until('the card is there', () => open().length === 1);
  const card = JSON.parse(String(open()[0]?.['body'])) as ProposalCard;
  assert.match(card.rule?.offer ?? '', /^You turn Hall light on around \d\d:\d\d\. Make it a routine\?$/);
  assert.equal(card.oneLine, card.rule?.offer);
  assert.equal(card.rule?.isTapEnough, true);
  assert.equal(
    d.rows('SELECT enabled FROM automations WHERE slug = ?', card.rule?.slug ?? '')[0]?.['enabled'],
    0,
  );
  await d.phone.change('POST', `/proposals/${card.proposalId}/resolve`, { decision: 'reject' });
  const [habit] = d.rows('SELECT act, refused_at FROM house_habits');
  assert.equal(habit?.['act'], 'on');
  assert.equal(typeof habit?.['refused_at'], 'number');
  assert.equal(open().length, 0);
  assert.equal(d.server.calls().length, asked);
});

test('daemon.house_leaving: the phone says that its owner has left and the light goes off; why it did not before is answered, and no model is asked', async (t) => {
  let turns: Turn[] = [];
  const { d, home } = await withHouse(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'));
  const lamp = await home.lamp('Hall light');
  await pair(d, lamp.code);
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);
  await d.phone.change('PATCH', `/house/parts/${part.id}`, { name: 'Hall light' });
  await d.host.need('houseRules');
  const rule = {
    when: { presence: 'last_leaves' },
    do: [{ part: part.id, ability: 'power', value: 'off' }],
  };
  turns = [finds('house', 'rule', { name: 'Leaving', rule }), says('It is on the card.')];
  const thread = await d.thread();
  assert.equal(
    await d.ask(thread, 'When nobody is home, turn the hall light off.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  const card = JSON.parse(String(row?.['body'])) as ProposalCard;
  assert.equal(card.rule?.presence, 'untold', 'the card does not say that no phone tells who is home');
  await d.phone.change('POST', `/proposals/${card.proposalId}/resolve`, { decision: 'accept' });
  await act(d, { part: part.id, ability: 'power', value: 'on' });
  await until('the house has heard that it is on', () => now(d).parts[0]?.state[0]?.value === 'on');

  const asked = d.server.calls().length;
  const tells = (state: string) =>
    d.phone.change('POST', '/house/presence', { state, at: d.host.clock.now() });
  const why = async (): Promise<string> => {
    const { runId } = await d.phone.send(thread, 'Why did the hall light not go off?');
    assert.equal(await d.settled(runId as string), 'succeeded');
    const [last] = d.rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id DESC LIMIT 1");
    assert.ok(last !== undefined, 'the house itself did not answer');
    return (JSON.parse(String(last['body'])) as HouseCard).line;
  };
  assert.match(await why(), /“Leaving” goes by who is home\. No phone of yours tells me /);
  await tells('home');
  assert.match(await why(), /“Leaving” did not start in that time\. .*last said that it is home\./);
  assert.equal(lamp.is('onOff')['onOff'], true);
  await d.waited(1_000);
  await tells('away');
  await until('the light is off, as nobody is home', () => lamp.is('onOff')['onOff'] === false, 30_000);
  assert.equal(d.server.calls().length, asked, 'a model was asked after the proposal');
});
