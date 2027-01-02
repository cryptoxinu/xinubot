import type { CallSheet } from '@xinu/proto';
import { sameJson } from '../policy/case.ts';
import type { Callback } from './callback.ts';
import { closesAt, endOf, opensNext } from './hours.ts';
import { type Connected, PROOF_MS } from './look.ts';
import type { CallsChosen } from './choice.ts';
import { inWriting } from './numbers.ts';
import { NotCallable } from './parts.ts';
import { openingFor, opensFor } from './talk/words.ts';
import type { Looked, Request } from './types.ts';

/** The first sentences of this call. Code speaks them as they stand on the sheet, before the model says a word. */
export const openingOf = (
  q: Pick<Request, 'opens' | 'about' | 'asks'>,
  callback: Pick<Callback, 'name' | 'number'>,
  says: CallsChosen['opening'],
): string => openingFor(callback, q.opens ?? opensFor(q.about, q.asks), says);

const NAME = /^\p{L}[\p{L}\p{M} .'’-]{0,59}$/u;
/** The name that is said at the start. It is a name, and no sentence of its own. */
export const isName = (name: string): boolean => NAME.test(name) && name.split(' ').length <= 6;

/** The whole of one call, for one signature. Throws where the business is closed or a price is not known. */
export function sheetFor(
  o: { id: string; request: Request; looked: readonly Looked[] },
  by: { callback: Callback; now: number; says: CallsChosen['opening'] } & Pick<
    Connected,
    'service' | 'rates'
  >,
): CallSheet {
  const { request: q, id } = o;
  const { service, rates, callback, now } = by;
  const closes = closesAt(q.hours, now);
  if (closes === null) throw new NotCallable(`it is closed now, and opens ${opensNext(q.hours, now)}`);
  const mostSeconds = q.minutes * 60;
  const oldest = Math.min(...o.looked.map((x) => x.at));
  return {
    ...{ actionId: id, service: { accountId: service.accountId, generation: service.generation } },
    ...{ business: q.business, number: q.number, country: 'US', about: q.about, facts: q.facts },
    callback: { number: callback.number, provedAt: callback.at },
    opening: openingOf(q, callback, by.says),
    ...{ asks: q.asks, tells: q.tells, mayAgree: q.mayAgree, hours: q.hours },
    ...{ mostSeconds, mostMicro: rates.most(mostSeconds) },
    until: Math.min(endOf(closes, now), oldest + PROOF_MS),
  };
}

export const dollars = (micro: number): string => `$${(Math.ceil(micro / 10_000) / 100).toFixed(2)}`;
const list = (all: readonly string[]): string => (all.length === 0 ? 'nothing' : all.join('; '));

/** What is another now than on the sheet before, in words for the owner. */
export function changesBetween(before: CallSheet, now: CallSheet): string[] {
  const isMoved = before.callback.number !== now.callback.number;
  const said: [boolean, string][] = [
    [
      before.number !== now.number,
      `The number is ${inWriting(now.number)} now. It was ${inWriting(before.number)}.`,
    ],
    [before.facts.page !== now.facts.page, 'The number stands on another page now.'],
    [!sameJson(before.hours, now.hours), `The opening hours are now: ${now.hours.said}`],
    [!sameJson(before.service, now.service), 'The phone service was connected anew.'],
    [isMoved, `They can call you back at ${inWriting(now.callback.number)} now.`],
    [!isMoved && before.opening !== now.opening, 'The first sentences are others now.'],
    [before.asks !== now.asks, `It asks now: ${now.asks}`],
    [!sameJson(before.tells, now.tells), `It may tell now: ${list(now.tells)}`],
    [!sameJson(before.mayAgree, now.mayAgree), `It may agree now to: ${list(now.mayAgree)}`],
    [
      before.mostMicro !== now.mostMicro,
      `It may cost up to ${dollars(now.mostMicro)} now. It was ${dollars(before.mostMicro)}.`,
    ],
    [before.mostSeconds !== now.mostSeconds, `It lasts up to ${String(now.mostSeconds / 60)} minutes now.`],
  ];
  return said
    .filter(([is]) => is)
    .map(([, words]) => words.slice(0, 300))
    .slice(0, 10);
}

/** So long, as it is written for the owner. */
export const inTime = (seconds: number): string => {
  const [m, s] = [Math.floor(seconds / 60), seconds % 60];
  const part = (n: number, word: string): string[] =>
    n === 0 ? [] : [`${String(n)} ${word}${n === 1 ? '' : 's'}`];
  return [...part(m, 'minute'), ...part(s, 'second')].join(' ') || 'less than a second';
};
