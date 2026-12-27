import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import type { PDFDict, PDFDocument, PDFPage } from '@cantoo/pdf-lib';
import type { DocsStartParams, DocsStatus, HelperParams, HelperResults, Json } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { type Library, library } from '../../../src/documents/pdf/library.ts';
import { openPdf } from '../../../src/documents/pdf/read.ts';
import type { WordsLine } from '../../../src/documents/pdf/words.ts';
import { XinuError } from '../../../src/errors.ts';
import type { Helper } from '../../../src/helper/client.ts';
import { png } from './pdfs.ts';

/** A line of a scan, over the width of the page. `n`: which one from the top. */
export const line = (text: string, n = 0): WordsLine => {
  const [top, low] = [0.1 + n * 0.05, 0.13 + n * 0.05];
  return {
    text,
    corners: [
      ...([
        [0.1, top],
        [0.8, top],
      ] satisfies [number, number][]),
      [0.8, low],
      [0.1, low],
    ],
  };
};

interface Step {
  name: string;
  state: DocsStatus['state'];
  done: number;
  stop: AbortController;
}

/**
 * Xinu Host for these jobs, without a Mac. A page looks as what is drawn on it: its picture is made of a digest of its
 * steps and pictures, so two pages look the same when they are, and hidden words do not show.
 */
export class Desk {
  /** Each call of `docs.*`, and how a session was asked for. */
  readonly calls: { method: string; at: number; params: Json }[] = [];
  root = '';
  locked = false;
  /** Whether anybody is signed in, and whether this account is the one at the screen. */
  loggedIn = true;
  onConsole = true;
  /** Lines on a page of a file, from 1. */
  words: (file: string, page: number) => WordsLine[] = () => [];
  /** Nothing that was started ends by itself. */
  isStuck = false;
  /** `docs.cancel` gets no answer. */
  isDeaf = false;
  /** How long each step lasts. */
  stepMs = 0;
  /** Changes what a step has made, right before it is said to be done. */
  after: (ask: DocsStartParams, folder: string) => void | Promise<void> = () => undefined;
  readonly #steps = new Map<string, Step>();
  readonly #drawn = new Map<string, { file: string; page: number }>();

  /** For a daemon that calls it over the channel. */
  readonly fixtures = {
    'docs.start': (p: Json) => this.#noted('docs.start', p) as Json,
    'docs.status': (p: Json) => this.#noted('docs.status', p) as Json,
    'docs.cancel': (p: Json) => this.#noted('docs.cancel', p) as Promise<Json>,
  };
  /** For a test without one. */
  readonly helper: Helper = {
    call: async (m, p) => {
      const { params, result } = helperMethods[m];
      if (!params(p)) throw new XinuError('invalid_argument', `${m} got a wrong argument`);
      const answer = await this.#noted(m, p);
      if (!result(answer)) throw new XinuError('tool_failed', `${m} gave another form`);
      return answer;
    },
  };
  of(method: string): { at: number; params: Json }[] {
    return this.calls.filter((c) => c.method === method);
  }

