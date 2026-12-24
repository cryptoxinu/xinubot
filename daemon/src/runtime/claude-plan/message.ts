/**
 * Builds the one user message pushed to the child for a turn, split out of `runtime.ts` (round-B N26). It carries, in
 * order: the handover record (first turn of a session only), a line for each call the owner has just approved (N2), and
 * the owner's own input — text redacted at the provider boundary, a picture read from its blob or, when it cannot be,
 * replaced by a plain note so no picture is dropped in silence (N12). Nothing here reads runtime state.
 */
import type { Logger } from '../../log.ts';
import type { Redactor } from '../../ports.ts';
import type { Resumed } from '../../tools/types.ts';
import { type Entry, inWords, plainText } from '../history.ts';
import type { SdkUserMessage } from './transport.ts';

export interface MessageDeps {
  redactor: Redactor;
  log: Logger;
  /** Reads an image blob's bytes as base64 for the SDK; absent, or null, means the picture cannot be passed (N12). */
  image: ((blob: string, mediaType: string) => Promise<{ base64: string } | null>) | undefined;
}

export async function buildUserMessage(
  deps: MessageDeps,
  o: { handover: string | null; input: readonly Entry[]; resumed: readonly Resumed[]; runId: string },
): Promise<SdkUserMessage> {
  const content: SdkUserMessage['message']['content'] = [];
  const redact = (s: string): string => deps.redactor.redact(s, 'provider').text;
  if (o.handover !== null) content.push({ type: 'text', text: redact(o.handover) });
  // Tell the child what became of a call it was told was waiting: the owner has answered and the action has run.
  for (const r of o.resumed) {
    if (r.result.wait !== undefined) continue;
    const text = plainText(r.result.content) || '(the action is done)';
    content.push({
      type: 'text',
      text: redact(`[a tool you asked for has now run (${r.callId}): ${text}]`),
    });
  }
  for (const e of o.input) {
    for (const p of e.parts) {
      const b = inWords(p);
      if (b.type === 'text') {
        if (b.text.trim() !== '') content.push({ type: 'text', text: redact(b.text) });
      } else if (b.type === 'image') {
        const img = deps.image === undefined ? null : await deps.image(b.blob, b.mediaType);
        if (img !== null)
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: b.mediaType, data: img.base64 },
          });
        else {
          // Never drop a picture in silence (N12): tell the reader it was left out, and record why.
          deps.log.info('claude_plan.picture_omitted', { run: o.runId, media: b.mediaType });
          content.push({ type: 'text', text: '[a picture the owner attached could not be included here]' });
        }
      }
    }
  }
  if (content.length === 0) content.push({ type: 'text', text: '(no message)' });
  return { type: 'user', message: { role: 'user', content } };
}
