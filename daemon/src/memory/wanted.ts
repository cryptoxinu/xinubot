import { randomUUID } from 'node:crypto';
import type { JsonObject, Labels } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import { UNKNOWN } from '../runtime/history.ts';
import { dayIn } from './dates.ts';
import { spoken, spokenToOwner } from './predicates.ts';
import { type Stems, isStop, wordsOf } from './retrieve/stems.ts';
import type { Reader, SpaceContext } from './types.ts';

/** What waits for the owner's yes and says something of the question: a fact, or lines for a file of the bot. */
interface Waiting {
  id: string;
  subject: string;
  text: string;
}

/** The ids of what is open and what this bot could be told, were it in force. */
function openIn(r: Reader, ctx: SpaceContext): Waiting[] {
  const scopes = ctx.scopes().filter((s) => s.reads.includes('fact'));
  const rows = r
    .prepare(
      `SELECT id, kind, target, diff, source FROM proposals WHERE state = 'open' AND kind IN ('fact', 'memory_file')
       ORDER BY id DESC LIMIT 500`,
    )
    .all();
  return rows.flatMap((p): Waiting[] => {
    const target = String(p['target']);
    const source = JSON.parse(String(p['source'])) as { bot?: string; sensitive?: boolean };
    const about = { id: String(p['id']), text: String(p['diff']) };
    if (p['kind'] === 'memory_file')
      return target.startsWith(`bots/${ctx.bot}/memory/${ctx.space}/`) ? [{ ...about, subject: '' }] : [];
    const { scope, subject, predicate } = JSON.parse(target) as Record<string, string>;
    if (!scopes.some((s) => s.scope === scope)) return [];
    // What is sensitive stays with the bot that heard it, also while it is no fact yet.
    if (source.sensitive === true && source.bot !== ctx.bot) return [];
    return [{ ...about, subject: subject ?? '', text: `${spoken(predicate ?? '')} ${about.text}` }];
  });
}

/**
 * A proposal shows up where it is wanted (rule 28): the best one that the owner's words are about is counted. It goes
 * into no prompt; `showWanted` puts it under the answer.
 */
export function markWanted(
  t: Tx,
  o: { ctx: SpaceContext; text: string; runId: string; stems: Stems; now: number },
): void {
  const open = openIn(t, o.ctx);
  if (open.length === 0) return;
  const terms = (text: string): string =>
    wordsOf(text)
      .filter((w) => !isStop(w))
      .join(' ');
  const [asked = [], ...of] = o.stems.of([
    terms(o.text),
    ...open.flatMap((p) => [terms(p.subject), terms(p.text)]),
  ]);
  const have = new Set(asked);
  const share = (words: readonly string[] | undefined): number =>
    words === undefined || words.length === 0 ? 0 : words.filter((w) => have.has(w)).length / words.length;
  const scored = open
    .map((p, n) => ({ id: p.id, named: share(of[n * 2]), said: share(of[n * 2 + 1]) }))
    .filter((p) => p.named === 1 || p.said >= 0.5)
    .sort((a, b) => b.named + b.said - (a.named + a.said));
  const [best] = scored;
  if (best === undefined) return;
  t.prepare('UPDATE proposals SET wanted_count = wanted_count + 1, last_wanted_at = ? WHERE id = ?').run([
    ...[o.now, best.id],
  ]);
  t.prepare(
    `INSERT INTO memory_audit (id, op, target, origin, run_id, created_at) VALUES (?, 'wanted', ?, 'system', ?, ?)`,
  ).run([`mad_${randomUUID()}`, best.id, o.runId, o.now]);
}

/**
 * One line with "keep" and "drop" under the answer, and the same one once in a session. `upToDate`: gives the id of the
 * proposal that names what is in force now.
 */
