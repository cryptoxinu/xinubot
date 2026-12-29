import type { Json, MandateReach, Subject } from '@xinu/proto';
import type { Row, Tx } from '../../store/index.ts';
import { answeredUnder, forgetAnswered } from '../../voices/answering.ts';
import { handleOf, omit } from '../case.ts';
import { type Draft, draftOf, settleCard } from './drafts.ts';
import type { MandateParts } from './parts.ts';
import { raise } from './revisions.ts';
import { type Mandate, findMandate, mandateOf, termRows } from './rows.ts';

/** `end`: ends one with everything that stands on it. */
export type Purging = MandateParts & { end: (id: string) => void };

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
export function purge(p: Purging, t: Tx, who: Forgotten, tombstoneId: string): void {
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
    // Words that somebody wrote name them as a word of their own, and one takes the whole text.
    const isInText = isIn([m.purpose, m.source ?? '', ...textsIn(m.reach)], who);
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
    if (isInText) endWithout(p, t, m, tombstoneId);
    else restWithout(p, t, m);
  }
  // Also those of a mandate that was never signed.
  dropDrafts(
    t,
    t
      .prepare('SELECT * FROM mandate_drafts')
      .all()
      .filter((d) => isOffered(draftOf(d), who)),
  );
}
/** The rows of a mandate that a purge names by their ids (L12, rule 24): its own text goes, and it ends. */
export function purgeRow(p: Purging, t: Tx, id: string, tombstoneId: string): void {
  const m = findMandate(t, id);
  if (m !== null) endWithout(p, t, m, tombstoneId);
}
/** What this term named is gone, so what else its mandate allowed waits for a new signature. */
export function purgeTerm(p: Purging, t: Tx, grantId: string): void {
  const row = t.prepare('SELECT mandate_id FROM grants WHERE id = ?').get([grantId]);
  const id = row?.['mandate_id'];
  const m = typeof id === 'string' ? findMandate(t, id) : null;
  if (m !== null) restWithout(p, t, m);
}
export const purgeDraft = (t: Tx, id: string): void =>
  dropDrafts(t, t.prepare('SELECT id, card_id FROM mandate_drafts WHERE id = ?').all([id]));

const isOpen = (m: Mandate): boolean => m.state === 'in_force' || m.state === 'suspended';
const dropOf = (t: Tx, m: Mandate): void =>
  dropDrafts(t, t.prepare('SELECT id, card_id FROM mandate_drafts WHERE mandate_id = ?').all([m.id]));

function restWithout(p: Purging, t: Tx, m: Mandate): void {
  dropOf(t, m);
  // This work has only one conversation. With it gone nothing remains for a new signature.
  if (answeredUnder(t, m.id) !== null) return p.end(m.id);
  if (isOpen(m)) raise(p, t, m.id, { act: 'purged', set: { state: 'suspended', state_reason: 'purged' } });
}
/** Its signature speaks of a text that is gone, so nothing can bring it back. */
function endWithout(p: Purging, t: Tx, m: Mandate, tombstoneId: string): void {
  dropOf(t, m);
  p.end(m.id);
  t.prepare(
    "UPDATE mandates SET purpose = '', source = NULL, reach = json_set(?, '$.purged', ?), body = ? WHERE id = ?",
  ).run([JSON.stringify(NO_REACH), tombstoneId, JSON.stringify({ purged: tombstoneId }), m.id]);
}
function dropDrafts(t: Tx, rows: readonly Row[]): void {
  for (const d of rows) {
    const id = String(d['id']);
    forgetAnswered(t, id);
    t.prepare('DELETE FROM mandate_drafts WHERE id = ?').run([id]);
  }
  for (const card of new Set(rows.map((d) => d['card_id'])))
    if (typeof card === 'string') settleCard(t, card, null);
}
const NO_REACH: MandateReach = { uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0 };

/** Every text in it, and no name of a field. */
const textsIn = (v: unknown): string[] =>
  typeof v === 'string'
    ? [v]
    : typeof v === 'object' && v !== null
      ? Object.values(v as Record<string, Json>).flatMap(textsIn)
      : [];
/** A sheet that waits is dropped whole when anything on it speaks of them. */
function isOffered({ offer, want, source }: Draft, who: Forgotten): boolean {
  const { purpose, source: from, reach } = offer.sheet;
  const terms = [...offer.terms.map((x) => x.grant), ...(want.add ?? [])];
  return (
    terms.some((x) => isNamed(x.subject, who) || isIn(textsIn(omit(x.subject, 'kind')), who)) ||
    terms.some((x) => x.codeSource !== undefined && x.codeSource === who.account) ||
    isIn([purpose, from ?? '', source ?? '', ...textsIn(reach)], who) ||
    isReached(reach, who)
  );
}

/** Whether one of the names stands there as a word of its own, whatever its case is. */
const isIn = (texts: readonly string[], who: Forgotten): boolean =>
  namesOf(who).some((n) => {
    // `/work/a-b` is another folder than `/work/a`.
    const other = n === who.folder?.path ? '[-_.]*[\\p{L}\\p{N}]' : '[\\p{L}\\p{N}]';
    const word = new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(n)}(?!${other})`, 'iu');
    return texts.some((x) => word.test(x));
  });
const namesOf = (who: Forgotten): string[] =>
  [...(who.handles ?? []), who.account, who.folder?.id, who.folder?.path].filter(
    (x): x is string => typeof x === 'string' && x !== '',
  );
const isReached = (reach: MandateReach, { folder }: Forgotten): boolean =>
  folder !== undefined &&
  [...reach.reads, ...reach.writes].some((x) => x === folder.id || isWithin(x, folder.path));
/** `/work/abc` is a neighbour of `/work/a` and not in it. */
const isWithin = (path: string, folder: string): boolean => {
  const own = folder.replace(/\/+$/, '');
  return own !== '' && (path === own || path.startsWith(`${own}/`));
};

function isNamed(s: Subject, who: Forgotten): boolean {
  const handles = new Set((who.handles ?? []).map(handleOf));
  if ('account' in s && s.account === who.account) return true;
  if (s.kind === 'contact') return handles.has(handleOf(s.handle));
  if (s.kind === 'people' || s.kind === 'recipients') return s.handles.some((h) => handles.has(handleOf(h)));
  if (s.kind === 'folder') return s.folderId === who.folder?.id;
  return s.kind === 'conversation' && (s.recipients ?? []).some((h) => handles.has(handleOf(h)));
}
