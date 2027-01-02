import type { Labels, MandateOffer, MandateTerm, Subject, TermDraft } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../../clock.ts';
import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { recipientsOf, sendTargetOf } from '../case.ts';
import { visible } from '../odd-characters.ts';
import { talkFor } from './audience.ts';
import { type GroupNow, type NoGroup, contactGroups } from '../registries.ts';
import type { ProposedAction } from '../types.ts';
import { insideQuotes } from '../outside-name.ts';

// What a permission about a group of contacts reaches (R-630). The sheet that is signed names the group, and the group grows
// and shrinks afterwards. So beside each such term stands whom the owner has been told of, and it reaches nobody else.

type GroupSubject = Extract<Subject, { kind: 'contacts_group' }>;
/** The notice that a permission reaches further, or nobody any more. */
export const GROUP_CHANGED = 'group_changed';
/** Well inside the time that a judgement has. A longer reading goes on, and serves the next act. */
const READ_MS = 5_000;
/** For the reading right before an act, which a large book may take longer for, and nothing else waits behind it. */
const ANEW_MS = 20_000;
const MOST_NAME = 60;
/** So many people stand on one notice, and so many notices are written of a group at once. The others come with the next look. */
const NAMED = 20;
const MOST_NOTICES = 5;

/** Beside a term, in `cursors`: it goes with the account, and a restore drops it, so that nobody counts by what was once. */
interface Told {
  /** The group and the book of the moment at which it was drawn. */
  group: string;
  book: string;
  /** Digests of the addresses, for the addresses themselves are the book's to hold. */
  known: string[];
  /** It was seen to be no longer the group that was signed for. It reaches nobody until the owner signs anew. */
  lost?: true;
  /** Nobody could tell them so yet. */
  isUntold?: true;
}
const STREAM = 'group:';
const digest = (grant: string, address: string): string => sha256Hex(`${grant} ${address}`).slice(0, 32);
const isOfGroup = (s: Subject): s is GroupSubject => s.kind === 'contacts_group';

function toldOf(r: Reader, grant: string): Told | null {
  const row = r.prepare('SELECT position FROM cursors WHERE stream = ?').get([`${STREAM}${grant}`]);
  return row === undefined ? null : (JSON.parse(String(row['position'])) as Told);
}
function putTold(t: Tx, grant: string, account: string, told: Told, now: number): void {
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([account, `${STREAM}${grant}`, JSON.stringify(told), now]);
}
const nowOf = (r: Reader, s: GroupSubject): GroupNow | NoGroup =>
  contactGroups()?.now(r, s.account, s.group) ?? 'no_book';
/** It is looked for by its name. One that was made anew under that name is not the one that the owner signed for. */
const isSame = (g: GroupNow, told: Told): boolean => g.id === told.group && g.book === told.book;

/** Every address that this term reaches at this moment. Whatever is not certain makes it none. */
export function reachedBy(r: Reader, grant: string, s: GroupSubject): ReadonlySet<string> {
  const [g, told] = [nowOf(r, s), toldOf(r, grant)];
  if (typeof g === 'string' || told === null || told.lost === true || !isSame(g, told)) return new Set();
  const known = new Set(told.known);
  return new Set([...g.reached.keys()].filter((a) => known.has(digest(grant, a))));
}

// -- The sheet

