import type {
  MessageBlock,
  Proof,
  QuestionCard,
  VaultChip,
  VaultEnvelope,
  VaultHint,
  VaultKnown,
  VaultWrap,
} from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import { idMaker } from '../ids.ts';
import { siteKey } from '../policy/named-sites.ts';
import type { AuditSink, Clock, PurgeEntry } from '../ports.ts';
import { addressIn } from '../policy/named-sites.ts';
import { type KeptWords, sentenceOf } from '../redact/kept.ts';
import type { CardContent, Row, SqlDriver, Tx } from '../store/index.ts';
import { type TextRange, chip, forgotten, without } from './chip.ts';
import { type FoundBy, type Kind, KINDS } from './kinds.ts';
import { atMost } from './text.ts';
import type { Whose } from './theirs.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
export type How = 'new' | 'version' | 'same' | 'pending';
/** Where the owner gave it: a message, or the answer to a card. */
export type Source = { messageId: string } | { cardId: string };
export const sourceId = (s: Source): string => ('messageId' in s ? s.messageId : s.cardId);

const KEPT_VERSIONS = 10;
FAULT: defineFaultPoints('vault', ['vault.items_written']);
/** How long "Put back" needs the device only (R-311). */
export const PUT_BACK_MS = 10 * 60 * 1000;
/** Of what is there, this much goes to the helper with a new value. */
const MOST_KNOWN = 20;
const MOST_KNOWN_BYTES = 1024 * 1024;

/** What code knows of a value without the value. */
export interface Outline {
  kind: Kind;
  title: string;
  site?: string;
  /** The site stands in the message itself, and is not only the last one of the thread. */
  isSiteSaid?: boolean;
  hint: VaultHint;
  plain: Record<string, string>;
  /** The item that these words put right: this is its next version, whatever else they say. */
  corrects?: string;
  /** Other people's words gave it: it never takes the place of the owner's own by itself (R-529). */
  isTheirs?: boolean;
  /** Whose words those are, for the line that offers it. */
  whose?: Whose;
  /** The name that those words give it themselves. */
  titleSaid?: string;
  /** The site that those words name, which only says whose value of the owner it could replace. */
  theirSite?: string;
}
/** What the transaction of a message writes for one item. It holds no value: those are in the envelope alone. */
export interface SealedItem extends Outline {
  item: string;
  version: number;
  how: How;
  by: FoundBy;
  person?: string;
  /** The names of the fields, and which are secret. */
  fields: { name: string; secret: boolean }[];
  envelope?: VaultEnvelope;
  hostWrap?: VaultWrap;
  said: string;
  /** Where it stands first. */
  at: { blockIndex: number; range: TextRange };
}
/** What a message or a card notes of an item that was taken out of it. */
export type Taking = Pick<SealedItem, 'item' | 'version' | 'how' | 'said' | 'at' | 'isTheirs'>;
/** Whether this lies beside the value in force until the owner says "Use this one". */
export const isOffered = (s: Pick<SealedItem, 'how' | 'isTheirs'>): boolean =>
  s.isTheirs === true && (s.how === 'version' || s.how === 'pending');

const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const same = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();
const differ = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.toLowerCase() !== b.toLowerCase();
const isGeneric = (kind: Kind, title: string): boolean => title === '' || title === KINDS[kind].title;

interface Candidate extends Outline {
  id: string;
  version: number;
  newest: number;
  /** Whether the host opens it. */
  isOpen: boolean;
}

/** The version in force of each item of these kinds, the newest item first. */
function candidates(r: Reader, space: string, kinds: readonly Kind[]): Candidate[] {
  return r
    .prepare(
      `SELECT i.id, i.kind, i.title, i.places, i.hint, i.plain, i.version, v.host_wrap IS NOT NULL AS open,
         (SELECT max(version) FROM vault_versions WHERE item_id = i.id) AS newest
       FROM vault_items i JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
       WHERE i.space = ? AND i.state <> 'removed' AND i.kind IN (SELECT value FROM json_each(?))
         AND json_extract(v.envelope, '$.held') IS NULL
       ORDER BY i.updated_at DESC, i.id DESC`,
    )
    .all([space, JSON.stringify(kinds)])
    .map((row) => {
      const kind = row['kind'] as Kind;
      const title = String(row['title']);
      const [site] = parsed<{ origin?: string }[]>(row['places']);
      return {
        ...{ id: String(row['id']), kind, title: isGeneric(kind, title) ? '' : title },
        ...(site?.origin === undefined ? {} : { site: site.origin }),
        ...{ hint: parsed<VaultHint>(row['hint']), plain: parsed<Record<string, string>>(row['plain']) },
        ...{ version: Number(row['version']), newest: Number(row['newest']) },
        isOpen: row['open'] === 1,
      };
    });
}

/** What `known` must still be when the message is written. */
const stamp = (list: readonly Candidate[]): string =>
  list.map((c) => `${c.id}:${c.version}:${c.newest}:${c.isOpen}`).join(' ');

/**
 * The one item that this value belongs to by what its words say, whatever the value is (rules 6 and 7). Only a site, a
 * user or a network that stands in the message says so. A title is a guess, and two items for one login are a smaller
 * harm than one item for two.
 */
