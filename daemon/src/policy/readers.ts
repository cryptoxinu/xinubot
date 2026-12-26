import type { JsonObject, Subject } from '@xinu/proto';
import type { StoreAccess } from './facts.ts';

/** Behind the name of whoever sees only when something is, and not what. */
export const BUSY_ONLY = ' (busy times only)';

/** Whether everybody who sees a place now is among those who were agreed to. Whoever saw all of it may see less. */
export function readersFit(now: readonly string[], then: readonly string[]): boolean {
  const agreed = new Set(then);
  return now.every(
    (r) => agreed.has(r) || (r.endsWith(BUSY_ONLY) && agreed.has(r.slice(0, -BUSY_ONLY.length))),
  );
}

type Calendar = Extract<Subject, { kind: 'calendar' }>;
/**
 * Whether a permission for this calendar holds with those who see it now. It was signed for them, so it ends to hold when
 * somebody comes to it, and holds again without them. Where nobody could read who sees it, it never holds.
 */
export function seesNoMore(now: StoreAccess | undefined, signed: Calendar): boolean {
  if (now === undefined || now.version === '') return false;
  if (now.access === 'only_owner') return true;
  // Neither can anybody say it who has only a guess: such a one was never offered, and an old one holds no more.
  if (now.access === 'unknown') return false;
  return now.access === signed.audience && readersFit(now.readers ?? [], signed.readers);
}

/** What a subject is about, without what may change of it: a "Never" for a calendar holds whoever sees it later. */
export const bareSubject = (s: Subject): JsonObject =>
  s.kind === 'calendar' ? { kind: s.kind, account: s.account, calendar: s.calendar } : { ...s };
