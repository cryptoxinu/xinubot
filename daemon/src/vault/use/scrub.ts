import type { Helper } from '../../helper/client.ts';
import type { ToolResult } from '../../tools/types.ts';

type Content = ToolResult['content'];

/** Below the longest line that Xinu Host takes. */
const MAX_BYTES = 3_500_000;
const MAX_TEXTS = 500;

export const HELD_BACK =
  '[held back: a login of the owner was used in this work, and Xinu Host could not look for it in this result. What was done stands; do not do it again.]';
export const NO_PICTURE =
  '[a picture is held back, as a login of the owner was used in this work: read the page as text]';

/** What a run reads after it was given something out of the vault (R-319). Xinu Host alone knows what to look for. */
export async function scrubbed(helper: Helper | null, root: string, content: Content): Promise<Content> {
  const shown = content.map((b) => (b.type === 'text' ? b : { type: 'text' as const, text: NO_PICTURE }));
  const texts = shown.map((b) => b.text);
  if (texts.length === 0) return shown;
  const held: Content = [{ type: 'text', text: HELD_BACK }];
  const isLong = texts.length > MAX_TEXTS || Buffer.byteLength(JSON.stringify(texts)) > MAX_BYTES;
  if (helper === null || isLong) return held;
  let clean: string[];
  try {
    ({ texts: clean } = await helper.call('vault.scrub', { run: root, texts }));
  } catch {
    // It does not answer, or was started again and knows nothing of this work any more.
    return held;
  }
  return clean.length === texts.length ? clean.map((text) => ({ type: 'text', text })) : held;
}
