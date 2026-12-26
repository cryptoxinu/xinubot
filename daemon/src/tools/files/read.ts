import { extname } from 'node:path';
import type { Labels, Origin } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { tailOf } from '../cut.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { readBlob } from '../stored.ts';
import { MAX_READ_BYTES, readWhole, sha256 } from './hash.ts';
import { pictureType, unreadKind } from './kinds.ts';
import { type FileParts, type Known, facts, knownAt, nameOf, readable } from './parts.ts';
import { readerOf } from './previews.ts';

export interface ReadArgs {
  path: string;
  offset?: number;
  limit?: number;
}
const DEFAULT_LINES = 400;
/** A longer result would be cut in its middle, where nobody sees which lines are missing. */
const MAX_CHARS = 14_000;
const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

/** A long result, or an attachment, by the digest that a message named it with. */
export const isDigest = (path: string): boolean => /^[0-9a-f]{64}$/.test(path);

/** Reads some lines of a text, or shows a picture. */
export async function readFileTool(p: FileParts, args: ReadArgs, ctx: ToolContext): Promise<ToolResult> {
  const { name, data, known, modifiedAt } = isDigest(args.path)
    ? await kept(p, args.path, ctx)
    : await onDisk(p, args.path, ctx);
  const mediaType = pictureType(data);
  if (mediaType !== null) return picture({ name, data, known, mediaType }, ctx);
  const unread = unreadKind(name);
  const by = readerOf(extname(name));
  if (by !== undefined) throw new XinuError('unsupported', `${name} is read with the tool ${by}`);
  if (unread !== null) return { ...known, content: [], isError: true, notYet: unread };
  return { ...known, content: page({ name, data, modifiedAt }, args) };
}

interface Bytes {
  name: string;
  data: Uint8Array;
  known: Known;
  /** Of a file on the disk. A blob has only the day on which it came here. */
  modifiedAt?: number | undefined;
}

async function onDisk(p: FileParts, path: string, ctx: ToolContext): Promise<Bytes> {
  const at = readable(p, path, ctx.runId);
  const { data, modifiedAt } = await readWhole(at.real);
  return { name: nameOf(at), data, modifiedAt, known: await knownAt(p, at, sha256(data), ctx.runId) };
}

async function kept(p: FileParts, digest: string, ctx: ToolContext): Promise<Bytes> {
  const row = p
    .store()
    .readTx((r) => r.prepare('SELECT size, origin, labels FROM blobs WHERE sha256 = ?').get([digest]));
  const labels = row === undefined ? null : (JSON.parse(String(row['labels'])) as Labels);
  if (row === undefined || labels === null || labels.spaces.some((s) => s !== ctx.space))
    throw new XinuError('not_found', 'there is no such file in this conversation');
  if (Number(row['size']) > MAX_READ_BYTES)
    throw new XinuError('invalid_argument', 'this file is too large to be read at once');
  const data = await readBlob(ctx.blobs, digest);
  return { name: digest, data, known: { origin: row['origin'] as Origin, labels } };
}

async function picture(f: Bytes & { mediaType: string }, ctx: ToolContext): Promise<ToolResult> {
  const { name, data, known, mediaType } = f;
  if (data.byteLength > MAX_PICTURE_BYTES)
    throw new XinuError(
      'invalid_argument',
      `${name} has ${data.byteLength} bytes; a picture may have ${MAX_PICTURE_BYTES}. Make a smaller copy with a command first`,
    );
  // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
  const stream = (async function* () {
    yield data;
  })();
  const { sha256: blob, size } = await ctx.blobs.put(stream, {
    ...{ maxBytes: MAX_PICTURE_BYTES, mediaType },
    ...known,
  });
  return {
    ...known,
    content: [...facts({ path: name, blob, mediaType, size }), { type: 'image', blob, mediaType }],
  };
}

function page(
  { name, data, modifiedAt }: Omit<Bytes, 'known'>,
  { offset = 1, limit = DEFAULT_LINES }: ReadArgs,
) {
  const text = textOf(data);
  if (text === null)
    throw new XinuError(
      'invalid_argument',
      `${name} is no text in UTF-8. The command \`file\` tells what it is`,
    );
  // The end of the last line begins no line of its own.
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  if (offset > Math.max(1, lines.length))
    throw new XinuError('invalid_argument', `${name} has only ${lines.length} lines`);
  const shown: string[] = [];
  let chars = 0;
  for (const line of lines.slice(offset - 1, offset - 1 + limit)) {
    if (chars + line.length + 1 > MAX_CHARS && shown.length > 0) break;
    const cut = line.length > MAX_CHARS;
    shown.push(cut ? `${line.slice(0, line.length - tailOf(line, line.length - MAX_CHARS).length)}…` : line);
    chars += line.length + 1;
    if (cut) break;
  }
  const endLine = offset - 1 + shown.length;
  const cutLine = shown.at(-1)?.endsWith('…') === true && lines[endLine - 1] !== shown.at(-1);
  return facts(
    {
      ...{ path: name, startLine: shown.length === 0 ? 0 : offset, endLine, totalLines: lines.length },
      ...{ truncated: endLine < lines.length || cutLine, sha256: sha256(data) },
      ...(modifiedAt === undefined ? {} : { modifiedAt }),
      ...(cutLine ? { note: `line ${endLine} is longer than what can be shown; it is cut` } : {}),
    },
    shown.join('\n'),
  );
}

/** Null for what is no text. */
export function textOf(data: Uint8Array): string | null {
  if (data.subarray(0, 8000).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return null;
  }
}
