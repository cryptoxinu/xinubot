import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { registerEffect } from '../../src/engine/registry.ts';
import { registerFacts, registerSubjectRule, siteOfDevice } from '../../src/policy/index.ts';
import type { OwnerRead } from '../../src/policy/owner-reader.ts';
import type { Decision } from '../../src/policy/types.ts';
import { type Call, open } from '../fakes/fixture-tools.ts';
import { HOME } from '../support/example-home.ts';
import { isRoutine, joins } from '../support/joins.ts';
import { mandateLab } from '../support/mandate-lab.ts';
import { PRIVATE, TAINTED } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';
import { routineTools } from '../support/routine-tools.ts';

// R-732: a page of a device at home that the owner orders is one sheet, for once or for this address and port.

/** What the browser states of such an address, after code has looked where it is. */
const device = (o: { host?: string; address?: string; port?: number; path?: string } = {}): Call => {
  const { address = HOME.nas, port = 5000, path = '/' } = o;
  const host = o.host ?? address;
  const url = new URL(`http://${host}:${port}${path}`);
  const target: JsonObject = { url: url.href, origin: url.origin, home: { host, address, port } };
  return {
    ...{ tool: 'browser', operation: 'open', effect: 'external_effect', account: null, risks: [], target },
    ...{ subject: siteOfDevice(target)[0] ?? null },
    payload: new TextEncoder().encode(
      `Open ${url.href}\nDevice in the home network: ${address}, port ${port}`,
    ),
  };
};
const said = (d: Decision): string => `${d.answer} ${ruleIds(d).join()}`;

async function lab(t: TestContext) {
  const model = { says: 'ordered' as 'ordered' | 'not', asked: 0 };
  const { p } = await mandateLab(t, {
    wire() {
      routineTools('browser');
      registerEffect({ tool: 'browser', operation: 'open', timeoutMs: 1000, by: 'run' });
      registerFacts('browser', '*', []);
      registerSubjectRule('browser', 'open', null, siteOfDevice);
    },
    readOwner(q) {
      model.asked += 1;
      const read: OwnerRead =
        model.says === 'not' ? 'not' : { message: q.said.at(-1)?.id ?? '', receivers: [] };
      return Promise.resolve(read);
    },
  });
  const judge = async (call: Call, run: Parameters<typeof p.atWork>[0] = {}): Promise<Decision> => {
    const w = await p.atWork({ words: 'Open my NAS and see how full it is', mode: 'ask', ...run });
    const d = await p.judge(w.ctx, call);
    await w.end();
    return d;
  };
  return { p, model, judge };
}

test('home_device.sheet: an order brings one sheet with the number and the port, for once, always or no', async (t) => {
  const { p, model, judge } = await lab(t);
  for (const mode of ['ask', 'run_everything']) {
    const d = await judge(device({ host: 'nas' }), { mode });
    assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'always', 'deny']], mode);
    assert.ok(ruleIds(d).includes('hard.home_device'), said(d));
  }
  const w = await p.atWork({ words: 'Open my NAS', mode: 'ask' });
  const { action } = await p.propose(w.ctx, device({ host: 'nas' }));
  const id = action?.id ?? assert.fail('there is no sheet');
  const { body } = p.card(id) as { body: ApprovalCard };
  assert.match(body.rule, /device in your home network. Only this address and this port/);
  assert.ok(JSON.stringify(body).includes(`${HOME.nas}, port 5000`));
  p.decide(id, 'once');
  assert.equal(p.action(id).state, 'approved');
  // Once is once.
  assert.match(
    said(await p.judge(w.ctx, device({ host: 'nas', path: '/more' }))),
    /^ask .*hard\.home_device/,
  );

  model.says = 'not';
  assert.equal(said(await judge(device(), { words: 'What is new?' })), 'block hard.home_device');
});

test('home_device.outside: after outside text only an order opens it, and "always" is neither there nor counts', async (t) => {
  const { p, model } = await lab(t);
  const w = await p.atWork({ words: 'Open my NAS', mode: 'ask' });
  const { action } = await p.propose(w.ctx, device());
  p.decide(action?.id ?? assert.fail('there is no sheet'), 'always');
  await w.end();

  const later = await p.atWork({ words: 'Read that page for me', mode: 'run_everything' });
  p.tx((x) => p.labels.add(x, later.run.threadId, TAINTED, 'stp_page'));
  model.says = 'not';
  assert.equal(said(await p.judge(later.ctx, device())), 'block hard.home_device', 'a page wants it');
  // R-709: the page is still there when the owner gives a new order.
  joins(p, later.run, 'Open my NAS');
  model.says = 'ordered';
  const d = await p.judge(later.ctx, device());
  assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'deny']], 'the owner wants it');
});

