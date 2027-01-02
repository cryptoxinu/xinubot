import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { type OwnMessage, theirMessages } from '../memory/pass/own-messages.ts';
import { siteKey } from '../policy/named-sites.ts';
import { isBegunByOwner, isFromOwner } from '../policy/steps.ts';
import type { Tx } from '../store/index.ts';
import { keepsLogin } from '../vault/items.ts';
import { listOf, namedTo } from './sites.ts';
import { isWrittenIn } from './their-sites.ts';
import { labelsIn } from './which-account.ts';

const MOST_MESSAGES = 1000;

export interface NewSite {
  space: string;
  /** As `URL.origin` gives it. */
  origin: string;
  /** The run that needs it. */
  runId: string;
  /** The owner wants an account beside those that there are. The bot says so, for it has read their words. */
  another?: boolean;
  /** Nobody has judged whether they want a login there: a new one is made only where they wrote the site for this work. */
  written?: true;
}
/** An account by the name that the owner knows it by. */
export interface NamedAccount {
  account: string;
  label: string;
}
export type SiteChoice = { account: string } | { which: NamedAccount[] } | null;

interface Row extends NamedAccount {
  state: string;
  isPaused: boolean;
  /** Which bots may use it. */
  bots: string[];
  hasList: boolean;
  /** Somebody was signed in there once. */
  wasUsed: boolean;
  /** The bots that it served until the owner said no to the site. */
  endedFor: string[];
  /** The number of the last message that was there when it was made. The clock can be put back, and that number cannot. */
  afterMessage: number;
}

/**
 * What stands between a run and a login at a site. `there`: this bot has an account of it. `kept`: it has none, and the
 * owner keeps a login for it here that this bot may be given. `new`: neither, so one is made only by the owner's order or
 * their yes (`floor.new_site`). `closed`: they have written nothing in this work, or a command line or a device in question
 * had a word in it (R-531).
 */
export type Door = 'there' | 'kept' | 'new' | 'closed';
interface Found {
  door: Door;
  all: Row[];
  mine: Row[];
  /** What the owner wrote for this work. */
  order: OwnMessage[];
}

function find(r: Reader, { space, origin, runId, another = false }: NewSite): Found {
  const run = readRun(r, runId);
  if (run.space !== space) throw new XinuError('policy_blocked', 'this run works in another space');
  const { bot, rootId } = run;
  const all = rowsAt(r, space, origin);
  const mine = all.filter((a) => a.bots.includes(bot));
  const isTheirs = isFromOwner(r, run);
  const order = isTheirs ? theirMessages(r, { runs: [rootId, runId] }) : [];
  const found = { all, mine, order };
  if (mine.length > 0) return { ...found, door: another && wantsMore(r, mine, order) ? 'new' : 'there' };
  if (!isTheirs) return { ...found, door: 'closed' };
  const root = readRun(r, rootId);
  // In what began by itself nobody has said yet that it is for this work.
  const isKept = root.bot === bot && isBegunByOwner(r, root) && keepsLogin(r, { space, bot, site: origin });
  return { ...found, door: isKept ? 'kept' : 'new' };
}
/**
 * The bot may ask more than once for what one message of the owner wants. Where there was none before it, the message
 * wants two, and the second one comes once somebody is signed in to the first.
 */
function wantsMore(r: Reader, mine: readonly Row[], order: readonly OwnMessage[]): boolean {
  const asked = numberOf(r, order.at(-1));
  if (asked === null) return false;
  const made = mine.filter((a) => a.afterMessage >= asked);
  return made.length === 0 || (made.length === mine.length && made.length === 1 && made[0]?.state === 'ok');
}
const numberOf = (r: Reader, m: OwnMessage | undefined): number | null =>
  m === undefined ? null : Number(r.prepare('SELECT n FROM messages WHERE id = ?').get([m.id])?.['n']);

export const doorTo = (r: Reader, q: NewSite): Door => find(r, q).door;

/** A sign-out may choose only among existing logins. It must never claim or make one. */
export function loginToEnd(r: Reader, q: NewSite): SiteChoice {
  const { mine, order } = find(r, q);
  if (mine.length === 0) return null;
  const { id, rootId, threadId } = readRun(r, q.runId);
  return oneOf(r, mine, { order, rootId, threadId, work: [id, rootId] });
}

/**
 * Which account of a site this run signs in with (change 1340): the one that its bot may use; of several the one that the
 * owner named or that this work has used, and else nobody but the owner can say it. Never simply the first. Of accounts that
 * this bot may not use nothing is said, also not that there are any.
 *
 * Where there is none a connection is made, and so is a further one when the bot says that they want `another` (R-498).
 * Whether they do is judged before this, by whoever calls it: see `doorTo` and `written`. It gives nobody a session: that begins when the
 * owner signs in.
 */
export function chooseSite(t: Tx, q: NewSite, add: (t: Tx, namedTo: string[]) => string): SiteChoice {
  const { door, all, mine, order } = find(t, q);
  const { bot, rootId, threadId } = readRun(t, q.runId);
  if (door === 'closed') return null;
  if (door === 'new' && q.written === true && !isWrittenIn(order, q.origin)) return null;
  if (mine.length > 0) {
    if (door === 'new') return { account: add(t, [bot]) };
    const asked = q.another === true ? numberOf(t, order.at(-1)) : null;
    const made = asked === null ? undefined : mine.filter((a) => a.afterMessage >= asked).at(-1);
    return made === undefined
      ? oneOf(t, mine, { order, rootId, threadId, work: [q.runId, rootId] })
      : { account: made.account };
  }
  // One that the owner added in Connections and that is nobody's yet, or that was this bot's until they ended it.
  const free = all.filter(
    (a) => !a.hasList && a.bots.length === 0 && (!a.wasUsed || a.endedFor.includes(bot)) && !a.isPaused,
  );
  const named = labelsIn(textOf(order), free);
  const [joined] = named.length === 1 ? named : free.length === 1 ? free : [];
  if (joined === undefined) return { account: add(t, [bot]) };
  t.prepare(
    "UPDATE accounts SET config = json_remove(json_set(config, '$.namedTo', json(?)), '$.endedFor') WHERE id = ?",
  ).run([JSON.stringify([bot]), joined.account]);
  return { account: joined.account };
}

