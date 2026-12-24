/**
 * The child session's readiness checks, split out of `runtime.ts` (round-B N26). `readInit` waits for the SDK's first
 * `init` frame under a start-up deadline; `verifyInit` holds the session to a subscription login, the connected Xinu
 * server, the requested model and exactly Xinu's tool list. Both throw `XinuError`; neither reads runtime state.
 */
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { SdkInitMessage, SdkMessage } from './transport.ts';

const DEFAULT_STARTUP_MS = 10_000;

/** Wait for the SDK's `init` frame, or give up after `startupMs` so a session that never becomes ready is not awaited forever (A5). */
export async function readInit(
  iterator: AsyncIterator<SdkMessage>,
  clock: Clock,
  startupMs: number | undefined,
): Promise<SdkInitMessage> {
  const ms = startupMs ?? DEFAULT_STARTUP_MS;
  let cancelTimer: () => void = () => undefined;
  const deadline = new Promise<never>((_, reject) => {
    const timer = clock.setTimer(ms, () =>
      reject(new XinuError('unsupported', 'the runtime did not become ready in time')),
    );
    cancelTimer = (): void => timer.cancel();
  });
  try {
    for (;;) {
      const step = await Promise.race([iterator.next(), deadline]);
      if (step.done === true)
        throw new XinuError('provider_error', 'the runtime ended before it was ready');
      const msg = step.value;
      if (msg.type === 'result')
        throw new XinuError('provider_error', 'the runtime produced a result before it was ready');
      if (msg.type === 'system' && msg.subtype === 'init') return msg;
    }
  } finally {
    cancelTimer();
  }
}

/** Hold the session to a subscription login, the Xinu server, the requested model and exactly Xinu's tool list. */
export function verifyInit(
  init: SdkInitMessage,
  expected: ReadonlySet<string>,
  requestedModel: string,
  log: Logger,
): void {
  if (init.apiKeySource !== 'none')
    throw new XinuError('unsupported', 'claude-plan requires a subscription login, not an API key');
  const xinu = init.mcp_servers.find((s) => s.name === 'xinu');
  if (xinu?.status !== 'connected')
    throw new XinuError('unsupported', 'the Xinu tool server did not connect');
  if (init.model !== requestedModel)
    throw new XinuError(
      'unsupported',
      `the runtime chose ${init.model}, not the requested ${requestedModel}`,
    );
  const got = new Set(init.tools);
  const extra = init.tools.filter((t) => !expected.has(t));
  const missing = [...expected].filter((t) => !got.has(t));
  if (extra.length > 0 || missing.length > 0) {
    log.error('claude_plan.toollist', new XinuError('tool_failed', 'tool list mismatch'), {
      extra: extra.join(','),
      missing: missing.join(','),
    });
    throw new XinuError('tool_failed', 'the runtime exposed a tool list other than Xinu’s');
  }
}
