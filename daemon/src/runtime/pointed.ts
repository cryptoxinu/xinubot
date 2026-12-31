import type { AttachmentBlock } from '@xinu/proto';
import { SCREEN_SIZE } from '../desk/guest-node.ts';
import { isOwnMac } from '../desk/own-mac.ts';

const percent = (part: number): string => `${Math.round(part * 100)}%`;

/**
 * Where the owner points in a picture that they sent (R-681). Code says it from numbers alone, so it is no word of the picture;
 * what is written at that place is still content. For a computer it is also said where that is on its screen now, as the
 * picture is only what stood there when they pointed.
 */
export function pointedAt({ point }: AttachmentBlock): string | null {
  if (point === undefined) return null;
  const { x, y, computer } = point;
  const place = `: in the picture above the owner points at one place, ${percent(x)} of its width from the left and ${percent(y)} of its height from the top. When they say "this", "that" or "here", they mean what is there.`;
  if (computer === undefined) return place;
  const shows = `${place} The picture is the screen of the computer ${computer} at that moment.`;
  if (!isOwnMac(computer)) return shows;
  const at = { x: Math.round(x * SCREEN_SIZE.width), y: Math.round(y * SCREEN_SIZE.height) };
  return `${shows} It is your own Mac, and the place is ${JSON.stringify(at)} on its screen: when they want something done there, look first at what lies there now.`;
}
