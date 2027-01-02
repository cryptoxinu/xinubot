import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { type Blueprint, blueprintJson, readBlueprint, unfit } from './blueprint.ts';

/** What an app on another device opens by. The whole bot stands behind it, so nothing is kept anywhere for it. */
export const LINK = 'xinu://share/bot/';
/** The same for a browser. What stands behind the `#` is never sent to the server of the page. */
const WEB_LINK = 'https://xinu.bot/share#bot=';
/**
 * Whether a link for a browser is given out. On since 2027-01-01 by the owner's decision. It is only safe while the
 * owner holds that domain and its page hands the link on to the app without reading it: whoever else holds the domain
 * could read each bot that is shared. One that comes in is read in any case, as nothing is fetched for it.
 */
export const WEB_LINKS: { open: boolean } = { open: true };

/** The second scheme is the older one of the apps. */
const FORM = /(?:xinu(?:bot)?:\/\/share\/bot\/|https:\/\/xinu\.bot\/share\/?#bot=)([A-Za-z0-9_-]+)/gi;

const KB = 1024;
/** Of a link: its signs, what they unpack to, and how many times larger that may be. Text gets about 4 times smaller. */
const MOST_SIGNS = 32 * KB;
const MOST_BYTES = 64 * KB;
const MOST_RATIO = 50;
/** Of a file, which is not packed. The route takes no longer text. */
export const MOST_FILE = 400_000;
const FILE_KIND = 'xinu-bot';
export const FILE_FORM = '.xinubot';

/** The first byte of the payload: how the rest is packed. */
const PACKED = 1;
const SUM = 16;
/** It finds a link that was cut or changed on its way. It says nothing of who made it. */
const sumOf = (body: Uint8Array): Buffer =>
  Buffer.from(sha256Hex(Buffer.concat([Buffer.from('xinu-shared-bot-1\0'), body])), 'hex').subarray(0, SUM);

/** The signs of a link, or null for a text that is too large for one. */
export function pack(text: string): string | null {
  const plain = Buffer.from(text);
  const body = deflateRawSync(plain, { level: 9 });
  const signs = Buffer.concat([Buffer.from([PACKED]), sumOf(body), body]).toString('base64url');
  const fits =
    plain.length <= MOST_BYTES && signs.length <= MOST_SIGNS && plain.length <= body.length * MOST_RATIO;
  return fits ? signs : null;
}

/** Nothing is unpacked before its length and its sum are right, and never more than the limit. */
export function unpack(signs: string): string {
  if (signs.length > MOST_SIGNS) unfit('too_large', 'this link is too long');
  const whole = Buffer.from(signs, 'base64url');
  const damaged = (): never => unfit('damaged', 'this link is not whole. Ask for it again');
  if (whole.length <= 1 + SUM || whole.toString('base64url') !== signs) damaged();
  if (whole[0] !== PACKED)
    unfit('newer', 'this bot was shared by another version of Xinu Bot. Update to add it');
  const body = whole.subarray(1 + SUM);
  if (!sumOf(body).equals(whole.subarray(1, 1 + SUM))) damaged();
  let plain: Buffer;
  try {
    plain = inflateRawSync(body, { maxOutputLength: Math.min(MOST_BYTES, body.length * MOST_RATIO) });
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
      ? unfit('too_large', 'what this link holds is too large')
      : damaged();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain);
  } catch {
    return damaged();
  }
}

export interface Shared {
  /** Missing for a bot that is too large for one. */
  link?: string;
  webLink?: string;
  file: string;
  fileName: string;
}
export function shared(bot: Blueprint): Shared {
  const json = blueprintJson(bot);
  const signs = pack(JSON.stringify(json));
  const sum = sha256Hex(canonicalJson(json));
  const file = `${JSON.stringify({ kind: FILE_KIND, v: bot.v, sum, bot: json }, null, 2)}\n`;
  if (file.length > MOST_FILE)
    throw new XinuError('invalid_argument', 'this bot is too large to share', { reason: 'too_large' });
  return {
    ...(signs === null ? {} : { link: LINK + signs }),
    ...(signs === null || !WEB_LINKS.open ? {} : { webLink: WEB_LINK + signs }),
    ...{ file, fileName: `${fileStem(bot.name)}${FILE_FORM}` },
  };
}
const fileStem = (name: string): string =>
  name
    .replaceAll(/[^\p{L}\p{N}\p{M} _-]+/gu, '')
    .replaceAll(/\s+/g, ' ')
    .trim() || 'Shared bot';

/** A link, a message that holds one, or what a file holds. */
export function readShared(text: string): { bot: Blueprint; foreign: string[] } {
  if (text.length > MOST_FILE) unfit('too_large', 'this is too large for a shared bot');
  const plain = text.replace(/^\ufeff/, '').trim();
  return plain.startsWith('{') ? ofFile(plain) : readBlueprint(parsed(unpack(signsIn(plain))));
}

function signsIn(text: string): string {
  const all = new Set([...text.matchAll(FORM)].map(([, signs = '']) => signs));
  const [signs] = all;
  if (signs === undefined) return unfit('no_link', 'there is no link to a shared bot in this');
  // Which of them was meant is not guessed.
  return all.size > 1
    ? unfit('many_links', 'there is more than one shared bot in this. Take one link')
    : signs;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return unfit('damaged', 'this shared bot is not whole. Ask for it again');
  }
}

const FILE_KEYS = 'bot,kind,sum,v';
function ofFile(text: string): { bot: Blueprint; foreign: string[] } {
  const file = parsed(text) as JsonObject;
  if (file['kind'] !== FILE_KIND || Object.keys(file).sort().join() !== FILE_KEYS)
    return unfit('malformed', 'this file is no shared bot');
  const bot = file['bot'] as Json;
  // First its form, which also says that it is not too deep for what comes next.
  const read = readBlueprint(bot);
  if (file['v'] !== read.bot.v) return unfit('malformed', 'this file is no shared bot');
  return sha256Hex(canonicalJson(bot)) === file['sum']
    ? read
    : unfit('damaged', 'this file was changed after it was saved. Ask for it again');
}
