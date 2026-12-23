import type { MessageBlock } from '@xinu/proto';
import { actionDigest, parseSignedBody } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { readAction, readRun } from '../engine/rows.ts';
import type { Case } from './case.ts';
import { checkGrant, readGrant } from './grants.ts';
import { checkSigned } from './keys.ts';

/** How far back the words of the owner are looked through. */
const MAX_MESSAGES = 1000;
const MAX_ADDRESS = 2048;

/**
 * Whether the owner chose this site: in their own words, by a grant, or by a yes to "use this site for this task".
 * Only code finds that, never the word of the model or of a page. The one place where a signed errand sheet or a
 * signed term for a site will count too.
 */
export const isNamedByOwner = (c: Case, origin: string): boolean =>
  isInWords(c, origin) || isGranted(c, origin) || isChosen(c, origin);

/** The messages of the threads where this run and its task began. A program can write as a `cli` device (SH-5). */
function isInWords(c: Case, origin: string): boolean {
  const threads = [c.run.threadId, readRun(c.t, c.run.rootId).threadId];
  return c.t
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id IN (?, ?) AND m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli'
       ORDER BY m.id DESC LIMIT ?`,
    )
    .all([...threads, MAX_MESSAGES])
    .some((m) => (JSON.parse(String(m['blocks'])) as MessageBlock[]).some((b) => sitesIn(b).has(origin)));
}

/** The sites in what the owner wrote or said. Of copied text only an address that was copied alone counts. */
export function sitesIn(b: MessageBlock): Set<string> {
  if (b.type !== 'text') return new Set();
  const copied = (text: string): string[] => (/\s/.test(text.trim()) ? [] : [text.trim()]);
  const words: string[] = [];
  let own = b.text;
  if (b.inputKind === 'pasted') words.push(...copied(b.text));
  if (b.inputKind !== 'typed' && b.inputKind !== 'spoken') own = '';
  for (const { start, end, kind } of b.ranges ?? []) {
    if (kind === 'pasted') words.push(...copied(b.text.slice(start, end)));
    own = own.slice(0, start) + ' '.repeat(own.slice(start, end).length) + own.slice(end);
  }
  words.push(...own.split(/[\s<>()[\]{}"“”„«»'’`,;|*]+/u));
  return new Set(words.map(siteOf).filter((x) => x !== null));
}

/** The origin of one word, or null. A name without a scheme is meant as `https`. */
function siteOf(word: string): string | null {
  if (word === '' || word.length > MAX_ADDRESS) return null;
  const plain = word.replace(/[.!?:…]{1,8}$/u, '');
  if (/^https?:\/\//i.test(plain)) return URL.parse(plain)?.origin ?? null;
  const host = plain.split(/[/?#]/, 1)[0] ?? '';
  // A name has a dot and ends in letters. With a sign before it, it is somebody's mail address.
  if (!/^[^@\\]+\.\p{L}[^.@\\]*$/u.test(host)) return null;
  return URL.parse(`https://${plain}`)?.origin ?? null;
}

function isGranted(c: Case, origin: string): boolean {
  return c.t
    .prepare(
      `SELECT * FROM grants WHERE state = 'in_force' AND scope = 'standing' AND bot = ? AND space = ?
         AND json_extract(subject, '$.kind') = 'site' AND json_extract(subject, '$.origin') = ?`,
    )
    .all([c.run.bot, c.run.space, origin])
    .some((row) => {
      try {
        checkGrant(c.t, readGrant(row), c.now);
        return true;
      } catch {
        return false; // one that does not check is as if it were not there
      }
    });
}

/** An approval of text for this site, given in this task to the question that says what it means. */
function isChosen(c: Case, origin: string): boolean {
  return c.t
    .prepare(
      `SELECT a.id, p.body, p.key_id, p.signature FROM actions a
       JOIN approvals p ON a.authorised_by = 'approval:' || p.id JOIN runs r ON r.id = a.run_id
       WHERE r.root_id = ? AND json_extract(a.facts, '$.typed.origin') = ? AND p.body IS NOT NULL`,
    )
    .all([c.run.rootId, origin])
    .some((row) => {
      try {
        const a = readAction(c.t, String(row['id']));
        const signed = {
          ...{ body: String(row['body']), keyId: String(row['key_id']) },
          signature: String(row['signature']),
        };
        const body = parseSignedBody(signed.body, ['approval']);
        checkSigned(c.t, signed, body);
        return (
          body.decision !== 'never' &&
          body.digest === a.digest &&
          actionDigest(actionContent(a)) === a.digest &&
          a.target['origin'] === origin &&
          a.decision.rules.some((r) => r.ruleId === 'tight.typed')
        );
      } catch {
        return false;
      }
    });
}
