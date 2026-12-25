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
 * The name under which an origin is compared and counted: with and without `www.` is one site. Scheme and port are part
 * of it. What a grant covers is compared exactly, elsewhere.
 */
export function siteKey(origin: string): string {
  return origin.replace(/^(https?:\/\/)www\.(?=[^./]+\.)/, '$1');
}
/** The two spellings of a site. */
const spellings = (origin: string): [string, string] => {
  const key = siteKey(origin);
  return [key, key.replace('://', '://www.')];
};

/**
 * Whether the owner chose this site: in their own words, by a grant, or by connecting it. Only code finds that, never
 * the word of the model, of a tool or of a page. The one place where a signed errand sheet or a signed term for a site
 * will count too.
 */
export const isNamedByOwner = (c: Case, origin: string): boolean =>
  isInWords(c, siteKey(origin)) || isGranted(c, origin) || isConnected(c, origin);

/** The messages of the threads where this run and its task began. A program can write as a `cli` device (SH-5), and a
 * device that the owner has not called theirs names nothing for them. */
function isInWords(c: Case, site: string): boolean {
  const threads = [c.run.threadId, readRun(c.t, c.run.rootId).threadId];
  return c.t
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id IN (?, ?) AND m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli'
         AND d.is_owners = 1
       ORDER BY m.id DESC LIMIT ?`,
    )
    .all([...threads, MAX_MESSAGES])
    .some((m) => (JSON.parse(String(m['blocks'])) as MessageBlock[]).some((b) => sitesIn(b).has(site)));
}

/** The sites in what the owner wrote or said. Of copied text only an address that was copied alone counts. */
export const sitesIn = (b: MessageBlock): Set<string> =>
  new Set(ownWords(b).flatMap((word) => siteOf(word) ?? []));

/** What stands between two words. */
const BETWEEN = /[\s<>()[\]{}"“”„«»'’`,;|*]+/u;

/** The words that are the owner's own. */
export function ownWords(b: MessageBlock): string[] {
  if (b.type !== 'text') return [];
  const copied = (text: string): string[] => (/\s/.test(text.trim()) ? [] : [text.trim()]);
  // What was put back is the owner's own words, and a stand-in names no site.
  const ranges = (b.ranges ?? []).filter((r) => r.kind !== 'kept_plain');
  const pasted = [
    ...(b.inputKind === 'pasted' ? [b.text] : []),
    ...ranges.filter((r) => r.kind === 'pasted').map((r) => b.text.slice(r.start, r.end)),
  ].flatMap(copied);
  return pasted.concat(ownParts(b).join(' ').split(BETWEEN));
}

/** What the owner typed or said, between the ranges that came from elsewhere, in one pass however many there are. */
export function ownParts(b: MessageBlock): string[] {
  if (b.type !== 'text' || (b.inputKind !== 'typed' && b.inputKind !== 'spoken')) return [];
  const ranges = b.ranges ?? [];
  const own: string[] = [];
  let at = 0;
  for (const { start, end } of ranges.toSorted((a, z) => a.start - z.start)) {
    own.push(b.text.slice(at, Math.max(at, start)));
    at = Math.max(at, end);
  }
  own.push(b.text.slice(at));
  return own;
}

/** Endings that make a bare name a site, beside those of countries, which have two letters. */
const SITE_ENDINGS = new Set(
  'com net org info biz edu gov mil int app dev page site online shop store blog cloud tech xyz wiki news club example'.split(
    ' ',
  ),
);
/** Endings of two letters that a name in a chat has more often as a file. */
const FILE_ENDINGS = new Set('cc cs db gz hs js kt md ml mm ps py rb rs sh so tf ts ui vb xz'.split(' '));

const siteOf = (word: string): string | null => keyOf(addressIn(word));

/** The address that one word is, or null. A name without a scheme is meant as `https`. */
export function addressIn(word: string): string | null {
  if (word === '' || word.length > MAX_ADDRESS) return null;
  const plain = word.replace(/[.!?:…]{1,8}$/u, '');
  if (/^https?:\/\//i.test(plain)) return plain;
  const host = plain.split(/[/?#]/, 1)[0] ?? '';
  // A name has a dot and ends in letters. With a sign before it, it is somebody's mail address.
  if (!/^[^@\\]+\.\p{L}[^.@\\]*$/u.test(host)) return null;
  const isMeant = /^www\.[^.]+\./i.test(host) || plain.length > host.length;
  return isMeant || endsAsSite(host) ? `https://${plain}` : null;
}
/** `readme.md` and `e.g` are no sites, though somebody may own such a name. */
function endsAsSite(host: string): boolean {
  const ending = /\.([a-z]+)(?::\d+)?$/i.exec(host)?.[1]?.toLowerCase() ?? '';
  return SITE_ENDINGS.has(ending) || (ending.length === 2 && !FILE_ENDINGS.has(ending));
}
function keyOf(address: string | null): string | null {
  const origin = URL.parse(address ?? '')?.origin;
  return origin === undefined ? null : siteKey(origin);
}

function isGranted(c: Case, origin: string): boolean {
  return c.t
    .prepare(
      `SELECT * FROM grants WHERE state = 'in_force' AND scope = 'standing' AND bot = ? AND space = ?
         AND json_extract(subject, '$.kind') = 'site' AND json_extract(subject, '$.origin') IN (?, ?)`,
    )
    .all([c.run.bot, c.run.space, ...spellings(origin)])
    .some((row) => {
      try {
        checkGrant(c.t, readGrant(row), c.now);
        return true;
      } catch {
        return false; // one that does not check is as if it were not there
      }
    });
}

/** A site where the owner signed in for the bots of this space. */
export function isConnected(c: Case, origin: string): boolean {
  return c.t
    .prepare("SELECT origin_url FROM accounts WHERE kind = 'site' AND space = ? AND state = 'ok'")
    .all([c.run.space])
    .some((a) => {
      const own = URL.parse(String(a['origin_url'] ?? ''))?.origin;
      return own !== undefined && siteKey(own) === siteKey(origin);
    });
}

/** The question "use this site for this task" and its answer, as far as the owner gave one in this task. */
export function answerFor(c: Case, origin: string): 'yes' | 'no' | null {
  const rows = c.t
    .prepare(
      `SELECT a.id, a.state, p.body, p.key_id, p.signature FROM actions a JOIN runs r ON r.id = a.run_id
       LEFT JOIN approvals p ON a.authorised_by = 'approval:' || p.id
       WHERE r.root_id = ? AND json_extract(a.facts, '$.typed.origin') IN (?, ?)
         AND (p.body IS NOT NULL OR a.state = 'refused')`,
    )
    .all([c.run.rootId, ...spellings(origin)]);
  const asked = rows.flatMap((row) => {
    const a = readAction(c.t, String(row['id']));
    return a.decision.rules.some((r) => r.ruleId === 'tight.typed') ? [{ row, a }] : [];
  });
  if (asked.some(({ row, a }) => row['body'] !== null && isYes(c, a, row))) return 'yes';
  return asked.some(({ a }) => a.state === 'refused') ? 'no' : null;
}

function isYes(c: Case, a: ReturnType<typeof readAction>, row: Record<string, unknown>): boolean {
  try {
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
      a.target['origin'] === a.facts.typed?.origin
    );
  } catch {
    return false;
  }
}