test('home_device.private: a private chat needs a new sheet even without outside text', async (t) => {
  const { p } = await lab(t);
  const first = await p.atWork({ words: 'Open my NAS' });
  const { action } = await p.propose(first.ctx, device());
  p.decide(action?.id ?? assert.fail('there is no sheet'), 'always');
  await first.end();
  const later = await p.atWork({ words: 'Open my NAS again' });
  p.tx((x) => p.labels.add(x, later.run.threadId, PRIVATE, 'stp_mail'));
  const d = await p.judge(later.ctx, device());
  assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'deny']]);
  await later.end();
});

test('home_device.always: it holds for this number and port, whatever it is called, and asks no model', async (t) => {
  const { p, model, judge } = await lab(t);
  const w = await p.atWork({ words: 'Open my NAS', mode: 'ask' });
  const { action } = await p.propose(w.ctx, device({ host: 'nas' }));
  p.decide(action?.id ?? assert.fail('there is no sheet'), 'always');
  await w.end();

  model.says = 'not';
  const before = model.asked;
  for (const call of [device({ host: 'nas' }), device(), device({ host: 'nas.example.lan', path: '/disks' })])
    assert.match(said(await judge(call)), /^allow /);
  assert.match(said(await judge(device(), { attended: 0, source: 'automation' })), /^allow /);
  assert.equal(model.asked, before);
  for (const call of [
    device({ port: 22 }),
    device({ port: 5001 }),
    device({ address: HOME.spare }),
    device({ host: 'nas', address: HOME.other }),
  ])
    assert.equal(said(await judge(call)), 'block hard.home_device', JSON.stringify(call.target));

  // It goes out while the yes holds, and not after it has ended.
  const goes = await p.atWork({ words: 'Open my NAS', mode: 'ask' });
  const next = await p.propose(goes.ctx, device());
  assert.equal(next.decision.answer, 'allow');
  assert.equal((await p.send(goes.ctx, next.action?.id ?? assert.fail('nothing goes'))).state, 'confirmed');
});

test('home_device.unattended: a routine that nobody has let there brings one sheet', async (t) => {
  const { p, model } = await lab(t);
  model.says = 'not';
  const w = await p.atWork({ mode: 'ask' });
  isRoutine(p, w.run);
  const d = await p.judge(w.ctx, device());
  assert.match(said(d), /^ask .*hard\.home_device/);
  assert.equal(model.asked, 0);
});

test('home_device.wall: no other tool opens one, and no address that code has not found', async (t) => {
  const { p, judge } = await lab(t);
  const { target } = device();
  const inside = `http://${HOME.nas}:5000/`;
  const fetched: Call = {
    ...open(inside, { given: 'unchanged' }),
    tool: 'web_fetch',
    operation: 'fetch',
    target,
  };
  const d = await judge(fetched);
  assert.equal(said(d), 'block hard.private_address');
  assert.match(p.port('policy').refusalText(d, 'web_fetch') ?? '', /do the same now with that one/);
  // The device that it names is another one than its address, or is none.
  const at = (home: JsonObject, url = inside): Call => {
    const where = { url, origin: new URL(url).origin, home };
    return { ...device(), target: where, subject: siteOfDevice(where)[0] ?? null };
  };
  for (const call of [
    at({ host: HOME.nas, address: HOME.nas, port: 80 }),
    at({ host: 'nas', address: HOME.nas, port: 5000 }),
    at({ host: HOME.nas, address: HOME.nas, port: 5000 }, 'http://127.0.0.1:5000/'),
    at({ host: '127.0.0.1', address: '127.0.0.1', port: 5000 }, 'http://127.0.0.1:5000/'),
    at({ host: HOME.metadata, address: HOME.metadata, port: 80 }, `http://${HOME.metadata}/`),
  ]) {
    const no = await judge(call);
    assert.equal(no.answer, 'block', JSON.stringify(call.target));
    assert.ok(ruleIds(no).includes('hard.private_address'), said(no));
  }
});
