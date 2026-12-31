import type { MessageBlock } from '@xinu/proto';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { ownParts, siteKey } from '../policy/named-sites.ts';
import { isFromOwner } from '../policy/steps.ts';
import type { Tx } from '../store/index.ts';
import { keepsLogin } from '../vault/items.ts';
import { ownMessages } from '../web/address-record.ts';
import { lastWordOn } from './said-of-sites.ts';
import { listOf, namedTo } from './sites.ts';
import { labelsIn } from './which-account.ts';

export interface NewSite {
  space: string;
  /** As `URL.origin` gives it. */
  origin: string;
  /** The run that needs it. What the owner wrote in its talk, and who began it, is the proof. */
  runId: string;
  /** The owner wants an account beside those that there are. The bot says so, for it has read their words. */
  another?: boolean;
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
 * Which account of a site this run signs in with (change 1340): the one that its bot may use; of several the one that the
 * owner named or that this work has used, and else nobody but the owner can say it. Never simply the first. Of accounts that
 * this bot may not use nothing is said, also not that there are any.
 *
 * Where there is none, the connection of a site that the owner named, or whose login they keep, is made without a question
 * (R-498), and so is a further one when the bot says that they want `another`. It gives nobody a session: that begins when the owner
 * signs in. No run that began by itself has such a proof, no task that another bot gave is one, and the owner's "no" to a
 * site, in any talk of the space, stands against both (R-531).
 */
export function chooseSite(
  t: Tx,
  { space, origin, runId, another = false }: NewSite,
  add: (t: Tx, namedTo: string[]) => string,
): SiteChoice {
  const run = readRun(t, runId);
  if (run.space !== space) throw new XinuError('policy_blocked', 'this run works in another space');
  const { bot, rootId, threadId } = run;
  const all = rowsAt(t, space, origin);
  const mine = all.filter((a) => a.bots.includes(bot));
  const isProved = (): boolean =>
    isFromOwner(t, run) &&
    ['names', null].includes(lastWordOn(t, { space }, origin)) &&
    (lastWordOn(t, { threadId }, origin) === 'names' ||
      (readRun(t, rootId).bot === bot && keepsLogin(t, { space, bot, site: origin })));

  const order = isFromOwner(t, run) ? orderOf(t, rootId) : [];
  const asked = order.at(-1);
  if (another && mine.length > 0 && asked !== undefined && isProved()) {
    // The bot may ask more than once for what one message of the owner wants. Where there was none before it, the message
    // wants two, and the second one comes once somebody is signed in to the first.
    const made = mine.filter((a) => a.afterMessage >= asked.n);
    const isFirst = made.length === mine.length && made.length === 1;
    const last = isFirst && made[0]?.state === 'ok' ? undefined : made.at(-1);
    return { account: last?.account ?? add(t, [bot]) };
  }
  if (mine.length > 0) return oneOf(t, mine, { order, rootId, threadId });
  if (!isProved()) return null;

  // One that the owner added in Connections and that is nobody's yet, or that was this bot's until their "no".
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

interface Said {
  text: string;
  n: number;
}
const textOf = (all: readonly Said[]): string => all.map((m) => m.text).join('\n');
const wordsIn = (blocks: readonly MessageBlock[]): string =>
  blocks.map((b) => ownParts(b).join(' ')).join('\n');
/** What the owner wrote for this work, on a device of theirs. */
const orderOf = (r: Reader, rootId: string): Said[] =>
  r
    .prepare(
      `SELECT m.blocks, m.n FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.run_id = ? AND m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli' AND d.is_owners = 1
       ORDER BY m.n`,
    )
    .all([rootId])
    .map((m) => ({
      text: wordsIn(JSON.parse(String(m['blocks'])) as MessageBlock[]),
      n: Number(m['n']),
    }));

/**
 * One of those that this bot may use. One that the owner names is the one, also while it is paused: then they hear that, and
 * no other takes its place.
 */
function oneOf(
  r: Reader,
  mine: readonly Row[],
  { order, rootId, threadId }: { order: readonly Said[]; rootId: string; threadId: string },
): SiteChoice {
  const awake = mine.filter((a) => !a.isPaused);
  const open = awake.length > 0 ? awake : mine;
  const inOrder = labelsIn(textOf(order), mine);
  if (inOrder.length === 1) return { account: inOrder[0]?.account ?? '' };
  // The owner named several of them: which one is meant now is theirs to say.
  if (inOrder.length === 0) {
    const used = usedBy(r, rootId, open);
    if (used.length === 1) return { account: used[0]?.account ?? '' };
    for (const blocks of ownMessages(r, { threadId })) {
      const named = labelsIn(wordsIn(blocks), mine);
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

export interface EndedLogin {
  account: string;
  label: string;
  wasSignedIn: boolean;
}
/**
 * Ends what the owner had connected by naming it, where their last word on the site is a plain "no" to it (R-531). On a
 * doubt it stays, and a list that they signed is theirs to change. Gives the connections that ended.
 */
export function endForbidden(t: Tx, space: string): EndedLogin[] {
  const rows = t
    .prepare(
      `SELECT id, origin_url, state, label, config FROM accounts
       WHERE space = ? AND kind = 'site' AND json_array_length(config, '$.namedTo') > 0`,
    )
    .all([space])
    .filter((a) => listOf(t, String(a['id'])) === null)
    .filter((a) => lastWordOn(t, { space }, String(a['origin_url'])) === 'forbids');
  return rows.map((a) => {
    const id = String(a['id']);
    const before = JSON.parse(String(a['config'])) as { namedTo?: string[] };
    const config = JSON.stringify({ ...before, namedTo: [], endedFor: before.namedTo ?? [] });
    t.prepare(
      "UPDATE accounts SET config = ?, state = 'needs_sign_in', rev = rev + 1 WHERE id = ? AND state <> 'removing'",
    ).run([config, id]);
    const rev = Number(t.prepare('SELECT rev FROM accounts WHERE id = ?').get([id])?.['rev']);
    t.append({ type: 'connection.changed', payload: { accountId: id, rev } });
    return { account: id, label: String(a['label']), wasSignedIn: a['state'] === 'ok' };
  });
}
