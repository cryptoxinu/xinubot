import type { JsonObject, SitePlace, VaultEnvelope, VaultHint, VaultWrap } from '@xinu/proto';
import { type Reader, findRun, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { doubtOf } from '../../policy/steps.ts';
import type { Row } from '../../store/index.ts';
import { choiceOf, scopeOf } from '../choice.ts';
import { chipFits } from '../visibility.ts';
import { type KnownWay, isRefused, wasSent, wayOf } from './rows.ts';

const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

/** What the owner reads beside the button, and a part of what they sign. */
export const PAYLOAD = 'Sign in with the login that you keep for this site';

/** A login of the owner's that may be typed for this run, and whether they are asked first. */
export interface LoginUse {
  item: string;
  version: number;
  title: string;
  hint: VaultHint;
  fields: string[];
  place: SitePlace;
  /** Null: nobody has signed in there yet, so the site has no connection. */
  account: string | null;
  envelope: VaultEnvelope;
  hostWrap: VaultWrap | null;
  /** The owner's "Always" holds for this run, and the page is the one of the last time. */
  isAlways: boolean;
  way: KnownWay | null;
}

export interface Wanting {
  runId: string;
  /** One of the two, as the bot named it. */
  account: string | null;
  /** The origin. */
  site: string;
}

/** The bots that have a part in a run: its own, and the one with which the work began. */
export function botsOf(r: Reader, run: Run): string[] {
  const root = findRun(r, run.rootId);
  return [...new Set([run.bot, root?.bot ?? ''])];
}

/** Whether everybody in the talk in which this work began sees the item. Elsewhere there is none (R-127). */
export const isSeenIn = (r: Reader, run: Run, item: string): boolean =>
  chipFits(r, item, findRun(r, run.rootId)?.threadId ?? run.threadId);

const mayUse = (row: Row, bots: readonly string[]): boolean => {
  const { everyBot, bots: named } = scopeOf(row);
  return everyBot || bots.every((b) => named.includes(b));
};
const at = (row: Row, origin: string): SitePlace | undefined =>
  scopeOf(row).places.find((p): p is SitePlace => p.kind === 'site' && p.origin === origin);

/**
 * The one login that is kept for this very origin and for these bots (R-671), and that this talk may show. Null: there is
 * none, or two that fit, or this work has sent one already, or the site refused it. Then the owner signs in by hand.
 */
export function loginFor(
  r: Reader,
  w: Wanting,
  isClosed: (account: string, run: Run) => boolean,
): LoginUse | null {
  const run = readRun(r, w.runId);
  const its = r
    .prepare(
      `SELECT id, origin_url, binding, config FROM accounts
       WHERE space = ?1 AND kind = 'site' AND state <> 'removing' AND iif(?2 IS NULL, origin_url = ?3, id = ?2)
       ORDER BY id LIMIT 1`,
    )
    .get([run.space, w.account, w.site]);
  if (its === undefined && w.account !== null) return null;
  const account = its === undefined ? null : String(its['id']);
  const origin = its === undefined ? w.site : String(its['origin_url']);
  if (account !== null && (isClosed(account, run) || wasSent(r, run.rootId, account))) return null;

  const way = its === undefined ? null : wayOf(its['config'], Number(its['binding']));
  const bots = botsOf(r, run);
  const fit = r
    .prepare(
      `SELECT i.*, v.envelope, v.host_wrap, v.fields FROM vault_items i
       JOIN vault_versions v ON v.item_id = i.id AND v.version = i.version
       WHERE i.space = ? AND i.kind = 'login' AND i.state = 'in_force' ORDER BY i.id`,
    )
    .all([run.space])
    .filter((row) => at(row, origin) !== undefined && mayUse(row, bots) && choiceOf(r, row) !== 'never')
    .filter((row) => isSeenIn(r, run, String(row['id'])))
    .filter(
      (row) => its === undefined || !isRefused(its['config'], String(row['id']), Number(row['version'])),
    );
  const row = fit.find((x) => x['id'] === way?.item) ?? (fit.length === 1 ? fit[0] : undefined);
  const place = row === undefined ? undefined : at(row, origin);
  if (row === undefined || place === undefined) return null;
  const has = parsed<{ name: string }[]>(row['fields']).map((f) => f.name);
  if (!has.includes('password')) return null;

  const [item, version] = [String(row['id']), Number(row['version'])];
  const isKnown = way?.item === item && way.version === version;
  const wrap = row['host_wrap'];
  // A command line, or a device that the owner has not called theirs, had a word: then each use asks (R-264, R-541).
  const isAlways =
    isKnown &&
    typeof wrap === 'string' &&
    choiceOf(r, row) === 'always' &&
    run.origin === 'owner' &&
    doubtOf(r, run) === null;
  return {
    ...{ item, version, title: String(row['title']), hint: parsed<VaultHint>(row['hint']) },
    fields: ['user', 'password'].filter((f) => has.includes(f)),
    // As it stands on the item: that is what the owner signed for.
    ...{ place, account, envelope: parsed<VaultEnvelope>(row['envelope']) },
    hostWrap: typeof wrap === 'string' ? parsed<VaultWrap>(wrap) : null,
    ...{ isAlways, way: isKnown ? way : null },
  };
}

/** The target of the action: a `VaultUseTarget`. */
export const targetOf = (u: LoginUse): JsonObject => ({
  ...{ item: u.item, version: u.version, fields: u.fields, place: { ...u.place } },
  ...(u.account === null ? {} : { account: u.account }),
});

/** Whether the owner still lets this use happen, looked at right before anything is typed. */
export function stillMay(
  r: Reader,
  u: Pick<LoginUse, 'item' | 'version'>,
  run: Run,
  needsAlways: boolean,
): boolean {
  const row = r.prepare('SELECT * FROM vault_items WHERE id = ?').get([u.item]);
  if (row === undefined || row['state'] !== 'in_force' || Number(row['version']) !== u.version) return false;
  if (!isSeenIn(r, run, u.item)) return false;
  const choice = choiceOf(r, row);
  return needsAlways ? choice === 'always' : choice !== 'never';
}
