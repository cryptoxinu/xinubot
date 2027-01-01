import type { Rates } from './money.ts';
import type { Tx } from '../store/index.ts';
import { type Callback, askCode, askedCallback, proveCode } from './callback.ts';
import type { Phone } from './line.ts';
import { asked, requireMonth } from './look.ts';
import { paid } from './money.ts';
import { forbidden, plainNumber } from './numbers.ts';
import type { CallParts } from './parts.ts';
import { isName } from './sheet.ts';

/** So long between two codes, as each is a message that is paid for. */
const CODE_EVERY_MS = 30_000;

/** Notes where the owner says that they are reached. Gives the code for it, or in words why there is none. */
export function beginReach(
  t: Tx,
  a: { name: string; number: string },
  now: number,
): { callback: Callback; code: string } | { why: string; isLate: boolean } {
  const name = a.name.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (!isName(name)) return { why: 'give the name that is said at the start of the call', isLate: false };
  const why = forbidden(a.number);
  const number = plainNumber(a.number);
  if (why !== null || number === null) return { why: why ?? 'this is no whole number', isLate: false };
  const before = askedCallback(t, now);
  if (before !== null && now - before.at < CODE_EVERY_MS)
    return { why: 'a code is on its way already: wait for half a minute', isLate: true };
  const callback = { name, number, at: now };
  return { callback, code: askCode(t, callback) };
}

/** What one code costs at most, and is counted with: it is read out in a call of a minute. */
export const reachMicro = (rates: Rates): number => rates.line(60) + rates.voiceMost(60);

/** Sends it, and counts the minute that it takes. */
export async function sendReach(
  p: CallParts,
  o: { phone: Phone; rates: Rates; runId: string; of: string; number: string; code: string },
): Promise<void> {
  const { phone, rates, number, code, runId } = o;
  p.store().readTx((r) => requireMonth(r, reachMicro(rates), p.clock.now()));
  const stepId = `call_code:${o.of}:${String(p.clock.now())}`;
  await paid(
    p.budget().beside(),
    { runId, stepId, unit: 'call_minute', micro: reachMicro(rates), rates },
    () => asked(p.clock, () => phone.line.sendCode({ number, code })),
  );
}

/** Null once the code is the right one, and else in words what is wrong with it. */
export function endReach(t: Tx, code: string, now: number): string | null {
  const is = proveCode(t, code, now);
  if (is === 'proved') return null;
  return is === 'wrong' ? 'That is not the code.' : 'This code is over. Ask for a new one.';
}
