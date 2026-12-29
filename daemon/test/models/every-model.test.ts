import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { epochOf } from '../../src/engine/rows.ts';
import { familyOf, strengthsOf } from '../../src/models/families.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import type { ContextPolicy } from '../../src/models/types.ts';
import type { Vendor, VendorList } from '../../src/models/vendor-list.ts';
import type { Store } from '../../src/store/index.ts';
import { ownerOf } from '../support/engine-start.ts';
import { type Lab, modelLab } from '../support/model-lab.ts';
import { putItem, signItem } from '../support/signer.ts';

const SPEAKS: ContextPolicy = { spaces: ['personal'], dataClass: 'personal', private: true, health: false };
const OPEN: ContextPolicy = { spaces: ['personal'], dataClass: 'public', private: false, health: false };
const CHECKED = { on: '2026-12-01', sources: [] };
const micro = (dollars: number): number => dollars * 1_000_000;

/** A company at the address of the test, with two families; one of them is of the dearest class. */
const listAt = (host: string): VendorList => ({
  vendors: [
    {
      ...{ wire: 'openai_compatible', hosts: [host], id: 'acme', name: 'Acme' },
      families: [
        { word: 'swift', strength: 'small', goodFor: 'Quick questions' },
        { word: 'titan', strength: 'top', goodFor: 'The hardest work' },
      ],
      ...{ limitsFrom: CHECKED, pricesFrom: CHECKED },
      models: [
        { id: 'swift-own', capabilities: [], efforts: [], ownTerms: true, prices: [] },
        { id: 'swift-listed', capabilities: [], efforts: [], prices: [] },
      ],
    },
  ],
});

