import { constants } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Labels, MediaCopy, Origin } from '@xinu/proto';
import { MAX_LOAD } from '../engine/disk.ts';
import type { HostProbe } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { PictureRows } from './rows.ts';
import { judge } from './secrets.ts';
import type { ModelCopy, PictureNote } from './types.ts';

/** A copy of 1,568 pixels has a tenth of that. */
const MAX_COPY_BYTES = 10 * 1024 * 1024;
const MAX_COPY_SIDE = 1568;
const MAX_TEXT = 200_000;
const AGAIN_MS = 5_000;
const BEGIN_MS = 30_000;
/** A Mac that is busy for so long gets to read it when somebody asks again. */
const PATIENCE_MS = 30 * 60_000;
/** Codes that will be the same however often the file is opened. */
const FINAL: ReadonlySet<string> = new Set(['invalid_file', 'too_large']);

export interface DeskParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  helper: () => Helper;
  probe: () => HostProbe | null;
  rows: PictureRows;
  /** The folder of the blobs, where Xinu Host leaves what it has made. */
  folder: string;
}
/** `words`: without a copy, which nobody needs where the words are enough. */
type Want = 'words' | 'copy';
interface Waiting {
  urgent: boolean;
  go: () => void;
}
/** `small`: the digest of the same picture for the small places. */
export interface DrawnPhoto {
  sha256: string;
  size: number;
  small?: string;
}
const keyOf = (blob: string, page: number, want: Want): string => `${blob} ${page} ${want}`;
/** After the quick reader nothing is done. A picture with a secret in it gets no copy, as no model may see one. */
const isDone = (n: PictureNote, want: Want): boolean =>
  n.careful && (want === 'words' || n.copy !== undefined || n.fault !== undefined || n.hides.length > 0);

/**
 * The helper names temporary files by output digest. All users of a host take turns through cleanup,
 * even when two different originals draw the same JPEG. Bot photos also work without the model module.
 */
const desks = new WeakMap<Host, { desk: PictureDesk; rows: PictureRows }>();
export function pictureDesk(h: Host, folder: string): { desk: PictureDesk; rows: PictureRows } {
  const there = desks.get(h);
  if (there !== undefined) return there;
  const { clock } = h;
  const store = () => h.store;
  const blobs = () => h.port('blobs');
  const redactor = () => h.port('redactor');
  const rows = new PictureRows({
    ...{ clock, store, blobs, newId: idMaker(clock) },
    judge: (text) => judge(text, redactor()),
  });
  const desk = new PictureDesk({
    ...{ clock, store, blobs, redactor, rows, folder },
    log: () => h.log,
    helper: () => h.port('helper'),
    probe: () => h.optional('hostProbe'),
  });
  desks.set(h, { desk, rows });
  return { desk, rows };
}

/**
 * Has pictures drawn and read by Xinu Host, one at a time and never while the Mac has more to do than it can (rule 26).
 * Whoever wants the same picture gets the same reading.
 */
export class PictureDesk {
  readonly #p: DeskParts;
  readonly #jobs = new Map<string, Promise<PictureNote>>();
  readonly #photos = new Map<string, Promise<DrawnPhoto>>();
  /** Those for which the Mac had room. */
  readonly #begun = new Set<string>();
  readonly #waiting: Waiting[] = [];
  readonly #stop = new AbortController();
  #busy = false;

  constructor(p: DeskParts) {
    this.#p = p;
  }

