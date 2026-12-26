import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { ContentBlock } from '../models/types.ts';
import type { BlobStore } from '../store/index.ts';
import { headOf } from '../tools/cut.ts';
import { isPage, withoutOutward } from '../tools/files/outward.ts';
import { othersFirst } from '../clock.ts';
import { cleanLong } from './clean-long.ts';

/** What the model sees of one answer, what is kept of it as a file, and what is read of it at all (rule 24). */
export const SEEN_CHARS = 12_000;
export const KEPT_BYTES = 5_000_000;
export const READ_BYTES = 20_000_000;
/** A page is gone through as a whole, so a longer one is cut. */
const PAGE_CHARS = 1_000_000;
const MAX_BINARY = 20;
const MAX_PARTS = 500;
const LONGEST_WORD = 10_000;
const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MEDIA_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,64}$/;

export interface ResultParts {
  blobs: BlobStore;
  /** Without secrets. */
  clean: (text: string) => string;
  labels: Labels;
  /** Gets the digest of each file that the answer names in words. */
  files: string[];
  /** Writes a file of the run beside the answer, and gives the path that the file tools know. */
  keep: (name: string, data: Uint8Array) => Promise<string>;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
/** One line of what somebody else calls a thing. */
export const oneLine = (v: Json | undefined, most = 200): string =>
  headOf(
    // Of a whole book nobody needs one line.
    text(v)
      .slice(0, Math.max(LONGEST_WORD, most * 10))
      .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
      .trim(),
    most,
  );

/**
 * The answer of a server as a result of ours. Nothing that it names is opened. A page or a drawing in it is kept without
 * what it would load (S2), and whatever is no text is kept as a file.
 */
export async function contentOf(result: JsonObject, p: ResultParts): Promise<ContentBlock[]> {
  // It has just been read, and each step from here on takes its time as well.
  await othersFirst();
  const all = Array.isArray(result['content']) ? result['content'] : [];
  const given = all.slice(0, MAX_PARTS);
  const texts: string[] = [];
  // Whatever is done with a text takes the longer the longer it is, and nobody is answered meanwhile. So what will not
  // be kept is cut off first.
  let room = KEPT_BYTES;
  let isCut = false;
  const pictures: ContentBlock[] = [];
  let binary = 0;

  async function keepBinary(data: Json | undefined, type: Json | undefined): Promise<void> {
    const mediaType = MEDIA_TYPE.test(text(type).toLowerCase())
      ? text(type).toLowerCase()
      : 'application/octet-stream';
    if ((binary += 1) > MAX_BINARY) return void texts.push('[One more file is left out.]');
    const bytes = Buffer.from(text(data), 'base64');
    if (mediaType === 'image/svg+xml' || mediaType === 'text/html')
      return addText(bytes.toString('utf8'), mediaType);
    if (bytes.byteLength > KEPT_BYTES)
      return void texts.push(`[A file of the type ${mediaType} is larger than 5 MB and was left out.]`);
    const about = { mediaType, origin: 'untrusted' as const, labels: p.labels };
    const { sha256, size } = await p.blobs.put(once(bytes), { ...about, maxBytes: KEPT_BYTES });
    if (PICTURES.has(mediaType)) pictures.push({ type: 'image', blob: sha256, mediaType });
    else {
      p.files.push(sha256);
      texts.push(`[A file of the type ${mediaType}, ${size} bytes, kept as the blob ${sha256}.]`);
    }
  }
  async function addText(whole: string, type = ''): Promise<void> {
    const words = cutAtSpace(whole, room);
    isCut ||= words.length < whole.length;
    room -= words.length;
    if (!isPage(type === 'image/svg+xml' ? '.svg' : type === 'text/html' ? '.html' : '', words))
      return void texts.push(words);
    texts.push(withoutOutward(cutAtSpace(words, PAGE_CHARS)).text);
    await othersFirst();
    if (words.length > PAGE_CHARS) texts.push('[This page is longer than 1 MB and was cut there.]');
  }

  for (const part of given) {
    if (!isObject(part)) continue;
    switch (oneLine(part['type'], 40)) {
      case 'text':
        await addText(text(part['text']));
        break;
      case 'image':
      case 'audio':
        await keepBinary(part['data'], part['mimeType']);
        break;
      case 'resource_link':
        texts.push(`[A link that was not opened: ${oneLine(part['uri'], 500)} ${oneLine(part['name'])}]`);
        break;
      case 'resource': {
        const r = isObject(part['resource']) ? part['resource'] : {};
        if (typeof r['text'] === 'string') await addText(r['text'], text(r['mimeType']));
        else await keepBinary(r['blob'], r['mimeType']);
        break;
      }
      default:
        texts.push('[A part of an unknown kind is left out.]');
    }
  }
  if (all.length > MAX_PARTS) texts.push(`[${all.length - MAX_PARTS} more parts are left out.]`);
  if (texts.length === 0 && pictures.length === 0 && result['structuredContent'] !== undefined)
    await addText(JSON.stringify(result['structuredContent']));
  await othersFirst();
  const whole = await cleanLong(texts.join('\n'), p.clean);
  return [{ type: 'text', text: await fitted(whole, p, isCut) }, ...pictures];
}

/** A short text as it is. A long one is cut at a line break, and the whole of it is a file. `isCut`: there was more. */
export async function fitted(whole: string, p: Pick<ResultParts, 'keep'>, isCut = false): Promise<string> {
  if (whole.length <= SEEN_CHARS) return whole;
  const data = Buffer.from(whole);
  const isLong = data.byteLength > KEPT_BYTES;
  const kept = isLong ? cutBytes(data, KEPT_BYTES) : data;
  const path = await p.keep('answer.txt', kept);
  const more = isLong || isCut ? ' The file is truncated at 5 MB; ask for less to see the rest.' : '';
  return `${cutAtLine(whole, SEEN_CHARS)}\n[${isCut ? 'More than ' : ''}${whole.length} characters in all. The whole text is the file ${path}.${more}]`;
}

/** Half of a key would not be known as one, so nothing is cut inside a word, as far as a word can be that long. */
export function cutAtSpace(s: string, most: number): string {
  if (s.length <= most) return s;
  for (let at = most; at > Math.max(0, most - LONGEST_WORD); at -= 1)
    if (/\s/.test(s.charAt(at))) return s.slice(0, at);
  return most <= 0 ? '' : headOf(s, most);
}
/** The last line break in the second half, so that one long line does not leave nothing. */
export function cutAtLine(s: string, most: number): string {
  if (s.length <= most) return s;
  const at = s.lastIndexOf('\n', most);
  return at > most / 2 ? s.slice(0, at) : headOf(s, most);
}
/** At most so many bytes, and no half of a character. */
function cutBytes(data: Buffer, most: number): Buffer {
  let end = most;
  while (end > 0 && ((data[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return data.subarray(0, end);
}
// eslint-disable-next-line @typescript-eslint/require-await
async function* once(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}
