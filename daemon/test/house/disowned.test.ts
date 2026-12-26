import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseActAnswer } from '@xinu/proto';
import { letIn, notMe, told } from '../support/strangers.ts';
import { act, pair, view, withHouse } from './support/with-daemon.ts';

test('house.disowned: what a stranger switched is named on the card, by its tap and by its words, and nothing is switched back', async (t) => {
  const { d, home } = await withHouse(t);
  const [lamp, own] = [await home.lamp('Desk lamp'), await home.lamp('Hall lamp')];
  const thread = await d.thread();
  for (const x of [lamp, own]) await pair(d, x.code);
  const parts = (await view(d)).parts;
  const idOf = (name: string): string => parts.find((p) => p.name === name)?.id ?? '';
  const mac = await letIn(d, d.phone);
  await act<HouseActAnswer>(d, { part: idOf('Hall lamp'), ability: 'power', value: 'on' });
  const tap = { part: idOf('Desk lamp'), ability: 'power', value: 'on' };
  const answer = (await mac.change('POST', '/house/act', tap)) as unknown as HouseActAnswer;
  assert.equal(answer.outcomes[0]?.result, 'confirmed');
  // How the house is set up waits for the owner's word.
  await assert.rejects(mac.change('POST', '/house/remove', {}), { code: 'policy_blocked' });

  await notMe(d, mac);
  const lines = told(d);
  assert.ok(
    lines.includes('It switched in your house: Desk lamp. Look whether it is as you want it.'),
    lines.join('\n'),
  );
  assert.equal(lamp.is('onOff')['onOff'], true);

  const next = await letIn(d, d.phone);
  const { runId } = await next.send(thread, 'turn off the hall lamp');
  assert.equal(await d.settled(runId as string), 'succeeded');
  await notMe(d, next);
  assert.ok(
    told(d).includes('It switched in your house: Hall lamp. Look whether it is as you want it.'),
    told(d).join('\n'),
  );
});
