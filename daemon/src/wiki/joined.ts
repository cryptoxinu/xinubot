import { randomUUID } from 'node:crypto';
import type { Handle } from '../connectors/shared/handles.ts';
import type { People } from '../memory/people.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { labelsOfPage, link, pageOf, raise, sourceOf } from './rows.ts';
import type { Page, PageState, Reader } from './types.ts';

/** What a join did to the page of whoever went, for the way back. It holds ids alone. */
interface Folded {
  /** Whose page it was. */
  person: string;
  /** Null: the page itself went over, as whoever stays had none. */
  was: PageState | null;
  /** The owner's own lines, which went along. */
  lines: string[];
  /** The sources that the other page did not have. */
  sources: string[];
}
const JOINED = 'wiki_join';
const noteFold = (t: Tx, page: string, x: Folded, now: number): void =>
  void t
    .prepare(
      "INSERT INTO memory_audit (id, op, target, after, origin, created_at) VALUES (?, ?, ?, ?, 'system', ?)",
    )
    .run([`mad_${randomUUID()}`, JOINED, page, JSON.stringify(x), now]);
const pageOn = (r: Reader, space: string, person: string): Page | null => {
  const row = r.prepare('SELECT * FROM wiki_pages WHERE space = ? AND anchor = ?').get([space, person]);
  return row === undefined ? null : pageOf(row);
};

/**
 * Two rows of people are one now: so are their pages (rule 7). What a model wrote on the page that goes is not carried over,
 * as each line rests on its sources; those wait for the page that stays. What the owner wrote goes along as it is.
 */
export function foldInto(
  t: Tx,
  people: Pick<People, 'get'>,
  space: string,
  person: string,
  now: number,
): void {
  const pages = t
    .prepare(
      "SELECT * FROM wiki_pages WHERE space = ? AND anchor IS NOT NULL AND state <> 'closed' ORDER BY id",
    )
    .all([space])
    .map(pageOf);
  const own = pages.find((p) => p.anchor === person);
  const gone = pages.flatMap((page) =>
    page.anchor !== null &&
    page.anchor !== person &&
    people.get(t, { space }, page.anchor)?.entityId === person
      ? [{ page, of: page.anchor }]
      : [],
  );
  if (gone.length === 0) return;
  // The owner has had the page of whoever stays forgotten. The other one does not bring it back.
  if (own === undefined && pageOn(t, space, person) !== null) return;
  let into = own;
  for (const { page, of } of gone) {
    if (into === undefined) {
      t.prepare('UPDATE wiki_pages SET anchor = ?, rev = rev + 1 WHERE id = ?').run([person, page.id]);
      noteFold(t, page.id, { person: of, was: null, lines: [], sources: [] }, now);
      into = page;
      continue;
    }
    const target = into.id;
    const sources = t
      .prepare('SELECT source_id AS id FROM wiki_links WHERE page_id = ? ORDER BY source_id')
      .all([page.id])
      .flatMap((x) => (link(t, target, String(x['id']), now) ? [String(x['id'])] : []));
    const lines = ownersLines(t, page.id);
    let last = Number(
      t.prepare('SELECT ifnull(max(n), 0) AS n FROM wiki_lines WHERE page_id = ?').get([target])?.['n'],
    );
    for (const id of lines)
      t.prepare('UPDATE wiki_lines SET page_id = ?, n = ? WHERE id = ?').run([target, ++last, id]);
    const labels = unionLabels(labelsOfPage(t, target), labelsOfPage(t, page.id));
    t.prepare('UPDATE wiki_pages SET labels = ? WHERE id = ?').run([JSON.stringify(labels), target]);
    if (page.state === 'live')
      t.prepare("UPDATE wiki_pages SET state = 'live' WHERE id = ? AND state = 'candidate'").run([target]);
    t.prepare("UPDATE wiki_pages SET state = 'closed', closed_by = ?, rev = rev + 1 WHERE id = ?").run([
      ...[person, page.id],
    ]);
    noteFold(t, page.id, { person: of, was: page.state, lines, sources }, now);
    raise(t, target);
  }
}
const ownersLines = (r: Reader, page: string): string[] =>
  r
    .prepare('SELECT id FROM wiki_lines WHERE page_id = ? AND by_owner = 1 ORDER BY n, id')
    .all([page])
    .map((x) => String(x['id']));

