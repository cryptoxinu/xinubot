import { XinuError } from '../errors.ts';
import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { Ends } from './ends.ts';
import { botOf, kindOf } from './home-paths.ts';
import type { ProposalQueue } from './proposals.ts';
import type { Roster } from './roster.ts';

/** Why an automation stands still whose maker was never a device of the owner. Only the owner ends it. */
const HOLD = 'device';
/** What code writes there follows the rules and the accounts, so it says nothing of a hand that wrote. */
const COPIES: ReadonlySet<string | null> = new Set(['accounts', 'providers']);

export interface TakeBackBotsParts {
  clock: Clock;
  log: () => Logger;
  roster: Roster;
  ends: Ends;
  proposals: Pick<ProposalQueue, 'lapse'>;
}

/**
 * Puts away what devices that were never the owner's have made: their bots are archived and their automations held, none
 * of it is deleted. Whatever else they wrote into the files is named, so that the owner can take it back.
 */
export function takeBackBots(t: Tx, p: TakeBackBotsParts, d: Disowned): string[] {
  const [made, changed] = [madeBy(t, d), changedBy(t, d)];
  const there = p.roster.all(t).filter((b) => made.has(b.slug));
  const away: string[] = [];
  const stays: string[] = [];
  for (const { slug, state } of there) {
    if (state === 'archived') continue;
    try {
      p.ends.archive(t, slug, true, { kind: 'owner', deviceId: d.by });
      away.push(slug);
    } catch (e) {
      // It has nothing that the device had signed any more, and the tap must not fail for it.
      if (!(e instanceof XinuError)) throw e;
      p.log().error('bots.not_put_away', e, { bot: slug });
      stays.push(slug);
    }
  }
  const held = hold(t, changed, p.clock.now());
  const isTold = (path: string): boolean => {
    const bot = botOf(path);
    return kindOf(path) !== 'automation' && !(bot !== null && made.has(bot));
  };
  const files = [...changed].filter(isTold);
  const touched = d.deeds.flatMap((x) => (x.route === 'POST /bots/{slug}/archive' ? [x.what] : []));
  const moved = (isAway: boolean): string[] =>
    p.roster
      .all(t)
      .filter((b) => touched.includes(b.slug) && !made.has(b.slug) && (b.state === 'archived') === isAway)
      .map((b) => `the bot “${b.slug}”`);
  const asked = proposalsOf(t, d);
  for (const id of asked) p.proposals.lapse(t, id);
  return [
    ...(away.length + held.length === 0
      ? []
      : [`Paused and not deleted: ${named([...away.map((b) => `the bot “${b}”`), ...held])}.`]),
    ...(stays.length === 0
      ? []
      : [`Could not be put away: ${named(stays.map((b) => `the bot “${b}”`))}. Look at it yourself.`]),
    ...lines('It put away', 'Bring it back where your bots are', moved(true)),
    ...lines('It woke', 'Put it away again if you want', moved(false)),
    ...(files.length === 0
      ? []
      : [
          `It had also changed these files, which stay as they are: ${named(files)}. The history of each takes it back.`,
        ]),
    ...(asked.length === 0 ? [] : [`Not proposed any more: what came from its talks (${asked.length}).`]),
  ];
}

const lines = (what: string, then: string, names: readonly string[]): string[] =>
  names.length === 0 ? [] : [`${what}: ${named(names)}. ${then}.`];

/** Changes of files that one of these devices made or accepted, and those of its runs. */
const THEIRS = `(c.actor IN (SELECT 'owner:' || value FROM json_each(?1)) OR c.run_id IN (SELECT value FROM json_each(?2)))`;
const both = (d: Disowned): string[] => [JSON.stringify(d.devices), JSON.stringify(d.runs)];

/** A name is used once, so the one change that made a bot is found by its file. */
const madeBy = (t: Tx, d: Disowned): Set<string> =>
  new Set(
    t
      .prepare(
        `SELECT p.path FROM home_paths p JOIN home_changes c ON c.n = p.n
         WHERE c.verb = 'create' AND p.path GLOB 'bots/*/BOT.yaml' AND ${THEIRS}`,
      )
      .all(both(d))
      .flatMap((x) => botOf(String(x['path'])) ?? []),
  );

/** The files that they changed. The rights in the file of a bot are a copy, and by now of the rules as they are again. */
const changedBy = (t: Tx, d: Disowned): Set<string> =>
  new Set(
    t
      .prepare(
        `SELECT p.path, max(c.run_id IN (SELECT value FROM json_each(?2))) AS by_run
         FROM home_paths p JOIN home_changes c ON c.n = p.n
         WHERE ${THEIRS} AND (p.path NOT GLOB 'bots/*/BOT.yaml'
           OR p.n = (SELECT max(n) FROM home_paths WHERE path = p.path))
         GROUP BY p.path ORDER BY p.path`,
      )
      .all(both(d))
      // Code makes the empty memory of a bot that gets a space. What stands in it, a run has written.
      .filter((x) => kindOf(String(x['path'])) !== 'memory' || x['by_run'] === 1)
      .map((x) => String(x['path']))
      .filter((path) => !COPIES.has(kindOf(path))),
  );

/** Holds each automation whose folder they made or changed. One that is held already for this is held once. */
function hold(t: Tx, paths: ReadonlySet<string>, now: number): string[] {
  const names = new Map<string, { bot: string; slug: string }>();
  for (const path of paths) {
    const [, bot, slug] = /^bots\/([^/]+)\/automations\/([^/]+)\//.exec(path) ?? [];
    if (bot !== undefined && slug !== undefined) names.set(`${bot}/${slug}`, { bot, slug });
  }
  return [...names.values()].flatMap(({ bot, slug }) => {
    const row = t.prepare('SELECT * FROM automations WHERE bot = ? AND slug = ?').get([bot, slug]);
    if (row === undefined) return [];
    const holds = JSON.parse(String(row['holds'])) as { cause: string; since: number }[];
    if (!holds.some((h) => h.cause === HOLD)) {
      holds.push({ cause: HOLD, since: now });
      t.prepare('UPDATE automations SET holds = ? WHERE bot = ? AND slug = ?').run([
        ...[JSON.stringify(holds), bot, slug],
      ]);
    }
    return [`the automation “${slug}” of ${bot}`];
  });
}

/** What waits in the queue out of a run of theirs. */
const proposalsOf = (t: Tx, { runs }: Disowned): string[] =>
  t
    .prepare(
      `SELECT id FROM proposals WHERE state = 'open' AND kind <> 'rule'
         AND json_extract(source, '$.runId') IN (SELECT value FROM json_each(?)) ORDER BY id`,
    )
    .all([JSON.stringify(runs)])
    .map((x) => String(x['id']));
