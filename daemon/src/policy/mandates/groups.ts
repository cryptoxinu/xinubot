import type { Labels, MandateOffer, MandateTerm, Subject, TermDraft } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../../clock.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { recipientsOf, sendTargetOf } from '../case.ts';
import { visible } from '../odd-characters.ts';
import { type GroupNow, type NoGroup, contactGroups } from '../registries.ts';
import type { ProposedAction } from '../types.ts';

// What a permission about a group of contacts reaches (R-630). The sheet that is signed names the group, and the group grows
// and shrinks afterwards. So beside each such term stands whom the owner has been told of, and it reaches nobody else.

type GroupSubject = Extract<Subject, { kind: 'contacts_group' }>;
/** The notice that a permission reaches further, or nobody any more. */
export const GROUP_CHANGED = 'group_changed';
/** Well inside the time that a judgement has. A longer reading goes on, and serves the next act. */
const READ_MS = 5_000;
const MOST_NAME = 60;
const SOME = 3;

/** Beside a term, in `cursors`: it goes with the account, and a restore drops it, so that nobody counts by what was once. */
interface Told {
  /** The group and the book of the moment at which it was drawn. */
  group: string;
  book: string;
  /** Digests of the addresses, for the addresses themselves are the book's to hold. */
  known: string[];
  /** The owner has heard that it reaches nobody now. */
  lost?: true;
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
/** One that has another name now, or was made anew, is not the one that the owner signed for. */
const isSame = (g: GroupNow, s: GroupSubject, told: Told): boolean =>
  g.name === s.group && g.id === told.group && g.book === told.book;

/** Every address that this term reaches at this moment. Whatever is not certain makes it none. */
export function reachedBy(r: Reader, grant: string, s: GroupSubject): ReadonlySet<string> {
  const [g, told] = [nowOf(r, s), toldOf(r, grant)];
  if (typeof g === 'string' || told === null || !isSame(g, s, told)) return new Set();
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
      if (before !== null && isSame(g, subject, before)) continue;
      const known = before === null ? [...g.reached.keys()].map((a) => digest(grantId, a)) : [];
      putTold(t, grantId, subject.account, { group: g.id, book: g.book, known }, now);
    } else if (replaces !== undefined && before === null) {
      const old = toldOf(t, replaces);
      // The digests are of the other term, so its people are told of anew; the group stays the one that it was.
      if (old !== null)
        putTold(t, grantId, subject.account, { group: old.group, book: old.book, known: [] }, now);
    }
  }
}

// -- What became of it

interface Standing {
  grant: string;
  bot: string;
  space: string;
  subject: GroupSubject;
}
/** The terms in force about a group, with this account or with any. */
function standing(r: Reader, account?: string): Standing[] {
  return r
    .prepare(
      `SELECT id, bot, space, subject FROM grants WHERE state = 'in_force' AND mandate_id IS NOT NULL
         AND json_extract(subject, '$.kind') = 'contacts_group'
         AND (?1 IS NULL OR json_extract(subject, '$.account') = ?1) ORDER BY rowid`,
    )
    .all([account ?? null])
    .map((x) => ({
      ...{ grant: String(x['id']), bot: String(x['bot']), space: String(x['space']) },
      subject: JSON.parse(String(x['subject'])) as GroupSubject,
    }));
}

const short = (words: string): string => {
  const one = visible(words);
  return one.length > MOST_NAME ? `${one.slice(0, MOST_NAME)}…` : one;
};
const someOf = (all: readonly [string, string][]): string => {
  const shown = all.slice(0, SOME).map(([address, name]) => `${short(name)} (${short(address)})`);
  return `${shown.join(', ')}${all.length > SOME ? ` and ${all.length - SOME} more` : ''}`;
};

/**
 * Compares the groups of the terms in force with whom the owner was told of. Somebody new is reached from the moment at which
 * the notice of it stands, and not before: both are written together, or neither.
 */
export function tellGroups(t: Tx, now: number, account?: string): void {
  // Several terms of one sheet may be about one group. The owner reads it once.
  const said = new Map<string, boolean>();
  const say = (x: Standing, book: string, text: string): boolean => {
    const key = JSON.stringify([x.space, text]);
    const before = said.get(key);
    if (before !== undefined) return before;
    const threadId = noticeThread(t, [x.space]);
    const labels: Labels = {
      ...{ spaces: [x.space], private: true, untrusted: false, privateSources: [book] },
    };
    const card =
      threadId === null
        ? null
        : putNotice(t, { code: GROUP_CHANGED, text: t.clean(text, threadId), threadId, labels });
    said.set(key, card !== null);
    return card !== null;
  };
  for (const x of standing(t, account)) {
    const { grant, bot, subject } = x;
    const [g, told] = [nowOf(t, subject), toldOf(t, grant)];
    const group = `“${short(subject.group)}”`;
    if (g === 'unread' || g === 'no_book') continue;
    if (typeof g === 'string' || (told !== null && !isSame(g, subject, told))) {
      if (told === null || told.lost === true) continue;
      const why =
        g === 'not_alone'
          ? `Somebody else may be able to change your group ${group} now`
          : `Your address book has no group ${group} any more that is surely the one you meant`;
      if (say(x, told.book, `${why}, so “${bot}” asks again before it sends anything to its people.`))
        putTold(t, grant, subject.account, { ...told, lost: true }, now);
      continue;
    }
    const before = new Set(told?.known);
    const all = [...g.reached].map(([address, name]) => ({ address, name, of: digest(grant, address) }));
    const fresh = all.filter(({ of }) => !before.has(of));
    const isTold =
      fresh.length === 0 ||
      say(
        x,
        g.book,
        `Your group ${group} has somebody whom you were not told of: ${someOf(fresh.map((f) => [f.address, f.name]))}. ` +
          `“${bot}” may now send to them too without asking, as you allowed for this group.`,
      );
    // Whoever was taken out is told of again when they come back.
    const known = all.filter(({ of }) => isTold || before.has(of)).map(({ of }) => of);
    if (told === null || told.lost === true || known.join() !== told.known.join())
      putTold(t, grant, subject.account, { group: g.id, book: g.book, known }, now);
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
async function look(o: Parts, accounts: Iterable<string>): Promise<boolean> {
  const groups = contactGroups();
  if (groups === undefined) return true;
  const one = async (account: string): Promise<boolean> => {
    try {
      const late = (): Error => new XinuError('timeout', 'the address book did not answer in time');
      await withDeadline(o.clock, READ_MS, groups.read(account), late);
      o.store.tx((t) => tellGroups(t, o.clock.now(), account));
      return true;
    } catch (e) {
      o.log.error('policy.groups', e, { account });
      return false;
    }
  };
  return (await Promise.all([...new Set(accounts)].map(one))).every((x) => x);
}
/** Before an act is judged, and again before it goes out: only where it tells somebody and a term about a group stands. */
export async function readGroups(
  o: Parts,
  act: Pick<ProposedAction, 'target' | 'recipients'>,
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
