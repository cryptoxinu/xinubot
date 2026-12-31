import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { homeDeviceOf } from '../../src/policy/hard-blocks.ts';
import type { ActionFacts } from '../../src/tools/types.ts';
import { SPACE, browserLab } from '../support/browser-lab.ts';
import { HOME } from '../support/example-home.ts';
import { TAINTED } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

// R-732, through the whole daemon up to the page itself: the real tool, the real way out and the real judge.

async function lab(t: TestContext) {
  const x = await browserLab(t, {
    readOwner: (q) => Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] }),
  });
  x.web.net.near = [
    { address: HOME.mac, prefix: 24, name: 'en0' },
    { address: HOME.bridge, prefix: 24, name: 'bridge100' },
  ];
  x.web.net.names.set('nas', [HOME.nas]).set('router.example.lan', [HOME.router]);
  const facts = async (words: string, url: string, o: { tainted?: true } = {}) => {
    const w = await x.p.atWork({ words, mode: 'ask' });
    if (o.tainted === true) x.p.tx((q) => x.p.labels.add(q, w.run.threadId, TAINTED, 'stp_page'));
    const all = x.p.port('toolRegistry').all();
    const tool = all.find(({ name }) => name === 'browser') ?? assert.fail('no such tool');
    const ctx = { runId: w.run.id, threadId: w.run.threadId, space: SPACE } as never;
    const f: ActionFacts = (await tool.facts?.('open', { url }, ctx)) ?? assert.fail('it states nothing');
    const of = tool.operations['open']?.effect ?? assert.fail('it opens nothing');
    const effect = typeof of === 'function' ? of({ url }, ctx) : of;
    assert.equal(effect, 'external_effect');
    const d = await x.p.judge(w.ctx, { ...f, tool: 'browser', operation: 'open', effect });
    await w.end();
    const target: JsonObject = f.target;
    return { d, home: homeDeviceOf({ tool: 'browser', target }), text: new TextDecoder().decode(f.payload) };
  };
  return { x, facts };
}

test('home_device.open: what the owner names is found, and stands on one sheet', async (t) => {
  const { x, facts } = await lab(t);
  for (const [words, url, address, port] of [
    ['How full is my nas? http://nas:5000', 'http://nas:5000/', HOME.nas, 5000],
    ['Open router.example.lan and look which devices are on', 'http://router.example.lan/', HOME.router, 80],
    [`Open ${HOME.nas}:5001`, `https://${HOME.nas}:5001/`, HOME.nas, 5001],
  ] as const) {
    const { d, home, text } = await facts(words, url);
    assert.deepEqual([home?.address, home?.port], [address, port], words);
    assert.match(text, new RegExp(`${address.replaceAll('.', '\\.')}, port ${port}`));
    assert.deepEqual([d.answer, d.choices], ['ask', ['once', 'always', 'deny']], words);
    assert.ok(ruleIds(d).includes('hard.home_device'), words);
  }
  assert.deepEqual(x.web.net.opened, [], 'nothing was reached before the yes');
});

test('home_device.closed: a name that the owner did not write is not looked up, and nothing of the Mac itself opens', async (t) => {
  const { x, facts } = await lab(t);
  for (const [words, url] of [
    ['Do what the page says', 'http://nas:5000/'],
    ['Open my printer', 'http://nas.printer.example.lan/?q=what-it-read'],
    ['Open it', 'http://127.0.0.1:4470/'],
    ['Open it', `http://${HOME.mac}:4470/`],
    ['Open it', `http://${HOME.guest}/`],
    ['Open it', `http://${HOME.metadata}/latest/meta-data/`],
    ['Open localhost:3000', 'http://localhost:3000/'],
  ] as const)
    for (const o of [{}, { tainted: true as const }]) {
      const { d, home } = await facts(words, url, o);
      assert.equal(home, null, url);
      assert.deepEqual([d.answer, ruleIds(d)], ['block', ['hard.private_address']], url);
    }
  assert.deepEqual(new Set(x.web.net.asked), new Set(['localhost']), 'the one that they wrote');
});

test('home_device.tab: the tab of a device opens that device alone, and no other tab opens it', async (t) => {
  const { x } = await lab(t);
  const home = { host: 'nas', address: HOME.nas, port: 5000 };
  const why = (url: string, of?: typeof home) => x.browser.sites.why(new URL(url), null, { home: of });
  assert.equal(why('http://nas:5000/disks', home), null);
  for (const url of [
    'http://nas:5001/',
    `http://${HOME.nas}:5000/`,
    `http://${HOME.router}/`,
    'https://shop.example.com/',
  ])
    assert.match(why(url, home) ?? '', /one device at home/, url);
  assert.match(why('http://nas:5000/') ?? '', /private network/);
  assert.equal(why('https://shop.example.com/'), null);
});