  /** Nothing new begins. What is under way ends when Xinu Host answers. */
  async stop(): Promise<void> {
    this.#stop.abort();
    for (const w of this.#waiting.splice(0)) w.go();
    await Promise.allSettled([...this.#jobs.values(), ...this.#photos.values()]);
  }

  /** The picture of a bot, cut round what matters. It shares the queue, but never reads words or makes a model note. */
  photo(blob: string): Promise<DrawnPhoto> {
    const running = this.#photos.get(blob);
    if (running !== undefined) return running;
    const job = this.#turn(true)
      .then(async () => {
        await this.#room();
        const made = await this.#p.helper().call('media.convert', { blob, photo: true });
        const { width, height } = made;
        // A picture that is small itself is the same for all places.
        const small = made.small?.blob === made.blob ? undefined : made.small;
        try {
          await takeMediaCopy(this.#p, made, blob, 'bot');
          if (small !== undefined) await takeMediaCopy(this.#p, { ...small, width, height }, blob, 'bot');
        } finally {
          if (small !== undefined) await rm(upload(this.#p.folder, small.blob), { force: true });
        }
        return { sha256: made.blob, size: made.size, ...(small === undefined ? {} : { small: small.blob }) };
      })
      .finally(() => {
        this.#photos.delete(blob);
        this.#next();
      });
    this.#photos.set(blob, job);
    return job;
  }

  /**
   * The note, made now when there is none. It throws only what may be otherwise the next time. A note that is not
   * `careful` is no more than a hint: the careful reader did not come to an end, and is asked again the next time.
   */
  make(blob: string, page = 0, want: Want = 'copy', urgent = true): Promise<PictureNote> {
    const there = this.#p.rows.note(blob, page);
    if (there !== null && isDone(there, want)) return Promise.resolve(there);
    const key = keyOf(blob, page, want);
    const running = this.#jobs.get(key);
    if (running !== undefined) return running;
    const job = this.#turn(urgent)
      .then(() => this.#make(blob, page, want))
      .finally(() => {
        this.#jobs.delete(key);
        this.#begun.delete(key);
        this.#next();
      });
    this.#jobs.set(key, job);
    // Whoever has stopped waiting is not told that it failed.
    job.catch(() => undefined);
    return job;
  }

  /**
   * As `make`, for somebody who waits only so long, and at most 30 seconds for the Mac to begin. Null: it goes on
   * without them.
   */
  async within(
    ms: number,
    blob: string,
    page = 0,
    want: Want = 'copy',
    urgent = true,
  ): Promise<PictureNote | null> {
    const { clock } = this.#p;
    const job = this.make(blob, page, want, urgent);
    const over = Promise.withResolvers<null>();
    const timers = [
      clock.setTimer(Math.max(0, ms), () => over.resolve(null)),
      clock.setTimer(BEGIN_MS, () =>
        this.#begun.has(keyOf(blob, page, want)) ? undefined : over.resolve(null),
      ),
    ];
    try {
      return await Promise.race([job, over.promise]);
    } finally {
      for (const timer of timers) timer.cancel();
    }
  }

  #turn(urgent: boolean): Promise<void> {
    return new Promise((resolve) => {
      this.#waiting.push({ urgent, go: resolve });
      if (!this.#busy) this.#start();
    });
  }
  #next(): void {
    this.#busy = false;
    this.#start();
  }
  #start(): void {
    const urgent = this.#waiting.findIndex((w) => w.urgent);
    const [first] = this.#waiting.splice(Math.max(urgent, 0), 1);
    if (first === undefined) return;
    this.#busy = true;
    first.go();
  }

  /** Until the Mac has room. A probe that fails says nothing against it. */
  async #room(): Promise<void> {
    const { clock, log, probe } = this.#p;
    for (const until = clock.elapsed() + PATIENCE_MS; ;) {
      if (this.#stop.signal.aborted) throw new XinuError('timeout', 'the daemon stops');
      const load = await probe()
        ?.sample()
        .then((s) => s.loadPerCore)
        .catch((e: unknown) => {
          log().error('pictures.probe', e);
          return 0;
        });
      if (load === undefined || load < MAX_LOAD) return;
      if (clock.elapsed() >= until) throw new XinuError('timeout', 'this Mac is busy with other things');
      await new Promise<void>((resolve) => {
        const end = (): void => {
          timer.cancel();
          this.#stop.signal.removeEventListener('abort', end);
          resolve();
        };
        const timer = clock.setTimer(AGAIN_MS, end);
        this.#stop.signal.addEventListener('abort', end, { once: true });
      });
    }
  }

  async #make(blob: string, page: number, want: Want): Promise<PictureNote> {
    // Somebody else may have made it while this one waited.
    const there = this.#p.rows.note(blob, page);
    if (there !== null && isDone(there, want)) return there;
    await this.#room();
    this.#begun.add(keyOf(blob, page, want));
    const { log, rows } = this.#p;
    try {
      const words = there?.careful === true ? there : await this.#words(blob, page);
      // No copy before the careful reader has looked for secrets.
      const drawn = !words.careful || isDone(words, want) ? null : await this.#copy(blob, page);
      const note = drawn === null ? words : { ...words, ...drawn };
      if (!rows.keep(note)) throw new XinuError('not_found', 'the file is gone');
      return note;
    } catch (e) {
      if (!(e instanceof XinuError) || !FINAL.has(e.code)) {
        log().error('pictures.read', e, { blob, page });
        throw e;
      }
      const fault = e.code as NonNullable<PictureNote['fault']>;
      const note = {
        ...{ blob, page, text: '', hides: [], careful: true, confidence: 0, coverage: 0 },
        fault,
      };
      rows.keep(note);
      return note;
    }
  }

  async #words(blob: string, page: number): Promise<PictureNote> {
    const read = await this.#p.helper().call('media.text', { blob, ...(page === 0 ? {} : { page }) });
    const { text, hides } = judge(read.text.slice(0, MAX_TEXT), this.#p.redactor());
    return {
      ...{ blob, page, text, hides, careful: read.careful },
      ...{ confidence: Math.round(read.confidence), coverage: Math.round(read.coverage) },
      ...(read.pages === undefined ? {} : { pages: read.pages }),
    };
  }

  async #copy(blob: string, page: number): Promise<{ copy: ModelCopy; takenAt?: string; pages?: number }> {
    const helper = this.#p.helper();
    const made: MediaCopy =
      page === 0
        ? await helper.call('media.convert', { blob })
        : await helper.call('media.page', { blob, page });
    await takeMediaCopy(this.#p, made, blob);
    const { width, height, takenAt, pages } = made;
    return {
      copy: { blob: made.blob, width, height },
      ...(takenAt === undefined ? {} : { takenAt }),
      ...(pages === undefined ? {} : { pages }),
    };
  }
}

const upload = (folder: string, sha: string): string => join(folder, `.up-media-${sha}`);
/** What Xinu Host has made lies beside the blobs under a name of its own, until it is one of them. */
async function takeMediaCopy(
  { blobs, folder, store }: Pick<DeskParts, 'blobs' | 'folder' | 'store'>,
  made: MediaCopy,
  of: string,
  purpose: 'model' | 'bot' = 'model',
): Promise<void> {
  const at = upload(folder, made.blob);
  try {
    const row = store().readTx((r) =>
      r.prepare('SELECT origin, labels FROM blobs WHERE sha256 = ?').get([of]),
    );
    if (row === undefined) throw new XinuError('not_found', 'the file is gone');
    if (purpose === 'bot') {
      if (made.pages !== undefined) throw new XinuError('invalid_file', 'choose a picture, not a document');
      if (made.width > MAX_COPY_SIDE || made.height > MAX_COPY_SIDE || made.size > MAX_COPY_BYTES)
        throw new XinuError('too_large', 'the picture is too large');
    }
    const file = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW);
    const about = {
      ...{ origin: row['origin'] as Origin, labels: JSON.parse(String(row['labels'])) as Labels },
      ...{ maxBytes: MAX_COPY_BYTES, mediaType: 'image/jpeg' },
    };
    try {
      if (purpose === 'bot') {
        const head = Buffer.alloc(3);
        await file.read(head, 0, head.length, 0);
        if (!head.equals(Buffer.from('ffd8ff', 'hex')))
          throw new XinuError('invalid_file', 'no JPEG was drawn');
      }
      const { sha256, size } = await blobs().put(file.createReadStream({ autoClose: false }), about);
      if (sha256 !== made.blob || (purpose === 'bot' && size !== made.size))
        throw new XinuError('tool_failed', 'the copy is not the one that was made');
    } finally {
      await file.close();
    }
  } finally {
    await rm(at, { force: true });
  }
}
