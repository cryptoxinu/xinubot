import type { ChatSum, FoundCounts, ImportReport, Outcome, ReportItem, SkipReason } from './types.ts';

const count = (items: readonly ReportItem[], ...as: readonly ReportItem['as'][]): number =>
  items.filter((i) => i.outcome === 'proposed' && as.includes(i.as)).length;

function foundIn(items: readonly ReportItem[], chats?: ChatSum): FoundCounts {
  const read = new Set(items.filter((i) => i.outcome !== 'skipped').map((i) => i.source));
  const files = (all: readonly ReportItem[]): number => new Set(all.map((i) => i.source)).size;
  return {
    bots: count(items, 'bot'),
    known: count(items, 'fact', 'note'),
    tasks: count(items, 'task'),
    routines: count(items, 'routine'),
    conversations: chats?.count ?? 0,
    notRead: files(items.filter((i) => !read.has(i.source))),
  };
}

/** The whole account of an import: every file that was found, with what became of it (rule 19). */
export function reportOf(
  items: readonly ReportItem[],
  o: Pick<
    ImportReport,
    'importId' | 'startedAt' | 'dryRun' | 'partial' | 'space' | 'chats' | 'error' | 'message'
  >,
): ImportReport {
  const totals: Record<Outcome, number> = { proposed: 0, unchanged: 0, skipped: 0 };
  const bySkip: Partial<Record<SkipReason, number>> = {};
  for (const { outcome, reason } of items) {
    totals[outcome]++;
    if (reason !== undefined) bySkip[reason] = (bySkip[reason] ?? 0) + 1;
  }
  return {
    ...o,
    ...{ files: new Set(items.map((i) => i.source)).size, items: [...items], totals, bySkip },
    found: foundIn(items, o.chats),
  };
}
