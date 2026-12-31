import { posix } from 'node:path';
import type { JsonObject, Labels } from '@xinu/proto';
import { findRow } from '../connections/rows.ts';
import type { MailConnector } from '../connectors/mail/index.ts';
import type { Reader } from '../engine/rows.ts';
import type { InFolder, OwnPlaces } from '../scheduler/triggers/places.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Trackers } from '../trackers/module.ts';
import { StepFailed } from './failed.ts';
import { feedLabels, readFeed } from './feeds.ts';
import type { Step, System } from './manifest.ts';
import type { GivenFile, StepInput } from './result.ts';
import type { SystemId } from './rows.ts';
import type { Beside } from './runner.ts';
import type { SystemParts } from './parts.ts';

const MOST_ROWS = 5000;
const ROWS_AT_ONCE = 500;
const EVENT_FILES = 5;
const MOST_BYTES = 20 * 1024 * 1024;
const FOLDER_FILES = 200;
const FOLDER_DEPTH = 5;

export interface GatherParts extends Pick<SystemParts, 'store' | 'blobs'> {
  trackers: () => Pick<Trackers, 'rows'> | null;
  places: () => Pick<OwnPlaces, 'look' | 'bytes'> | null;
  mail: () => Pick<MailConnector, 'at' | 'whole'> | null;
}
export interface Gathered {
  beside: Beside;
  input: Pick<StepInput, 'trackers' | 'folders' | 'feeds' | 'event'>;
  /** Of all that lies there. */
  labels: Labels;
}
interface Part {
  files: Record<string, string | Buffer>;
  labels: Labels;
}

/** All that a step is given of the owner's own, as it is now: copies, which nobody can write back (rules 13, 47, 56). */
export async function gather(
  p: GatherParts,
  o: SystemId & { space: string; system: System; step: Step; events: readonly JsonObject[] },
  signal: AbortSignal,
): Promise<Gathered> {
  const { system, step, space } = o;
  const { trackers = [], folders = [] } = system.reads ?? {};
  const feeds = system.feeds ?? [];
  const rows = trackersOf(p, o, trackers);
  const lying = await Promise.all(folders.map((id) => folderOf(p, space, id, signal)));
  const fed = p.store().readTx((r) =>
    feeds.map((feed) => ({
      feed,
      ...readFeed(r, p.blobs(), o, feed, MOST_BYTES),
      labels: feedLabels(r, o, feed),
    })),
  );
  const event =
    step.trigger.kind === 'message'
      ? await mailFiles(p, space, o.events, signal)
      : step.trigger.kind === 'file'
        ? await changedFiles(p, space, step.trigger.path, o.events, signal)
        : null;
  const parts: Part[] = [rows, ...lying, ...fed, ...(event === null ? [] : [event])];
  return {
    beside: Object.assign({}, ...parts.map((x) => x.files)) as Beside,
    input: {
      ...(trackers.length === 0 ? {} : { trackers: byName(trackers, (x) => `in/trackers/${x}.json`) }),
      ...(folders.length === 0 ? {} : { folders: byName(folders, (x) => `in/folders/${x}`) }),
      ...(feeds.length === 0 ? {} : { feeds: Object.fromEntries(fed.map((x) => [x.feed, x.given])) }),
      ...(event === null ? {} : { event: event.event }),
    },
    labels: parts.reduce((all, x) => unionLabels(all, x.labels), NONE),
  };
}
const byName = (names: readonly string[], pathOf: (name: string) => string): Record<string, string> =>
  Object.fromEntries(names.map((x) => [x, pathOf(x)]));

/** The rows of each tracker as they stand now, for the bot whose system it is: a private one is not there for others. */
function trackersOf(
  p: GatherParts,
  { bot, space }: { bot: string; space: string },
  names: readonly string[],
): Part {
  if (names.length === 0) return { files: {}, labels: NONE };
  const trackers = p.trackers();
  if (trackers === null) throw new StepFailed('the trackers are not here now', 'access');
  return p.store().readTx((r) => {
    let labels = NONE;
    const files: Part['files'] = {};
    for (const collection of names) {
      const all: JsonObject[] = [];
      let after: string | undefined;
      let total: number;
      do {
        const got: ReturnType<Trackers['rows']> = trackers.rows(r, {
          ...{ space, collection, bot, limit: ROWS_AT_ONCE },
          ...(after === undefined ? {} : { after }),
        });
        labels = unionLabels(labels, got.labels);
        all.push(...got.rows.map(({ id, data, updatedAt }) => ({ id, values: data, updatedAt })));
        ({ total, next: after } = { next: undefined, ...got });
      } while (after !== undefined && all.length < MOST_ROWS);
      files[`in/trackers/${collection}.json`] = JSON.stringify({ total, rows: all.slice(0, MOST_ROWS) });
    }
    return { files, labels };
  });
}