  #noted(method: string, params: unknown): unknown {
    this.calls.push({ method, at: performance.now(), params: params as Json });
    switch (method) {
      case 'system.session_state':
        return {
          ...{ loggedIn: this.loggedIn, onConsole: this.onConsole },
          ...{ locked: this.locked, displayOn: !this.locked },
        };
      case 'docs.start':
        return this.#start(params as DocsStartParams);
      case 'docs.status':
        return this.#status((params as { jobId: string }).jobId);
      case 'docs.cancel':
        return this.#cancel((params as { jobId: string }).jobId);
      default:
        throw new XinuError('unsupported', `${method} is not here`);
    }
  }
  #status(jobId: string): HelperResults['docs.status'] {
    const step = this.#steps.get(jobId);
    if (step === undefined) return { state: 'gone', done: 0 };
    return { step: step.name, state: step.state, done: step.done };
  }
  #cancel(jobId: string): Promise<HelperResults['docs.cancel']> {
    if (this.isDeaf) return new Promise(() => undefined);
    this.#steps.get(jobId)?.stop.abort();
    this.#steps.delete(jobId);
    return Promise.resolve({ ended: true });
  }
  #start(ask: HelperParams['docs.start']): HelperResults['docs.start'] {
    const stop = new AbortController();
    const step: Step = { name: ask.step, state: 'running', done: 0, stop };
    this.#steps.set(ask.jobId, step);
    const folder = join(this.root, 'work', 'file-jobs', ask.jobId);
    void this.#work(ask, folder, step).then(
      () => (step.state = 'done'),
      (e: unknown) => {
        if (!stop.signal.aborted) console.error(e);
        step.state = 'failed';
      },
    );
    return { started: true };
  }
  async #work(ask: DocsStartParams, folder: string, step: Step): Promise<void> {
    if (this.isStuck) await new Promise(() => undefined);
    const out = join(folder, ask.step);
    mkdirSync(out);
    const keep = (name: string, bytes: string | Buffer): void => writeFileSync(join(out, name), bytes);
    const wait = async (n: number): Promise<void> => {
      const total = Math.max(1, ask.pages?.length ?? ask.files.length);
      if (this.stepMs > 0) await new Promise((done) => setTimeout(done, this.stepMs / total));
      step.stop.signal.throwIfAborted();
      step.done = n;
    };
    const files = ask.files.map((name) => () => readFileSync(join(folder, name)));
    if (ask.op === 'read') {
      keep('read.json', JSON.stringify({ pages: await readOf(files[0]?.() ?? Buffer.alloc(0)) }));
      await wait(1);
    } else if (ask.op === 'render') {
      const all = await Promise.all(files.map(async (bytes) => looksOf(bytes())));
      const sizes: [number, number][] = [];
      for (const [i, { file, page, turn = 0 }] of (ask.pages ?? []).entries()) {
        const { size, turns, look, over } = all[file]?.[page - 1] ?? notThere();
        const isUpright = (turns + turn) % 180 === 0;
        const [w, h] = isUpright ? size : [size[1], size[0]];
        // Small pictures are enough where two are held against each other.
        const scale = ask.edge === undefined ? 0.1 : ask.edge / Math.max(w, h);
        const [wide, high] = [Math.round(w * scale), Math.round(h * scale)];
        const seed = createHash('sha256')
          .update(`${look} ${(turns + turn) % 360}`)
          .digest();
        const colour = [seed[0] ?? 0, seed[1] ?? 0, seed[2] ?? 0] as const;
        if (ask.form === 'png') keep(`p-${i + 1}.png`, png(wide, high, colour));
        else {
          const dots = Buffer.alloc(wide * high * 3);
          for (let k = 0; k < dots.length; k++) dots[k] = seed[(k >> 4) % 32] ?? 0;
          for (const { rect, look: own } of over) paint(dots, wide, high, turned(rect, turns + turn), own);
          keep(`p-${i + 1}.raw`, deflateRawSync(dots));
        }
        sizes.push([wide, high]);
        this.#drawn.set(`${ask.jobId} ${ask.step}/p-${i + 1}.png`, { file: ask.files[file] ?? '', page });
        await wait(i + 1);
      }
      keep('sizes.json', JSON.stringify(sizes));
    } else if (ask.op === 'ocr') {
      const lines = ask.files.map((name) => {
        const { file, page } = this.#drawn.get(`${ask.jobId} ${name}`) ?? notThere();
        return this.words(file, page);
      });
      keep('words.json', JSON.stringify(lines));
      await wait(ask.files.length);
    } else throw new Error('it prints nothing here');
    await this.after(ask, out);
  }
}
const notThere = (): never => {
  throw new Error('there is no such page');
};

