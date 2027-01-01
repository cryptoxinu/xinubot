import type { HomeChange, HomeView } from '../../bots/home-repo.ts';
import { XinuError } from '../../errors.ts';
import type { TaskJson } from '../schema/types.ts';
import { taskIn } from '../teach/files.ts';

/** Of one bot, or of all of them. */
const OF_TASK = /^((?:bots\/[^/]+\/)?skills\/[^/]+)\/(?:task\.json|SKILL\.md)$/;

/** What of a task is the owner's alone: their rules, where it looks and as whom, and which codes it may use there. */
const ownersPart = ({ rules, sources, id }: TaskJson): string =>
  JSON.stringify([
    id,
    rules,
    sources
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .map((s) => [s.id, s.origin ?? null, s.account ?? null, s.items ?? []]),
  ]);

/**
 * A change that a bot makes by itself touches no rule, place, account, item or word of a task that is there (R-382, point
 * 4). It throws in the transaction of the commit, so that nothing of it holds. What the owner said or signed passes, and
 * so does a task that is new.
 */
export function requireInBounds(
  c: Pick<HomeChange, 'actor' | 'origin' | 'proposalId' | 'signed'>,
  paths: readonly string[],
  sides: () => { before: HomeView | null; after: HomeView },
): void {
  if (c.actor.kind !== 'bot' || c.origin === 'owner' || c.proposalId !== undefined || c.signed !== undefined)
    return;
  const all = paths.filter((p) => OF_TASK.test(p));
  if (all.length === 0) return;
  const { before, after } = sides();
  for (const path of all) {
    const [, folder = ''] = OF_TASK.exec(path) ?? [];
    const was = taskIn(before, folder);
    if (was === null) continue;
    const is = taskIn(after, folder);
    if (is !== null && ownersPart(is) === ownersPart(was) && !path.endsWith('/SKILL.md')) continue;
    throw new XinuError(
      'policy_blocked',
      `**${was.title}** is what the owner taught. Its words, rules, places, accounts and codes change only when they say so: ask them`,
      { reason: 'not_the_owner' },
    );
  }
}
