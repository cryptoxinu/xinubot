import type { Act, RuleCheck, TaskRule, TaskSource } from '../schema/types.ts';
import { inOrder, isOnlySites } from '../teach/bans.ts';
import { bansIn } from '../teach/checks.ts';

/**
 * Every check that a rule is held by. One stored check cannot say all of "never delete anything, and never book in July",
 * and an older one may say more than the words do: a ban that is not read to mean everything asks, and forbids nothing.
 */
export function checksOf(
  { words, check }: Pick<TaskRule, 'words' | 'check'>,
  sources: readonly TaskSource[],
): RuleCheck[] {
  const read = bansIn(words, sources);
  if (check === undefined) return read;
  switch (check.kind) {
    case 'never_act':
    case 'ask_before': {
      const known = read.flatMap((c) => ('act' in c ? c.act : []));
      const more = check.act.filter((act) => !known.includes(act));
      return more.length === 0 ? read : withAsked(read, more);
    }
    case 'never_site':
    case 'ask_site':
      return read.some((c) => 'origin' in c && c.origin === check.origin)
        ? read
        : [...read, { kind: 'ask_site', origin: check.origin }];
    case 'only_sites':
      return isOnlySites(words, sources) ? [...read, check] : read;
    case 'account_at':
    case 'in_order':
    case 'sources_all':
    case 'codes_all':
    case 'leave_out':
    case 'limit':
    case 'order':
    case 'must_show':
      return [...read, check];
  }
}
function withAsked(read: readonly RuleCheck[], more: readonly Act[]): RuleCheck[] {
  const asked = read.flatMap((c) => (c.kind === 'ask_before' ? c.act : []));
  return [
    ...read.filter((c) => c.kind !== 'ask_before'),
    { kind: 'ask_before', act: inOrder([...asked, ...more]) },
  ];
}
