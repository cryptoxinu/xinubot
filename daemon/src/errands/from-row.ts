import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { type Offer, asRow } from '../tasks/compare/offer.ts';
import { offersOf } from '../tasks/compare/store.ts';
import { taskRunsOf } from '../tasks/pick/runs.ts';
import { plainLabel } from './map.ts';
import { type SourceParts, draftLine, ownLine, valueOf } from './sources.ts';
import type { KeptPage, PlanLine } from './types.ts';

/** So many rows of the last comparison are named when nobody can say which one is meant. */
const MOST_NAMED = 20;
const MOST_TITLE = 160;

/** A row of a comparison as code names it, with the address that its own source gave for it (rule 35). */
export interface RowMeant {
  id: string;
  /** The run that has read it, whose inputs the form may ask for. */
  runId: string;
  title: string;
  address: string;
}
export type RowFound = { row: RowMeant } | { which: { row: string; title: string }[] };

const cut = (s: string, n: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= n ? flat : `${flat.slice(0, n - 1)}…`;
};
/** What it is, what it costs and where, in the words of its page. */
function titleOf(o: Offer): string {
  const words = Object.values(asRow(o).fields).filter((x) => x.trim() !== '');
  const site = URL.parse(o.link ?? '')?.hostname.replace(/^www\./, '') ?? o.source;
  return cut(`${[...new Set(words)].join(', ')} (${site})`, MOST_TITLE);
}

/**
 * The row that the bot means by its id, or by the words that the owner has for it: "the Rondo car". It is looked for in the
 * newest comparison of this conversation, and an id in every one of them. Of several that fit, all are named.
 */
export function rowFor(r: Reader, threadId: string, from: string): RowFound {
  const runs = r
    .prepare(
      `SELECT o.run_id AS id FROM task_offers o JOIN runs u ON u.id = o.run_id WHERE u.thread_id = ?
       GROUP BY o.run_id ORDER BY max(o.rowid) DESC`,
    )
    .all([threadId])
    .map((x) => String(x['id']));
  const all = runs.flatMap((id) => offersOf(r, id));
  const byId = all.find((o) => o.id === from);
  const newest = all.filter((o) => o.runId === runs[0]);
  // "The Rondo car" names no row better than "Rondo car" does.
  const said = plainLabel(from)
    .replace(/^(?:(?:the|a|an) )+/, '')
    .split(' ');
  const fits = newest.filter((o) => {
    const words = new Set(plainLabel(`${titleOf(o)} ${o.source} ${o.kind}`).split(' '));
    return said.every((w) => words.has(w));
  });
  const [one] = byId === undefined ? fits : [byId];
  if (one === undefined || (byId === undefined && fits.length > 1)) {
    if (newest.length === 0) throw new XinuError('not_found', 'nothing was compared in this conversation');
    const named = fits.length > 1 ? fits : newest;
    return { which: named.slice(0, MOST_NAMED).map((o) => ({ row: o.id, title: titleOf(o) })) };
  }
  if (one.link === undefined)
    throw new XinuError(
      'invalid_argument',
      'this row has no address of its own: find the page where it is booked, and open that',
    );
  return { row: { id: one.id, runId: one.runId, title: titleOf(one), address: one.link } };
}

/**
 * What the owner said for the comparison and the form asks for by the same name (rule 36): their own words are a line, and
 * what the task took from anywhere else is a draft that they see first.
 */
export function linesFromRun(
  p: SourceParts,
  runId: string,
  pages: readonly KeptPage[],
  taken: ReadonlySet<string>,
): PlanLine[] {
  const inputs = new Map(
    taskRunsOf(p.r, runId).flatMap((row) => row.inputs.map((i) => [plainLabel(i.name), i] as const)),
  );
  const lines = pages.flatMap((k) =>
    k.fields.flatMap((f): PlanLine[] => {
      const input = inputs.get(plainLabel(f.label));
      if (input === undefined || taken.has(f.id) || f.consent !== undefined) return [];
      const isOwn = (input.from === 'message' || input.from === 'answer') && input.isOpen !== true;
      const line = (isOwn ? ownLine : draftLine)(p.key(), f.id, input.value);
      return 'why' in valueOf(p, f, line) ? [] : [line];
    }),
  );
  return [...new Map(lines.map((l) => [l.field, l])).values()];
}
