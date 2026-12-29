import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { signedInAt } from '../installation/payer.ts';
import { signedItem } from '../policy/signed-items.ts';
import { endPlanLeavesIn, grantPlanLeaveIn } from '../runtime/plan-leaves.ts';
import type { Tx } from '../store/index.ts';
import type { Profiles } from './profiles.ts';

const object = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
export function currentLeave(r: Reader, account: string): { id: string | null; turns: number } {
  const row = r
    .prepare(
      `SELECT id, turns_a_day FROM plan_leaves WHERE account_id = ? AND work = 'all'
    AND mandate_id IS NULL AND ended_at IS NULL ORDER BY rowid DESC LIMIT 1`,
    )
    .get([account]);
  return row === undefined
    ? { id: null, turns: 0 }
    : { id: String(row['id']), turns: Number(row['turns_a_day']) };
}

type Item = { key: string; value: Json };
const field = (value: unknown) => (object(value) ? value['planLeave'] : undefined);

// Provider entries are copied when a model is chosen. A copied permission is never a new grant.
function change(item: Item, before: unknown) {
  const next = field(item.value);
  if (next === undefined || canonicalJson(next) === canonicalJson(field(before) ?? null)) return null;
  if (
    !object(next) ||
    typeof next['account'] !== 'string' ||
    typeof next['turns'] !== 'number' ||
    !Number.isSafeInteger(next['turns']) ||
    next['turns'] < 0 ||
    next['turns'] > 10000
  )
    throw new XinuError('invalid_argument', 'Choose the plan and the daily number of turns again.');
  return { account: next['account'], turns: next['turns'], signed: next };
}

export function planWords(r: Reader, item: Item, profiles: Profiles, hosted: boolean): string[] {
  const next = change(item, signedItem(r, 'provider_entry', item.key));
  if (next === null) return [];
  const { account, turns, signed } = next;
  const p = profiles.read().profiles.find((x) => x.profile === account);
  if (
    hosted ||
    p?.kind !== 'plan_login' ||
    !item.key.endsWith('/' + p.provider) ||
    signed['rev'] !== p.rev ||
    signed['since'] !== signedInAt(r, account) ||
    signed['previous'] !== currentLeave(r, account).id ||
    signed['runtime'] !== p.runtime ||
    (turns > 0 && (p.signInLost || p.paused))
  )
    throw new XinuError('invalid_argument', 'Check the plan sign-in and choose again.');
  const name = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Google' }[p.runtime];
  const who = String(
    r.prepare('SELECT label FROM accounts WHERE id = ?').get([account])?.['label'] ?? account,
  );
  if (turns === 0) return [`End the permission for all unattended work on ${name} (${who}, ${account}).`];
  return [
    `Allow all my unattended work, including noticing, up to ${turns} turns a day on ${name} (${who}, ${account}).`,
    ...(p.runtime === 'antigravity'
      ? [
          'Google allows this through its own program, but may suspend Antigravity access if it finds a breach.',
        ]
      : []),
  ];
}

export function applyPlanWork(
  t: Tx,
  items: readonly Item[],
  before: ReadonlyMap<string, Json>,
  now: number,
): void {
  for (const item of items) {
    const next = change(item, before.get(item.key));
    if (next === null) continue;
    const { account, turns } = next;
    if (currentLeave(t, account).id !== next.signed['previous'])
      throw new XinuError('invalid_argument', 'Choose the plan again.');
    endPlanLeavesIn(t, { account, work: 'all', by: 'owner', now });
    if (turns > 0) grantPlanLeaveIn(t, { account, work: 'all', turnsPerDay: turns }, now);
  }
}
