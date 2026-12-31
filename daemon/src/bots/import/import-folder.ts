import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { Files } from '../../gateway/files.ts';
import type { BlobStore, Tx } from '../../store/index.ts';
import { isBotSlug, isSpace } from '../names.ts';
import { MAX_ARCHIVE, openArchive } from './archive.ts';
import { settleArchives, withPickAgain } from './archives.ts';
import { sayAlso } from './brought.ts';
import { namesOf } from './chats/begins.ts';
import { type Counted, asCounted, chatsOf as chatsIn, countedIn } from './chats/counted.ts';
import { wasRemovedSince } from './chats/gone.ts';
import { forgetNames, withoutGone } from './chats/names.ts';
import { forgetInput } from './handed.ts';
import { PASTED, type PastedLine, asMore, linesIn, takeApart } from './pasted.ts';
import {
  CLOSING,
  type ImportJob,
  type Importer,
  faultOf,
  folderGone,
  isCutOff,
  isPurged,
} from './registry.ts';
import { putReport } from './report-card.ts';
import { reportOf } from './report.ts';
import { Run, type RunMade, type RunParts } from './run.ts';
import { rootOf, scanFolder } from './scan.ts';
import { Sealing } from './sealing.ts';
import { Told } from './told.ts';
import { Ended, type ImportReport, type ReportItem, type Source, asJson, whyEnded } from './types.ts';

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

/** What came of one import, before it is counted. */
type Made = RunMade & Pick<ImportReport, 'error' | 'message'> & { hasFailed?: true };
const NONE: Counted = new Map();
const hasAsked = (items: readonly ReportItem[]): boolean => items.some((i) => i.proposalId !== undefined);

/** The list whose conversations this import has kept, or that were purged, has no more use for the name of the folder. */
function forgetFolder(t: Tx, blobs: Pick<BlobStore, 'dropNow'>, importId: string): void {
  const lists = t.prepare("SELECT id FROM imports WHERE report ->> '$.chatsBy' = ?").all([importId]);
  for (const { id } of lists) forgetInput(t, blobs, String(id));
}

/** What stands in its row by now. */
const reportIn = (r: Reader, importId: string): ImportReport =>
  JSON.parse(
    String(r.prepare('SELECT report FROM imports WHERE id = ?').get([importId])?.['report']),
  ) as ImportReport;

/** Takes the secrets out of a pasted text. */
const apart = (o: FolderParts, { space, dryRun: isDry }: FolderInput, text: string) =>
  takeApart(
    {
      sealing: new Sealing({ redactor: o.redactor, words: o.words, isDry }),
      ...{ store: o.store, now: () => o.clock.now(), space, isDry },
    },
    text,
  );
/** The lines of a pasted text. One from before they were taken apart at once has the text itself in what it was given. */
async function linesOf(
  o: FolderParts,
  input: FolderInput,
  job: ImportJob,
  text: string,
): Promise<PastedLine[]> {
  const there = linesIn(job.more);
  if (there !== null) return there;
  const made = await apart(o, input, text);
  try {
    o.store().tx((t) => made.write(t, job.importId));
  } catch (e) {
    await made.undo();
    throw e;
  }
  return made.lines;
}
/** Whether the archive that it reads was taken away meanwhile, as a purge does. */
const isArchiveGone = (r: Reader, importId: string): boolean =>
  r.prepare('SELECT 1 FROM imports WHERE id = ? AND archive IS NOT NULL').get([importId]) === undefined;

