import type { ActionContent, Json, PolicyClosed, PolicyRule, RefusedForGood } from '@xinu/proto';
import { canonicalJson, parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';
import { heardFrom } from './host-view.ts';
import { SIGNS_RULES, earlierIn, isTold } from './earlier.ts';
import type { KeptSignature } from './signed-items.ts';

/** One thing that Xinu Host has to hear of. */
export interface Untold {
  /** The row that says it, by its table. */
  id: string;
  /** `seen`: with the owner's signature. `closed`: without one, as it only takes away. */
  say: { seen: PolicyRule } | { closed: PolicyClosed };
}

/**
 * What the rows say and Xinu Host has not taken, in the order in which it happened: a rule that was signed, one that was
 * taken away, a folder that was closed, a refusal for good and the end of one. The order is that in which the rows were
 * written, not that of their times, which a clock that was wrong once has set.
 */
export const untold = (r: Reader): Untold[] => [...rules(r), ...folders(r), ...denials(r)];

const text = (row: Row, name: string): string => String(row[name]);
/** A row that nobody can read was never signed so. It holds up nothing else. */
function reading<T>(read: () => T | null): T[] {
  try {
    const value = read();
    return value === null ? [] : [value];
  } catch {
    return [];
  }
}

function rules(r: Reader): Untold[] {
  const rows = r
    .prepare(
      `SELECT id, kind, key, value, signature FROM policy_items WHERE signature IS NOT NULL OR state = 'pending'
       ORDER BY rowid`,
    )
    .all();
  // The text of a large change stands in its proposal, once for all of its rules.
  const texts = new Map<string, string | null>();
  const textOf = (pendingId: string): string | null => {
    const known = texts.get(pendingId);
    if (known !== undefined) return known;
    const diff = r.prepare('SELECT diff FROM proposals WHERE id = ?').get([pendingId])?.['diff'];
    const found = typeof diff === 'string' ? diff : null;
    texts.set(pendingId, found);
    return found;
  };
  return rows.flatMap((x): Untold[] => {
    const [id, kind, key] = [
      text(x, 'id'),
      text(x, 'kind') as Exclude<PolicyRule['kind'], 'denial'>,
      text(x, 'key'),
    ];
    if (x['signature'] === null) {
      const [earlier] = reading(() => earlierIn(JSON.parse(text(x, 'value')) as Json));
      return [{ id, say: { closed: { kind, key, ...(earlier === undefined ? {} : { earlier }) } } }];
    }
    return reading(() => {
      if (isTold(r, kind, key, x['signature'])) return null;
      const signed = signedIn(text(x, 'signature'), textOf);
      const value = JSON.parse(text(x, 'value')) as Json;
      return signed === null ? null : { id, say: { seen: { kind, key, value, ...signed } } };
    });
  });
}

function signedIn(
  kept: string,
  textOf: (pendingId: string) => string | null = () => null,
): Pick<PolicyRule, 'signed' | 'diff' | 'action' | 'earlier'> | null {
  const {
    body,
    keyId,
    signature,
    diff,
    action,
    earlier: said,
  } = (JSON.parse(kept) ?? {}) as Partial<Record<keyof KeptSignature, Json>>;
  if (typeof body !== 'string' || typeof keyId !== 'string' || typeof signature !== 'string') return null;
  const earlier = earlierIn(said);
  const signedText = typeof diff === 'string' ? diff : textOf(proposalOf(body));
  return {
    signed: { body, keyId, signature },
    ...(signedText === null ? {} : { diff: signedText }),
    ...(action === undefined ? {} : { action: action as unknown as ActionContent }),
    ...(earlier === null ? {} : { earlier }),
  };
}

/** The change that a signed body names; no text of a limit is anywhere. */
function proposalOf(body: string): string {
  const signed = parseSignedBody(body, SIGNS_RULES);
  return signed.kind === 'policy' ? signed.pendingId : '';
}

/** So long is a path that macOS opens. */
const MOST_PATH = 1024;
/** Also one of which an earlier version has told without its path. */
const folders = (r: Reader): Untold[] =>
  r
    .prepare(
      `SELECT id, path FROM folders f WHERE revoked_at IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM host_closed h WHERE h.kind = 'folder' AND h.key = f.id AND h.taken = 1
           AND (h.value IS NOT NULL OR length(f.path) > ${MOST_PATH})) ORDER BY id`,
    )
    .all()
    .map((x) => {
      const [id, path] = [text(x, 'id'), text(x, 'path')];
      return { id, say: { closed: { kind: 'folder', key: id, ...(path.length <= MOST_PATH && { path }) } } };
    });

const NEVER = 'never';

/**
 * What stands in place of the subject of a refusal when a purge has taken it, or when only Xinu Host still knew of the
 * refusal: a digest, by which it still refuses, and that says to nobody whom it is about.
 */
const GONE = 'gone';
export const goneSubject = (sha256: string): string => canonicalJson({ kind: GONE, sha256 });
/** The digest in such a place, or null for a subject that is still there. */
function goneDigest(subject: string): string | null {
  const { kind, sha256 } = (JSON.parse(subject) ?? {}) as { kind?: Json; sha256?: Json };
  return kind === GONE && typeof sha256 === 'string' ? sha256 : null;
}
const subjectSha256 = (id: string, subject: string): string =>
  goneDigest(subject) ?? sha256Hex(`${id}\n${subject}`);

/** Whether the refusal `id` is about one of these subjects, which are canonical JSON. */
export function isAbout(id: string, subject: string, those: ReadonlySet<string>): boolean {
  const gone = goneDigest(subject);
  if (gone === null) return those.has(canonicalJson(JSON.parse(subject) as Json));
  return isDigestOf(id, gone, those);
}
const isDigestOf = (id: string, sha256: string, those: ReadonlySet<string>): boolean =>
  [...those].some((s) => sha256Hex(`${id}\n${s}`) === sha256);

/** The id of the "Never" that stops this action, by the rows and by what Xinu Host keeps where nobody can change it. */
export function refusalFor(
  r: Reader,
  o: { tool: string; operation: string; bot: string },
  those: ReadonlySet<string>,
): string | null {
  const row = r
    .prepare(
      `SELECT id, subject FROM denials WHERE tool = ? AND operation = ? AND (bot IS NULL OR bot = ?) ORDER BY id`,
    )
    .all([o.tool, o.operation, o.bot])
    .find((x) => isAbout(text(x, 'id'), text(x, 'subject'), those));
  if (row !== undefined) return text(row, 'id');
  const kept = r
    .prepare("SELECT key, value FROM host_closed WHERE kind = 'denial' AND value IS NOT NULL ORDER BY key")
    .all()
    .find((x) => {
      const {
        tool,
        operation,
        bot = o.bot,
        subjectSha256: sha,
      } = JSON.parse(text(x, 'value')) as RefusedForGood;
      return (
        tool === o.tool &&
        operation === o.operation &&
        bot === o.bot &&
        isDigestOf(text(x, 'key'), sha, those)
      );
    });
  return kept === undefined ? null : text(kept, 'key');
}

/** The words for whom a refusal is about, in the text that takes it back. */
export const refusedWhom = (id: string, subject: string): string =>
  goneDigest(subject) === null ? subject : `someone whose details are gone (${id})`;

/** For a purge: whom it is about goes, and the refusal stays. Only the owner's signature ends one. */
export function blankDenial(t: Tx, id: string): void {
  const row = t.prepare('SELECT subject FROM denials WHERE id = ?').get([id]);
  if (row === undefined) return;
  const subject = goneSubject(subjectSha256(id, text(row, 'subject')));
  t.prepare(`UPDATE denials SET subject = ?, reason = '${NEVER}' WHERE id = ?`).run([subject, id]);
}

/** What a row refuses, in the words in which Xinu Host keeps it. */
export const refusedIn = (row: Row): RefusedForGood => ({
  ...{ tool: text(row, 'tool'), operation: text(row, 'operation') },
  subjectSha256: subjectSha256(text(row, 'id'), text(row, 'subject')),
  ...(row['bot'] === null ? {} : { bot: text(row, 'bot') }),
});

function denials(r: Reader): Untold[] {
  const rows = r
    .prepare(
      `SELECT id, tool, operation, subject, bot, reason,
         id NOT IN (SELECT key FROM host_closed WHERE taken = 1 AND kind = 'denial') AS is_new FROM denials
       WHERE is_new OR reason <> '${NEVER}' ORDER BY rowid`,
    )
    .all();
  return rows.flatMap((x): Untold[] => {
    const id = text(x, 'id');
    const isNew = x['is_new'] === 1;
    const refused = reading(() => (isNew ? refusedIn(x) : null));
    const lifted = reading(() => signedIn(text(x, 'reason')));
    return [
      ...refused.map((value) => ({ id, say: { closed: { kind: 'denial' as const, key: id, value } } })),
      ...lifted.map((signed) => ({
        id: `${LIFT}${id}`,
        say: { seen: { kind: 'denial' as const, key: id, value: null, ...signed } },
      })),
    ];
  });
}
/** What stands before the id of a refusal that the owner has taken back. */
const LIFT = 'lift:';

/** In the transaction in which the owner signs it: a "Never" goes, but not before Xinu Host has let it go too. */
export function liftDenial(t: Tx, id: string, signed: KeptSignature): void {
  if (heardFrom(t) === 'nobody') t.prepare('DELETE FROM denials WHERE id = ?').run([id]);
  else {
    t.prepare('UPDATE denials SET reason = ? WHERE id = ?').run([JSON.stringify(signed), id]);
    t.prepare("DELETE FROM host_closed WHERE kind = 'denial' AND key = ?").run([id]);
  }
}

/** Takes the word away that has been heard. What was refused stays, for Xinu Host may learn of that key later. */
export function settle(t: Tx, { id, say }: Untold, verdict: 'current' | 'old' | 'refused'): void {
  if (verdict === 'refused') return;
  if ('seen' in say && say.seen.kind === 'denial')
    t.prepare('DELETE FROM denials WHERE id = ?').run([say.seen.key]);
  else t.prepare("DELETE FROM policy_items WHERE id = ? AND state = 'pending'").run([id]);
}
