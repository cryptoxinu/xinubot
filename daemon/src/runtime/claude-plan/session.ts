/**
 * The child session's readiness checks, split out of `runtime.ts` (round-B N26). The real program (measured,
 * spike/L39) sends NOTHING until the first user message and only then emits the `init` system frame — up to 45 seconds
 * later — so the runtime pushes the message first and `readInit` waits for that frame under a start-up deadline (LN-2,
 * A5). `checkInit` is the full check — a subscription login, the connected Xinu server, the requested model, the pinned
 * program version and exactly Xinu's tool list — and runs again on every later `init` frame so a mid-session change of
 * any of them breaks the session (LN-12). `verifyInit` is its throwing wrapper used at start-up.
 */
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { SdkInitMessage, SdkMessage } from './transport.ts';

const DEFAULT_STARTUP_MS = 60_000;

/**
 * A start-up deadline: a promise that rejects after `startupMs` with the same `unsupported` reason the init wait uses,
 * plus a `cancel` to clear the timer once the awaited work settles first. Shared by the init-frame wait and the
 * `initializationResult()` wait, so neither is ever awaited forever (A5, LN-24).
 */
export function startupDeadline(
  clock: Clock,
  startupMs: number | undefined,
): { promise: Promise<never>; cancel: () => void } {
  const ms = startupMs ?? DEFAULT_STARTUP_MS;
  let cancel: () => void = () => undefined;
  const promise = new Promise<never>((_, reject) => {
    const timer = clock.setTimer(ms, () =>
      // `startTimeout` marks this as a hung start, not a lockdown failure: the runtime treats it as a brief limit and
      // hands the turn to the owner's next model rather than retrying the same silent child every start (LN-33).
      reject(
        new XinuError('unsupported', 'the runtime did not become ready in time', { startTimeout: true }),
      ),
    );
    cancel = (): void => timer.cancel();
  });
  return { promise, cancel };
}

/** Wait for the SDK's `init` frame, or give up after `startupMs` so a session that never becomes ready is not awaited forever (A5). */
export async function readInit(
  iterator: AsyncIterator<SdkMessage>,
  clock: Clock,
  startupMs: number | undefined,
): Promise<SdkInitMessage> {
  const { promise: deadline, cancel: cancelTimer } = startupDeadline(clock, startupMs);
  try {
    for (;;) {
      const step = await Promise.race([iterator.next(), deadline]);
      // The child exited before it was ready. Hold the sign-in briefly and hand on to the next model, like a hung start
      // (`startTimeout`), rather than dead-ending the owner's message on a bare start failure with no next model (LN-33).
      if (step.done === true)
        throw new XinuError('unsupported', 'the runtime ended before it was ready', { startTimeout: true });
      const msg = step.value;
      if (msg.type === 'result') {
        // A reached-limit result (HTTP 429) before `init`: surface it as a held plan limit so the next model answers,
        // not a plain error that repeats the same child on every message (LN-33). Any other early result is a start
        // that failed, held briefly like a hung start.
        if (msg.is_error === true && msg.api_error_status === 429)
          throw new XinuError('unsupported', 'the plan limit was reached before the runtime became ready', {
            planLimitFrame: true,
          });
        throw new XinuError('unsupported', 'the runtime produced a result before it was ready', {
          startTimeout: true,
        });
      }
      // A reached-limit frame can arrive before the first `init` frame; without this it would be dropped and the start
      // would only end by the deadline (LN-33). Surface it as a limit the caller holds the sign-in on, carrying the
      // reset when the frame gives one, so the next model answers.
      if (msg.type === 'rate_limit_event') {
        const info = msg.rate_limit_info;
        // Paid overage before `init`: the plan would spend real dollars. Without this the frame is dropped and the
        // start only ends on the deadline, with the plan never paused. Surface it so the caller lapses the signed
        // plan-only billing and hands on to the next model, as the post-init overage path does (LN-45).
        if (info.isUsingOverage === true || info.overageInUse === true)
          throw new XinuError(
            'provider_not_allowed',
            'paid overage is in use before the runtime became ready, so the plan could spend real dollars',
            { planPaidUse: true },
          );
        if (info.status === 'rejected' || info.errorCode === 'credits_required')
          throw new XinuError('unsupported', 'the plan limit was reached before the runtime became ready', {
            planLimitFrame: true,
            // A bought-credits requirement is paid use: pause the plan (lapse billing), not merely hold it briefly, so
            // it is not retried until the owner signs the plan question anew, as the post-init path does (LN-45).
            ...(info.errorCode === 'credits_required' ? { planPaidUse: true } : {}),
            ...(info.resetsAt === undefined ? {} : { resetsAt: info.resetsAt }),
          });
      }
      // A `rate_limit` error carried on an assistant frame before `init` is a reached limit too (LN-33).
      if (msg.type === 'assistant' && msg.error === 'rate_limit')
        throw new XinuError('unsupported', 'the plan limit was reached before the runtime became ready', {
          planLimitFrame: true,
        });
      if (msg.type === 'system' && msg.subtype === 'init') return msg;
    }
  } finally {
    cancelTimer();
  }
}

/** What the session is held to. `programVersion`, when given, pins the Claude Code version the init frame must report. */
export interface InitExpectation {
  expected: ReadonlySet<string>;
  model: string;
  programVersion?: string | undefined;
}

/**
 * The full check of an `init` frame: a plan login (not an API key), the connected Xinu server, the requested model, the
 * pinned program version when one is pinned, and exactly Xinu's tool list. Returns a plain reason on the first failure,
 * or null when it passes. Pure; it reads no runtime state, so the start-up path and the mid-session path share it.
 */
export function checkInit(init: SdkInitMessage, want: InitExpectation): string | null {
  if (init.apiKeySource !== 'none') return 'claude-plan requires a subscription login, not an API key';
  const xinu = init.mcp_servers.find((s) => s.name === 'xinu');
  if (xinu?.status !== 'connected') return 'the Xinu tool server did not connect';
  const stranger = init.mcp_servers.find((s) => s.name !== 'xinu');
  if (stranger !== undefined)
    return `the runtime exposed a second tool server, ${stranger.name}, besides Xinu’s`;
  if (init.model !== want.model) return `the runtime chose ${init.model}, not the requested ${want.model}`;
  if (
    want.programVersion !== undefined &&
    init.claude_code_version !== undefined &&
    init.claude_code_version !== want.programVersion
  )
    return `the runtime is Claude Code ${init.claude_code_version}, not the pinned ${want.programVersion}`;
  const got = new Set(init.tools);
  const extra = init.tools.filter((t) => !want.expected.has(t));
  const missing = [...want.expected].filter((t) => !got.has(t));
  if (extra.length > 0 || missing.length > 0) return 'the runtime exposed a tool list other than Xinu’s';
  return null;
}

/** The throwing form of `checkInit`, used at start-up where a failure closes the child and ends the turn. */
export function verifyInit(init: SdkInitMessage, want: InitExpectation, log: Logger): void {
  const reason = checkInit(init, want);
  if (reason === null) return;
  const toolList = /tool list/.test(reason);
  if (toolList) {
    const got = new Set(init.tools);
    log.error('claude_plan.toollist', new XinuError('tool_failed', 'tool list mismatch'), {
      extra: init.tools.filter((t) => !want.expected.has(t)).join(','),
      missing: [...want.expected].filter((t) => !got.has(t)).join(','),
    });
    throw new XinuError('tool_failed', reason);
  }
  throw new XinuError('unsupported', reason);
}
