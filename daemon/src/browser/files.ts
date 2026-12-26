import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Download, Page } from 'playwright-core';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { PageView } from './tabs.ts';
import type { QuarantinedFile } from './types.ts';

const MB = 1024 ** 2;
/** Rule 27. */
export const MOST_OF_A_FILE = 100 * MB;
export const MOST_OF_A_RUN = 500 * MB;
const COMES_MS = 15_000;
const LOADS_MS = 5 * 60_000;
const LOOK_MS = 500;
const DAY = 24 * 3_600_000;

/** What may come in, by the end of its name, and how its first bytes begin. A name can say anything. */
const ZIP = ['504b0304', '504b0506'];
const OLE = ['d0cf11e0'];
const KINDS: Readonly<Record<string, readonly [mediaType: string, begins?: readonly string[]]>> = {
  '.pdf': ['application/pdf', ['25504446']],
  ...{ '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ZIP] },
  ...{ '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ZIP] },
  ...{ '.pptx': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', ZIP] },
  ...{ '.doc': ['application/msword', OLE], '.xls': ['application/vnd.ms-excel', OLE] },
  ...{ '.ppt': ['application/vnd.ms-powerpoint', OLE], '.rtf': ['application/rtf', ['7b5c727466']] },
  ...{ '.odt': ['application/vnd.oasis.opendocument.text', ZIP], '.epub': ['application/epub+zip', ZIP] },
  ...{ '.ods': ['application/vnd.oasis.opendocument.spreadsheet', ZIP] },
  ...{ '.png': ['image/png', ['89504e47']], '.gif': ['image/gif', ['47494638']] },
  ...{ '.jpg': ['image/jpeg', ['ffd8ff']], '.jpeg': ['image/jpeg', ['ffd8ff']] },
  ...{ '.webp': ['image/webp', ['52494646']], '.heic': ['image/heic'], '.tif': ['image/tiff'] },
  ...{ '.txt': ['text/plain'], '.md': ['text/markdown'], '.csv': ['text/csv'], '.log': ['text/plain'] },
  ...{ '.tsv': ['text/tab-separated-values'], '.json': ['application/json'], '.xml': ['text/xml'] },
  ...{ '.ics': ['text/calendar'], '.vcf': ['text/vcard'], '.yaml': ['text/yaml'], '.gpx': ['text/xml'] },
  ...{ '.srt': ['text/plain'], '.eml': ['message/rfc822'], '.geojson': ['application/json'] },
  ...{ '.zip': ['application/zip', ZIP], '.gz': ['application/gzip', ['1f8b']] },
  ...{ '.tgz': ['application/gzip', ['1f8b']], '.7z': ['application/x-7z-compressed', ['377abcaf']] },
  ...{ '.tar': ['application/x-tar'], '.parquet': ['application/vnd.apache.parquet', ['50415231']] },
};
/** Programs, scripts and disk images, whatever they are called. */
const PROGRAMS = [
  ...['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', '7f454c46', '4d5a', '2321', '78617221'],
];
const TEXT = /^(?:text\/|application\/json|message\/)/;

/** The media type of a file that may be taken in. Throws for every other. */
export function kindOf(name: string, head: Uint8Array): string {
  const [mediaType, begins] = KINDS[extname(name).toLowerCase()] ?? [];
  const hex = Buffer.from(head.subarray(0, 16)).toString('hex');
  if (mediaType === undefined || PROGRAMS.some((p) => hex.startsWith(p)))
    throw new XinuError(
      'unsupported',
      'only documents, pictures and data are taken in, and this is of another kind: look for one of those on the page',
      { notYet: 'kind' },
    );
  if (begins?.some((b) => hex.startsWith(b)) === false || (TEXT.test(mediaType) && head.includes(0)))
    throw new XinuError(
      'unsupported',
      'what came is not of the kind that its name says: look for another link to it',
      { notYet: 'kind' },
    );
  return mediaType;
}

/** One that the page chose, for a name in the workspace. */
const nameFor = (given: string): string => given.replace(/[/\\:\p{Cc}]/gu, '_').slice(-150);

/** A file as it was when the owner was asked about it. */
export interface Staged {
  name: string;
  size: number;
  sha256: string;
}

export interface TabFilesParts {
  clock: Clock;
  /** `quarantine` of the data folder. */
  quarantine: string;
  /** Where Chrome writes, and where it reads what is uploaded. Nothing else is in it. */
  scratch: string;
  room(): void;
}

/** What goes from a page to the disk, and from the disk to a page. */
export class TabFiles {
  readonly #p: TabFilesParts;
  /** Who waits for a file, by the page in which it was asked for. Other tabs of the same person may stand beside it. */
  readonly #wanted = new Map<Page, (d: Download) => void>();
  readonly #taken = new Map<string, number>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(p: TabFilesParts) {
    this.#p = p;
  }
  get downloads(): string {
    return join(this.#p.scratch, 'down');
  }

  /** For every page of ours, before anything is loaded in it. What nobody asked for is cancelled. */
  watch(page: Page, opener: Promise<Page | null>): void {
    page.on('download', (d) => void this.#came(page, opener, d).catch(() => undefined));
  }
  /** It counts for the page that asked, also when it comes in a window that this page has opened. */
  async #came(page: Page, opener: Promise<Page | null>, d: Download): Promise<void> {
    const asked = this.#wanted.has(page) ? page : await opener;
    const want = asked === null ? undefined : this.#wanted.get(asked);
    if (asked === null || want === undefined) return d.cancel();
    this.#wanted.delete(asked);
    want(d);
  }

  /** The file that comes when `press` is done. */
  take(page: PageView, runId: string, press: () => Promise<unknown>): Promise<QuarantinedFile> {
    const work = this.#queue.then(() => this.#take(page, runId, press));
    this.#queue = work.catch(() => undefined);
    return work;
  }
  async #take(page: PageView, runId: string, press: () => Promise<unknown>): Promise<QuarantinedFile> {
    const { clock } = this.#p;
    this.#p.room();
    const asks = page.page;
    const came = Promise.withResolvers<Download>();
    this.#wanted.set(asks, came.resolve);
    const none = (): XinuError =>
      new XinuError('tool_failed', 'no file came: this opens a page or needs another step first');
    let d: Download;
    try {
      const waits = withDeadline(clock, COMES_MS, came.promise, none);
      waits.catch(() => undefined);
      await press();
      d = await waits;
    } finally {
      this.#wanted.delete(asks);
    }
    const name = nameFor(d.suggestedFilename());
    // Before a byte is kept: the end of its name has to be one of the list.
    try {
      if (KINDS[extname(name).toLowerCase()] === undefined) kindOf(name, new Uint8Array());
      const before = this.#taken.get(runId) ?? 0;
      const from = await this.#loaded(d, Math.min(MOST_OF_A_FILE, MOST_OF_A_RUN - before));
      return await this.#keep(from, name, runId, before);
    } finally {
      await d.cancel().catch(() => undefined);
      await d.delete().catch(() => undefined);
    }
  }

  /** The path of the whole file. The size that a server states is no size, so it is measured while it grows. */
  async #loaded(d: Download, most: number): Promise<string> {
    const { clock } = this.#p;
    const until = clock.elapsed() + LOADS_MS;
    const before = await this.#size();
    let isOver = false;
    let why: XinuError | null = null;
    const watch = (): void => {
      if (isOver) return;
      void this.#size().then((now) => {
        if (now - before > most) why = tooLarge();
        else if (clock.elapsed() > until) why = new XinuError('timeout', 'the file did not come in time');
        if (why === null) clock.setTimer(LOOK_MS, watch);
        else void d.cancel().catch(() => undefined);
      });
    };
    watch();
    const path = await d.path().catch(() => null);
    isOver = true;
    if (why !== null) throw why as XinuError;
    if (path === null) throw new XinuError('tool_failed', 'the file did not come');
    if ((await stat(path)).size > most) throw tooLarge();
    return path;
  }
  async #size(): Promise<number> {
    const names = await readdir(this.downloads).catch(() => []);
    const sizes = await Promise.all(
      names.map((n) =>
        stat(join(this.downloads, n)).then(
          (s) => s.size,
          () => 0,
        ),
      ),
    );
    return sizes.reduce((a, b) => a + b, 0);
  }

  async #keep(from: string, name: string, runId: string, before: number): Promise<QuarantinedFile> {
    const file = await open(from, 'r');
    const head = Buffer.alloc(4096);
    const { bytesRead } = await file.read(head, 0, head.length, 0).finally(() => file.close());
    const mediaType = kindOf(name, head.subarray(0, bytesRead));
    const hash = createHash('sha256');
    let size = 0;
    for await (const piece of createReadStream(from) as AsyncIterable<Buffer>) {
      hash.update(piece);
      size += piece.length;
    }
    await mkdir(this.#p.quarantine, { recursive: true, mode: 0o700 });
    const path = join(this.#p.quarantine, `${runId}-${randomUUID()}`);
    await rename(from, path);
    await chmod(path, 0o600);
    this.#taken.set(runId, before + size);
    return { path, name, size, mediaType, sha256: hash.digest('hex') };
  }

  /** Puts files where Chrome can read them until the tab is closed: it may do so only when the form is sent. */
  async lay(tab: string, files: readonly { name: string; data: Uint8Array }[]): Promise<string[]> {
    const folder = join(this.#p.scratch, 'up', tab, randomUUID());
    this.#p.room();
    return Promise.all(
      files.map(async ({ name, data }, i) => {
        const own = join(folder, String(i));
        await mkdir(own, { recursive: true, mode: 0o700 });
        const path = join(own, nameFor(name));
        await writeFile(path, data, { mode: 0o600 });
        return path;
      }),
    );
  }
  async ended(tab: string): Promise<void> {
    await rm(join(this.#p.scratch, 'up', tab), { recursive: true, force: true });
  }
  forget(runId: string): void {
    this.#taken.delete(runId);
  }

  /** What an earlier process has left. A file of the quarantine that nobody fetched in a day goes too. */
  async tidy(now: number, atStart: boolean): Promise<void> {
    if (atStart) await rm(this.#p.scratch, { recursive: true, force: true });
    for (const name of await readdir(this.#p.quarantine).catch(() => [])) {
      if (!/^run_[0-9A-Z]{26}-[0-9a-f-]{36}$/.test(name)) continue;
      const path = join(this.#p.quarantine, name);
      const { mtimeMs } = await stat(path).catch(() => ({ mtimeMs: now }));
      if (now - mtimeMs > DAY) await rm(path, { force: true });
    }
  }
}

const tooLarge = (): XinuError =>
  new XinuError('unsupported', 'the file is larger than 100 MB, or this task has taken 500 MB already', {
    notYet: 'size',
  });
