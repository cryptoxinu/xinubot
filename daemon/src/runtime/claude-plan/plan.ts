/**
 * The subscription-specific settings the module derives per turn, and the identity it keeps so a live child session is
 * reused only while it still holds exactly the history up to this turn (R-147, ruling 1). The canonical history in the
 * daemon is the one truth; the child's session is a cache of it, and `SessionState` is how "exactly" is checked, not
 * assumed: any difference in the last step told, the prefix, the model, the profile or the tool list ends the session.
 */

import type { ModelEffort } from '@xinu/proto';

/** What a child session is opened with. Derived from the real `SessionSpec` (chain, prefix) plus the login config. */
export interface PlanSpec {
  effort?: ModelEffort;
  /** The provider-qualified model id the resolver chose (`chain[0].model`). */
  model: string;
  /** The sign-in this turn goes through: `chain[0].profile`, or the bare provider when none is named. */
  profile: string;
  /** The frozen Xinu prefix rendered to one string; Claude Code's own system prompt is replaced by it. */
  systemPrompt: string;
  /** The login settings folder for this profile. No secret is in it; Claude Code owns the login there. */
  loginDir: string;
  /** The child's empty working folder. */
  workDir: string;
}

/** The identity a live child session must still match to be reused for the next turn (ruling 1a). */
export interface SessionState {
  effort?: ModelEffort;
  threadId: string;
  /** The id of the newest model step the child has been told; null before the first turn is kept. */
  lastStepTold: string | null;
  /** `prefix.sha256`. */
  prefixDigest: string;
  model: string;
  profile: string;
  /** The exact `mcp__xinu__*` tool names the child was opened with. */
  tools: string[];
}

/** Whether two session identities are the same thread, prefix, model, profile and tool list (order ignored). */
export function sameSession(a: SessionState, b: SessionState): boolean {
  if (a.threadId !== b.threadId || a.effort !== b.effort) return false;
  if (a.prefixDigest !== b.prefixDigest || a.model !== b.model || a.profile !== b.profile) return false;
  if (a.tools.length !== b.tools.length) return false;
  const want = new Set(a.tools);
  return b.tools.every((t) => want.has(t));
}