interface Every extends Lab {
  signIn: string;
  sign(value: JsonObject, o?: { signed?: boolean }): void;
  /** Whether personal words may go to this model, and whether public ones may. */
  may(model: string, p?: ContextPolicy): boolean;
}
async function acme(t: TestContext): Promise<Every> {
  const list = listAt('');
  const lab = await modelLab(t, { models: [], turns: [] }, { list });
  list.vendors[0]?.hosts.splice(0, 1, new URL(lab.server.baseUrl('openai_compatible')).host);
  const signIn = lab.profile('acme', 'openai_compatible');
  const sign: Every['sign'] = (value, { signed = true } = {}) =>
    lab.f.store?.tx((tx) => {
      const item = {
        ...{ kind: 'provider_entry', key: 'personal/acme', at: lab.clock.now() },
        value: { slug: 'acme', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no', ...value },
      };
      const signature = signed ? signItem(ownerOf(tx), { ...item, epoch: epochOf(tx) }) : null;
      putItem(tx, { ...item, signature });
    });
  const may: Every['may'] = (model, p = SPEAKS) =>
    lab.host.port('allowedChain')([{ provider: 'acme', model, profile: signIn }], p).length === 1;
  return Object.assign(lab, { signIn, sign, may });
}
const yes = (x: Every, o: Partial<{ at: string; outputUpTo: number }> = {}): JsonObject => ({
  models: [],
  everyModel: { [x.signIn]: { at: x.server.baseUrl('openai_compatible'), outputUpTo: 30, ...o } },
});

test('every_model.covers: a model that nobody named, up to the price that was signed, and none without the yes', async (t) => {
  const x = await acme(t);
  x.price('acme', 'swift-9', { input: micro(1), output: micro(5) });
  x.price('acme', 'dear-9', { input: micro(5), output: micro(31) });
  x.price('acme', 'dear-in', { input: micro(31), output: micro(5) });
  const long = {
    above: 272_000,
    input: micro(10),
    cached: null,
    write: null,
    writeLong: null,
    output: micro(45),
  };
  x.price('acme', 'dear-long', { input: micro(5), output: micro(30), steps: [long] });
  // An entry of before has no such field, and means the models that it names and no others.
  x.sign({ models: [{ model: 'swift-9' }] });
  assert.deepEqual([x.may('swift-9'), x.may('swift-10')], [true, false]);
  x.price('acme', 'swift-10', { input: micro(1), output: micro(5) });
  assert.equal(x.may('swift-10'), false);
  x.sign(yes(x));
  for (const id of ['swift-9', 'swift-10']) assert.equal(x.may(id), true, id);
  for (const id of ['dear-9', 'dear-in', 'dear-long', 'unpriced']) assert.equal(x.may(id), false, id);
  // Without the signature it covers nothing, also not for public words.
  x.sign(yes(x), { signed: false });
  assert.equal(x.may('swift-9', OPEN), false);
  // What is no whole yes is none.
  for (const bad of [{ at: '' }, { outputUpTo: 0 }, { outputUpTo: -30 }]) {
    x.sign(yes(x, bad));
    assert.equal(x.may('swift-9'), false, JSON.stringify(bad));
  }
});

test('every_model.outside: no name, price or class that a catalogue states can put a dear model in', async (t) => {
  const x = await acme(t);
  x.sign(yes(x));
  // Of the class `top` by its name, however it is spelled and whatever it is said to cost.
  for (const id of ['titan-2', 'TITAN', 'acme/ti-tan', 't1tan-mini', 'swift-titan', 'swiftitan']) {
    x.price('acme', id, { input: 1, output: 1 });
    assert.equal(x.may(id), false, id);
  }
  for (const id of ['swift 9', 'swift\u200b9', 'ѕwift-9', `swift-${'9'.repeat(200)}`]) {
    x.price('acme', id, { input: 1, output: 1 });
    assert.equal(x.may(id), false, JSON.stringify(id));
  }
  // It was dearer once: a lower price of the catalogue does not bring it back, one of the owner's own does.
  const stated = (model: string, output: number): void => {
    const price = { ...NO_PRICE, input: micro(1), output, endpoint: x.server.baseUrl('openai_compatible') };
    x.f.store?.tx((tx) =>
      new PriceBook(() => x.f.store as Store, x.clock).put(tx, {
        ...{ ...price, provider: 'acme', model, source: 'catalogue', validFrom: x.clock.now() },
      }),
    );
  };
  stated('plain-9', micro(40));
  assert.equal(x.may('plain-9'), false);
  await x.clock.advance(1_000);
  stated('plain-9', micro(2));
  assert.equal(x.may('plain-9'), false);
  // Another spelling has a cheap price of its own, so nothing but what the first one has cost keeps it out.
  const why = (model: string): unknown =>
    x.host.port('modelFacts').standing({ provider: 'acme', model, profile: x.signIn }, 'personal').why;
  for (const id of ['PLAIN_9', 'plain-8']) stated(id, micro(2));
  assert.equal(x.may('PLAIN_9'), false, 'nor under another spelling');
  assert.deepEqual([why('plain-9'), why('PLAIN_9')], ['once_dearer', 'once_dearer']);
  assert.deepEqual([x.may('plain-8'), why('plain-8')], [true, undefined], 'one that was never dear');
  x.price('acme', 'plain-9', { input: micro(1), output: micro(2) });
  assert.equal(x.may('plain-9'), true);
});

test('every_model.place: it ends when the sign-in leads elsewhere, and is never one for another sign-in', async (t) => {
  const x = await acme(t);
  x.price('acme', 'swift-9', { input: micro(1), output: micro(5) });
  x.sign(yes(x));
  assert.equal(x.may('swift-9'), true);
  const other = x.profile('acme', 'openai_compatible');
  assert.deepEqual(
    x.host.port('allowedChain')([{ provider: 'acme', model: 'swift-9', profile: other }], SPEAKS),
    [],
  );
  x.sign(yes(x, { at: 'https://models.example/v1' }));
  assert.equal(x.may('swift-9'), false);
});

test('every_model.private: a model with conditions of its own has to be named for anything but public words', async (t) => {
  const x = await acme(t);
  x.sign(yes(x));
  for (const id of ['swift-own', 'swift-9:free']) {
    x.price('acme', id, { input: micro(1), output: micro(5) });
    assert.deepEqual([x.may(id), x.may(id, OPEN)], [false, true], id);
  }
  x.sign({ ...yes(x), models: [{ model: 'swift-own' }] });
  assert.equal(x.may('swift-own'), true);
  // Whether the company trains on it is asked as before.
  x.price('acme', 'swift-9', { input: micro(1), output: micro(5) });
  x.sign({ ...yes(x), trains: 'unknown' });
  assert.deepEqual([x.may('swift-9'), x.may('swift-9', OPEN)], [false, true]);
});

test('families: the word of the id decides, the dearer of two, and without families the place among the prices', () => {
  const v = listAt('x').vendors[0] as Vendor;
  assert.equal(familyOf(v, 'swift-3')?.strength, 'small');
  assert.equal(familyOf(v, 'swiftly-3'), null);
  assert.equal(familyOf(v, 'swift-titan')?.strength, 'top');
  const at = (vendor: Vendor | undefined, prices: Record<string, number | null>): Record<string, unknown> =>
    Object.fromEntries(
      strengthsOf(
        vendor,
        Object.entries(prices).map(([id, d]) => ({ id, output: d === null ? null : micro(d) })),
      ),
    );
  assert.deepEqual(at(v, { 'swift-1': null, new: null, 'new-dear': 20, 'new-cheap': 2, vast: 31 }), {
    ...{ 'swift-1': 'small', new: null, 'new-dear': 'strong', 'new-cheap': 'middle', vast: 'top' },
  });
  assert.deepEqual(at(undefined, { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 60, h: null }), {
    ...{ a: 'small', b: 'small', c: 'middle', d: 'middle', e: 'strong', f: 'strong', g: 'top', h: null },
  });
  assert.deepEqual(
    [at(undefined, { a: 1, b: 2 }), at(undefined, { a: 1 })],
    [{ a: 'small', b: 'middle' }, { a: 'middle' }],
  );
});
