import type { MandateReach, Subject } from '@xinu/proto';
import type { Row, Tx } from '../../store/index.ts';
import { handleOf } from '../case.ts';
import { settleCard } from './drafts.ts';
import type { MandateParts } from './parts.ts';
import { raise } from './revisions.ts';
import { mandateOf, termRows } from './rows.ts';

/** Who or what is forgotten. */
export interface Forgotten {
  handles?: readonly string[];
  account?: string;
  /** Its id, and the path that a sheet may show. */
  folder?: { id: string; path: string };
}

/**
 * Rule 34: a mandate that names somebody, an account or a folder that is purged counts no more, and what named them goes.
 * What else it allowed waits for a new signature.
 */
export function purge(p: MandateParts, t: Tx, who: Forgotten, tombstoneId: string): void {
  const marker = JSON.stringify({ purged: tombstoneId });
  const rows = t
    .prepare("SELECT * FROM mandates WHERE json_type(reach, '$.purged') IS NULL ORDER BY id")
    .all();
  for (const row of rows) {
    const m = mandateOf(row);
    const terms = [...termRows(t, m.id), ...termRows(t, m.id, 'suspended'), ...termRows(t, m.id, 'revoked')];
    const naming = terms.filter((g) => {
      const subject = String(g['subject']);
      return !subject.startsWith('{"purged"') && isNamed(JSON.parse(subject) as Subject, who);
    });
    // Words that somebody wrote may name them in any form, so any trace of it takes the whole text.
    const texts = ['purpose', 'source', 'reach', 'body'].map((c) => String(row[c] ?? ''));
    const isInText = isIn(texts, who);
    const inReach = isReached(m.reach, who);
    if (naming.length === 0 && !isInText && !inReach) continue;
    for (const g of naming) {
      const id = String(g['id']);
      if (g['state'] !== 'revoked') p.grants().end(t, id, 'revoked', 'purged');
      t.prepare('UPDATE grants SET subject = ?, body = ?, errand = NULL WHERE id = ?').run([
        marker,
        marker,
        id,
      ]);
    }
    dropDrafts(t, t.prepare('SELECT id, card_id FROM mandate_drafts WHERE mandate_id = ?').all([m.id]));
    const isOpen = m.state === 'in_force' || m.state === 'suspended';
    if (isOpen)
      raise(p, t, m.id, {
        act: 'purged',
        set: isInText
          ? { state: 'ended', state_reason: 'purged' }
          : { state: 'suspended', state_reason: 'purged' },
      });
    // Its signature speaks of a text that is gone, so nothing can bring it back.
    if (isInText)
      t.prepare(
        "UPDATE mandates SET purpose = '', source = NULL, reach = json_set(?, '$.purged', ?), body = ? WHERE id = ?",
      ).run([JSON.stringify(NO_REACH), tombstoneId, marker, m.id]);
  }
  // Also those of a mandate that was never signed.
  dropDrafts(
    t,
    t
      .prepare('SELECT id, card_id, draft, source FROM mandate_drafts')
      .all()
      .filter((d) => isIn([String(d['draft']), String(d['source'] ?? '')], who)),
  );
}
function dropDrafts(t: Tx, rows: readonly Row[]): void {
  for (const d of rows) t.prepare('DELETE FROM mandate_drafts WHERE id = ?').run([String(d['id'])]);
  for (const card of new Set(rows.map((d) => d['card_id'])))
    if (typeof card === 'string') settleCard(t, card, null);
}
const NO_REACH: MandateReach = { uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0 };

const isIn = (texts: readonly string[], who: Forgotten): boolean =>
  namesOf(who).some((n) => texts.some((x) => x.toLowerCase().includes(n.toLowerCase())));
const namesOf = (who: Forgotten): string[] =>
  [...(who.handles ?? []), who.account, who.folder?.id, who.folder?.path].filter(
    (x): x is string => typeof x === 'string' && x !== '',
  );
const isReached = (reach: MandateReach, { folder }: Forgotten): boolean =>
  folder !== undefined &&
  [...reach.reads, ...reach.writes].some((x) => x === folder.id || x.startsWith(folder.path));

function isNamed(s: Subject, who: Forgotten): boolean {
  const handles = new Set((who.handles ?? []).map(handleOf));
  if ('account' in s && s.account === who.account) return true;
  if (s.kind === 'contact') return handles.has(handleOf(s.handle));
  if (s.kind === 'people' || s.kind === 'recipients') return s.handles.some((h) => handles.has(handleOf(h)));
  if (s.kind === 'folder') return s.folderId === who.folder?.id;
  return s.kind === 'conversation' && (s.recipients ?? []).some((h) => handles.has(handleOf(h)));
}
