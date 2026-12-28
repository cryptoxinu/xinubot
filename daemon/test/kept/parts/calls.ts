import assert from 'node:assert/strict';
import type { CallCard, JsonObject } from '@xinu/proto';
import {
  BUSINESS,
  HOST,
  ORDER,
  PATH,
  type Phoned,
  page,
  phoned,
  signLine,
  wish,
} from '../../calls/support/office.ts';
import type { FixtureWeb } from '../../support/fixture-web.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

/** The hour at which a kept installation is made: the page of the business has to be open then, and a while later. */
const AT = Date.UTC(2026, 11, 1, 3, 5);
const [NEVER, NEVER_PATH] = ['Sorrel Table', '/sorrel'];
const NEVER_ORDER = `Call ${NEVER} and ask for a table for two. Their page is https://${HOST}${NEVER_PATH}`;
/** A few cents in all, so that no limit of another part is reached. */
const RATES = { minute: 2_000, lookUp: 500, second: 100 };

const never = { business: NEVER, number: '(212) 555-0143', page: `https://${HOST}${NEVER_PATH}` };
/** The pages of both businesses. */
export function openShops(web: FixtureWeb): void {
  web.set(`${HOST}${PATH}`, page());
  web.set(`${HOST}${NEVER_PATH}`, page({ title: `${NEVER} – Contact`, number: never.number }));
}

type Found = Record<'waits' | 'never', string>;
const cardOf = (x: Phoned, id: string): CallCard =>
  x.cards().find((c) => c.id === id)?.body ?? assert.fail(`the card ${id} is gone`);

/** A sheet that waits for a signature, the number at which the owner is reached, and a business that is never called. */
export const calls: Part = {
  ...{ name: 'calls', letter: 'e' },
  talk: {
    [ORDER]: [finds('call', 'propose', wish(AT)), says('It is with you now.')],
    [NEVER_ORDER]: [finds('call', 'propose', wish(AT, never)), says('It is with you now.')],
  },
  async put(w) {
    const x = phoned(w);
    await x.prices(RATES);
    await signLine(w.d);
    await w.ask(await w.thread(), ORDER);
    const waits = await x.reached();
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