async function readOf(bytes: Buffer): Promise<{ width: number; height: number; text: string }[]> {
  const doc = await openPdf(bytes);
  const looks = await looksOf(bytes);
  const pages = [];
  for (const [i, { size, turns }] of looks.entries()) {
    const [width, height] = turns % 180 === 0 ? size : [size[1], size[0]];
    pages.push({ width, height, text: (await doc.unit(i)).text });
  }
  return pages;
}
/** What is drawn on each page, as a digest. */
async function looksOf(
  bytes: Buffer,
): Promise<{ size: [number, number]; turns: number; look: string; over: Over[] }[]> {
  const l = await library();
  const pdf = await l.PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPages().map((page) => {
    const { width, height } = page.getCropBox();
    const turns = ((page.getRotation().angle % 360) + 360) % 360;
    return { size: [width, height], turns, ...lookOf(l, pdf, page) };
  });
}
/** What lies over a page, as a field: where it is seen on the upright page, from 0 to 1, and how it looks. */
interface Over {
  rect: Rect;
  look: string;
}
type Rect = [left: number, top: number, right: number, bottom: number];
/** A place on a page that is turned clockwise, a quarter at a time. */
function turned(rect: Rect, turns: number): Rect {
  let [left, top, right, bottom] = rect;
  for (let n = 0; n < (turns / 90) % 4; n++) [left, top, right, bottom] = [1 - bottom, left, 1 - top, right];
  return [left, top, right, bottom];
}
function paint(dots: Buffer, wide: number, high: number, [l, t, r, b]: Rect, look: string): void {
  const seed = Buffer.from(look, 'hex');
  for (let y = Math.floor(t * high); y < b * high; y++)
    for (let x = Math.floor(l * wide); x < r * wide; x++)
      for (const k of [0, 1, 2]) dots[(y * wide + x) * 3 + k] = seed[k] ?? 0;
}
/** What a page calls its letters and pictures. The writer names them anew on each page, and nobody sees it. */
const NAMES = /\/\S+(?=\s+(?:[\d.]+\s+Tf|Do)\b)/g;
function lookOf(l: Library, pdf: PDFDocument, page: PDFPage): { look: string; over: Over[] } {
  const hash = createHash('sha256');
  const bytesOf = (ref: unknown): Buffer => {
    const o = pdf.context.lookup(ref as never);
    return o instanceof l.PDFRawStream ? Buffer.from(l.decodePDFRawStream(o).decode()) : Buffer.alloc(0);
  };
  const contents = page.node.Contents();
  const steps =
    contents instanceof l.PDFArray ? contents.asArray() : [page.node.get(l.PDFName.of('Contents'))];
  // What draws nothing: the words behind a scan, and the marks that a writer puts around the steps of others.
  for (const text of steps.map((ref) => bytesOf(ref).toString('latin1').trim()))
    if (!/^(?:q|Q)?$|^q\s+BT\s+3 Tr/.test(text)) hash.update(text.replaceAll(NAMES, '/x'));
  const pictures = (at: PDFDict | undefined): void => {
    const all = at?.lookup(l.PDFName.of('XObject'));
    if (!(all instanceof l.PDFDict)) return;
    for (const [, ref] of all.entries()) {
      const o = pdf.context.lookup(ref);
      if (o instanceof l.PDFRawStream) hash.update(o.contents);
    }
  };
  pictures(page.node.Resources());
  const { x, y, width, height } = page.getCropBox();
  const over: Over[] = [];
  const annots = page.node.Annots();
  for (const [i] of (annots?.asArray() ?? []).entries()) {
    const one = annots?.lookup(i);
    if (!(one instanceof l.PDFDict)) continue;
    const [own, rect] = [one.lookup(l.PDFName.of('AP')), one.lookup(l.PDFName.of('Rect'))];
    if (!(own instanceof l.PDFDict) || !(rect instanceof l.PDFArray)) continue;
    const { x: left, y: low, width: w, height: h } = rect.asRectangle();
    const [u, v] = [(left - x) / width, 1 - (low + h - y) / height];
    const look = createHash('sha256')
      .update(bytesOf(own.get(l.PDFName.of('N'))))
      .digest('hex');
    over.push({ rect: [u, v, u + w / width, v + h / height], look });
  }
  return { look: hash.digest('hex'), over };
}
