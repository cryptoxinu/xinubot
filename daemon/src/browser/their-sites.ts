import type { Json } from '@xinu/proto';
import { type Reader, readRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { type OwnMessage, theirMessages } from '../memory/pass/own-messages.ts';
import { isCalled, siteKey, sitesIn } from '../policy/named-sites.ts';
import type { Place } from '../policy/types.ts';
import { listOf, namedTo } from './sites.ts';

/** A site that the owner has something at, or has sent a bot to. */
export interface TheirSite {
  origin: string;
  /** The name that they gave their login or their account there. */
  name?: string;
}
const MOST = 40;
const MOST_MESSAGES = 1000;

/**
 * Where a "my electricity company" of the owner is looked for: the sites of their kept logins and of their connections, and
 * those where this bot has done something before by their yes or their order. No site stands here because a page, a mail or
 * a model has named it.
 */
export function theirSites(r: Reader, { space, bot }: Pick<Run, 'space' | 'bot'>): TheirSite[] {
  const kept = r
    .prepare(
      `SELECT title, places, bots FROM vault_items
       WHERE space = ? AND kind = 'login' AND state <> 'removed' AND choice <> 'never' ORDER BY id`,
    )
    .all([space])
    .flatMap((i) => {
      const bots = JSON.parse(String(i['bots'])) as Json;
      if (bots !== 'space' && !(Array.isArray(bots) && bots.includes(bot))) return [];
      const places = JSON.parse(String(i['places'])) as { origin?: string }[];
      return places.flatMap(({ origin }) =>
        origin === undefined ? [] : [{ origin, name: String(i['title']) }],
      );
    });
  const connected = r
    .prepare(
      `SELECT id, label, origin_url FROM accounts
       WHERE space = ? AND kind = 'site' AND state <> 'removing' AND origin_url IS NOT NULL ORDER BY id`,
    )
    .all([space])
    .flatMap((a) => {
      const list = listOf(r, String(a['id'])) ?? namedTo(r, String(a['id']));
      return list.includes(bot) ? [{ origin: String(a['origin_url']), name: String(a['label']) }] : [];
    });
  const before = r
    .prepare(
      `SELECT a.target ->> '$.origin' AS origin FROM actions a JOIN runs r ON r.id = a.run_id
       WHERE r.space = ? AND r.bot = ? AND a.tool = 'browser' AND a.state = 'confirmed'
         AND a.target ->> '$.origin' LIKE 'https://%'
         AND (a.authorised_by LIKE 'approval:%' OR EXISTS (
           SELECT 1 FROM json_each(a.decision, '$.rules') WHERE value ->> '$.ruleId' LIKE 'order.%'))
       GROUP BY 1 ORDER BY max(a.rowid) DESC LIMIT ${MOST}`,
    )
    .all([space, bot])
    .map((o) => ({ origin: String(o['origin']) }));
  const all = new Map<string, TheirSite>();
  for (const s of [...kept, ...connected, ...before])
    if (!all.has(siteKey(s.origin))) all.set(siteKey(s.origin), s);
  return [...all.values()].slice(0, MOST);
}

/** As the owner and whoever reads their order know it: "stadtwerk.example (Electricity)". */
export function nameOf({ origin, name = '' }: TheirSite): string {
  const host = URL.parse(siteKey(origin))?.host ?? origin;
  return name === '' || name === host ? host : `${host} (${name})`;
}

/** The owner wrote its address or its whole name there. What they want at it stands in their words, and nobody reads it here. */
export const isWrittenIn = (all: readonly OwnMessage[], origin: string): boolean =>
  all.some(
    ({ text }) =>
      isCalled(text, origin) || sitesIn({ type: 'text', text, inputKind: 'typed' }).has(siteKey(origin)),
  );

/**
 * The site as a place that an order of the owner can mean: they have it, or its address or its whole name stands in their
 * own words. Null for any other: one that a mail, a page or a model brought up is shown to them on a sheet, whatever anybody
 * reads in their words, for that is where a password would go.
 */
export function placeAt(r: Reader, run: Run, origin: string): Place | null {
  const key = siteKey(origin);
  const all = theirSites(r, run);
  const theirs = all.find((s) => siteKey(s.origin) === key);
  const said = [...new Set([run.threadId, readRun(r, run.rootId).threadId])].flatMap((talk) =>
    theirMessages(r, { talk }, { most: MOST_MESSAGES }),
  );
  if (theirs === undefined && !isWrittenIn(said, origin)) return null;
  return {
    name: nameOf(theirs ?? { origin }),
    others: all.filter((s) => siteKey(s.origin) !== key).map(nameOf),
  };
}
