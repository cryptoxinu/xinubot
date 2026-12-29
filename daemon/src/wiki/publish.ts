import { randomUUID } from 'node:crypto';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { CheckedLine } from './checks.ts';
import { labelsOfPage, linesOf, readPage, readSource } from './rows.ts';
import { HISTORY, MOST_LINES, MOST_SOURCES } from './types.ts';

/** A line that comes, and those whose place it takes. They go to the history of the page. */
export type AddedLine = CheckedLine & { drops: readonly string[] };
export interface Worked {
  source: string;
  /** How far, for a source that is worked in by parts. Without it the whole of it was sent. */
  to?: number;
}
export interface Change {
  space: string;
  pageId: string;
  /** The one that the writer read. When the page has another by now, nothing is written. */
  baseRev: number;
  add: readonly AddedLine[];
  read: readonly Worked[];
  /** The owner's own words in the place of a line. */
  edit?: { line: string; text: string };
}
export interface PublishParts {
  newId: (p: 'wkl') => string;
  now: number;
}

/**
 * The one place where the lines of a page change (rule 14), in the transaction of the caller, who has asked by then whether
 * the switch and the accounts are as they were.
 */
export function publish(t: Tx, c: Change, { newId, now }: PublishParts): 'published' | 'stale' {
  const page = readPage(t, c.space, c.pageId);
  if (page?.state !== 'live' || page.rev !== c.baseRev) return 'stale';
  const sources = c.read.map(({ source }) => readSource(t, c.space, source));
  if (!sources.every((s) => s?.state === 'present')) return 'stale';
  const rev = page.rev + 1;
  const there = new Map(linesOf(t, page.id).map((l) => [l.id, l]));
  const onPage = new Set(
    t
      .prepare('SELECT source_id AS id FROM wiki_links WHERE page_id = ?')
      .all([page.id])
      .map((x) => String(x['id'])),
  );

  if (c.edit !== undefined) {
    if (!there.has(c.edit.line)) return 'stale';
    t.prepare(
      'UPDATE wiki_lines SET text = ?, by_owner = 1, against = NULL, written_rev = ? WHERE id = ?',
    ).run([c.edit.text, rev, c.edit.line]);
    t.prepare('UPDATE wiki_lines SET against = NULL WHERE page_id = ? AND against = ?').run([
      page.id,
      c.edit.line,
    ]);
  }
  const all = t.prepare('SELECT ifnull(max(n), 0) AS n FROM wiki_lines WHERE page_id = ?').get([page.id]);
  let last = Number(all?.['n']);
  let count = [...there.values()].filter((l) => l.section !== HISTORY).length;
  const written: string[] = [];
  for (const line of c.add) {
    const drops = line.drops.flatMap((id) => there.get(id) ?? []).filter((l) => !l.byOwner);
    if (
      line.sources.length === 0 ||
      line.sources.length > MOST_SOURCES ||
      !line.sources.every((s) => onPage.has(s))
    )
      throw new Error('a line of the wiki names a source that is not on its page');
    if (line.against !== undefined && there.get(line.against)?.byOwner !== true) continue;
    // What holds no more is history, and nothing that stood here is lost.
    for (const { id } of drops)
      t.prepare('UPDATE wiki_lines SET section = ?, n = ?, against = NULL WHERE id = ?').run([
        ...[HISTORY, ++last, id],
      ]);
    const left = drops.filter((l) => l.section !== HISTORY);
    for (const l of left) there.set(l.id, { ...l, section: HISTORY });
    count -= left.length;
    const isFull = line.section !== HISTORY && count >= MOST_LINES;
    const section = isFull ? HISTORY : line.section;
    if (section !== HISTORY) count += 1;
    const n = left[0]?.n ?? ++last;
    const id = newId('wkl');
    t.prepare(
      `INSERT INTO wiki_lines (id, page_id, section, n, text, sources, written_rev, by_owner, against, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run([
      ...[id, page.id, section, n, line.text, JSON.stringify(line.sources), rev],
      ...[isFull ? null : (line.against ?? null), now],
    ]);
    written.push(id);
  }

  const worked = t.prepare(
    `UPDATE wiki_links SET state = ?, read_to = ?, failures = 0, done_rev = ifnull(done_rev, ?)
     WHERE page_id = ? AND source_id = ?`,
  );
  for (const { source, to } of c.read)
    worked.run([to === undefined ? 'done' : 'waiting', to ?? 0, rev, page.id, source]);
  const labels = sources.reduce(
    (l, s) => (s === null ? l : unionLabels(l, s.labels)),
    labelsOfPage(t, page.id),
  );
  t.prepare('UPDATE wiki_pages SET rev = ?, written_at = ?, labels = ? WHERE id = ?').run([
    ...[rev, now, JSON.stringify(labels), page.id],
  ]);
  t.prepare(
    `INSERT INTO memory_audit (id, op, target, after, origin, created_at) VALUES (?, 'wiki', ?, ?, ?, ?)`,
  ).run([
    ...[`mad_${randomUUID()}`, page.id, JSON.stringify({ rev, lines: written, sources: c.read.length })],
    ...[c.edit === undefined ? 'system' : 'owner', now],
  ]);
  return 'published';
}