/** The owner has parted them again: each has their own page as before, with what has come for them since. */
export function unfold(
  t: Tx,
  people: Pick<People, 'byHandle'>,
  { space, stays, other }: { space: string; stays: string; other: string },
  now: number,
): void {
  const row = t
    .prepare(
      `SELECT target, after FROM memory_audit WHERE op = ? AND after ->> '$.person' = ? ORDER BY rowid DESC LIMIT 1`,
    )
    .get([JOINED, other]);
  if (row === undefined) return;
  const target = String(row['target']);
  const { was, lines, sources } = JSON.parse(String(row['after'])) as Folded;
  const its = t.prepare('SELECT * FROM wiki_pages WHERE id = ? AND space = ?').get([target, space]);
  if (its === undefined) return;
  if (was === null) {
    if (its['anchor'] === other || pageOn(t, space, other) !== null) return;
    t.prepare('UPDATE wiki_pages SET anchor = ? WHERE id = ?').run([other, target]);
  } else {
    // A page that a forget has closed since stays closed, and a purged one is over.
    if (its['state'] !== 'closed' || !isOfJoin(its['closed_by']) || its['title'] === '') return;
    t.prepare('UPDATE wiki_pages SET state = ?, closed_by = NULL WHERE id = ?').run([was, target]);
    const back = t.prepare('UPDATE wiki_lines SET page_id = ? WHERE id = ? AND by_owner = 1');
    for (const id of lines) back.run([target, id]);
  }
  raise(t, target);
  const left = pageOn(t, space, stays);
  if (left !== null) {
    takeOff(t, left.id, [...sources, ...only(t, people, space, left.id, { of: other, not: stays })], target);
    raise(t, left.id);
  }
  takeOff(t, target, only(t, people, space, target, { of: stays, not: other }), left?.id ?? null);

  /** Sources go from a page to the other one, with the lines that name them. What the owner wrote stays. */
  function takeOff(x: Tx, page: string, ids: readonly string[], to: string | null): void {
    for (const id of new Set(ids)) {
      const gone = x
        // While one is forgotten, its row is what hides the lines from then.
        .prepare('DELETE FROM wiki_links WHERE page_id = ? AND source_id = ? AND blocked_rev IS NULL')
        .run([page, id]);
      if (Number(gone.changes) === 0) continue;
      x.prepare(
        `DELETE FROM wiki_lines WHERE page_id = ? AND by_owner = 0
           AND EXISTS (SELECT 1 FROM json_each(sources) s WHERE s.value = ?)`,
      ).run([page, id]);
      if (to !== null) link(x, to, id, now);
    }
  }
}
/** `closed_by` names who stayed, where a forget would name what takes it back. */
export const isOfJoin = (closedBy: unknown): boolean =>
  typeof closedBy === 'string' && closedBy.startsWith('ent_');

/** Those sources of a page that one of the two has written or got, and the other has not. */
function only(
  r: Reader,
  people: Pick<People, 'byHandle'>,
  space: string,
  page: string,
  who: { of: string; not: string },
): string[] {
  return r
    .prepare('SELECT s.* FROM wiki_links k JOIN wiki_sources s ON s.id = k.source_id WHERE k.page_id = ?')
    .all([page])
    .map(sourceOf)
    .flatMap((s) => {
      const persons = (s.ref?.with ?? []).map((x) => {
        const [kind = '', ...value] = x.split(':');
        return people.byHandle(r, { space }, { kind: kind as Handle['kind'], value: value.join(':') })
          ?.entityId;
      });
      return persons.includes(who.of) && !persons.includes(who.not) ? [s.id] : [];
    });
}
