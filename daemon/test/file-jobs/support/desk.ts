import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync, inflateSync } from 'node:zlib';
import type { PDFDict, PDFDocument, PDFPage } from '@cantoo/pdf-lib';
import type { DocsStartParams, DocsStatus, HelperParams, HelperResults, Json, PageArea } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { type Library, library } from '../../../src/documents/pdf/library.ts';
import { openPdf } from '../../../src/documents/pdf/read.ts';
import type { WordsLine } from '../../../src/documents/pdf/words.ts';
import { XinuError } from '../../../src/errors.ts';
import type { Helper } from '../../../src/helper/client.ts';
import { type Dots, type Extra, picturePdf, png } from './pdfs.ts';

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
  why?: Pick<DocsStatus, 'code' | 'message'>;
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
  /** Of a field or a note on a page, whose place nobody knows. */
  notes: (file: string, page: number) => string[] = () => [];
  /** What `rebuild` puts into its new file beside the pictures, and which places it leaves out. */
  extra: Extra = {};
  misses: (page: number, area: PageArea) => boolean = () => false;
  /** Nothing that was started ends by itself. */
  isStuck = false;
  /** A step of which the Mac says that its file would be too large. */
  isTooLarge: (ask: DocsStartParams) => boolean = () => false;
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
    return { step: step.name, state: step.state, done: step.done, ...step.why };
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
        if (e instanceof XinuError) step.why = { code: e.code, message: e.message };
        else if (!stop.signal.aborted) console.error(e);
        step.state = 'failed';
      },
    );
    return { started: true };
  }
  async #work(ask: DocsStartParams, folder: string, step: Step): Promise<void> {
    if (this.isStuck) await new Promise(() => undefined);
    const out = join(folder, ask.step);
    mkdirSync(out);
    if (this.isTooLarge(ask)) throw new XinuError('too_large', 'the pages are too large to be drawn');
    const keep = (name: string, bytes: string | Buffer): void => writeFileSync(join(out, name), bytes);
    const wait = async (n: number): Promise<void> => {
      const total = Math.max(1, ask.pages?.length ?? ask.files.length);
      if (this.stepMs > 0) await new Promise((done) => setTimeout(done, this.stepMs / total));
      step.stop.signal.throwIfAborted();
      step.done = n;
    };
    const files = ask.files.map((name) => () => readFileSync(join(folder, name)));
    if (ask.op === 'read') {
      const pages = await readOf(files[0]?.() ?? Buffer.alloc(0));
      const own = (page: number): { text: string }[] =>
        this.notes(ask.files[0] ?? '', page).map((text) => ({ text }));
      const told =
        ask.places === true ? pages.map((p, i) => ({ ...p, words: [...wordsOf(p), ...own(i + 1)] })) : pages;
      keep('read.json', JSON.stringify({ pages: told }));
      await wait(1);
    } else if (ask.op === 'render') {
      const all = await Promise.all(files.map(async (bytes) => looksOf(bytes())));
      const sizes: [number, number][] = [];
      for (const [i, { file, page, turn = 0 }] of (ask.pages ?? []).entries()) {
        const look = all[file]?.[page - 1] ?? notThere();
        const { wide, high, dots } = dotsOf(look, turn, ask);
        if (ask.form === 'png') keep(`p-${i + 1}.png`, png(wide, high, [dots[0] ?? 0, dots[1] ?? 0, 0]));
        else keep(`p-${i + 1}.raw`, deflateRawSync(dots));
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
    } else if (ask.op === 'rebuild') {
      const all = await Promise.all(files.map(async (bytes) => looksOf(bytes())));
      const painted: Dots[] = [];
      for (const [i, { file, page, areas = [] }] of (ask.pages ?? []).entries()) {
        const one = dotsOf(all[file]?.[page - 1] ?? notThere(), 0, ask);
        for (const a of areas.filter((area) => !this.misses(page, area))) black(one, a);
        painted.push(one);
        keep(`p-${i + 1}.png`, png(one.wide, one.high, [1, 2, 3]));
        this.#drawn.set(`${ask.jobId} ${ask.step}/p-${i + 1}.png`, { file: 'painted', page });
        await wait(i + 1);
      }
      keep('rebuilt.pdf', picturePdf(painted, this.extra));
      keep('sizes.json', JSON.stringify(painted.map(({ wide, high }) => [wide, high])));
    } else throw new Error('it prints nothing here');
    await this.after(ask, out);
  }
}
/** The file with these places painted over in black, as another program gives it back: one picture on each page. */
export async function blackedOut(
  bytes: Buffer,
  areas: Readonly<Record<number, readonly PageArea[]>>,
  extra: Extra = {},
): Promise<Buffer> {
  const pages = (await looksOf(bytes)).map((look, i) => {
    const one = dotsOf(look, 0, { dpi: 150 });
    for (const area of areas[i + 1] ?? []) black(one, area);
    return one;
  });
  return picturePdf(pages, extra);
}
const notThere = (): never => {
  throw new Error('there is no such page');
};