function rowsAt(r: Reader, space: string, origin: string): Row[] {
  return r
    .prepare("SELECT * FROM accounts WHERE space = ? AND kind = 'site' AND state <> 'removing' ORDER BY id")
    .all([space])
    .filter((a) => a['origin_url'] !== null && siteKey(String(a['origin_url'])) === siteKey(origin))
    .map((a) => {
      const account = String(a['id']);
      const list = listOf(r, account);
      const {
        connection,
        endedFor = [],
        afterMessage = -1,
      } = JSON.parse(String(a['config'])) as {
        connection?: { inForce?: number };
        endedFor?: string[];
        afterMessage?: number;
      };
      return {
        ...{ account, label: String(a['label']), state: String(a['state']), isPaused: a['paused'] === 1 },
        ...{ bots: list ?? namedTo(r, account), hasList: list !== null, endedFor },
        ...{ wasUsed: (connection?.inForce ?? 0) > 0, afterMessage },
      };
    });
}

/**
 * The accounts at a site that a bot may use, and those that the owner added in Connections and gave to nobody yet: naming
 * one of these gives it to the bot that is told so (`chooseSite`). `isMine`: it may use this one already.
 */
export const accountsFor = (
  r: Reader,
  { space, bot, origin }: { space: string; bot: string; origin: string },
): (NamedAccount & { isMine: boolean })[] =>
  rowsAt(r, space, origin).flatMap(({ account, label, bots, hasList, isPaused, wasUsed, endedFor }) => {
    const isMine = bots.includes(bot);
    const isFree = !hasList && bots.length === 0 && !isPaused && (!wasUsed || endedFor.includes(bot));
    return isMine || isFree ? [{ account, label, isMine }] : [];
  });

const textOf = (all: readonly OwnMessage[]): string => all.map((m) => m.text).join('\n');

/**
 * One of those that this bot may use. One that the owner names is the one, also while it is paused: then they hear that, and
 * no other takes its place.
 */
function oneOf(
  r: Reader,
  mine: readonly Row[],
  {
    order,
    rootId,
    threadId,
    work,
  }: { order: readonly OwnMessage[]; rootId: string; threadId: string; work: readonly string[] },
): SiteChoice {
  const awake = mine.filter((a) => !a.isPaused);
  const open = awake.length > 0 ? awake : mine;
  const inOrder = labelsIn(textOf(order), mine);
  if (inOrder.length === 1) return { account: inOrder[0]?.account ?? '' };
  // The owner named several of them: which one is meant now is theirs to say.
  if (inOrder.length === 0) {
    const used = usedBy(r, rootId, open);
    if (used.length === 1) return { account: used[0]?.account ?? '' };
    const before = theirMessages(r, { talk: threadId }, { most: MOST_MESSAGES, work }).reverse();
    for (const { text } of before) {
      const named = labelsIn(text, mine);
      if (named.length === 1) return { account: named[0]?.account ?? '' };
      if (named.length > 1) break;
    }
    const [only] = open;
    if (only !== undefined && open.length === 1) return { account: only.account };
  }
  return { which: (inOrder.length > 1 ? mine : open).map(({ account, label }) => ({ account, label })) };
}
/** Those with which this very work has signed in or read already. */
function usedBy(r: Reader, rootId: string, among: readonly Row[]): Row[] {
  const had = r.prepare(
    `SELECT 1 FROM runs x WHERE x.root_id = ?1 AND (
       EXISTS (SELECT 1 FROM cards c WHERE c.run_id = x.id AND c.kind = 'sign_in' AND c.state = 'resolved'
         AND json_extract(c.body, '$.accountId') = ?2)
       OR EXISTS (SELECT 1 FROM steps s, json_each(s.labels, '$.privateSources') p
         WHERE s.run_id = x.id AND p.value = ?2)) LIMIT 1`,
  );
  return among.filter((a) => had.get([rootId, a.account]) !== undefined);
}

/**
 * Ends the login that a bot uses at a site, by the owner's order or their yes (`floor.ends_login`). The bots that had it by
 * being sent there lose it; a list that the owner signed is theirs to change. Gives whether somebody was signed in.
 */
export function endLogin(t: Tx, account: string): boolean {
  const row = t
    .prepare("SELECT state, config FROM accounts WHERE id = ? AND state <> 'removing'")
    .get([account]);
  if (row === undefined) return false;
  const before = JSON.parse(String(row['config'])) as { namedTo?: string[] };
  const { namedTo: bots = [] } = before;
  const config = listOf(t, account) === null ? { ...before, namedTo: [], endedFor: bots } : before;
  t.prepare("UPDATE accounts SET config = ?, state = 'needs_sign_in', rev = rev + 1 WHERE id = ?").run([
    JSON.stringify(config),
    account,
  ]);
  const rev = Number(t.prepare('SELECT rev FROM accounts WHERE id = ?').get([account])?.['rev']);
  t.append({ type: 'connection.changed', payload: { accountId: account, rev } });
  return row['state'] === 'ok';
}
