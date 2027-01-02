import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setAutomationGate } from '../../../src/engine/registry.ts';
import type { OwnerRead } from '../../../src/policy/owner-reader.ts';
import {
  registerFacts,
  registerFloor,
  registerHelperGated,
  registerStoreAccess,
} from '../../../src/policy/registries.ts';
import { askOf } from '../../../src/policy/asks.ts';
import type { ProposedAction } from '../../../src/policy/types.ts';
import { LOCK } from '../../../src/unlock/open.ts';
import { type Call, mcp } from '../../fakes/fixture-tools.ts';
import { isRoutine, joins, takeOut } from '../../support/joins.ts';
import { LEE, SAM, mandateLab } from '../../support/mandate-lab.ts';
import { NO_LABELS } from '../../support/temp-store.ts';

// R-703, point 7: what the owner orders in the talk of a routine under a mandate goes by their word, beside the mandate. The
// model reads the words; here it says what a test gives it.

LOCK.open = true;

test('mandate.owner: their order goes beside the mandate, which stays as wide and as full as it was', async (t) => {
  const model: { asked: number; says: 'not' | Partial<Exclude<OwnerRead, string | null>> } = {
    asked: 0,
    says: 'not',
  };
  const lab = await mandateLab(t, {
    wire() {
      setAutomationGate(() => null, {
        work: () => ({
          ...{ tools: ['fixture_send', 'fixture_card_send', 'mcp:tickets'], perRunMicro: 0 },
          ...{ model: 'background', models: [], labels: NO_LABELS },
        }),
      });
      registerHelperGated('fixture_card_send', 'send', null);
      registerFloor('mcp:*', '*', null, () => [askOf('floor.money')]);
    },
    readOwner(q) {
      model.asked += 1;
      const message = q.said.at(-1)?.id ?? '';
      return Promise.resolve(model.says === 'not' ? 'not' : { message, receivers: [], ...model.says });
    },
  });
  const { p } = lab;
  const id = await lab.made({ add: [lab.thread('th-1', { perDay: 1 })] });
  const w = await lab.bound(id);
  isRoutine(p, w.run);
  const rule = async (call: Call, more: Partial<ProposedAction> = {}): Promise<string> => {
    const { answer, rules } = await p.judge(w.ctx, call, more);
    return `${answer} ${rules.map((r) => r.ruleId).join(' ')}`;
  };
  const asWas = lab.view(id);
  const photo = lab.mailTo(SAM, 'The photo');

  assert.match(await rule(photo), /^ask .*mandate\.sheet/);
  joins(p, w.run, `Send ${SAM} the photo`, 'closed:siri');
  model.says = { receivers: [SAM] };
  assert.match(await rule(photo), /^ask /, 'their app was closed');
  assert.equal(model.asked, 0);
  // Such words join no work of their own accord. They were put there for this.
  takeOut(p, w.run);

  joins(p, w.run, `Send ${SAM} the photo`);
  assert.equal(await rule(photo), 'allow order.session');
  const sent = await p.act(w.ctx, photo);
  assert.deepEqual([sent.action?.state, sent.action?.authorisedBy], ['confirmed', 'policy']);
  // What the routine wants by itself gets the answer of its mandate, also after that.
  model.says = 'not';
  for (const own of [lab.mailTo(SAM, 'The weekly figures'), lab.mailTo(LEE, 'The photo')])
    assert.match(await rule(own), /^ask .*mandate\.sheet/);
  // And where the reader is wrong about whom they meant, the code still finds nobody of their words.
  model.says = { receivers: [LEE] };
  assert.match(await rule(lab.mailTo(LEE, 'Another photo')), /^ask .*mandate\.sheet/);
  assert.deepEqual(lab.view(id), asWas, 'nothing of the mandate is changed or used');

  // What the mandate would allow as well goes by their word, and the routine still has the one of its day.
  joins(p, w.run, `Tell ${SAM} there that noon is fine`);
  model.says = { receivers: [SAM] };
  const noon = await p.act(w.ctx, lab.replyIn('th-1', 'Noon is fine'));
  assert.deepEqual([noon.action?.state, noon.action?.authorisedBy], ['confirmed', 'policy']);
  assert.deepEqual(lab.view(id), asWas);
  model.says = 'not';
  const news = await p.act(w.ctx, lab.replyIn('th-1', 'The daily news'));
  assert.equal(news.action?.state, 'confirmed');
  assert.match(news.action.authorisedBy ?? '', /^grant:/);
  assert.match(await rule(lab.replyIn('th-1', 'More news')), /^ask .*grant\.limit/);

  // Money goes by the sum that they said, and never by the mandate.
  const bill = (n: number): Call => mcp(p.server, { do: 'pay', n });
  const pays = { names: ['City Power'], minor: 4990, currency: 'EUR' };
  joins(p, w.run, 'Pay City Power 49.90 euros');
  model.says = { sum: '49.90 euros' };
  assert.equal(await rule(bill(1), { pays }), 'allow order.session');
  assert.match(await rule(bill(2), { pays: { ...pays, minor: 5990 } }), /^ask /);

  // Xinu Host wants a signature on such an act. The app in front of the owner gives it for what they ordered.
  joins(p, w.run, `Send ${SAM} the plan`);
  model.says = { receivers: [SAM] };
  const plan = { ...lab.mailTo(SAM, 'The plan'), tool: 'fixture_card_send' };
  const { answer, isOrdered } = await p.judge(w.ctx, plan);
  assert.deepEqual([answer, isOrdered], ['ask', true]);
  await w.end();
});

test('mandate.owner: with the lock on, a sheet that names a calendar still lets its work delete an event there', async (t) => {
  let ref = 'Rota';
  const lab = await mandateLab(t, {
    wire() {
      registerFacts('calendar', '*', []);
      registerStoreAccess('calendar', () => Promise.resolve({ ref, access: 'only_owner', version: '1' }));
    },
  });
  const { p } = lab;
  const id = await lab.made({
    reach: { uses: [], reads: [], writes: ['Rota'], tools: [], forms: [], diskMb: 0 },
  });
  const w = await lab.bound(id);
  const gone: Call = {
    ...{ tool: 'calendar', operation: 'delete', effect: 'external_effect', reach: 'own', keepsEarlier: true },
    ...{ target: { account: p.mail, event: 'evt-1' }, account: p.mail, subject: null, risks: [] },
    payload: new TextEncoder().encode('Late shift'),
  };
  const rule = async (): Promise<string> => {
    const { answer, rules } = await p.judge(w.ctx, gone);
    return `${answer} ${rules.map((r) => r.ruleId).join(' ')}`;
  };
  assert.equal(await rule(), 'allow free.event');
  ref = 'Home';
  assert.match(await rule(), /^ask .*mandate\.sheet/, 'another calendar');
  await w.end();
});