function meant(o: Outline, there: readonly Candidate[]): Candidate | undefined {
  const { kind, hint, plain } = o;
  const title = o.title === '' ? undefined : o.title;
  const own = there.filter((c) => c.kind === kind);
  if (o.corrects !== undefined) return own.find((c) => c.id === o.corrects);
  if (kind === 'login') {
    const place = o.isSiteSaid === true ? own.filter((c) => same(c.site, o.site)) : [];
    if (plain['user'] === undefined) return place.length === 1 ? place[0] : undefined;
    const its = own.filter((c) => same(c.plain['user'], plain['user']));
    return (
      its.find((c) => place.includes(c)) ??
      its.find((c) => same(c.title, title) && !differ(c.site, o.site)) ??
      atHost(plain['user'], own)
    );
  }
  if (kind === 'wifi') {
    return own.find((c) => same(c.plain['network'], plain['network']));
  }
  return hint.ending === undefined
    ? undefined
    : own.find((c) => c.hint.ending === hint.ending && !differ(c.hint.brand, hint.brand));
}

/** "The password for point.me": a name of a site in the place of the user says where it is used, like an address. */
function atHost(user: string, own: readonly Candidate[]): Candidate | undefined {
  const host = addressIn(user) === null ? undefined : user.replace(/^www\./iu, '');
  const its = own.filter(
    (c) => same(c.plain['user'], host) || same(c.title, host) || same(hostOf(c.site), host),
  );
  return its.length === 1 ? its[0] : undefined;
}
const hostOf = (site: string | undefined): string | undefined =>
  site === undefined ? undefined : URL.parse(site)?.host.replace(/^www\./u, '');

/** Whether these can be one thing, should their values be the same: a password that two sites share is two items. */
function mayBe(o: Outline, c: Candidate): boolean {
  if (c.kind !== o.kind) return false;
  if (['card', 'identity', 'bank'].includes(o.kind)) return true;
  if (o.title !== '' && c.title !== '' && !same(o.title, c.title) && !same(o.site, c.site)) return false;
  return !['user', 'network'].some((name) => differ(o.plain[name], c.plain[name]));
}

/**
 * For each thing of a message the items that are there and may be it, for the helper to compare. `outlines`: the same
 * things, without the site of one that other people gave where the owner has one of their own.
 */
export function knownFor(
  r: Reader,
  space: string,
  outlines: readonly Outline[],
  /** Messages and cards that name an item once: what they gave already is not compared. */
  apart: readonly string[] = [],
): { known: VaultKnown[][]; stamp: string; outlines: Outline[] } {
  if (outlines.length === 0) return { known: [], stamp: '', outlines: [] };
  const all = candidates(r, space, [...new Set(outlines.map((o) => o.kind))]);
  const given = new Set(
    r
      .prepare('SELECT item_id FROM vault_takes WHERE source IN (SELECT value FROM json_each(?))')
      .all([JSON.stringify(apart)])
      .map((x) => String(x['item_id'])),
  );
  const there = all.filter((c) => !given.has(c.id));
  const claimed = new Set<string>();
  const claim = (o: Outline): Candidate | undefined => {
    const asked = o.theirSite === undefined ? o : { ...o, site: o.theirSite, isSiteSaid: true };
    const c = meant(
      asked,
      there.filter((x) => !claimed.has(x.id)),
    );
    if (c !== undefined) claimed.add(c.id);
    return c;
  };
  // What the owner gives comes first, wherever it stands.
  const own = outlines.map((o) => (o.isTheirs === true ? undefined : claim(o)));
  const named = outlines.map((o, i) => (o.isTheirs === true ? claim(o) : own[i]));
  const sites = [...all, ...outlines.filter((o) => o.isTheirs !== true)].map((c) => c.site);
  const known = outlines.map((o, i) => {
    const first = named[i];
    const isExact = first !== undefined && o.corrects !== undefined;
    const others = isExact ? [] : there.filter((c) => !claimed.has(c.id) && c.isOpen && mayBe(o, c));
    const out: VaultKnown[] = [];
    let bytes = 0;
    for (const c of [...(first === undefined ? [] : [first]), ...others].slice(0, MOST_KNOWN)) {
      const v = r
        .prepare('SELECT envelope, host_wrap FROM vault_versions WHERE item_id = ? AND version = ?')
        .get([c.id, c.version]);
      bytes += String(v?.['envelope']).length;
      if (bytes > MOST_KNOWN_BYTES) break;
      out.push({
        ...{ envelope: parsed<VaultEnvelope>(v?.['envelope']), newest: c.newest },
        named: c === first && (isExact || o.kind === 'login' || o.kind === 'wifi'),
        ...(c.isOpen ? { hostWrap: parsed<VaultWrap>(v?.['host_wrap']) } : {}),
      });
    }
    return out;
  });
  const kept = outlines.map((o, i): Outline => {
    const { site, isSiteSaid, ...rest } = o;
    const isApart = o.isTheirs === true && named[i] === undefined;
    return isApart && (isSiteSaid !== true || sites.some((x) => same(x, site))) ? rest : o;
  });
  return { known, stamp: stamp(all), outlines: kept };
}

/** The item changed between the seal and the commit, so what was sealed belongs to no version any more. */
export const MOVED = 'vault_moved';
export const moved = (): never => {
  throw new XinuError('conflict', 'The vault changed at the same moment. Try again.', { reason: MOVED });
};
export const isMoved = (e: unknown): boolean =>
  e instanceof XinuError && e.code === 'conflict' && e.details?.['reason'] === MOVED;

