import type { MessageBlock } from '@xinu/proto';
import { actionDigest, parseSignedBody } from '@xinu/proto/signing';
import { actionContent } from '../engine/freeze.ts';
import { readAction, readRun } from '../engine/rows.ts';
import { plainWords } from '../browser/write-words.ts';
import { theirMessages } from '../memory/pass/own-messages.ts';
import type { Case } from './case.ts';
import { checkSigned } from './keys.ts';
import { hasSite } from './mandates/match.ts';

/** How far back the words of the owner are looked through. */
const MAX_MESSAGES = 1000;
const MAX_ADDRESS = 2048;

/**
 * The name under which an origin is compared and counted: with and without `www.` is one site, and so it is with the dot
 * that may end a host. Scheme and port are part of it. What a grant covers is compared exactly, elsewhere.
 */
export function siteKey(origin: string): string {
  return origin.replace(/^(https?:\/\/)www\.(?=[^./]+\.)/, '$1').replace(/(?<=[^./])\.(?=:\d+$|$)/, '');
}
/** The two spellings of a site. */
const spellings = (origin: string): [string, string] => {
  const key = siteKey(origin);
  return [key, key.replace('://', '://www.')];
};

/**
 * Whether the owner chose this site: in their own words, by a term of the sheet under which this work stands, or by
 * connecting it. Only code finds that, never the word of the model, of a tool or of a page. A term of another sheet names
 * nothing here (R-153, point 5): ordinary work goes by the everyday sheet of its bot, bound work by its own alone.
 */
export const isNamedByOwner = (c: Case, origin: string): boolean =>
  isInWords(c, siteKey(origin)) || hasSite(c, spellings(origin)) || isConnected(c, origin);

/** In the talks where this run and its task began. */
function isInWords(c: Case, site: string): boolean {
  const threads = new Set([c.run.threadId, readRun(c.t, c.run.rootId).threadId]);
  return [...threads]
    .flatMap((thread) => theirMessages(c.t, { thread }, { most: MAX_MESSAGES, openOnly: true }))
    .some((m) => m.blocks.some((b) => sitesIn(b).has(site)));
}

/** Endings under which a well-known name is most often its owner's. Any other needs the whole address. */
const PLAIN_ENDING =
  /^(?:com|org|net|gov|edu|ch|de|at|fr|es|it|nl|be|ie|ca|pt|se|no|dk|fi|pl|us|eu|(?:co|org|ac)\.uk|(?:com|net|org)\.au|co\.(?:nz|jp|in|za)|com\.(?:br|mx|sg|tr))$/;
/** `kayak` of flights.kayak.com, and whether a common ending is all that stands around it. */
function nameIn(origin: string): { name: string; isWhole: boolean } {
  const parts = (URL.parse(siteKey(origin))?.host ?? '').split('.');
  const at = parts.findIndex((_, i) => PLAIN_ENDING.test(parts.slice(i + 1).join('.')));
  return { name: parts.at(at < 0 ? -2 : at) ?? '', isWhole: at === 0 };
}
/**
 * A text has the name of a site, of up to three words as people write it: "rocket miles". It says nothing of what somebody
 * wants there, or whether they want it at all.
 */
export function isSpokenOf(text: string, origin: string): boolean {
  const name = nameIn(origin).name.replaceAll('-', '');
  const words = plainWords(text) ?? [];
  return (
    name.length > 2 && words.some((_, i) => [1, 2, 3].some((n) => words.slice(i, i + n).join('') === name))
  );
}
/** And the name is the whole of it: "Kayak" for kayak.com, and never for kayak.example.net, kayak.xyz or login-kayak.com. */
export function isCalled(text: string, origin: string): boolean {
  const { name, isWhole } = nameIn(origin);
  return isWhole && !name.includes('-') && isSpokenOf(text, origin);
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
