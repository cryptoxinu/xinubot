import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { Files } from '../../gateway/files.ts';
import type { BlobStore } from '../../store/index.ts';
import { isBotSlug, isSpace } from '../names.ts';
import { MAX_ARCHIVE, openArchive } from './archive.ts';
import type { Importer } from './registry.ts';
import { putReport } from './report-card.ts';
import { reportOf } from './report.ts';
import { Run, type RunParts } from './run.ts';
import { rootOf, scanFolder } from './scan.ts';
import { type Source, asJson } from './types.ts';

/** One thing that the owner has pointed at, and the space of the chat in which they did. */
interface FolderInput {
  /** A folder of this Mac. */
  root?: string;
  /** An archive that this device has sent. */
  archive?: string;
  /** What another assistant has answered, pasted (R-293). */
  text?: string;
  space: string;
  defaultZone?: string;
  targetBot?: string;
  dryRun: boolean;
  /** The old conversations of it alone, which another import has counted (R-603). */
  conversations: boolean;
}
const KEYS = ['root', 'archive', 'text', 'space', 'defaultZone', 'targetBot', 'dryRun', 'conversations'];
const MOST_PASTED = 200_000;

function inputOf(body: JsonObject): FolderInput {
  const wrong = (field: string, why = `${field} is missing or wrong`): never => {
    throw new XinuError('invalid_argument', why, { field });
  };
  const { root, archive, text, space, defaultZone, targetBot, dryRun = false, conversations = false } = body;
  if (body['template'] !== undefined)
    return wrong('template', 'this version cannot read a bot that another product has exported');
  if (Object.keys(body).some((k) => !KEYS.includes(k))) wrong('input');
  if ([root, archive, text].filter((x) => x !== undefined).length !== 1) wrong('root');
  if (root !== undefined && typeof root !== 'string') return wrong('root');
  if (archive !== undefined && !(typeof archive === 'string' && /^[0-9a-f]{64}$/.test(archive)))
    return wrong('archive');
  if (text !== undefined && !(typeof text === 'string' && text.trim() !== '' && text.length <= MOST_PASTED))
    return wrong('text');
  if (!isSpace(space)) return wrong('space');
  if (defaultZone !== undefined && !(typeof defaultZone === 'string' && isZone(defaultZone)))
    return wrong('defaultZone');
  if (targetBot !== undefined && !isBotSlug(targetBot)) return wrong('targetBot');
  if (typeof dryRun !== 'boolean') return wrong('dryRun');
  if (typeof conversations !== 'boolean' || (conversations && (dryRun || text !== undefined)))
    return wrong('conversations');
  return {
    ...{ space, dryRun, conversations },
    ...(root === undefined ? {} : { root }),
    ...(archive === undefined ? {} : { archive }),
    ...(text === undefined ? {} : { text }),
    ...(defaultZone === undefined ? {} : { defaultZone }),
    ...(targetBot === undefined ? {} : { targetBot }),
  };
}
function isZone(zone: string): boolean {
  try {
    Temporal.Now.zonedDateTimeISO(zone);
    return true;
  } catch {
    return false;
  }
}

export interface FolderParts extends RunParts {
  /** The data of this program, which no import reads. */
  own: string;
  blobs: () => BlobStore;
}

/** The bots, the memory, the tasks and the routines of an earlier assistant (L15). All of it only asks. */
export const folderImporter = (o: FolderParts): Importer => ({
  kind: 'folder',
  readOnce: true,
  isLong: true,
  check(r: Reader, body, deviceId) {
    const { archive, targetBot, space } = inputOf(body);
    if (targetBot !== undefined) o.makers().roster.require(r, targetBot, space);
    if (archive === undefined) return;
    const files = new Files({ store: o.store(), r, deviceId, now: o.clock.now() });
    // An earlier import can discard the archive before its upload record expires.
    if (
      files.held(archive) === null ||
      r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([archive]) === undefined
    )
      throw new XinuError('not_found', 'no such file', { field: 'archive' });
  },
  async start(body, job) {
    const input = inputOf(body);
    const { space, archive, text, targetBot, dryRun } = input;
    const startedAt = o.clock.now();
    const source = await sourceOf(o, input);
    const run = new Run(
      o,
      {
        ...{ importId: job.importId, space, isDry: dryRun, zone: input.defaultZone ?? 'owner' },
        ownerZone: o.store().readTx((r) => ownerZone(r)),
        ...(targetBot === undefined ? {} : { targetBot }),
      },
      source,
      job.signal,
    );
    const { items, partial, chats } =
      text !== undefined
        ? await run.pasted(text)
        : input.conversations
          ? await run.conversations()
          : await run.all();
    const about = { importId: job.importId, startedAt, dryRun, partial, space };
    const report = reportOf(items, { ...about, ...(chats === undefined ? {} : { chats }) });
    // The list says what became of the conversations. They are no news for a chat.
    const isTold = !dryRun && !input.conversations;
    // The tap that keeps the conversations begins with the same folder once more.
    const comesAgain = isTold && chats !== undefined;
    job.report(asJson(report), 'ready', {
      ...(isTold ? { also: (t) => putReport(t, o.blobs(), report) } : {}),
      ...(comesAgain ? { keepsInput: true } : {}),
    });
    // An archive may hold secrets. After a dry run, and while its conversations wait for the tap or were not all read, it
    // stays a day at most, as any upload does.
    if (archive !== undefined && !dryRun && !comesAgain && !(input.conversations && partial))
      o.store().tx((t) => {
        o.blobs().addRef(t, archive);
        o.blobs().dropNow(t, archive);
      });
  },
});

async function sourceOf(o: FolderParts, { root, archive }: FolderInput): Promise<Source> {
  if (root !== undefined) return await scanFolder(await rootOf(root, o.own), o.own);
  if (archive !== undefined) return openArchive(await bytesOf(o.blobs(), archive), 'archive');
  return { name: 'pasted text', entries: [], read: () => Promise.reject(new Error('nothing to read')) };
}
async function bytesOf(blobs: BlobStore, sha256: string): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of blobs.open(sha256)) {
    size += part.byteLength;
    if (size > MAX_ARCHIVE)
      throw new XinuError('invalid_argument', `the archive has more than ${MAX_ARCHIVE} bytes`, {
        ...{ field: 'archive', reason: 'too_large' },
      });
    parts.push(part);
  }
  return Buffer.concat(parts);
}