const WHY: Readonly<Record<NoGroup, string>> = {
  no_book: 'no address book is connected that belongs to this account',
  unread: 'the address book of this account cannot be read now, so nobody can say who is in the group',
  not_there: 'the address book of this account has no group of this name. Ask the owner how they call it',
  twice: 'two groups there have this name. Ask the owner to give one of them another',
  not_alone:
    'somebody beside the owner may be able to change this address book, so a permission cannot stand on its groups. Name the people',
  name_only:
    'the service of this account knows such a group by its name alone, so nobody could tell it from another one that is given this name later. Name the people',
};
/** The wish with each group as the owner writes it, or a refusal that says why there is nothing to sign. */
export function withGroups(r: Reader, terms: readonly TermDraft[]): TermDraft[] {
  return terms.map((x) => {
    const { subject } = x;
    if (!isOfGroup(subject)) return x;
    const g = nowOf(r, subject);
    if (typeof g === 'string') throw new XinuError('unsupported', WHY[g], { reason: `group_${g}` });
    return { ...x, subject: { ...subject, group: g.name } };
  });
}
/** What the sheet says of a term about a group. Where the book was not read just now, what it said before stays. */
export function groupOn(r: Reader, s: Subject, before?: MandateTerm): Pick<MandateTerm, 'group'> {
  if (!isOfGroup(s)) return {};
  const g = nowOf(r, s);
  if (typeof g === 'string') return before?.group === undefined ? {} : { group: before.group };
  return { group: { people: g.people, ...(g.unreached === 0 ? {} : { unreached: g.unreached }) } };
}
/**
 * Beside each new term of a sheet, whom it reaches as it is drawn. Where nobody can say it now, it goes on from the term
 * whose place it takes, or begins with nobody, and the owner hears of the people once the book can be read.
 */
export function noteDrawn(t: Tx, offer: MandateOffer, now: number): void {
  for (const { grant, digest: signed, replaces } of offer.terms) {
    const { grantId, subject } = grant;
    if (signed !== undefined || !isOfGroup(subject)) continue;
    const [g, before] = [nowOf(t, subject), toldOf(t, grantId)];
    if (typeof g !== 'string') {
      // The same sheet drawn again: a device may still show the one of before, so whoever came since is told of.
      if (before !== null && isSame(g, before)) continue;
      const known = before === null ? [...g.reached.keys()].map((a) => digest(grantId, a)) : [];
      putTold(t, grantId, subject.account, { group: g.id, book: g.book, known }, now);
    } else if (replaces !== undefined && before === null) {
      const old = toldOf(t, replaces);
      // The digests are of the other term, so its people are told of anew; the group stays the one that it was, also when
      // it was lost.
      if (old !== null) putTold(t, grantId, subject.account, { ...old, known: [] }, now);
    }
  }
}

// -- What became of it

interface Standing {
  grant: string;
  bot: string;
  space: string;
  subject: GroupSubject;
  /** Its mandate is only for this device. */
  privateTo?: string;
}
/** The terms in force about a group, with this account or with any. */
function standing(r: Reader, account?: string): Standing[] {
  return r
    .prepare(
      `SELECT g.id, g.bot, g.space, g.subject, m.private_to FROM grants g LEFT JOIN mandates m ON m.id = g.mandate_id
       WHERE g.state = 'in_force' AND g.mandate_id IS NOT NULL
         AND json_extract(g.subject, '$.kind') = 'contacts_group'
         AND (?1 IS NULL OR json_extract(g.subject, '$.account') = ?1) ORDER BY g.rowid`,
    )
    .all([account ?? null])
    .map((x) => ({
      ...{ grant: String(x['id']), bot: String(x['bot']), space: String(x['space']) },
      subject: JSON.parse(String(x['subject'])) as GroupSubject,
      ...(typeof x['private_to'] === 'string' ? { privateTo: x['private_to'] } : {}),
    }));
}

const short = (words: string): string => {
  const one = insideQuotes(words);
  return one.length > MOST_NAME ? `${one.slice(0, MOST_NAME)}…` : one;
};
interface Somebody {
  address: string;
  name: string;
  /** The digest of the address beside this term. */
  of: string;
}
/** A name can be shortened. An address stands whole, for its end says to whom it goes. */
const named = ({ name, address }: Somebody): string => `${short(name)} (${visible(address)})`;