/** The bots, the memory, the tasks and the routines of an earlier assistant (L15). All of it only asks. */
export const folderImporter = (o: FolderParts): Importer => ({
  kind: 'folder',
  readOnce: true,
  isLong: true,
  archiveOf: (body) => inputOf(body).archive ?? null,
  async prepare(body) {
    const input = inputOf(body);
    // Only the list of an import begins one, with what the owner has looked at in it.
    if (input.conversations)
      throw new XinuError('invalid_argument', 'the list of an import keeps its conversations', {
        field: 'conversations',
      });
    if (input.text === undefined) return null;
    const made = await apart(o, input, input.text);
    const { write, undo } = made;
    return { input: { ...body, text: PASTED }, more: asMore(made), write, undo };
  },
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
    const { importId, signal } = job;
    const { space, archive, dryRun, conversations } = input;
    const startedAt = o.clock.now();
    const told = new Told({
      ...{ store: o.store, redactor: o.redactor, clock: o.clock, importId, isDry: dryRun, stop: signal },
    });
    told.begin();
    let made: Made;
    try {
      made = await madeOf(o, input, job, told);
    } catch (e) {
      // What it has said so far is there for the next run, or for the list when there can be none.
      told.flush();
      const items = told.written();
      if (signal.reason === CLOSING || !hasAsked(items)) throw e;
      o.log().error('importer.ended', e, { importId });
      const { error, message } = faultOf(e);
      made = { items, partial: true, error, message };
    }
    const { wasPurged, wasCutOff, hasNoArchive } = o.store().readTx((r) => ({
      ...{ wasPurged: isPurged(r, importId), wasCutOff: isCutOff(r, importId) },
      // Of a conversation that was removed while this one read, nobody knew yet that it stands in this archive too.
      hasNoArchive:
        archive !== undefined &&
        (isArchiveGone(r, importId) ||
          wasRemovedSince(r, () => chatsIn(made.counted ?? NONE).flatMap((c) => namesOf(r, c)), importId)),
    }));
    // A value that was taken back has ended it. What is written holds that no more, and what this run remembers may.
    if (wasCutOff) made = { items: told.written(), partial: true };
    const { items: all, counted = NONE, hasFailed, ...rest } = made;
    // The list says what became of the conversations. They are no news for a chat.
    const isTold = !dryRun && !conversations;
    const items = isTold && hasNoArchive ? withPickAgain(all) : all;
    const report = reportOf(items, { ...{ importId, startedAt, dryRun, space }, ...rest });
    // The tap that keeps the conversations begins with the same folder once more.
    const comesAgain = isTold && rest.chats !== undefined && !hasNoArchive;
    if (!wasPurged && (!wasCutOff || hasAsked(items)))
      job.report(asJson(report), hasFailed === true ? 'failed' : 'ready', {
        also(t) {
          // Taking back the import that asked for them first does not take away what this one says too.
          if (!dryRun)
            sayAlso(
              t,
              importId,
              items.flatMap((i) => i.proposalId ?? []),
              o.clock.now(),
            );
          // Once the list asks for a fresh pick, no retry can use the uploaded archive.
          if (conversations && (!rest.partial || (archive !== undefined && rest.chats?.needsFolder)))
            forgetFolder(t, o.blobs(), importId);
          // One of them may have been removed while this was read.
          forgetNames(t, o.blobs());
          if (isTold) putReport(t, o.blobs(), reportIn(t, importId));
        },
        ...(comesAgain ? { keepsInput: (t: Tx) => asCounted(withoutGone(t, counted)) } : {}),
      });
    else
      o.store().tx((t) => {
        if (wasPurged) forgetFolder(t, o.blobs(), importId);
        settleArchives(t, o.blobs());
      });
  },
});

async function madeOf(o: FolderParts, input: FolderInput, job: ImportJob, told: Told): Promise<Made> {
  const { text, conversations } = input;
  if (conversations) return await chatsOf(o, input, job, told);
  const run = runOf(o, input, job, told, await sourceOf(o, input));
  return text === undefined ? await run.all() : await run.pasted(await linesOf(o, input, job, text));
}
/** What was counted is kept. When nobody can or may open the folder any more, the report still says how far it came. */
async function chatsOf(o: FolderParts, input: FolderInput, job: ImportJob, told: Told): Promise<Made> {
  const { signal, more } = job;
  const counted: Counted | null = countedIn(more);
  if (counted === null) throw folderGone();
  const none = (why: string): RunMade => runOf(o, input, job, told, NOTHING).unread(counted, why);
  // The owner had stopped it before the program ended.
  if (signal.aborted && signal.reason !== CLOSING) return none(whyEnded(new Ended()));
  let source: Source;
  try {
    source = await sourceOf(o, input);
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    const { error, message } = faultOf(e);
    return { ...none('the folder could not be opened'), error, message, hasFailed: true };
  }
  return await runOf(o, input, job, told, source).conversations(counted);
}
function runOf(o: FolderParts, input: FolderInput, job: ImportJob, told: Told, source: Source): Run {
  const { space, targetBot, dryRun, defaultZone } = input;
  const { importId, signal } = job;
  return new Run(
    o,
    {
      ...{ importId, space, isDry: dryRun, zone: defaultZone ?? 'owner' },
      ownerZone: o.store().readTx((r) => ownerZone(r)),
      ...(targetBot === undefined ? {} : { targetBot }),
    },
    source,
    signal,
    told,
  );
}
const NOTHING: Source = {
  ...{ name: PASTED, entries: [] },
  read: () => Promise.reject(new Error('nothing to read')),
};

async function sourceOf(o: FolderParts, { root, archive }: FolderInput): Promise<Source> {
  if (root !== undefined) {
    const at = await rootOf(root, o.own);
    return { ...(await scanFolder(at, o.own)), at };
  }
  if (archive !== undefined) {
    const isThere = o
      .store()
      .readTx((r) => r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([archive]) !== undefined);
    if (!isThere) throw folderGone();
    return { ...openArchive(await bytesOf(o.blobs(), archive), 'archive'), at: archive };
  }
  return NOTHING;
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
