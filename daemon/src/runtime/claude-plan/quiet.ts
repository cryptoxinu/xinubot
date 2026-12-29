import type { Bill } from '../../models/types.ts';
import type { QuietRequest } from '../types.ts';
import { admit } from './admission.ts';
import { toolGate } from './gate.ts';
import { mapUsage } from './reader.ts';
import type { RuntimeDeps, SessionTerms } from './runtime.ts';
import { verifyInit } from './session.ts';
import type { SdkMessage, SdkUserMessage, SubscriptionSession } from './transport.ts';

type Open = (
  terms: SessionTerms,
) => Promise<{ session: SubscriptionSession; iterator: AsyncIterator<SdkMessage> }>;

/** Noticing asks once, without a transcript, tools, or authority from the mail being read. */
export async function quietAnswer(q: QuietRequest, deps: RuntimeDeps, open: Open): Promise<string | null> {
  const { signal, ref, runId, stepId, policy } = q;
  const { profile, provider, model } = ref;
  const leaves = deps.planLeaves;
  if (leaves === undefined || profile === undefined || signal.aborted || !q.available()) return null;
  const held = leaves.reserve({ runId, stepId, attempt: 0, account: profile, attended: false });
  if ('refused' in held) return null;
  const key = { provider, profile };
  const fits = () =>
    !signal.aborted &&
    q.available() &&
    admit({ ownersTurn: false, turn: { ok: true }, provider, refs: [ref], policy }, deps.admit).ok;
  const expected = new Set<string>();
  let sent = false;
  let blocked = false;
  let ticket: string | undefined;
  let bill: Bill | null = null;
  const stopped = Promise.withResolvers<null>();
  const stop = () => stopped.resolve(null);
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (!fits()) return null;
    ticket = await q.budget.before({
      ref,
      attempt: 0,
      requestBytes: Buffer.byteLength(q.body),
      worstCaseMicro: 0,
      priceVersion: 0,
    });
    if (!fits()) return null;
    const { session, iterator } = await open({
      server: { name: 'xinu', version: '1', tools: [], alwaysLoad: true },
      maxTurns: 1,
      canUseTool: toolGate({
        expected,
        onBypass: () => {
          blocked = true;
          stop();
        },
      }),
    });
    const mark = (): boolean => {
      if (sent || blocked || !fits() || !('ok' in leaves.send(held.turn.id, profile))) {
        stop();
        return false;
      }
      sent = true;
      return true;
    };
    const message: SdkUserMessage = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: q.body }] },
    };
    if (session.gatesSend === true) session.push(message, mark);
    else if (mark()) session.push(message);
    let ready = false;
    let text = '';
    let full = '';
    while (!signal.aborted && !blocked) {
      const step = await Promise.race([iterator.next(), stopped.promise]);
      if (step === null || step.done === true) return null;
      const m = step.value;
      if (m.type === 'system' && m.subtype === 'init') {
        verifyInit(
          m,
          {
            expected,
            model,
            ...(deps.programVersion === undefined ? {} : { programVersion: deps.programVersion }),
          },
          deps.log,
        );
        ready = true;
      } else if (m.type === 'rate_limit_event') {
        const info = m.rate_limit_info;
        if (
          info.overageEnabled ||
          info.isUsingOverage ||
          info.overageInUse ||
          info.errorCode === 'credits_required'
        ) {
          deps.reportBillingLapsed?.(key, 'paid use on the plan', 'vendor');
          leaves.end(profile, 'vendor');
          return null;
        }
        if (info.status === 'rejected') {
          deps.reportLimit(key, info.resetsAt);
          return null;
        }
      } else if (m.type === 'assistant') {
        if (m.error === 'authentication_failed') deps.reportSignInLost(key, 'The plan needs a new sign-in.');
        if (m.error !== undefined || m.message.content.some((c) => c.type !== 'text')) return null;
        full = m.message.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
      } else if (m.type === 'stream_event') text += m.event.delta?.text ?? '';
      else if (m.type === 'result') {
        bill = { usage: mapUsage(m), costMicro: 0, estimated: m.usage === undefined };
        if (m.api_error_status === 401) deps.reportSignInLost(key, 'The plan needs a new sign-in.');
        if (m.api_error_status === 429) deps.reportLimit(key, undefined);
        if (
          !ready ||
          !sent ||
          blocked ||
          signal.aborted ||
          m.subtype !== 'success' ||
          m.is_error === true ||
          m.stop_reason === 'refusal'
        )
          return null;
        return full || text || m.result || null;
      }
      if (full.length + text.length > 100000) return null;
    }
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    if (sent) leaves.settle(held.turn.id);
    else leaves.release(held.turn.id);
    if (ticket !== undefined) await q.budget.after(ticket, bill);
  }
}
