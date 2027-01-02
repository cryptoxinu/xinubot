import type { ChatSum, FoundCounts, ImportReport, Outcome, ReportItem, SkipReason } from './types.ts';

const count = (items: readonly ReportItem[], ...as: readonly ReportItem['as'][]): number =>
  items.filter((i) => i.outcome === 'proposed' && as.includes(i.as)).length;

/** How many files these stand for. A line that stands for several of them names their folder. */
const filesOf = (items: readonly ReportItem[]): number =>
  new Set(items.filter((i) => i.files === undefined).map((i) => i.source)).size +
  items.reduce((n, i) => n + (i.files ?? 0), 0);

function foundIn(items: readonly ReportItem[], chats?: ChatSum): FoundCounts {
  const read = new Set(
    items.filter((i) => i.outcome !== 'skipped' && i.files === undefined).map((i) => i.source),
  );
  return {
    bots: count(items, 'bot'),
    known: count(items, 'fact', 'note'),
    tasks: count(items, 'task'),
    routines: count(items, 'routine'),
    conversations: chats?.count ?? 0,
    notRead: filesOf(items.filter((i) => i.outcome === 'skipped' && !read.has(i.source))),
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
  for (const { outcome, reason, files = 1 } of items) {
    totals[outcome] += files;
    if (reason !== undefined) bySkip[reason] = (bySkip[reason] ?? 0) + files;
  }
  return {
    ...o,
    ...{ files: filesOf(items), items: [...items], totals, bySkip },
    found: foundIn(items, o.chats),
  };
}
