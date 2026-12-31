import { canonicalJson } from '@xinu/proto/signing';
import type { Action } from '../engine/types.ts';
import { quoted } from '../policy/card-words.ts';
import type { Decision, ProposedAction } from '../policy/types.ts';

// A yes has no last hour (R-707), so it can come when things are no longer as the card shows them. Then the owner sees what is
// different and is asked once more. Whatever still stands is simply done.

/** The yes to a card that is younger is taken as it is. */
export const LATE_MS = 60 * 60_000;
/** The rule on the card that asks once more. */
export const CHANGED = 'late.changed';
const MOST_LINES = 3;

/** The decision of a card that says what is different: it is for this one time. */
export const askedOnceMore = (d: Decision): Decision => ({
  ...d,
  ...{ answer: 'ask', floor: true, covers: [], choices: ['once', 'deny'] },
  rules: [...d.rules, { step: 4, ruleId: CHANGED }],
});

const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const linesOf = (text: string): string[] => text.split(/\r\n|[\n\r]/).filter((line) => line.trim() !== '');

/** What is different from what was asked for, in sentences for the card. Empty: it is still the same. */
export function changedSince(
  a: Pick<Action, 'target' | 'account' | 'machine' | 'facts' | 'createdAt'>,
  payload: Uint8Array,
  p: ProposedAction,
  o: { now: number; varies: readonly string[] },
): string[] {
  const isOver = p.endsAt !== undefined && p.endsAt <= o.now && p.endsAt > a.createdAt;
  const over = isOver ? ['The time that it is for has passed.'] : [];
  const stated = ({
    target,
    account = null,
    machine,
  }: Pick<ProposedAction, 'target' | 'machine'> & { account?: string | null }) =>
    canonicalJson([
      Object.fromEntries(Object.entries(target).filter(([key]) => !o.varies.includes(key))),
      account,
      machine,
    ]);
  const people = ({ recipients = [] }: Pick<ProposedAction, 'recipients'>): string =>
    canonicalJson(recipients.map((x) => `${x.account} ${x.handle}`).sort());
  const [before, now] = [textOf(payload), textOf(p.payload)];
  const isOther = people(a.facts) !== people(p);
  if (before === now && !isOther && stated(a) === stated(p)) return over;

  const [was, is] = [linesOf(before), linesOf(now)];
  const gone = was.filter((line) => !is.includes(line));
  const fresh = is.filter((line) => !was.includes(line));
  const lines = [
    ...gone.slice(0, MOST_LINES).map((line) => `Before: ${quoted(line)}.`),
    ...fresh.slice(0, MOST_LINES).map((line) => `Now: ${quoted(line)}.`),
  ];
  const others = isOther ? ['It would reach other people than before.'] : [];
  const said = [...over, ...others, ...lines];
  return said.length > 0 ? said : ['What it is about is no longer as it was.'];
}
