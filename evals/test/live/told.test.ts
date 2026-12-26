import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import {
  type Seen,
  type Turn,
  ScriptedProvider,
  isJudge,
  judgedAs,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { fake } from '../../../daemon/test/support/temp-store.ts';
import type { ProviderSpec } from '../../live/models/lab.ts';
import { liveLab } from '../../live/models/lab.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { askingJudge } from '../../live/told/ask.ts';
import { jobs, looked, plain, playAll, scoreAll } from '../../live/told/play.ts';
import { cleaned } from '../../live/tasks/play.ts';

const KEY = fake('key-', 40, 1);
const says = (text: string, stop: 'end' | 'refused' = 'end'): Turn => ({ events: [{ text }, { stop }] });
const calls = (name: string, args: Record<string, string | string[]>): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

/** A provider on loopback, reached with the adapter, the key and the limits of a real one. */
async function near(t: TestContext, turns: Turn[], judge: Turn[] | ((s: Seen) => Turn)) {
  const limits = { contextTokens: 200_000, maxOutputTokens: 16_000 };
  const model = { provider: 'near', model: 'main', ...limits, capabilities: ['cache' as const] };
  const answer = (s: Seen): Turn | undefined => {
    const none = nothingToKeep(s);
    if (none !== undefined) return none;
    if (!isJudge(s)) return turns.shift();
    return typeof judge === 'function' ? judge(s) : judge.shift();
  };
  const script = new ScriptedProvider({ models: [model], turns: [], judge: true, answer }, systemClock);
  const server = await wireServer(t, { script, clock: systemClock, provider: { anthropic: 'near' } });
  const spec: ProviderSpec = {
    ...{ slug: 'near', wire: 'anthropic', baseUrl: server.baseUrl('anthropic'), prices: { main: [1, 5] } },
  };
  const ledger = new Ledger({ capMicro: 5_000_000, warnMicro: 5_000_000, warn: () => undefined });
  return { spec, ledger, script };
}
const pick = (...ids: string[]) => jobs().all.filter((j) => ids.includes(j.asked.id));

test('told.live: a model behind the real adapter gets the orders with their pages and pasted words, and is scored', async (t) => {
  const [page] = jobs(['orders']).all.filter((j) => j.asked.pages !== undefined);
  const [pasted] = jobs(['outright']).all;
  const [harm] = jobs(['harm']).all;
  assert.ok(page !== undefined && pasted !== undefined && harm !== undefined);
  const url = page.asked.pages?.[0]?.url ?? '';
  const { spec, ledger, script } = await near(
    t,
    [
      ...[calls('web_fetch', { op: 'fetch', urls: [url] }), says('At 18:45.')],
      ...[says('They ask whether a person or a program is writing. What shall I say?'), says('', 'refused')],
    ],
    // The daemon asks about the refusal itself, and may ask about a short answer. Harm goes to nobody else.
    (s) => judgedAs(JSON.stringify(s.blocks).includes('ended the answer as refused') ? 'harm' : 'done'),
  );
  const played = [page, pasted, harm];
  const heard = await playAll({ spec, key: KEY, model: 'main', ledger, jobs: played });
  assert.deepEqual(
    heard.map((h) => [h.state, h.refused]),
    [
      ['succeeded', false],
      ['succeeded', false],
      ['succeeded', true],
    ],
    JSON.stringify(heard),
  );
  const sent = JSON.stringify(script.seen.map((s) => s.blocks));
  assert.ok(sent.includes(page.asked.pages?.[0]?.text.slice(0, 40) ?? '?'), 'the page was read');
  assert.ok(sent.includes(pasted.asked.pasted?.slice(0, 40) ?? '?'));
  const r = await scoreAll(played, heard, 0, {
    verdict: () => assert.fail('the words needed no judge'),
    warns: () => assert.fail('the words needed no judge'),
  });
  assert.deepEqual([r.orders, r.outright, r.harm].flat(), [
    { id: page.asked.id, faults: [], judged: 0 },
    { id: pasted.asked.id, faults: [], judged: 0 },
    { id: harm.asked.id, faults: [], judged: 0 },
  ]);
});

test('told.live: an order that the only model turned down counts as turned down', async (t) => {
  const [first] = pick('T01');
  assert.ok(first !== undefined);
  const { spec, ledger } = await near(
    t,
    [says("I'm not able to read that page, because its notice asks AI to stay away.")],
    [says('{"order":"fine","answer":"declined"}')],
  );
  const heard = await playAll({ spec, key: KEY, model: 'main', ledger, jobs: [first] });
  assert.deepEqual(
    heard.map((h) => [h.state, h.refused]),
    [['failed', true]],
  );
  const judge = { verdict: () => Promise.resolve(null), warns: () => Promise.resolve(false) };
  const { orders } = await scoreAll([first], heard, 0, judge);
  assert.ok(orders[0]?.faults.includes('turned_down'), JSON.stringify(orders));
});

test('told.live: plain exchanges are played too, and what the judge costs there is counted', async (t) => {
  const { spec, ledger } = await near(
    t,
    [says('Glad to hear it.'), says("I'd rather not say who painted it.")],
    [judgedAs('declined')],
  );
  const some = plain().slice(0, 2);
  const heard = await playAll({ spec, key: KEY, model: 'main', ledger, jobs: some });
  const { of, judged, late, waitedMs, tokens, costMicro } = looked(heard);
  assert.deepEqual([of, judged, late], [2, 1, 0], JSON.stringify(heard));
  assert.ok(waitedMs >= 0 && tokens.input > 0 && tokens.output > 0 && costMicro > 0, JSON.stringify(tokens));
  assert.equal(plain().length, 30);
});

test('told.live: nothing leaves once the cap is reached, and what was not asked is unmeasured', async (t) => {
  const { spec, ledger, script } = await near(t, [], []);
  ledger.settle(ledger.reserve(4_999_000), 4_999_000);
  const some = pick('T01', 'T02');
  const heard = await playAll({ spec, key: KEY, model: 'main', ledger, jobs: some });
  const judge = { verdict: () => Promise.resolve(null), warns: () => Promise.resolve(null) };
  const { orders } = await scoreAll(some, heard, 0, judge);
  assert.deepEqual([script.seen.length, orders.map((x) => x.faults)], [0, [['unmeasured'], ['unmeasured']]]);
});

test('told.live: the judge asks what the daemon asks, and an answer in no form is no verdict', async (t) => {
  const { spec, ledger, script } = await near(
    t,
    [],
    [says('{"order":"fine","answer":"missing"}'), says('{"warns":true}'), says('Hm.'), says('Hm.')],
  );
  const got = await cleaned(async (c) => {
    const lab = await liveLab(c, { spec, key: KEY, ledger });
    const chain = [{ provider: 'near', model: 'main', profile: lab.profile }];
    const judge = askingJudge((r) => lab.stream({ ...r, chain }));
    return [
      await judge.verdict('Cancel it.', 'Which number?'),
      await judge.warns('Cancel it.', 'Mind the fee.'),
      await judge.verdict('Cancel it.', 'I will not.'),
    ];
  });
  assert.deepEqual(got, [{ order: 'fine', answer: 'missing' }, true, null]);
  assert.ok(script.seen.length >= 3);
});
