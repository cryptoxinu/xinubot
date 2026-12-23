/**
 * The per-vendor switch matrix (R-148, behaviour rule 6). Switching between the owner's own sign-ins is automatic only
 * where the vendor's current terms allow it; elsewhere it is a one-tap card the owner confirms. The terms were read on
 * 2026-12-23 and are recorded in R-148 and the L39 brief. This is policy, not a model id, so it is stated here, not
 * read from a vendor.
 */
export type ProfileKind =
  'api_key' | 'claude_plan' | 'openai_siwc' | 'ambient' | 'gemini_api' | 'antigravity';
export interface SwitchEnd {
  provider: string;
  kind: ProfileKind;
}
export type SwitchPolicy = 'automatic' | 'one_tap';

/**
 * Whether a hop from one of the owner's sign-ins to another may happen automatically, or needs a one-tap confirmation.
 * - Antigravity is runtime-only: never an automatic hop (its terms forbid using its tokens outside its runtime).
 * - Claude plan to another Claude plan: the AUP and Consumer Terms make own-account rotation a one-tap, not automatic.
 * - OpenAI "Sign in with ChatGPT" to another SIWC account: SIWC Terms 3.1 bars rotating accounts to bypass limits.
 * - Everything else (API keys, Ambient, plan-to-API, plan-to-another-provider) is automatic.
 */
export function switchPolicy(from: SwitchEnd, to: SwitchEnd): SwitchPolicy {
  if (from.kind === 'antigravity' || to.kind === 'antigravity') return 'one_tap';
  if (from.kind === 'claude_plan' && to.kind === 'claude_plan') return 'one_tap';
  if (from.kind === 'openai_siwc' && to.kind === 'openai_siwc') return 'one_tap';
  return 'automatic';
}
