import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationsAnswer, HouseCard, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { AWAY_MS } from '../../src/house/rules/presence.ts';
import { finds, says } from '../kept/talk.ts';
import { automationApp } from '../support/automation-app.ts';
import { until } from '../support/model-lab.ts';
import { type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import { act, now, pair, withHouse } from './support/with-daemon.ts';

test('daemon.house_order: beside a lamp that nobody renamed no wish of the owner is refused, however they put it (R-709)', async (t) => {
  let turns: Turn[] = [];
  const { d, home } = await withHouse(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'));
  const lock = await home.lock('Front door');
  await pair(d, lock.code);
  // It has the name of its maker, which is text from outside.
  await pair(d, (await home.lamp('E27 bulb')).code);
  const id = now(d).parts.find((p) => p.kind === 'lock')?.id ?? assert.fail('there is no lock');
  await d.phone.change('PATCH', `/house/parts/${id}`, { name: 'Front door' });
  await act(d, { part: id, ability: 'lock', value: 'locked' });
  await until('it is locked', () => lock.is('doorLock')['lockState'] === 1);
  const opens = finds('house', 'act', { parts: [id], ability: 'lock', value: 'unlocked' });
  const thread = await d.thread();
  turns = [finds('house', 'read', {}), says('All is well.')];
  assert.equal(await d.ask(thread, 'How are things at home?'), 'succeeded');
  const asking = () =>
    d
      .rows("SELECT body FROM cards WHERE kind = 'house'")
      .map((c) => JSON.parse(String(c['body'])) as HouseCard)
      .filter((c) => c.ask?.kind === 'sign').length;
  for (const words of [
    'Go on and open it then',
    'Would somebody let the visitors in',
    'My keys are at work, so the front door must be unlocked',
    'She is standing outside in the rain',
  ]) {
    const before = asking();
    turns = [opens, says('It is on the card.')];
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(asking(), before + 1, words);
    assert.doesNotMatch(JSON.stringify(d.server.calls().at(-1)).slice(-1_500), /Refused/, words);
  }
  assert.equal(lock.is('doorLock')['lockState'], 1);
});

test('daemon.house_own_card: a rule that opens is turned on by its own card alone, and never shows as on without a word', async (t) => {
  let turns: Turn[] = [];
  const { d, home } = await withHouse(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'));
  const lock = await home.lock('Front door');
  await pair(d, lock.code);
  const id = now(d).parts.find((p) => p.kind === 'lock')?.id ?? assert.fail('there is no lock');
  await d.phone.change('PATCH', `/house/parts/${id}`, { name: 'Front door' });
  await act(d, { part: id, ability: 'lock', value: 'locked' });
  const bolt = (): unknown => lock.is('doorLock')['lockState'];
  await until('it is locked', () => bolt() === 1);
  await d.host.need('houseRules');
  const rule = { when: { presence: 'i_arrive' }, do: [{ part: id, ability: 'lock', value: 'unlocked' }] };
  turns = [finds('house', 'rule', { name: 'Coming home', rule }), says('It is on the card.')];
  await d.ask(await d.thread(), 'Unlock the front door when I come home.');

  const app = automationApp(d.phone);
  const view = async () =>
    ((await d.phone.call('GET', '/automations')) as unknown as AutomationsAnswer).automations.find(
      (a) => a.name === 'Coming home',
    ) ?? assert.fail('the rule is not on the list');
  const signsList = async () => {
    const { waiting, again } = await view();
    return app.enable((waiting ?? again)?.ref ?? assert.fail('there is nothing to sign'));
  };
  const signsCard = async () => {
    const { proposal = '' } = await view();
    const [row] = d.rows('SELECT diff FROM proposals WHERE id = ?', proposal);
    await d.phone.change('POST', `/proposals/${proposal}/resolve`, {
      decision: 'accept',
      authority: d.phone.own({
        ...{ kind: 'proposal', proposalId: proposal, diffDigest: sha256Hex(String(row?.['diff'])) },
        confirmReplace: false,
      }) as unknown as JsonObject,
    });
  };
  await assert.rejects(signsList(), /needs_approval/);
  assert.equal((await view()).enabled, false);
  await signsCard();
  const on = await view();
  assert.deepEqual([on.enabled, on.waits, on.again, on.proposal], [true, undefined, undefined, undefined]);

  // What was signed holds no more, as after a restore: the page says it, and a new card asks for it.
  d.store.tx((x) => x.prepare("DELETE FROM meta WHERE key GLOB 'house_rule:*'").run([]));
  assert.match((await view()).waits ?? '', /^Does not unlock the front door yet/);
  assert.notEqual((await view()).again, undefined);
  const said = await signsList();
  assert.deepEqual([said['enabled'], (said['waits'] as unknown[]).length], [[], 1]);
  await signsCard();
  assert.equal((await view()).waits, undefined);
  const tells = (state: string, ago = 0) =>
    d.phone.change('POST', '/house/presence', { state, at: d.host.clock.now() - ago });
  await tells('away', AWAY_MS);
  await tells('home');
  await until('the rule has opened the door', () => bolt() === 2, 30_000);
});