export function showWanted(t: Tx, runId: string, upToDate: (t: Tx, id: string) => string): void {
  const row = t
    .prepare(
      `SELECT p.id, r.thread_id FROM memory_audit a JOIN proposals p ON p.id = a.target AND p.state = 'open'
         JOIN runs r ON r.id = a.run_id WHERE a.op = 'wanted' AND a.run_id = ? ORDER BY a.rowid DESC LIMIT 1`,
    )
    .get([runId]);
  if (row === undefined) return;
  const threadId = String(row['thread_id']);
  const id = upToDate(t, String(row['id']));
  const before = t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE kind = 'proposal' AND thread_id = ?1 AND json_extract(body, '$.proposalId') = ?2
         AND created_at >= (SELECT coalesce(max(started_at), 0) FROM sessions WHERE thread_id = ?1) LIMIT 1`,
    )
    .get([threadId, id]);
  if (before === undefined) putProposal(t, id, { threadId, runId });
}
/** The card of a proposal, in one line. */
export function putProposal(t: Tx, id: string, at: { threadId: string; runId?: string }): void {
  const row = t.prepare('SELECT * FROM proposals WHERE id = ?').get([id]);
  if (row === undefined) return;
  const contradicts = row['contradicts'];
  const known = believed(t, row);
  const { labels } = JSON.parse(String(row['source'])) as { labels?: Labels };
  t.putCard({
    ...{ kind: 'proposal', ...at, createdBy: 'engine', labels: labels ?? UNKNOWN },
    body: {
      ...{ proposalId: id, diff: String(row['diff']), oneLine: lineOf(t, row) },
      ...(typeof contradicts === 'string' ? { contradicts } : {}),
      ...(known === null ? {} : { known }),
    },
  });
}
/**
 * These facts are gone, and what stood against one of them stands against nothing now. Its cards are written again without
 * the words of the fact. Gives the ids of those cards.
 */
export function withoutKnown(t: Tx, facts: readonly string[]): string[] {
  const rows = t
    .prepare(
      `UPDATE proposals SET contradicts = NULL WHERE target <> '' AND contradicts IN (SELECT value FROM json_each(?))
         AND contradicts NOT IN (SELECT id FROM facts) RETURNING *`,
    )
    .all([JSON.stringify(facts)]);
  return rows.flatMap((row) =>
    t
      .prepare(
        "SELECT id, body FROM cards WHERE kind = 'proposal' AND json_extract(body, '$.proposalId') = ?",
      )
      .all([String(row['id'])])
      .map((c) => {
        const body = JSON.parse(String(c['body'])) as JsonObject;
        const left = Object.entries(body).filter(([key]) => key !== 'contradicts' && key !== 'known');
        const now = { ...Object.fromEntries(left), oneLine: lineOf(t, row) };
        t.updateCard(String(c['id']), { body: now as never });
        return String(c['id']);
      }),
  );
}
/** What the fact says that it stands against. */
function believed(r: Reader, p: Record<string, unknown>): string | null {
  const there = r
    .prepare('SELECT value FROM facts WHERE id = ?')
    .get([(p['contradicts'] as string | null) ?? '']);
  return there === undefined ? null : String(there['value']);
}
const FROM: Readonly<Record<string, string>> = {
  untrusted: 'From something read',
  imported: 'From an import',
};
function lineOf(t: Reader, p: Record<string, unknown>): string {
  const day = dayIn(Number(p['created_at']), ownerZone(t));
  const from = `${FROM[String(p['origin'])] ?? 'Noted by the bot'} on ${day}`;
  if (p['kind'] !== 'fact') return `${from}, for its notes: ${String(p['diff']).slice(0, 200)} Keep?`;
  const { subject = '', predicate = '' } = JSON.parse(String(p['target'])) as Record<string, string>;
  const about = `${subject === 'owner' ? 'your' : `${subject},`} ${spokenToOwner(predicate)}`;
  const known = believed(t, p);
  return known === null
    ? `${from}: ${about}: ${String(p['diff'])}. Keep?`
    : `${from}: ${about}: ${String(p['diff'])}. You said: ${known}. Replace?`;
}
