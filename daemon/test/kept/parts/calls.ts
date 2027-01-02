import assert from 'node:assert/strict';
import type { CallCard, Json, JsonObject } from '@xinu/proto';
import {
  BUSINESS,
  HOST,
  ORDER,
  OWNER,
  PATH,
  type Phoned,
  page,
  phoned,
  signLine,
  wish,
} from '../../calls/support/office.ts';
import type { FixtureWeb } from '../../support/fixture-web.ts';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

/** The hour at which a kept installation is made: the page of the business has to be open then, and a while later. */
const AT = Date.UTC(2026, 11, 1, 3, 5);
const [NEVER, NEVER_PATH] = ['Sorrel Table', '/sorrel'];
const NEVER_ORDER = `Call ${NEVER} and ask for a table for two. Their page is https://${HOST}${NEVER_PATH}`;
const [MADE, MADE_PATH] = ['Tansy Grill', '/tansy'];
const MADE_ORDER = `Call ${MADE} and ask for a table for two. Their page is https://${HOST}${MADE_PATH}`;
/** A few cents in all, so that no limit of another part is reached. */
const RATES = { minute: 2_000, lookUp: 500, second: 100 };

const never = { business: NEVER, number: '(212) 555-0143', page: `https://${HOST}${NEVER_PATH}` };
const made = { business: MADE, minutes: 1, number: '(212) 555-0144', page: `https://${HOST}${MADE_PATH}` };
/** The pages of the businesses. */
export function openShops(web: FixtureWeb): void {
  web.set(`${HOST}${PATH}`, page());
  web.set(`${HOST}${NEVER_PATH}`, page({ title: `${NEVER} – Contact`, number: never.number }));
  web.set(`${HOST}${MADE_PATH}`, page({ title: `${MADE} – Contact`, number: made.number }));
}

type Found = Record<'waits' | 'never', string>;
const cardOf = (x: Phoned, id: string): CallCard =>
  x.cards().find((c) => c.id === id)?.body ?? assert.fail(`the card ${id} is gone`);

/** A call with its text, a sheet that waits for a signature, the number at which the owner is reached, and a business that is never called. */
export const calls: Part = {
  ...{ name: 'calls', letter: 'e' },
  talk: {
    [ORDER]: [finds('call', 'propose', wish(AT)), says('It is with you now.')],
    [NEVER_ORDER]: [finds('call', 'propose', wish(AT, never)), says('It is with you now.')],
    [MADE_ORDER]: [finds('call', 'propose', wish(AT, made)), says('It is with you now.')],
  },
  async put(w) {
    const x = phoned(w);
    await x.prices(RATES);
    await choosesAll(w);
    await w.ask(await w.thread(), MADE_ORDER);
    const done = await x.shows('sheet');
    await x.sign(done.body.sheet ?? assert.fail('there is no sheet'));
    await x.shows('over', done.id);
    await w.ask(await w.thread(), ORDER);
    const waits = await x.shows('sheet');
    assert.notEqual(waits.id, done.id);
    await w.ask(await w.thread(), NEVER_ORDER);
    const other = await x.shows('sheet');
    assert.notEqual(other.id, waits.id);
    await x.answer(other, { kind: 'never' });
    await x.shows('over', other.id);
    return { waits: waits.id, never: other.id };
  },
  /** What waited can still be signed, and that is one call. */
  async tries(w, found) {
    await signsWaiting(w, found);
    assert.deepEqual(
      w.line.dials.map((x) => x.number),
      ['+12125550142'],
    );
    await isNeverCalled(w, found);
  },
  /** The call is made in the later build, of which the older data knows nothing. */
  async between(w, found) {
    await signsWaiting(w, found);
    return {};
  },
  /** Nobody can know from data that is older whether it was signed since, so the sheet has ended. */
  async returns(w, found) {
    const x = phoned(w);
    const { waits } = found as unknown as Found;
    await x.shows('over', waits);
    assert.equal(cardOf(x, waits).outcome, 'closed');
    await isNeverCalled(w, found);
    assert.deepEqual(w.line.dials, [], 'it was dialled by a signature of before');
  },
};

/** Everything that the page of the calls has, once. The phone service stays, and answering is off again. */
async function choosesAll(w: World): Promise<void> {
  const { phone } = w.d;
  await signLine(w.d);
  await phone.change('POST', '/calls/choice', { keepText: true });
  const n = w.line.codes.length;
  await phone.change('POST', '/calls/number', { ...OWNER });
  await until('the code', () => w.line.codes.length > n);
  await phone.change('POST', '/calls/number', { code: w.line.codes.at(-1)?.code ?? '' });
  const { sheet } = await phone.change('POST', '/calls/answering/offer', { minutes: 1, monthMicro: 100_000 });
  const authority = phone.own({ kind: 'answering', sheet: sheet as Json }) as unknown as JsonObject;
  await phone.change('POST', '/calls/answering', { authority });
  await phone.change('POST', '/calls/answering/off', {});
  await phone.change('POST', '/calls/line/off', {});
  await signLine(w.d);
}
async function signsWaiting(w: World, found: JsonObject): Promise<void> {
  // An installation of before had no sheet for the phone service, and nothing is dialled without one.
  await signLine(w.d);
  const x = phoned(w);
  const { waits } = found as unknown as Found;
  const { sheet, step, business } = cardOf(x, waits);
  assert.deepEqual([step, business], ['sheet', BUSINESS]);
  await x.sign(sheet ?? assert.fail('there is no sheet'));
  await x.shows('over', waits);
  assert.equal(cardOf(x, waits).outcome, 'done');
}
async function isNeverCalled(w: World, found: JsonObject): Promise<void> {
  const { never: id } = found as unknown as Found;
  const lookUps = w.line.lookUps.length;
  assert.equal(cardOf(phoned(w), id).stopped, true);
  await w.ask(await w.thread(), NEVER_ORDER);
  assert.match(w.shown(), /do not want to be called/, 'nobody knows any more that they are not to be called');
  assert.equal(w.line.lookUps.length, lookUps);
}
