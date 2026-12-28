import type { People } from '../memory/people.ts';
import type { Tx } from '../store/index.ts';
import { link, pageOf, raise } from './rows.ts';

/**
 * Two rows of people are one now: so are their pages (rule 7). What stood on the page that goes is not carried over, as each
 * line rests on its sources; those wait for the page that stays.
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
  const gone = pages.filter(
    (p) =>
      p.anchor !== null && p.anchor !== person && people.get(t, { space }, p.anchor)?.entityId === person,
  );
  if (gone.length === 0) return;
  const closed = t
    .prepare('SELECT 1 AS n FROM wiki_pages WHERE space = ? AND anchor = ?')
    .get([space, person]);
  // The owner has had the page of whoever stays forgotten. The other one does not bring it back.
  if (own === undefined && closed !== undefined) return;
  let into = own;
  for (const page of gone) {
    if (into === undefined) {
      t.prepare('UPDATE wiki_pages SET anchor = ?, rev = rev + 1 WHERE id = ?').run([person, page.id]);
      into = page;
      continue;
    }
    for (const x of t.prepare('SELECT source_id AS id FROM wiki_links WHERE page_id = ?').all([page.id]))
      link(t, into.id, String(x['id']), now);
    if (page.state === 'live')
      t.prepare("UPDATE wiki_pages SET state = 'live' WHERE id = ? AND state = 'candidate'").run([into.id]);
    t.prepare("UPDATE wiki_pages SET state = 'closed', rev = rev + 1 WHERE id = ?").run([page.id]);
    raise(t, into.id);
  }
}
