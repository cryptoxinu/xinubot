import type { Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Row, Tx } from '../../store/index.ts';
import type { AutomationId } from '../automation.ts';
import { foldedIn, splitOff } from '../occurrences.ts';
import { occurrencesWhere } from '../rows.ts';
import type { SourceName } from './port.ts';

/** A row of `watches`. */
export interface Watched extends AutomationId {
  member: number;
  source: SourceName;
  accountId: string | null;
  arming: string;
  /** As text, so that it can be told whether it has changed. */
  state: string | null;
  nextAt: number | null;
  failures: number;
}
const watchedOf = (r: Row): Watched => ({
  ...{ bot: String(r['bot']), slug: String(r['automation']), member: Number(r['member']) },
  ...{ source: r['source'] as SourceName, accountId: r['account_id'] as string | null },
  ...{ arming: String(r['arming']), state: r['state'] as string | null },
  ...{ nextAt: r['next_at'] as number | null, failures: Number(r['failures']) },
});
type Place = AutomationId & { member: number };
export const placeOf = (w: Place): string => `${w.bot}/${w.slug}/${w.member}`;

/** Those of automations that are switched on and that nothing holds. */
export const watching = (r: Reader): (Watched & { space: string })[] =>
  r
    .prepare(
      `SELECT w.*, a.space FROM watches w JOIN automations a ON a.bot = w.bot AND a.slug = w.automation
       WHERE a.enabled = 1 AND a.holds = '[]' ORDER BY w.next_at, w.bot, w.automation, w.member`,
    )
    .all([])
    .map((x) => ({ ...watchedOf(x), space: String(x['space']) }));
/** The one that came first before the others. */
export const watchedBy = (r: Reader, source: SourceName): Watched[] =>
  r
    .prepare('SELECT * FROM watches WHERE source = ? ORDER BY created_at, bot, automation, member')
    .all([source])
    .map(watchedOf);
export const placesOf = (r: Reader, source: SourceName): string[] => watchedBy(r, source).map(placeOf);
/** Those that are asked only when their source says so, whether something holds them or not. */
export const withoutTime = (r: Reader): string[] =>
  r
    .prepare('SELECT * FROM watches WHERE next_at IS NULL')
    .all([])
    .map((x) => placeOf(watchedOf(x)));
export const watchedOfOne = (r: Reader, id: AutomationId): Watched[] =>
  r.prepare('SELECT * FROM watches WHERE bot = ? AND automation = ?').all([id.bot, id.slug]).map(watchedOf);
export function findWatched(r: Reader, w: Place): Watched | null {
  const row = r
    .prepare('SELECT * FROM watches WHERE bot = ? AND automation = ? AND member = ?')
    .get([w.bot, w.slug, w.member]);
  return row === undefined ? null : watchedOf(row);
}

/** What a source was last like is of no conversation. */
export function putWatched(t: Tx, w: Watched, now: number): void {
  t.prepare(
    `INSERT INTO watches (bot, automation, member, source, account_id, arming, state, next_at, failures, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[w.bot, w.slug, w.member, w.source, w.accountId, w.arming],
    ...[w.state === null ? null : t.clean(w.state, null), w.nextAt, w.failures, now],
  ]);
}
export function patchWatched(
  t: Tx,
  w: Place,
  { state, nextAt, failures }: { state?: Json; nextAt: number | null; failures: number },
): void {
  t.prepare(
    `UPDATE watches SET state = ifnull(?, state), next_at = ?, failures = ?
     WHERE bot = ? AND automation = ? AND member = ?`,
  ).run([
    ...[state === undefined ? null : t.clean(JSON.stringify(state), null), nextAt, failures],
    ...[w.bot, w.slug, w.member],
  ]);
}
/** What was learned between two looks. A look that is at work is thereby one of an older state, and is taken once more. */
export const patchState = (t: Tx, w: Place, state: Json): void =>
  void t
    .prepare('UPDATE watches SET state = ? WHERE bot = ? AND automation = ? AND member = ?')
    .run([t.clean(JSON.stringify(state), null), w.bot, w.slug, w.member]);
export const dropWatched = (t: Tx, id: AutomationId): void =>
  void t.prepare('DELETE FROM watches WHERE bot = ? AND automation = ?').run([id.bot, id.slug]);

/** A definitive answer can cover several watches and more than one batch. Only keys already waiting
 * for this source and account count. Keep their rows for deduplication even after a rejoin. */
export function retireQueued(
  t: Tx,
  source: SourceName,
  account: string,
  matches: (key: string) => boolean,
  now: number,
): void {
  const heads = occurrencesWhere(
    t,
    `state = 'due' AND EXISTS (
       SELECT 1 FROM watches w WHERE w.bot = occurrences.bot AND w.automation = occurrences.automation
       AND w.source = ? AND w.account_id = ?)`,
    [source, account],
  );
  const end = t.prepare(
    `UPDATE occurrences SET state = 'gated_out', folded_into = NULL, reason = 'changed',
       ended_at = ?, unknown_since = NULL WHERE bot = ? AND automation = ? AND trigger_key = ?`,
  );
  const watches = t.prepare(
    'SELECT member FROM watches WHERE bot = ? AND automation = ? AND source = ? AND account_id = ?',
  );
  for (const head of heads) {
    const members = watches.all([head.bot, head.slug, source, account]).map((w) => Number(w['member']));
    const all = foldedIn(t, head);
    const gone = all.flatMap(({ key }) => {
      const prefix = /^m(\d+):/.exec(key);
      const member = Number(prefix?.[1] ?? 0);
      return members.includes(member) && matches(key.slice(prefix?.[0].length ?? 0)) ? [key] : [];
    });
    if (gone.length === 0) continue;
    // If the head leaves, the first survivor takes its place, including the lease of an active check.
    splitOff(t, all, gone);
    for (const key of gone) end.run([now, head.bot, head.slug, key]);
  }
}