/** Two pictures that are held against each other need no more; a place on one has to have dots of its own. */
const scaleOf = ({ edge, dpi = 72 }: Pick<DocsStartParams, 'edge' | 'dpi'>, longest: number): number =>
  edge === undefined ? (dpi >= 150 ? 0.5 : 0.1) : edge / longest;
type Scale = Pick<DocsStartParams, 'edge' | 'dpi'>;
function dotsOf({ size, turns, look, over, own }: Look, turn: number, ask: Scale): Dots {
  const all = turns + turn;
  const [w, h] = all % 180 === 0 ? size : [size[1], size[0]];
  const scale = scaleOf(ask, Math.max(w, h));
  const [wide, high] = [Math.round(w * scale), Math.round(h * scale)];
  const dots = Buffer.alloc(wide * high * 3);
  if (own === undefined) {
    // Never black, so that a place that was not painted is not taken for one that was.
    const seed = createHash('sha256')
      .update(`${look} ${all % 360}`)
      .digest()
      .map((x) => x | 64);
    for (let k = 0; k < dots.length; k++) dots[k] = seed[(k >> 4) % 32] ?? 0;
    for (const { rect, look: drawn } of over) paint(dots, wide, high, turned(rect, all), drawn);
  } else
    for (let y = 0; y < high; y++)
      for (let x = 0; x < wide; x++) {
        const from = Math.floor((y * own.high) / high) * own.wide + Math.floor((x * own.wide) / wide);
        own.dots.copy(dots, (y * wide + x) * 3, from * 3, from * 3 + 3);
      }
  return { size: [w, h], wide, high, dots };
}
function black({ wide, high, dots }: Dots, { left, top, right, bottom }: PageArea): void {
  for (let y = Math.floor(top * high); y < Math.min(high, Math.ceil(bottom * high)); y++)
    dots.fill(
      0,
      (y * wide + Math.floor(left * wide)) * 3,
      (y * wide + Math.min(wide, Math.ceil(right * wide))) * 3,
    );
}
/** Where the words of `textPdf` stand: its letters are taken to be all as wide. */
function wordsOf({ width, height, text }: { width: number; height: number; text: string }): object[] {
  return text.split('\n').flatMap((all, n) =>
    [...all.matchAll(/\S+/g)].map((m) => ({
      text: m[0],
      area: {
        left: Math.min(1, (50 + m.index * 5.5) / width),
        top: Math.min(1, 1 - (790 - n * 14) / height),
        right: Math.min(1, (50 + (m.index + m[0].length) * 5.5) / width),
        bottom: Math.min(1, 1 - (777 - n * 14) / height),
      },
    })),
  );
}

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
interface Look {
  size: [number, number];
  turns: number;
  look: string;
  over: Over[];
  /** The dots of a page that `rebuild` has made. */
  own?: { wide: number; high: number; dots: Buffer };
}
async function looksOf(bytes: Buffer): Promise<Look[]> {
  const l = await library();
  const pdf = await l.PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPages().map((page) => {
    const { width, height } = page.getCropBox();
    const turns = ((page.getRotation().angle % 360) + 360) % 360;
    const own = pdf.getProducer()?.includes('Quartz') === true ? pictureOf(l, page) : undefined;
    return { size: [width, height], turns, ...lookOf(l, pdf, page), ...(own === undefined ? {} : { own }) };
  });
}
function pictureOf(l: Library, page: PDFPage): Look['own'] {
  const all = page.node.Resources()?.lookup(l.PDFName.of('XObject'));
  const picture = all instanceof l.PDFDict ? all.lookup(l.PDFName.of('Im1')) : undefined;
  if (!(picture instanceof l.PDFRawStream)) return undefined;
  const [wide, high] = ['Width', 'Height'].map((k) =>
    picture.dict.lookup(l.PDFName.of(k), l.PDFNumber).asNumber(),
  );
  return { wide: wide ?? 0, high: high ?? 0, dots: inflateSync(picture.contents) };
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
