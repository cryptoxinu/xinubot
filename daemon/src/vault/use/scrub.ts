import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { ToolResult } from '../../tools/types.ts';

type Content = ToolResult['content'];

/** Below the longest line that Xinu Host takes. */
const MAX_BYTES = 3_500_000;
const MAX_TEXTS = 500;

export const HELD_BACK =
  '[held back: a login of the owner was used in this work, and Xinu Host could not look for it in this result. What was done stands; do not do it again.]';
/** Of a login under "Ask me", which only the owner can open once more. */
export const LOST =
  '[held back: a login of the owner was used in this work, and Xinu Host was started again since, so it cannot look for that login any more. Nothing more can be read in this work. What was done stands; do not do it again. End your turn and say so: when the owner writes the next time, you can read again.]';
export const NO_PICTURE =
  '[a picture is held back, as a login of the owner was used in this work: read the page as text]';

const only = (text: string): Content => [{ type: 'text', text }];
export const heldBack = (content: Content, text = HELD_BACK): Content =>
  content.length === 0 ? content : only(text);

/**
 * What a run reads after it was given something out of the vault (R-319). Xinu Host alone knows what to look for. Null: it
 * was started again since and knows nothing of this work any more.
 */
export async function scrubbed(
  helper: Helper | null,
  root: string,
  content: Content,
): Promise<Content | null> {
  const shown = content.map((b) => (b.type === 'text' ? b : { type: 'text' as const, text: NO_PICTURE }));
  const texts = shown.map((b) => b.text);
  if (texts.length === 0) return shown;
  const isLong = texts.length > MAX_TEXTS || Buffer.byteLength(JSON.stringify(texts)) > MAX_BYTES;
  if (helper === null || isLong) return only(HELD_BACK);
  let clean: string[];
  try {
    ({ texts: clean } = await helper.call('vault.scrub', { run: root, texts }));
  } catch (e) {
    return isUnknown(e) ? null : only(HELD_BACK);
  }
  return clean.length === texts.length ? clean.map((text) => ({ type: 'text', text })) : only(HELD_BACK);
}
export const isUnknown = (e: unknown): boolean => e instanceof XinuError && e.code === 'not_found';