/** Whether a login that this bot may be given is kept for this site. */
export const keepsLogin = (r: Reader, o: { space: string; bot: string; site: string }): boolean =>
  r
    .prepare(
      `SELECT places, bots FROM vault_items
       WHERE space = ? AND kind = 'login' AND state <> 'removed' AND choice <> 'never'`,
    )
    .all([o.space])
    .some((i) => {
      const bots = parsed<'space' | string[]>(i['bots']);
      const places = parsed<{ origin?: string }[]>(i['places']);
      const isHere = places.some((p) => p.origin !== undefined && siteKey(p.origin) === siteKey(o.site));
      return isHere && (bots === 'space' || bots.includes(o.bot));
    });

const row = (r: Reader, item: string): Row | undefined =>
  r.prepare("SELECT * FROM vault_items WHERE id = ? AND state <> 'removed'").get([item]);
/** What an item shows, with what was learnt of it since. */
function learnt(r: Reader, s: SealedItem): { title: string; hint: VaultHint; plain: object; places: string } {
  const old = row(r, s.item);
  const site = s.site === undefined ? '[]' : JSON.stringify([{ kind: 'site', origin: s.site }]);
  const fresh = s.title === '' ? KINDS[s.kind].title : s.title;
  if (old === undefined) return { title: fresh, hint: s.hint, plain: s.plain, places: site };
  const isLearnt = !isOffered(s);
  const title = isLearnt && isGeneric(s.kind, String(old['title'])) ? fresh : String(old['title']);
  const places = isLearnt && String(old['places']) === '[]' ? site : String(old['places']);
  const isValue = s.how === 'version' || s.how === 'pending';
  // A new value has its own doubt or none.
  const hint = parsed<VaultHint>(old['hint']);
  if (isValue) for (const its of ['doubtful', 'edge', 'reads'] as const) delete hint[its];
  return {
    ...{ title, places },
    hint: { ...hint, ...(isValue ? s.hint : {}) },
    plain: { ...parsed<object>(old['plain']), ...(isValue ? s.plain : {}) },
  };
}

/** What the chip of a sealed item will show, for its stand-in. */
export function shownAs(r: Reader, s: SealedItem): { title: string; hint: VaultHint } {
  // The text goes on to others as it stands, so it says nothing that it did not say itself.
  if (isOffered(s)) return { title: s.titleSaid || KINDS[s.kind].title, hint: s.hint };
  const { title, hint } = learnt(r, s);
  // A pending value may turn out to be the one that is there, so its item shows what it showed.
  return s.how === 'pending'
    ? { title, hint: parsed<VaultHint>(row(r, s.item)?.['hint'] ?? '{}') }
    : { title, hint };
}

/**
 * Writes what a message brought, in the message's own transaction and before the message, which then carries the chips.
 * The takes come after it, as they name it: `noteTakes`.
 */
