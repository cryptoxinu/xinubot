import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import { siteKey } from '../policy/named-sites.ts';
import type { Tx } from '../store/index.ts';
import { keepsLogin } from '../vault/items.ts';
import { isSiteOfOwner } from '../web/address-record.ts';

export interface NewSite {
  space: string;
  /** As `URL.origin` gives it. */
  origin: string;
  /** The run that needs it. What the owner wrote there, and who began it, is the proof. */
  runId: string;
}

/**
 * The connection for a site that the owner named, or whose login he keeps, made without a question (R-498). It gives
 * nobody a session: that begins when the owner signs in. Null: neither holds, and then only the owner can add it.
 */
export function ensureSite(
  t: Tx,
  { space, origin, runId }: NewSite,
  o: { at: number; newId: ReturnType<typeof idMaker> },
): string | null {
  const run = readRun(t, runId);
  if (run.space !== space) throw new XinuError('policy_blocked', 'this run works in another space');
  const there = t
    .prepare(
      "SELECT id, origin_url, state, config FROM accounts WHERE space = ? AND kind = 'site' ORDER BY id",
    )
    .all([space])
    .find((a) => siteKey(String(a['origin_url'])) === siteKey(origin));
  // Where somebody is signed in, the owner alone says which bot may use it.
  if (there !== undefined && there['state'] !== 'needs_sign_in') return String(there['id']);
  const root = readRun(t, run.rootId);
  const isFromOwner = root.source === 'owner' && root.automation === undefined;
  const isProved =
    isSiteOfOwner(t, run.threadId, origin) ||
    (isFromOwner && keepsLogin(t, { space, bot: run.bot, site: origin }));
  if (!isProved) return there === undefined ? null : String(there['id']);
  if (there !== undefined) {
    const config = JSON.parse(String(there['config'])) as { namedTo?: string[] };
    const namedTo = config.namedTo ?? [];
    if (!namedTo.includes(run.bot))
      t.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([
        JSON.stringify({ ...config, namedTo: [...namedTo, run.bot] }),
        String(there['id']),
      ]);
    return String(there['id']);
  }
  const id = o.newId('acc');
  const { host } = new URL(siteKey(origin));
  const spellings = [`https://${host}`, `https://www.${host}`];
  const config = { origins: spellings.filter((s) => s !== origin), namedTo: [run.bot] };
  t.prepare(
    `INSERT INTO accounts (id, space, kind, label, origin_url, tier, state, paused, binding, generation, rev, config,
       created_at)
     VALUES (?, ?, 'site', ?, ?, 0, 'needs_sign_in', 0, 1, 1, 1, ?, ?)`,
  ).run([id, space, host, origin, JSON.stringify(config), o.at]);
  t.append({ type: 'connection.changed', payload: { accountId: id, rev: 1 } });
  return id;
}