/** Writes notices of groups. What stands on one, or null where nobody could be told. */
type Say = (x: Pick<Standing, 'bot' | 'space' | 'privateTo'>, text: string, book?: string) => string | null;
/** Several terms of one sheet may be about one group. The owner reads it once. */
function teller(t: Tx): Say {
  const said = new Map<string, string | null>();
  return (x, words, book) => {
    const { space, privateTo = null } = x;
    const key = JSON.stringify([space, privateTo, words]);
    const before = said.get(key);
    if (before !== undefined) return before;
    const threadId = talkFor(t, x);
    const labels: Labels = {
      ...{ spaces: [space], private: true, untrusted: false },
      privateSources: book === undefined ? [] : [book],
    };
    const text = threadId === null ? null : t.clean(words, threadId);
    const card =
      threadId === null || text === null
        ? null
        : putNotice(t, { code: GROUP_CHANGED, text, threadId, labels });
    const stands = card === null ? null : text;
    said.set(key, stands);
    return stands;
  };
}
/** Tells of these people by name. Gives those who stand on a notice now. */
function tellOf(x: Standing, book: string, fresh: readonly Somebody[], say: Say): Set<string> {
  const told = new Set<string>();
  for (let n = 0; n < Math.min(fresh.length, NAMED * MOST_NOTICES); n += NAMED) {
    const some = fresh.slice(n, n + NAMED);
    const text = say(
      x,
      `Your group “${short(x.subject.group)}” has somebody whom you were not told of: ${some.map(named).join(', ')}. ` +
        `“${x.bot}” may now send to them too without asking, as you allowed for this group.`,
      book,
    );
    // What was taken out of the words as a secret has told the owner of nobody.
    for (const one of some) if (text?.includes(visible(one.address)) === true) told.add(one.of);
  }
  return told;
}
/** The permission reaches nobody from now on, and a later reading does not bring it back. The owner is told once. */
function lose(t: Tx, x: Standing, say: Say, o: { now: number; why?: string; book?: string }): void {
  const why =
    o.why ?? `Nobody can say any more whether your group “${short(x.subject.group)}” is the one you meant`;
  const text = `${why}, so “${x.bot}” asks again before it sends anything to its people. If you still want that, allow it for the group anew.`;
  const isTold = say(x, text, o.book) !== null;
  const nobody: Told = { group: '', book: o.book ?? '', known: [], lost: true };
  putTold(t, x.grant, x.subject.account, isTold ? nobody : { ...nobody, isUntold: true }, o.now);
}

/**
 * Compares the groups of the terms in force with whom the owner was told of. Somebody new is reached from the moment at which
 * the notice that names them stands, and not before: both are written together, or neither.
 */
export function tellGroups(t: Tx, now: number, account?: string): void {
  const say = teller(t);
  for (const x of standing(t, account)) {
    const { grant, subject } = x;
    const [g, told] = [nowOf(t, subject), toldOf(t, grant)];
    if (told?.lost === true) {
      if (told.isUntold === true) lose(t, x, say, { book: told.book, now });
      continue;
    }
    if (g === 'unread' || g === 'no_book') continue;
    if (typeof g === 'string' || (told !== null && !isSame(g, told))) {
      if (told === null) continue;
      const group = `“${short(subject.group)}”`;
      const why =
        g === 'not_alone'
          ? `Somebody else may be able to change your group ${group} now`
          : `Your address book has no group ${group} any more that is surely the one you meant`;
      lose(t, x, say, { why, book: told.book, now });
      continue;
    }
    const before = new Set(told?.known);
    const all = [...g.reached].map(([address, name]) => ({ address, name, of: digest(grant, address) }));
    const fresh = tellOf(
      x,
      g.book,
      all.filter(({ of }) => !before.has(of)),
      say,
    );
    // Whoever was taken out is told of again when they come back.
    const known = all.filter(({ of }) => fresh.has(of) || before.has(of)).map(({ of }) => of);
    if (told === null || known.join() !== told.known.join())
      putTold(t, grant, subject.account, { group: g.id, book: g.book, known }, now);
  }
}

/**
 * These accounts are forgotten. Where the book of a group was among them, the digests of its people go, and the permission
 * reaches nobody until the owner signs anew, whatever book comes later.
 */