export function writeItems(
  t: Tx,
  o: { space: string; items: readonly SealedItem[]; stamp: string | null; clock: Clock; audit: AuditSink },
): VaultChip[] {
  const { items, clock } = o;
  if (items.length === 0) return [];
  const kinds = [...new Set(items.map((s) => s.kind))];
  if (o.stamp !== null && stamp(candidates(t, o.space, kinds)) !== o.stamp) moved();
  const at = clock.now();
  for (const s of items) {
    const { title, hint, plain, places } = learnt(t, s);
    const shows = [JSON.stringify(hint), JSON.stringify(plain)];
    const clean = t.clean(title, null);
    if (s.how === 'new') {
      t.prepare(
        `INSERT INTO vault_items (id, space, kind, title, person, places, bots, hint, plain, version, choice, state,
           origin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '"space"', ?, ?, 1, 'ask', ?, 'owner', ?, ?)`,
      ).run([
        ...[s.item, o.space, s.kind, clean, s.person ?? null, places, ...shows],
        ...[s.envelope?.owner === undefined ? 'provisional' : 'in_force', at, at],
      ]);
    } else if (!isOffered(s)) {
      t.prepare(
        'UPDATE vault_items SET title = ?, person = ifnull(person, ?), places = ?, updated_at = ? WHERE id = ?',
      ).run([clean, s.person ?? null, places, at, s.item]);
    }
    if (s.how !== 'same') {
      if (s.envelope === undefined) throw new XinuError('tool_failed', 'a version came without its envelope');
      t.prepare(
        `INSERT INTO vault_versions (item_id, version, envelope, host_wrap, fields, hint, plain, offered, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[s.item, s.version, JSON.stringify(s.envelope)],
        ...[s.hostWrap === undefined ? null : JSON.stringify(s.hostWrap)],
        ...[JSON.stringify(s.envelope.fields), ...shows, isOffered(s) ? 1 : null, at],
      ]);
    }
    if (s.how === 'version' && !isOffered(s)) inForce(t, s.item, s.version);
    if (s.how === 'pending' && !isOffered(s))
      t.prepare("UPDATE vault_items SET state = 'pending_same' WHERE id = ?").run([s.item]);
    prune(t, s.item);
    const body = { item: s.item, kind: s.kind, by: s.by, what: howOf(s), version: s.version };
    o.audit.append(t, { kind: 'vault', body });
  }
  FAULT: fault('vault.items_written');
  return items.map((s) => chip(t, s.item) ?? moved());
}

/** How it is told: what is only offered is no new version yet. */
const howOf = (s: Taking): How | 'offered' => (isOffered(s) ? 'offered' : s.how);

/** Makes a version the one in force, with what it showed. */
export function inForce(t: Tx, item: string, version: number): void {
  t.prepare(
    `UPDATE vault_items SET version = v.version, hint = v.hint, plain = v.plain,
       state = CASE WHEN json_extract(v.envelope, '$.owner') IS NULL THEN 'provisional'
         WHEN EXISTS (SELECT 1 FROM vault_versions p WHERE p.item_id = v.item_id AND p.version > v.version
           AND p.offered IS NOT 1)
         THEN 'pending_same' ELSE 'in_force' END
     FROM vault_versions v WHERE vault_items.id = ?1 AND v.item_id = ?1 AND v.version = ?2`,
  ).run([item, version]);
}

/** Ten are kept, whatever their age the one in force, and each that a message or a card still names. */
function prune(t: Tx, item: string): void {
  t.prepare(
    `DELETE FROM vault_versions WHERE item_id = ?1 AND version <> (SELECT version FROM vault_items WHERE id = ?1)
       AND version NOT IN (SELECT version FROM vault_versions WHERE item_id = ?1 ORDER BY version DESC LIMIT ?2)
       AND version NOT IN (SELECT t.version FROM vault_takes t WHERE t.item_id = ?1
         AND (EXISTS (SELECT 1 FROM messages WHERE id = t.source) OR EXISTS (SELECT 1 FROM cards WHERE id = t.source)))`,
  ).run([item, KEPT_VERSIONS]);
}

/** Remembers where each item was taken from, for "Undo". */
export function writeTakes(
  t: Tx,
  o: { source: string; items: readonly Omit<Taking, 'at'>[]; clock: Clock },
): void {
  const add = t.prepare(
    'INSERT INTO vault_takes (source, item_id, version, how, said, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const s of o.items) add.run([o.source, s.item, s.version, s.how, s.said, o.clock.now()]);
}

/** The same for what stood in a thread, and tells the clients. */
export function noteTakes(
  t: Tx,
  o: { source: Source; threadId: string; items: readonly Taking[]; clock: Clock },
): void {
  writeTakes(t, { source: sourceId(o.source), items: o.items, clock: o.clock });
  for (const s of o.items) {
    t.append({
      ...{ type: 'vault.saved', threadId: o.threadId },
      payload: {
        ...{ chip: chip(t, s.item) ?? moved(), version: s.version, how: howOf(s) },
        ...{ ...o.source, ...s.at },
      },
    });
  }
}

/** Which providers had been sent a value before it was found, and when each first was (R-312, step 5). */
export interface SeenBy {
  provider: string;
  at: number;
}
/** Those that a run of these threads has asked since a time. */
export function askedSince(r: Reader, threads: readonly string[], since: number): SeenBy[] {
  return r
    .prepare(
      `SELECT x.provider, min(x.created_at) AS at FROM reservations x JOIN runs r ON r.id = x.run_id
       WHERE r.thread_id IN (SELECT value FROM json_each(?)) AND x.created_at >= ? AND x.provider IS NOT NULL
       GROUP BY x.provider ORDER BY at`,
    )
    .all([JSON.stringify(threads), since])
    .map((x) => ({ provider: String(x['provider']), at: Number(x['at']) }));
}
/** Notes it at the item, whose page says it once. A value that was there already keeps what is known of it. */
export function noteSeen(
  t: Tx,
  items: readonly Pick<SealedItem, 'item' | 'how'>[],
  seen: readonly SeenBy[],
): void {
  if (seen.length === 0) return;
  for (const s of items) {
    const known = parsed<SeenBy[]>(row(t, s.item)?.['seen_by'] ?? '[]');
    t.prepare('UPDATE vault_items SET seen_by = ?, origin = iif(?, ?, origin) WHERE id = ?').run([
      ...[JSON.stringify(joined(known, seen)), s.how === 'new' ? 1 : 0, 'caught', s.item],
    ]);
  }
}
/** Each provider once, with the first time. */
function joined(...lists: readonly (readonly SeenBy[])[]): SeenBy[] {
  const first = new Map<string, number>();
  for (const { provider, at } of lists.flat()) first.set(provider, Math.min(at, first.get(provider) ?? at));
  return [...first].map(([provider, at]) => ({ provider, at })).sort((a, b) => a.at - b.at);
}

const nothingThere = (): XinuError =>
  new XinuError('not_found', 'There is nothing left to undo here. It was undone or removed before.');
/** Until L81 lets a device open an item, the words can only be typed again: in the chat, or in the file they stood in. */
export const tooLate = (isInFile: boolean): XinuError =>
  new XinuError(
    'needs_device',
    isInFile
      ? 'The 10 minutes to undo this are over, and it stays in the vault. Open the file, write the words there again, and tap Undo on the new line within 10 minutes.'
      : 'The 10 minutes to undo this are over, and it stays in the vault. Send the words again and undo that.',
  );

/** What the helper needs to put a take back. */
export interface Take {
  item: string;
  version: number;
  said: string;
  /** It was taken out of a file, and not out of a message or an answer. */
  isInFile: boolean;
  envelope: VaultEnvelope;
  /** With words that were only held back: the Mac opens them at any time. */
  hostWrap?: VaultWrap;
}
export function readTake(r: Reader, item: string, source: Source, now: number): Take {
  const take = r
    .prepare(
      `SELECT t.*, v.envelope, v.host_wrap,
         EXISTS (SELECT 1 FROM vault_files f WHERE f.source = t.source AND f.item_id = t.item_id) AS in_file
       FROM vault_takes t JOIN vault_versions v ON v.item_id = t.item_id AND v.version = t.version
       WHERE t.source = ? AND t.item_id = ?`,
    )
    .get([sourceId(source), item]);
  if (take === undefined) throw nothingThere();
  const isInFile = take['in_file'] === 1;
  const envelope = parsed<VaultEnvelope>(take['envelope']);
  const isHeld = envelope.held === true && take['host_wrap'] !== null;
  // Nobody has read what was held back, so it is no secret of which the ten minutes speak.
  if (!isHeld && Number(take['created_at']) + PUT_BACK_MS <= now) throw tooLate(isInFile);
  return {
    ...{ item, version: Number(take['version']), said: String(take['said']), isInFile, envelope },
    ...(isHeld ? { hostWrap: parsed<VaultWrap>(take['host_wrap']) } : {}),
  };
}

/** The items of a message or a card that hold only what nobody has read. */
export const heldIn = (r: Reader, source: Source): string[] =>
  r
    .prepare(
      `SELECT t.item_id FROM vault_takes t JOIN vault_versions v ON v.item_id = t.item_id AND v.version = t.version
       WHERE t.source = ? AND json_extract(v.envelope, '$.held') = 1`,
    )
    .all([sourceId(source)])
    .map((x) => String(x['item_id']));
/** Every message and card that has such an item. */
export const allHeld = (r: Reader): Source[] =>
  r
    .prepare(
      `SELECT DISTINCT t.source, m.id IS NOT NULL AS said FROM vault_takes t
       JOIN vault_versions v ON v.item_id = t.item_id AND v.version = t.version
       LEFT JOIN messages m ON m.id = t.source LEFT JOIN cards c ON c.id = t.source
       WHERE json_extract(v.envelope, '$.held') = 1 AND (m.id IS NOT NULL OR c.id IS NOT NULL) ORDER BY t.source`,
    )
    .all()
    .map((x) => (x['said'] === 1 ? { messageId: String(x['source']) } : { cardId: String(x['source']) }));

/**
 * The owner said that what stood there is no secret (rule 13). Its version goes, and the item with its last one; a value
 * that was given in another place as well stays for that place, and so does one that was only offered beside it (R-529).
 */
export function putBack(
  t: Tx,
  item: string,
  source: Source,
  o: { audit: AuditSink; clock: Clock; by?: 'reader' },
): void {
  const its = row(t, item);
  const take = t
    .prepare('SELECT version, how FROM vault_takes WHERE source = ? AND item_id = ?')
    .get([sourceId(source), item]);
  if (its === undefined || take === undefined) throw nothingThere();
  const version = Number(take['version']);
  t.prepare('DELETE FROM vault_takes WHERE source = ? AND item_id = ?').run([sourceId(source), item]);
  if (take['how'] !== 'same') {
    const other = t
      .prepare('SELECT source FROM vault_takes WHERE item_id = ? AND version = ? ORDER BY created_at LIMIT 1')
      .get([item, version]);
    // The version belongs to the next place that gave the same value.
    if (other !== undefined)
      t.prepare('UPDATE vault_takes SET how = ? WHERE source = ? AND item_id = ?').run([
        ...[String(take['how']), String(other['source']), item],
      ]);
    else t.prepare('DELETE FROM vault_versions WHERE item_id = ? AND version = ?').run([item, version]);
  }
  const kind = its['kind'] as Kind;
  const own = t
    .prepare(
      'SELECT max(version) AS n FROM vault_versions WHERE item_id = ? AND version <= ? AND offered IS NOT 1',
    )
    .get([item, Number(its['version'])])?.['n'];
  const last = typeof own === 'number' ? own : offeredAlone(t, item);
  if (last !== null) inForce(t, item, last);
  else drop(t, item);
  t.prepare('UPDATE vault_items SET updated_at = ? WHERE id = ?').run([o.clock.now(), item]);
  o.audit.append(t, { kind: 'vault', body: { item, kind, by: o.by ?? 'owner', what: 'put_back', version } });
  const shown = chip(t, item);
  if (shown === null) t.append({ type: 'vault.removed', payload: { item, why: 'put_back' } });
  else
    t.append({ type: 'vault.changed', payload: { chip: shown, version: Number(row(t, item)?.['version']) } });
}

/**
 * With the owner's own value gone nothing is left that an offered one could replace, so the newest of them holds, as if it
 * had come alone. Else it would go with the item, and its message would have a stand-in for words that are nowhere.
 */
function offeredAlone(t: Tx, item: string): number | null {
  const newest = t
    .prepare('SELECT max(version) AS n FROM vault_versions WHERE item_id = ? AND offered = 1')
    .get([item])?.['n'];
  if (typeof newest !== 'number') return null;
  t.prepare('UPDATE vault_versions SET offered = NULL WHERE item_id = ? AND version = ?').run([item, newest]);
  t.prepare("UPDATE vault_takes SET how = 'new' WHERE item_id = ? AND version = ? AND how <> 'same'").run([
    ...[item, newest],
  ]);
  return newest;
}

/**
 * Undo of a value that took the place of an older one: the older one holds again, and the message keeps its stand-in. No
 * value is opened or shown. What was given after it is not taken back with it. True: it came from somebody else's words, and
 * lies beside the owner's own again, for "Use this one".
 */
export function takeValueBack(
  t: Tx,
  item: string,
  source: Source,
  o: { audit: AuditSink; clock: Clock },
): boolean {
  const take = t
    .prepare(
      `SELECT k.how, k.version, (SELECT offered FROM vault_versions
         WHERE item_id = k.item_id AND version = k.version) AS offered, (SELECT max(version) FROM vault_versions
         WHERE item_id = k.item_id AND offered IS NOT 1) AS newest
       FROM vault_takes k WHERE k.source = ? AND k.item_id = ?`,
    )
    .get([sourceId(source), item]);
  if (take === undefined || take['offered'] === 1 || !['version', 'pending'].includes(String(take['how'])))
    throw nothingThere();
  if (take['newest'] !== take['version'])
    throw new XinuError('conflict', 'It was changed again since, so I left it as it is.');
  if (take['offered'] !== 0) {
    putBack(t, item, source, o);
    return false;
  }
  const version = Number(take['version']);
  t.prepare('UPDATE vault_versions SET offered = 1 WHERE item_id = ? AND version = ?').run([item, version]);
  const own = t
    .prepare(
      'SELECT max(version) AS n FROM vault_versions WHERE item_id = ? AND version < ? AND offered IS NOT 1',
    )
    .get([item, version])?.['n'];
  if (typeof own !== 'number') throw nothingThere();
  inForce(t, item, own);
  t.prepare('UPDATE vault_items SET updated_at = ? WHERE id = ?').run([o.clock.now(), item]);
  const kind = row(t, item)?.['kind'] as Kind;
  o.audit.append(t, { kind: 'vault', body: { item, kind, by: 'owner', what: 'offered', version } });
  t.append({ type: 'vault.changed', payload: { chip: chip(t, item) ?? moved(), version: own } });
  return true;
}

/**
 * "Use this one": the value that other people's words gave takes the place of the owner's own, which stays there for an
 * Undo. No value is opened or shown.
 */
export function useOffered(
  t: Tx,
  item: string,
  source: Source,
  o: { audit: AuditSink; clock: Clock },
): Pick<SealedItem, 'item' | 'kind' | 'how'> {
  const its = row(t, item);
  const take = t
    .prepare(
      `SELECT k.version, v.offered FROM vault_takes k JOIN vault_versions v ON v.item_id = k.item_id AND v.version = k.version
       WHERE k.source = ? AND k.item_id = ?`,
    )
    .get([sourceId(source), item]);
  if (its === undefined || take === undefined)
    throw new XinuError('not_found', 'It is no longer in the vault. Type it here to use it.');
  const version = Number(take['version']);
  if (take['offered'] !== 1 || Number(its['version']) > version)
    throw new XinuError('conflict', 'It was changed since, so I left it as it is.');
  t.prepare('UPDATE vault_versions SET offered = 0 WHERE item_id = ? AND version = ?').run([item, version]);
  t.prepare("UPDATE vault_takes SET how = 'version' WHERE item_id = ? AND version = ?").run([item, version]);
  inForce(t, item, version);
  t.prepare('UPDATE vault_items SET updated_at = ? WHERE id = ?').run([o.clock.now(), item]);
  const kind = its['kind'] as Kind;
  o.audit.append(t, { kind: 'vault', body: { item, kind, by: 'owner', what: 'used', version } });
  t.append({ type: 'vault.changed', payload: { chip: chip(t, item) ?? moved(), version } });
  return { item, kind, how: 'version' };
}

/**
 * The owner says which of the two readings of a value is right, once or again the other way. Both stay in the envelope, and
 * the hint says which one is used. No value is opened or shown.
 */
export function readAs(
  t: Tx,
  item: string,
  source: Source,
  reads: 'shorter' | 'longer',
  o: { audit: AuditSink; clock: Clock },
): void {
  const its = row(t, item);
  const take = t
    .prepare(
      `SELECT k.version, v.hint FROM vault_takes k JOIN vault_versions v ON v.item_id = k.item_id AND v.version = k.version
       WHERE k.source = ? AND k.item_id = ?`,
    )
    .get([sourceId(source), item]);
  if (its === undefined || take === undefined)
    throw new XinuError('not_found', 'It is no longer in the vault. Type it here to use it.');
  const version = Number(take['version']);
  const hint = parsed<VaultHint>(take['hint']);
  delete hint.doubtful;
  if (hint.edge === undefined)
    throw new XinuError('conflict', 'There is only one reading of it. Undo the save and type it again.');
  const next = JSON.stringify({ ...hint, reads });
  t.prepare('UPDATE vault_versions SET hint = ? WHERE item_id = ? AND version = ?').run([
    ...[next, item, version],
  ]);
  // An older or an offered value is put right as well, and the item shows the one in force.
  t.prepare('UPDATE vault_items SET hint = iif(version = ?, ?, hint), updated_at = ? WHERE id = ?').run([
    ...[version, next, o.clock.now(), item],
  ]);
  const kind = its['kind'] as Kind;
  o.audit.append(t, { kind: 'vault', body: { item, kind, by: 'owner', what: 'read_as', version } });
  t.append({
    type: 'vault.changed',
    payload: { chip: chip(t, item) ?? moved(), version: Number(its['version']) },
  });
}

/** Leaves of an item only that it was there. */
function drop(t: Tx, item: string): void {
  t.prepare('DELETE FROM vault_versions WHERE item_id = ?').run([item]);
  t.prepare(
    `UPDATE vault_items SET title = '', person = NULL, places = '[]', hint = '{}', plain = '{}', choice = 'ask',
       choice_body = NULL, choice_key_id = NULL, choice_signature = NULL, card_limit = NULL, seen_by = NULL,
       readable = NULL, state = 'removed' WHERE id = ?`,
  ).run([item]);
}

const noItem = (): XinuError => new XinuError('not_found', 'This is no longer in the vault.');

/** Whether this device may know of the item: one that was given only in a thread that it does not see is not there. */
export function mustShow(r: Reader, item: string, shows: (threadId: string) => boolean): void {
  const threads = r
    .prepare(
      `SELECT ifnull(m.thread_id, c.thread_id) AS thread FROM vault_takes t LEFT JOIN messages m ON m.id = t.source
       LEFT JOIN cards c ON c.id = t.source WHERE t.item_id = ?`,
    )
    .all([item])
    .map((x) => String(x['thread']));
  if (row(r, item) === undefined || (threads.length > 0 && !threads.some(shows))) throw noItem();
}

const noteForgotten = (t: Tx, tombstoneId: string, item: string, at: number): void =>
  void t
    .prepare(
      `INSERT OR IGNORE INTO tombstones (id, kind, match, reason, mode, created_at)
       VALUES (?, 'vault_item', ?, 'owner', 'purge', ?)`,
    )
    .run([tombstoneId, JSON.stringify({ item }), at]);

/** The purges of items that this database knows, for a ledger that lacks their lines. */
export const forgottenIn = (r: Reader): PurgeEntry[] =>
  r
    .prepare("SELECT id, match, created_at FROM tombstones WHERE kind = 'vault_item' AND mode = 'purge'")
    .all()
    .map((x) => ({
      ...{ v: 1, kind: 'purge', tombstoneId: String(x['id']), at: Number(x['created_at']) },
      refs: [parsed<{ item: string }>(x['match']).item],
      ...{ digests: [], gitObjects: [], keepOldSets: false },
    }));

/** Does what a line of the ledger says, in a database that may still have the item. A repeat changes nothing. */
export function forgetAgain(
  t: Tx,
  e: PurgeEntry,
  o: { audit: AuditSink; clock: Clock; line: { n: number; proof?: Proof } },
): void {
  for (const item of e.refs) {
    if (row(t, item) === undefined) noteForgotten(t, e.tombstoneId, item, e.at);
    else forget(t, item, { ...o, tombstoneId: e.tombstoneId, line: () => o.line });
  }
}

/**
 * "Don't keep that": a purge of the item (rule 15). Its stand-ins stay as markers, and nothing is put back. `line` writes
 * the line of the ledger and gives its number.
 */
export function forget(
  t: Tx,
  item: string,
  o: {
    audit: AuditSink;
    clock: Clock;
    line: (tombstoneId: string, refs: string[]) => { n: number; proof?: Proof };
    /** Of a purge that is done again (L34). */
    tombstoneId?: string;
  },
): string {
  const its = row(t, item);
  if (its === undefined) throw noItem();
  const at = o.clock.now();
  const tombstoneId = o.tombstoneId ?? idMaker(o.clock)('tmb');
  noteForgotten(t, tombstoneId, item, at);
  drop(t, item);
  t.prepare('UPDATE vault_items SET updated_at = ? WHERE id = ?').run([at, item]);
  // The events first, so that those which follow are no part of the purge.
  const seqs = t.rewriteEvents(item, (payload) => forgotten(payload, item));
  for (const m of t.prepare('SELECT id, blocks FROM messages WHERE instr(blocks, ?) > 0').all([item]))
    t.rewriteMessage(String(m['id']), forgotten(parsed(m['blocks']), item) as unknown as MessageBlock[]);
  for (const c of t.prepare('SELECT id, body FROM cards WHERE instr(body, ?) > 0').all([item]))
    t.updateCard(String(c['id']), {
      body: forgotten(parsed(c['body']), item) as unknown as CardContent['body'],
    });
  const refs = [item];
  t.append({ type: 'purge.applied', payload: { ...o.line(tombstoneId, refs), tombstoneId, refs, seqs } });
  t.append({ type: 'vault.removed', payload: { item, why: 'forgotten' } });
  o.audit.append(t, { kind: 'purge', body: { item, kind: String(its['kind']), by: 'owner', tombstoneId } });
  return tombstoneId;
}

export interface Rename {
  item: string;
  /** The thread that the model works in. */
  threadId: string;
  messageId: string;
  title?: string;
  person?: string;
}
/** Whether the item was given in this thread. */
const stoodIn = (r: Reader, item: string, threadId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM vault_takes t LEFT JOIN messages m ON m.id = t.source LEFT JOIN cards c ON c.id = t.source
       WHERE t.item_id = ? AND ifnull(m.thread_id, c.thread_id) = ? LIMIT 1`,
    )
    .get([item, threadId]) !== undefined;

/**
 * A better name for an item, as the owner said it in a message: "that's my wife's card" (rule 16). Every word of it
 * stands in that message, which is the owner's own. Nothing else of an item is a model's to change, no item of another
 * thread, and no name that the owner gave it.
 */
export function rename(t: Tx, o: Rename & { clock: Clock; audit: AuditSink }): VaultChip {
  const its = row(t, o.item);
  const said = t
    .prepare(
      `SELECT m.blocks FROM messages m JOIN threads th ON th.id = m.thread_id
       WHERE m.id = ? AND m.thread_id = ? AND m.role = 'owner' AND m.origin = 'owner' AND th.space = ?`,
    )
    .get([o.messageId, o.threadId, String(its?.['space'])]);
  if (its === undefined || said === undefined || !stoodIn(t, o.item, o.threadId))
    throw new XinuError('not_found', 'no such item or message in this thread');
  if (its['title_by'] === 'owner') throw new XinuError('policy_blocked', 'the owner has named this item');
  const words = ownWords(parsed<MessageBlock[]>(said['blocks']));
  for (const name of [o.title, o.person])
    for (const word of (name ?? '').toLowerCase().match(/[\p{L}\d]+/gu) ?? [])
      if (!words.has(word)) throw new XinuError('invalid_argument', 'the owner did not say this name');
  const title = o.title === undefined ? null : t.clean(atMost(o.title.trim(), 200), o.threadId);
  if (title === '') throw new XinuError('invalid_argument', 'an item has a name');
  const person = o.person === undefined ? null : t.clean(atMost(o.person.trim(), 200), o.threadId);
  t.prepare(
    `UPDATE vault_items SET title_by = iif(?1 IS NULL, title_by, 'model'), title = ifnull(?1, title),
       person = ifnull(?2, person), updated_at = ?3 WHERE id = ?4`,
  ).run([title, person, o.clock.now(), o.item]);
  const body = {
    item: o.item,
    kind: String(its['kind']),
    by: 'model',
    what: 'renamed',
    message: o.messageId,
  };
  o.audit.append(t, { kind: 'vault', body });
  const shown = chip(t, o.item) ?? moved();
  t.append({ type: 'vault.changed', payload: { chip: shown, version: Number(its['version']) } });
  return shown;
}
/** The words that the owner wrote or said, without what they copied. */
function ownWords(blocks: readonly MessageBlock[]): Set<string> {
  const text = blocks.map((b) => {
    if (b.type !== 'text' || b.inputKind === 'pasted' || b.inputKind === 'quoted') return '';
    const copied = (b.ranges ?? []).filter((r) => r.kind !== 'kept_plain');
    return copied.reduce(
      (s, r) => s.slice(0, r.start) + ' '.repeat(r.end - r.start) + s.slice(r.end),
      b.text,
    );
  });
  return new Set(
    text
      .join('\n')
      .toLowerCase()
      .match(/[\p{L}\d]+/gu) ?? [],
  );
}

/** Puts the owner's words where the item's stand-ins are, in the blocks of a message. */
export function blocksWith(
  blocks: readonly MessageBlock[],
  item: string,
  words: readonly string[],
): MessageBlock[] {
  let n = 0;
  return blocks.map((b) => {
    if (b.type !== 'text' || b.ranges === undefined) return b;
    const done = without(b.text, b.ranges, item, (i) => words[n + i] ?? '');
    n += done.count;
    return { ...b, text: done.text, ranges: done.ranges };
  });
}

/** Notes that this message or card holds a text which the owner put back. */
export function noteKept(t: Tx, source: Source, clock: Clock): void {
  t.prepare('INSERT INTO vault_kept (source, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING').run([
    sourceId(source),
    clock.now(),
  ]);
}
/** The words of a text that the owner put back, each in its sentence. */
export const keptIn = (thread: string, text: string, ranges: readonly TextRange[] = []): KeptWords[] =>
  ranges.filter((x) => x.kind === 'kept_plain').map((x) => sentenceOf(thread, text, x));
export const keptInBlocks = (thread: string, blocks: readonly MessageBlock[]): KeptWords[] =>
  blocks.flatMap((b) => (b.type === 'text' ? keptIn(thread, b.text, b.ranges) : []));

/** Everything that the owner put back, for the redactor of a new start. */
export function keptWords(r: Reader): KeptWords[] {
  return r
    .prepare(
      `SELECT ifnull(m.thread_id, c.thread_id) AS thread, m.blocks, c.body FROM vault_kept k
       LEFT JOIN messages m ON m.id = k.source LEFT JOIN cards c ON c.id = k.source`,
    )
    .all()
    .flatMap((x) => {
      const thread = String(x['thread']);
      if (x['body'] !== null) {
        const { answer = '', answerRanges } = parsed<QuestionCard>(x['body']);
        return keptIn(thread, answer, answerRanges);
      }
      return x['blocks'] === null ? [] : keptInBlocks(thread, parsed<MessageBlock[]>(x['blocks']));
    });
}
