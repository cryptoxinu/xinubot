import type { Json } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Parts } from '../../scheduler/parts.ts';
import { judge } from '../../scheduler/right.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import { leavesOf } from '../../scheduler/triggers/kinds.ts';
import { type GitHubEventWatch, githubParams } from './source.ts';
import type { GitHubWatch } from './watcher.ts';

const same = (a: unknown, b: unknown): boolean => canonicalJson(a as Json) === canonicalJson(b as Json);

/**
 * What the owner signed for this very watch, read from the version in force and never from the watch itself. Null when
 * it may not run now, or when any part of the watch is of another version, automation or group member.
 */
export function githubApproval(p: Parts, r: Reader, w: GitHubEventWatch): GitHubWatch | null {
  const s = findAutomation(r, w);
  if (s === null || s.approvedVersion === null || s.authority?.by !== 'signed' || s.space !== w.space)
    return null;
  const j = judge(p, r, s);
  if (!j.ok) return null;
  const leaf = leavesOf(j.a.trigger)[w.member];
  if (leaf?.kind !== 'event_source' || !same(leaf, w.trigger) || !same(j.a, w.a)) return null;
  try {
    const { account, what, selection, everyonesChecks } = githubParams(leaf);
    const { ownerId, repos } = selection;
    return {
      ...{ account, space: s.space, owner: { id: ownerId }, repos, what },
      ...(everyonesChecks ? { everyonesChecks } : {}),
    };
  } catch (error) {
    if (error instanceof XinuError) return null;
    throw error;
  }
}
