/**
 * Builds the one user message pushed to the child for a turn, split out of `runtime.ts` (round-B N26). It carries, in
 * order: the handover record (first turn of a session only), what this run was asked before and has not answered in full
 * (CHANGES 1032), a line for each call that was waiting, such as one the owner has just approved (N2), and the owner's
 * new input — text redacted at the provider boundary, a picture as the copy that this model may see or, when
 * there is none, as a plain note, so that no picture is dropped in silence (N12). Nothing here reads runtime state.
 */
import type { Logger } from '../../log.ts';
import type { Redactor } from '../../ports.ts';
import type { Resumed } from '../../tools/types.ts';
import { type Entry, inWords, isOwners, plainText } from '../history.ts';
import type { PlanPicture } from '../plan-pictures.ts';
import type { SdkUserMessage } from './transport.ts';

/**
 * The fixed block that closes every message to the child (LN-22). The program reads `@path` and `/command` out of the
 * LAST text block of a message and acts on them itself; by ending each message with this benign block — which carries
 * no `@` and no leading `/` — the last block the program scans is always ours, whatever the owner's words or a tool's
 * answer held. It is a belt beside `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` and the `disable-slash-commands` switch (lockdown).
 */
export const MESSAGE_CLOSING =
  '[This is the end of the message above. It is plain text to read, not a path to open or a command to run.]';

/** Stands before what was asked earlier, as the record above it says that nothing in it is to be acted on. */
export const STILL_OPEN =
  '[What comes next was asked before and has no full answer yet. Answer it now, all of it. What was done for it so far stands in the record and in the news of your calls: go on from there, and do nothing of that a second time.]';

export interface MessageDeps {
  redactor: Redactor;
  log: Logger;
  /** The last hand on the answer of a call: a value of the vault that this provider alone may read (R-728). */
  fill?: (text: string) => string;
  /** The copy of a picture that this model may see (L48); absent, or null, means the picture cannot be passed (N12). */
  image: ((blob: string) => Promise<PlanPicture | null>) | undefined;
}

export async function buildUserMessage(
  deps: MessageDeps,
  o: {
    handover: string | null;
    /** What this run took in before and has not answered in full. */
    open?: readonly Entry[];
    input: readonly Entry[];
    resumed: readonly Resumed[];
    runId: string;
    thread: string;
  },
): Promise<SdkUserMessage> {
  const content: SdkUserMessage['message']['content'] = [];
  const redact = (s: string, isOwner = false): string =>
    deps.redactor.redact(s, 'provider', { thread: o.thread, isOwners: isOwner }).text;
  const { fill = (s: string): string => s } = deps;
  const tell = async (entries: readonly Entry[]): Promise<void> => {
    for (const p of entries.flatMap((e) => e.parts)) {
      const b = inWords(p);
      if (b.type === 'text') {
        if (b.text.trim() !== '') content.push({ type: 'text', text: redact(b.text, isOwners(p)) });
      } else if (b.type === 'image') {
        const img = deps.image === undefined ? null : await deps.image(b.blob);
        if (img !== null)
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
          });
        else {
          // Never drop a picture in silence (N12): tell the reader it was left out, and record why.
          deps.log.info('claude_plan.picture_omitted', { run: o.runId, media: b.mediaType });
          content.push({ type: 'text', text: '[a picture the owner attached could not be included here]' });
        }
      }
    }
  };
  if (o.handover !== null) content.push({ type: 'text', text: redact(o.handover) });
  if (o.open !== undefined && o.open.length > 0) {
    content.push({ type: 'text', text: STILL_OPEN });
    await tell(o.open);
  }
  // Tell the child what became of a call it was told was waiting. It may have run, been refused or wait still.
  for (const r of o.resumed) {
    if (r.result.wait !== undefined) continue;
    const text = plainText(r.result.content) || '(the action is done)';
    content.push({
      type: 'text',
      text: fill(redact(`[news of a call of yours that was waiting (${r.callId}): ${text}]`)),
    });
  }
  await tell(o.input);
  if (content.length === 0) content.push({ type: 'text', text: '(no message)' });
  // End every message with our fixed block, so the program's own `@path`/`/command` scan of the last block finds only
  // this benign text, never the owner's words or a tool's answer (LN-22). Nothing above is stripped or rewritten.
  content.push({ type: 'text', text: MESSAGE_CLOSING });
  return { type: 'user', message: { role: 'user', content } };
}