export function letGoOfGroups(t: Tx, accounts: readonly string[], now: number): void {
  const say = teller(t);
  const inForce = new Map(standing(t).map((x) => [x.grant, x]));
  for (const row of t
    .prepare('SELECT account_id, stream, position FROM cursors WHERE substr(stream, 1, ?) = ?')
    .all([STREAM.length, STREAM])) {
    const { book } = JSON.parse(String(row['position'])) as Told;
    if (!accounts.includes(book)) continue;
    const [account, grant] = [String(row['account_id']), String(row['stream']).slice(STREAM.length)];
    const x = inForce.get(grant);
    // What stands beside a sheet that nobody has signed is worked out anew when it is drawn.
    if (x === undefined) t.prepare('DELETE FROM cursors WHERE stream = ?').run([`${STREAM}${grant}`]);
    else if (!accounts.includes(account))
      lose(t, x, say, {
        why: `The address book with your group “${short(x.subject.group)}” was forgotten`,
        now,
      });
  }
}

/** Lets go of what stood beside terms that nobody can sign or use any more. */
export function dropTold(t: Tx): void {
  t.prepare(
    `DELETE FROM cursors WHERE substr(stream, 1, ?1) = ?2
       AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.id = substr(stream, ?1 + 1) AND g.state <> 'revoked')
       AND NOT EXISTS (SELECT 1 FROM mandate_drafts d WHERE d.state = 'open' AND instr(d.draft, substr(stream, ?1 + 1)) > 0)`,
  ).run([STREAM.length, STREAM]);
}

// -- Before an act

type Parts = { store: Store; clock: Clock; log: Logger };
/**
 * Reads the books of these accounts and says what is new. It never throws: a book that is silent has nobody in its groups.
 * Gives whether each of them has answered.
 */
async function look(
  o: Parts,
  accounts: Iterable<string>,
  { isAnew = false }: { isAnew?: boolean } = {},
): Promise<boolean> {
  const groups = contactGroups();
  if (groups === undefined) return true;
  const one = async (account: string): Promise<boolean> => {
    try {
      const late = (): Error => new XinuError('timeout', 'the address book did not answer in time');
      await withDeadline(o.clock, isAnew ? ANEW_MS : READ_MS, groups.read(account, { isAnew }), late);
      o.store.tx((t) => tellGroups(t, o.clock.now(), account));
      return true;
    } catch (e) {
      o.log.error('policy.groups', e, { account });
      // What was read before says nothing of now, once somebody asked for now and got no answer.
      groups.letGo(account);
      return false;
    }
  };
  return (await Promise.all([...new Set(accounts)].map(one))).every((x) => x);
}
/**
 * Before an act is judged, and again before it goes out: only where it tells somebody and a term about a group stands.
 * `isAnew`: this is the last look before the act, so that whoever was taken out a second ago is out.
 */
export async function readGroups(
  o: Parts,
  act: Pick<ProposedAction, 'target' | 'recipients'>,
  how: { isAnew?: boolean } = {},
): Promise<void> {
  let accounts: Set<string>;
  try {
    accounts = new Set(recipientsOf(sendTargetOf(act.target), act.recipients ?? []).map((p) => p.account));
  } catch {
    return; // a target that names nobody rightly is refused where it is judged
  }
  if (accounts.size === 0 || contactGroups() === undefined) return;
  await look(
    o,
    o.store.readTx((r) => [...accounts].filter((a) => standing(r, a).length > 0)),
    how,
  );
}
/** For a sheet about groups: the count on it is one of now. */
export const readGroupsOf = (o: Parts, terms: readonly Pick<TermDraft, 'subject'>[]): Promise<boolean> =>
  look(
    o,
    terms.flatMap(({ subject }) => (isOfGroup(subject) ? [subject.account] : [])),
  );
/** So that the owner hears of somebody new before the first act, and not with it. False: a book has not answered. */
export const readAllGroups = (o: Parts): Promise<boolean> =>
  look(
    o,
    o.store.readTx((r) => standing(r)).map((x) => x.subject.account),
  );