const folderLabels = (space: string, id: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [`folder:${id}`] },
});
const noFiles = (): StepFailed => new StepFailed('the folders are not open here now', 'access');
/** A copy of what lies in a folder of the owner, with what is sensitive left out as everywhere. */
async function folderOf(p: GatherParts, space: string, folderId: string, signal: AbortSignal): Promise<Part> {
  const places = p.places();
  if (places === null) throw noFiles();
  const files: Part['files'] = {};
  let left = MOST_BYTES;
  const waiting = [{ relPath: '', depth: 1 }];
  for (let at = waiting.shift(); at !== undefined; at = waiting.shift()) {
    signal.throwIfAborted();
    const { entries, truncated } = await places.look(space, { folderId, relPath: at.relPath });
    if (truncated === true) throw tooMuch();
    for (const [path, what] of Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1))) {
      const relPath = posix.join(at.relPath, posix.basename(path));
      if (what === 'folder') {
        if (at.depth < FOLDER_DEPTH) waiting.push({ relPath, depth: at.depth + 1 });
        continue;
      }
      const bytes = left <= 0 ? null : await places.bytes(space, { folderId, relPath }, left).catch(unread);
      if (bytes === null || Object.keys(files).length >= FOLDER_FILES) throw tooMuch();
      left -= bytes.length;
      files[`in/folders/${folderId}/${relPath}`] = bytes;
    }
  }
  return { files, labels: folderLabels(space, folderId) };
}
const tooMuch = (): StepFailed =>
  new StepFailed(
    `a step reads a folder of at most ${FOLDER_FILES} files and 20 MB. Open a smaller folder for it`,
    'access',
  );
/** One that is larger than what is left. Any other fault is one of its own. */
const unread = (e: unknown): null => {
  if (e instanceof Error && 'code' in e && e.code === 'invalid_argument') return null;
  throw e;
};

interface Happened extends Part {
  event: NonNullable<StepInput['event']>;
}
/** Takes files up to the limits of rule 56, and names those that stayed behind. */
class Bag {
  readonly files: Record<string, Buffer> = {};
  readonly given: GivenFile[] = [];
  readonly left: string[] = [];
  #room = MOST_BYTES;
  async take(name: string, size: number, read: (most: number) => Promise<Uint8Array | null>): Promise<void> {
    const isOver = this.given.length >= EVENT_FILES || size > this.#room;
    const bytes = isOver ? null : await read(this.#room);
    if (bytes === null || bytes.length > this.#room) return void this.left.push(name);
    this.#room -= bytes.length;
    // The name is a stranger's, so it stands beside the file and is no part of a path.
    const ending = /\.[a-z0-9]{1,8}$/i.exec(name)?.[0].toLowerCase() ?? '';
    const path = `in/event/${this.given.length + 1}${ending}`;
    this.files[path] = Buffer.from(bytes);
    this.given.push({ path, name });
  }
}

const textIn = (e: JsonObject, field: string): string => (typeof e[field] === 'string' ? e[field] : '');
/** The files beside the mails that fired it. Of the words of a mail it is given none (rule 56). */
async function mailFiles(
  p: GatherParts,
  space: string,
  events: readonly JsonObject[],
  signal: AbortSignal,
): Promise<Happened> {
  const bag = new Bag();
  let labels = NONE;
  for (const e of events) {
    const [accountId, messageId, threadId] = [
      textIn(e, 'accountId'),
      textIn(e, 'itemId'),
      textIn(e, 'conversation'),
    ];
    const source = `${accountId}/${threadId}`;
    labels = unionLabels(labels, {
      ...{ spaces: [space], private: true, untrusted: true, privateSources: [source] },
    });
    const mail = p.mail();
    // Other channels hand over no files yet, and the step hears that a message came.
    if (e['kind'] !== 'mail' || mail === null) continue;
    const a = p.store().readTx((r: Reader) => findRow(r, accountId));
    if (a?.space !== space) continue;
    const { attachments } = await mail.whole(a, { account: accountId, messageId, threadId }, { signal });
    for (const f of attachments.filter((x) => x.isInline !== true))
      await bag.take(f.name, f.size, (most) =>
        mail.at(a, (b, c) => b.attachment(c, messageId, f.id, most), { signal }),
      );
  }
  return { files: bag.files, labels, event: eventOf('message', bag) };
}
/** What appeared or changed at the place of the trigger, and the names of what has gone. */
async function changedFiles(
  p: GatherParts,
  space: string,
  place: InFolder,
  events: readonly JsonObject[],
  signal: AbortSignal,
): Promise<Happened> {
  const places = p.places();
  if (places === null) throw noFiles();
  const last = new Map<string, string>();
  for (const e of events)
    for (const c of Array.isArray(e['changes']) ? (e['changes'] as JsonObject[]) : [])
      last.set(posix.basename(textIn(c, 'name')), textIn(c, 'change'));
  const bag = new Bag();
  const { isFolder } = await places.look(space, place);
  const gone: string[] = [];
  for (const [name, change] of last) {
    signal.throwIfAborted();
    if (change === 'gone') {
      gone.push(name);
      continue;
    }
    const at = {
      folderId: place.folderId,
      relPath: isFolder ? posix.join(place.relPath, name) : place.relPath,
    };
    await bag.take(name, 0, (most) => places.bytes(space, at, most).catch(unread));
  }
  return {
    files: bag.files,
    labels: folderLabels(space, place.folderId),
    event: { ...eventOf('file', bag), ...(gone.length === 0 ? {} : { gone }) },
  };
}
const eventOf = (kind: 'message' | 'file', { given, left }: Bag): Happened['event'] => ({
  ...{ kind, files: given },
  ...(left.length === 0 ? {} : { left }),
});
