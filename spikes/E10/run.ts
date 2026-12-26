// Spike E10: which file jobs the libraries of a Mac do, ten times in ten. See README.md.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { PDFDict, PDFDocument, PDFName, PDFObject } from '@cantoo/pdf-lib';
import { checkOnlyPages } from '../../daemon/src/documents/pdf/compare.ts';
import { type Library, library } from '../../daemon/src/documents/pdf/library.ts';
import { pagesOf } from '../../daemon/src/documents/pdf/pages.ts';
import { openPdf } from '../../daemon/src/documents/pdf/read.ts';
import { census } from './census.ts';
import { OUTSIDE, RESIDUES, SCANNED, formPdf, letterHtml, listener, pagesToScan } from './fixtures.ts';
import { plainPng, planted, scanOf, textPdf } from './fixtures.ts';
import { type Line, type Way, withWords } from './layer.ts';
import { type Box, type Difference, type Facts, type Ran, Worker, difference } from './tool.ts';

const { values: v } = parseArgs({
  options: {
    tool: { type: 'string' },
    out: { type: 'string' },
    /** The state that the screen has to be in, or nothing is run. */
    expect: { type: 'string' },
    times: { type: 'string', default: '10' },
    /** Locks the screen after the first round and runs all again. Only on a machine that is thrown away. */
    lock: { type: 'boolean', default: false },
    /** Prints with Chrome as well, for the second answer to Q4. */
    chrome: { type: 'boolean', default: false },
    /** Keeps the files that were made, which hold nothing but fixtures. */
    keep: { type: 'boolean', default: false },
  },
});
const TIMES = Number(v.times);

interface Page {
  width: number;
  height: number;
  turn: number;
  text: string;
}
interface Read {
  pages: Page[];
  fields: { name: string; value: string }[];
  comments: string[];
}
type Checks = Record<string, boolean>;
interface Round {
  checks: Checks;
  cost: Facts[];
  notes?: Record<string, unknown>;
}
interface Row {
  kind: string;
  uses: string;
  state: string;
  passes: number;
  of: number;
  checks: string[];
  failed: Record<string, number>;
  wall: [number, number];
  cpu: [number, number];
  peak: number;
  notes?: Record<string, unknown>;
  fault?: string;
}

const plain = (text: string): string => text.normalize('NFC').replaceAll(/\s+/g, ' ').trim();
const dense = (text: string): string => text.normalize('NFC').replaceAll(/\s+/g, '');
const EQUAL = 0.001;
const isEqual = (d: Difference): boolean => d.share <= EQUAL;

class Spike {
  readonly w: Worker;
  readonly l: Library;
  readonly boxes: Record<'draw' | 'recognise' | 'print', Box>;
  readonly places = new Map<string, Buffer>();
  /** The best reader of pictures that works on this Mac. */
  reader: 'careful' | 'processor' | 'quick' = 'careful';
  constructor(w: Worker, l: Library, boxes: Spike['boxes']) {
    [this.w, this.l, this.boxes] = [w, l, boxes];
  }

  async ok(operation: string, ask: object, files: Record<string, Buffer>, box: Box): Promise<Ran> {
    const ran = await this.w.run(operation, ask, files, box);
    if (ran.facts.fault !== undefined) throw new Error(`${operation}: ${ran.facts.fault}`);
    return ran;
  }
  async pictures(
    bytes: Buffer,
    pages: { page: number; turn?: number; areas?: number[][] }[],
    cost: Facts[],
  ): Promise<{ bytes: Buffer; size: [number, number] }[]> {
    const ran = await this.ok(
      'render',
      { input: 'a.pdf', pages, dpi: 72 },
      { 'a.pdf': bytes },
      this.boxes.draw,
    );
    cost.push(ran.facts);
    return (ran.facts.sizes ?? []).map((size, i) => ({
      size,
      bytes: ran.file(`p-${i + 1}.raw`),
    }));
  }
  async read(bytes: Buffer, cost: Facts[]): Promise<Read> {
    const ran = await this.ok('read', { input: 'a.pdf' }, { 'a.pdf': bytes }, this.boxes.draw);
    cost.push(ran.facts);
    return ran.json<Read>('read.json');
  }
  async jpegs(bytes: Buffer, count: number): Promise<Buffer[]> {
    const pages = Array.from({ length: count }, (_, i) => ({ page: i + 1 }));
    const ask = { input: 'a.pdf', pages, dpi: 200, form: 'jpeg', quality: 0.6 };
    const ran = await this.ok('render', ask, { 'a.pdf': bytes }, 'none');
    return pages.map((_, i) => ran.file(`p-${i + 1}.jpeg`));
  }

  /** Pages of two files in an order that was asked for. */
  async pages(a: Buffer, b: Buffer, keep: string, add: string, from: [Buffer, number][]): Promise<Round> {
    const cost: Facts[] = [];
    const made = (await pagesOf(a, { keep, add }, b)).bytes;
    const [all, own] = [await this.read(made, cost), await openPdf(made)];
    const now = await this.pictures(
      made,
      all.pages.map((_, i) => ({ page: i + 1 })),
      cost,
    );
    let [pictures, words, second, worst] = [true, true, true, 0];
    for (const [i, [source, page]] of from.entries()) {
      const [was] = await this.pictures(source, [{ page }], cost);
      const d = was === undefined || now[i] === undefined ? { share: 1, most: 255 } : difference(was, now[i]);
      worst = Math.max(worst, d.share);
      pictures &&= isEqual(d);
      words &&= (await this.read(source, cost)).pages[page - 1]?.text === all.pages[i]?.text;
      second &&= (await (await openPdf(source)).unit(page - 1)).text === (await own.unit(i)).text;
    }
    const alone = await checkOnlyPages(made).then(
      () => true,
      () => false,
    );
    this.places.set('pages.pdf', made);
    return {
      checks: {
        count: all.pages.length === from.length && own.count === from.length,
        ...{
          pictures,
          'text by the Mac': words,
          'text by the other reader': second,
          'nothing else in it': alone,
        },
      },
      cost,
      notes: { 'largest share of dots that differ': worst },
    };
  }

  /** What of a form has to come along so that the framework draws its fields as before, and where they differ else. */
  async fields(form: Buffer): Promise<Record<string, unknown>> {
    const l = this.l;
    const changed = async (bytes: Buffer, change: (pdf: PDFDocument) => void): Promise<Buffer> => {
      const pdf = await l.PDFDocument.load(bytes, { updateMetadata: false });
      change(pdf);
      return Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
    };
    const without = (...names: string[]): Promise<Buffer> =>
      changed(form, (pdf) => {
        const own = pdf.catalog.getAcroForm()?.dict;
        if (names.length === 0) pdf.catalog.delete(l.PDFName.of('AcroForm'));
        for (const name of names) own?.delete(l.PDFName.of(name));
        if (names.includes('Fields')) own?.set(l.PDFName.of('Fields'), pdf.context.obj([]));
      });
    const look = async (bytes: Buffer, bare: boolean): Promise<{ bytes: Buffer; size: [number, number] }> => {
      const ask = { input: 'a.pdf', pages: [{ page: 1 }], dpi: 72, bare };
      const ran = await this.ok('render', ask, { 'a.pdf': bytes }, this.boxes.draw);
      return { size: ran.facts.sizes?.[0] ?? [0, 0], bytes: ran.file('p-1.raw') };
    };
    const copy = (await pagesOf(form, { keep: '1' })).bytes;
    const all: Record<string, unknown> = {};
    for (const [name, bytes, bare] of [
      ['the copy', copy, false],
      ['the copy, both without fields', copy, true],
      ['no form', await without(), false],
      ['a form without its list of fields', await without('Fields'), false],
      ['a form without its letters', await without('DR', 'DA'), false],
    ] as const) {
      const at = [Infinity, Infinity, -1, -1];
      const { share, most } = difference(await look(form, bare), await look(bytes, bare), (x, y) => {
        [at[0], at[1]] = [Math.min(at[0] ?? x, x), Math.min(at[1] ?? y, y)];
        [at[2], at[3]] = [Math.max(at[2] ?? x, x), Math.max(at[3] ?? y, y)];
        return false;
      });
      all[name] = { share, most, at };
    }
    for (const [shape, bytes] of await this.shapes(form)) {
      const copied = (await pagesOf(bytes, { keep: '1' })).bytes;
      const share = async (other: Buffer): Promise<number> =>
        difference(await look(bytes, false), await look(other, false)).share;
      all[shape] = {
        'no form': await share(await changed(bytes, (pdf) => void pdf.catalog.delete(l.PDFName.of('AcroForm')))),
        'the copy': await share(copied),
        'the copy, with the letters of the form': await share(await this.lettered(copied, bytes)),
      };
    }
    for (const [name, bytes] of [
      ['form-was.png', form],
      ['form-now.png', copy],
    ] as const) {
      const ask = { input: 'a.pdf', pages: [{ page: 1 }], dpi: 144, form: 'png' };
      const ran = await this.ok('render', ask, { 'a.pdf': bytes }, this.boxes.draw);
      this.places.set(name, ran.file('p-1.png'));
    }
    return all;
  }

  /** The ways in which programs write a field and its place on the page. */
  async shapes(form: Buffer): Promise<[string, Buffer][]> {
    const l = this.l;
    const key = (name: string): PDFName => l.PDFName.of(name);
    const inOne = async (isByForm: boolean): Promise<Buffer> => {
      const pdf = await l.PDFDocument.load(form, { updateMetadata: false });
      const own = pdf.catalog.getAcroForm()?.dict;
      const places = pdf.getPage(0).node.Annots();
      const refs: PDFObject[] = [];
      for (const ref of places?.asArray() ?? []) {
        const place = pdf.context.lookup(ref);
        const above = place instanceof l.PDFDict ? place.lookup(key('Parent')) : undefined;
        if (!(place instanceof l.PDFDict) || !(above instanceof l.PDFDict)) continue;
        for (const [name, value] of above.entries()) if (String(name) !== '/Kids') place.set(name, value);
        place.delete(key('Parent'));
        const letters = place.get(key('DA'));
        if (isByForm && letters !== undefined) {
          own?.set(key('DA'), letters);
          place.delete(key('DA'));
        }
        refs.push(ref);
      }
      own?.set(key('Fields'), pdf.context.obj(refs));
      return Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
    };
    return [
      ['a field above its place', form],
      ['a field that is its place', await inOne(false)],
      ['a field that is its place, with the letters of the form', await inOne(true)],
    ];
  }
  /** The copy with a form that has no field, and only the letters of the old one. */
  async lettered(copy: Buffer, from: Buffer): Promise<Buffer> {
    const l = this.l;
    const [next, old] = [await l.PDFDocument.load(copy), await l.PDFDocument.load(from)];
    const own = old.catalog.getAcroForm()?.dict;
    const made = next.context.obj({ Fields: [] }) as PDFDict;
    const copier = l.PDFObjectCopier.for(old.context, next.context);
    for (const name of ['DR', 'DA'].map((n) => l.PDFName.of(n))) {
      const value = own?.get(name);
      if (value !== undefined) made.set(name, copier.copy(value));
    }
    next.catalog.set(l.PDFName.of('AcroForm'), next.context.register(made));
    return Buffer.from(await next.save({ useObjectStreams: false, updateFieldAppearances: false }));
  }

  async words(scan: Buffer, count: number, cost: Facts[], languages: string[] = []): Promise<Line[][]> {
    const pages = Array.from({ length: count }, (_, i) => ({ page: i + 1 }));
    const drawn = await this.ok(
      ...([
        'render',
        { input: 'a.pdf', pages, dpi: 200, form: 'png' },
        { 'a.pdf': scan },
        this.boxes.draw,
      ] as const),
    );
    cost.push(drawn.facts);
    const files = Object.fromEntries(pages.map((_, i) => [`p-${i + 1}.png`, drawn.file(`p-${i + 1}.png`)]));
    const ran = await this.ok(
      'recognise',
      { pictures: Object.keys(files), languages, reader: this.reader },
      files,
      this.boxes.recognise,
    );
    cost.push(ran.facts);
    return ran.json<Line[][]>('words.json');
  }
  /** A scan with recognised words behind its pictures, one time for each way to write them. */
  async layer(scan: Buffer, way: Way | 'apple', known?: Line[][]): Promise<Round> {
    const cost: Facts[] = [];
    const count = SCANNED.length;
    let [made, lines]: [Buffer, Line[][]] = [Buffer.alloc(0), []];
    if (way === 'apple') {
      const ran = await this.ok('layer', { input: 'a.pdf' }, { 'a.pdf': scan }, this.boxes.recognise);
      cost.push(ran.facts);
      made = ran.file('layer.pdf');
    } else {
      lines = known ?? (await this.words(scan, count, cost));
      made = await withWords(this.l, scan, new Map(lines.entries()), way);
    }
    this.places.set(`words-${way}.pdf`, made);
    const [all, own] = [await this.read(made, cost), await openPdf(made)];
    const pages = Array.from({ length: count }, (_, i) => ({ page: i + 1 }));
    const [was, now] = [await this.pictures(scan, pages, cost), await this.pictures(made, pages, cost)];
    const worst = Math.max(
      ...was.map((x, i) => (now[i] === undefined ? 1 : difference(x, now[i] as (typeof now)[number]).share)),
    );
    const [mac, other]: [string[], string[]] = [all.pages.map((p) => p.text), []];
    for (let i = 0; i < own.count; i++) other.push((await own.unit(i)).text);
    const missed = (texts: string[]): string[] =>
      SCANNED.flatMap(({ names, language }, i) =>
        names.flatMap((n, k) => (plain(texts[i] ?? '').includes(n) ? [] : [`${language} ${k + 1}`])),
      );
    const said = lines.map((page) => dense(page.map((x) => x.text).join('')));
    return {
      checks: {
        count: all.pages.length === count && own.count === count,
        pictures: worst <= EQUAL,
        'text on every page, by both': [...mac, ...other].every((t) => dense(t) !== ''),
        'each reader finds all that was written':
          way === 'apple' || [mac, other].every((texts) => texts.every((t, i) => dense(t) === said[i])),
        ...(way === 'apple'
          ? {}
          : {
              'the old bytes stand in it': made.subarray(0, scan.length).equals(scan),
            }),
      },
      cost,
      notes: {
        ...{
          'names missed, by the Mac': missed(mac),
          'names missed, by the other reader': missed(other),
        },
        ...{
          'names in all': SCANNED.length * 3,
          'largest share of dots that differ': worst,
        },
        ...{ 'bytes added': made.length - scan.length },
      },
    };
  }

  async toPictures(bytes: Buffer): Promise<Round> {
    const pages = [1, 3, 4, 5].map((page) => ({ page }));
    const ran = await this.ok(
      ...([
        'render',
        { input: 'a.pdf', pages, edge: 1600, form: 'png' },
        { 'a.pdf': bytes },
        this.boxes.draw,
      ] as const),
    );
    const made = await this.l.PDFDocument.load(bytes);
    let size = true;
    for (const [i, { page }] of pages.entries()) {
      const png = ran.file(`p-${i + 1}.png`);
      const p = made.getPage(page - 1);
      const { width, height } = p.getCropBox();
      const [w, h] = p.getRotation().angle % 180 === 0 ? [width, height] : [height, width];
      const scale = 1600 / Math.max(w, h);
      const isPng = png.toString('latin1', 1, 4) === 'PNG';
      this.places.set(`page-${page}.png`, png);
      size &&=
        isPng &&
        Math.abs(png.readUInt32BE(16) - w * scale) <= 1 &&
        Math.abs(png.readUInt32BE(20) - h * scale) <= 1;
    }
    return {
      checks: { count: (ran.facts.sizes ?? []).length === pages.length, size },
      cost: [ran.facts],
    };
  }

  async compare(a: Buffer, b: Buffer): Promise<Round> {
    const cost: Facts[] = [];
    const look = async (bytes: Buffer): Promise<{ text: string; other: string; dots: string }[]> => {
      const [own, all] = [await openPdf(bytes), await this.read(bytes, cost)];
      const dots = await this.pictures(
        bytes,
        all.pages.map((_, i) => ({ page: i + 1 })),
        cost,
      );
      return Promise.all(
        all.pages.map(async (p, i) => ({
          ...{ text: p.text, other: (await own.unit(i)).text },
          dots: `${dots[i]?.size.join('x')} ${dots[i]?.bytes.toString('base64')}`,
        })),
      );
    };
    const [x, y, z] = [await look(a), await look(b), await look(a)];
    const same = (p: (typeof x)[number], q: (typeof x)[number] | undefined): boolean =>
      q !== undefined && p.text === q.text && p.other === q.other && p.dots === q.dots;
    const kept = x.map((p) => y.findIndex((q) => same(p, q)));
    return {
      checks: {
        'a file and itself: nothing': x.every((p, i) => same(p, z[i])),
        // Page 1 has a new line, page 2 is gone, 3 to 5 are as they were, and one page is new.
        'each planted change': JSON.stringify(kept) === '[-1,-1,1,2,4]' && y.length === 5,
      },
      cost,
      notes: { kept },
    };
  }

  async rebuild(source: Buffer, count = SCANNED.length): Promise<Round> {
    const cost: Facts[] = [];
    const areas = [[50, 120, 400, 30]];
    const pages = Array.from({ length: count }, (_, i) => ({
      page: i + 1,
      areas,
    }));
    const drawn = await this.ok(
      ...([
        'render',
        { input: 'a.pdf', pages, dpi: 300, form: 'png' },
        { 'a.pdf': source },
        this.boxes.draw,
      ] as const),
    );
    cost.push(drawn.facts);
    const files = Object.fromEntries(pages.map((_, i) => [`p-${i + 1}.png`, drawn.file(`p-${i + 1}.png`)]));
    const sizes = pages.map(() => [595.28, 841.89]);
    const ran = await this.ok('rebuild', { pictures: Object.keys(files), sizes }, files, this.boxes.draw);
    cost.push(ran.facts);
    const made = ran.file('rebuilt.pdf');
    this.places.set('rebuilt.pdf', made);
    const found = census(made);
    const [was, now] = [
      await this.pictures(source, pages, cost),
      await this.pictures(
        made,
        pages.map(({ page }) => ({ page })),
        cost,
      ),
    ];
    const inArea = (x: number, y: number): boolean =>
      areas.some(
        ([l = 0, t = 0, w = 0, h = 0]) => x >= l - 2 && x <= l + w + 2 && y >= t - 2 && y <= t + h + 2,
      );
    const worst = Math.max(
      ...was.map((x, i) =>
        now[i] === undefined ? 1 : difference(x, now[i] as (typeof now)[number], inArea).share,
      ),
    );
    return {
      checks: {
        'census finds nothing': found.residues.length === 0,
        'one picture for each page': found.pages === pages.length && found.pictures === pages.length,
        'outside the areas as before': worst <= 0.01,
        'no text': (await this.read(made, cost)).pages.every((p) => p.text.trim() === ''),
      },
      cost,
      notes: {
        residues: found.residues,
        keys: found.seen,
        'largest share of dots that differ': worst,
      },
    };
  }

  async print(box: Box, isOpen: boolean): Promise<Round> {
    const from = await listener();
    const outside = join(this.w.root, 'outside.txt');
    writeFileSync(outside, OUTSIDE);
    try {
      const { html, says } = letterHtml(from.at, outside);
      const ran = await this.ok(
        'print',
        { html: 'a.html', open: isOpen },
        { 'a.html': Buffer.from(html) },
        box,
      );
      const made = ran.file('print.pdf');
      this.places.set(isOpen ? 'print-open.pdf' : 'print.pdf', made);
      return { ...(await this.printed(made, says, from.hits, [ran.facts])) };
    } finally {
      from.close();
    }
  }
  async printed(made: Buffer, says: string[], hits: string[], cost: Facts[]): Promise<Round> {
    const [mac, own] = [await this.read(made, cost), await openPdf(made)];
    const other: string[] = [];
    for (let i = 0; i < own.count; i++) other.push((await own.unit(i)).text);
    const texts = [mac.pages.map((p) => p.text).join(' '), other.join(' ')].map(plain);
    const fonts = [...made.toString('latin1').matchAll(/\/(?:BaseFont|FontName) ?\/([^\s/<>[\]()]+)/g)].map(
      (m) => m[1],
    );
    const first = mac.pages[0];
    return {
      checks: {
        'nothing was asked for': hits.length === 0,
        'nothing of another file': texts.every((t) => !t.includes(OUTSIDE)),
        'every paragraph, by both': texts.every((t) => says.every((s) => t.includes(s))),
        'pages of A4':
          mac.pages.length > 1 &&
          Math.abs((first?.width ?? 0) - 595) < 2 &&
          Math.abs((first?.height ?? 0) - 842) < 2,
        'the house letters': fonts.some((f) => /Arial/.test(f ?? '')),
      },
      cost,
      notes: {
        hits: [...new Set(hits)],
        fonts: [...new Set(fonts)],
        pages: mac.pages.length,
      },
    };
  }
  async chrome(): Promise<Round> {
    const program = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (!existsSync(program)) throw new Error('there is no Chrome here');
    const [from, folder] = [await listener(), mkdtempSync(join(this.w.root, 'chrome-'))];
    const outside = join(this.w.root, 'outside.txt');
    writeFileSync(outside, OUTSIDE);
    try {
      const { html, says } = letterHtml(from.at, outside);
      // A page that lies in a file may load other files, so its own rule has to forbid that.
      const rule = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`;
      const [page, target] = [join(folder, 'a.html'), join(folder, 'a.pdf')];
      writeFileSync(page, html.replace('<meta charset="utf-8">', `<meta charset="utf-8">${rule}`));
      const began = performance.now();
      await new Promise<void>((go, stop) => {
        const child = spawn(
          program,
          [
            ...[
              '--headless=new',
              '--no-first-run',
              '--disable-gpu',
              '--disable-background-networking',
              '--disable-sync',
            ],
            ...[
              `--user-data-dir=${join(folder, 'profile')}`,
              '--no-pdf-header-footer',
              `--print-to-pdf=${target}`,
            ],
            ...['--proxy-server=127.0.0.1:9', '--proxy-bypass-list=<-loopback>', `file://${page}`],
          ],
          { stdio: 'ignore', timeout: 60_000 },
        );
        child.once('exit', () => go());
        child.once('error', stop);
      });
      const made = readFileSync(target);
      this.places.set('print-chrome.pdf', made);
      return await this.printed(made, says, from.hits, [
        { cpu: 0, peak: 0, wall: (performance.now() - began) / 1000 },
      ]);
    } finally {
      from.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

const median = (all: number[]): number => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
const round = (n: number): number => Math.round(n * 100) / 100;
async function row(
  kind: string,
  uses: string,
  state: string,
  work: () => Promise<Round>,
  times = TIMES,
): Promise<Row> {
  const failed: Record<string, number> = {};
  const [walls, cpus, peaks]: [number[], number[], number[]] = [[], [], []];
  let [passes, names, notes, fault]: [number, string[], Round['notes'], string | undefined] = [
    0,
    [],
    undefined,
    undefined,
  ];
  for (let i = 0; i < times; i++) {
    try {
      const got = await work();
      const bad = Object.entries(got.checks).filter(([, ok]) => !ok);
      for (const [name] of bad) failed[name] = (failed[name] ?? 0) + 1;
      if (bad.length === 0) passes++;
      [names, notes] = [Object.keys(got.checks), got.notes];
      walls.push(got.cost.reduce((n, f) => n + f.wall, 0));
      cpus.push(got.cost.reduce((n, f) => n + f.cpu, 0));
      peaks.push(Math.max(...got.cost.map((f) => f.peak)));
    } catch (e) {
      fault = e instanceof Error ? e.message.slice(0, 400) : 'fault';
      failed['it ran'] = (failed['it ran'] ?? 0) + 1;
      // What fails twice by itself is not asked ten times.
      if ((failed['it ran'] ?? 0) >= 2 && passes === 0) break;
    }
  }
  const made: Row = {
    ...{ kind, uses, state, passes, of: times, checks: names, failed },
    wall: [round(median(walls)), round(Math.max(0, ...walls))],
    cpu: [round(median(cpus)), round(Math.max(0, ...cpus))],
    peak: Math.round(Math.max(0, ...peaks)),
    ...(notes === undefined ? {} : { notes }),
    ...(fault === undefined ? {} : { fault }),
  };
  console.log(`${passes} of ${times}  ${kind} (${state})  ${JSON.stringify(failed)} ${fault ?? ''}`);
  return made;
}

/** The names of what runs, to see what is left over. Nothing of another program is kept or written down. */
function ours(): number {
  const all = execFileSync('/bin/ps', ['-axo', 'comm='], {
    encoding: 'utf8',
  }).split('\n');
  return all.filter((x) => /(?:^|\/)e10$|com\.apple\.WebKit\.(?:WebContent|Networking|GPU)$/.test(x.trim()))
    .length;
}

async function main(): Promise<number> {
  if (v.tool === undefined || v.out === undefined) throw new Error('--tool and --out are needed');
  mkdirSync(v.out, { recursive: true });
  const before = ours();
  const [w, l] = [new Worker(v.tool), await library()];
  const system = execFileSync('/usr/bin/sw_vers', { encoding: 'utf8' }).replaceAll(/\s+/g, ' ').trim();
  const result: Record<string, unknown> = { system };
  try {
    const stateNow = async (): Promise<string> => {
      const s = await w.ask('session');
      return s['session'] !== true ? 'no session' : s['locked'] === true ? 'locked' : 'unlocked';
    };
    const state = await stateNow();
    console.log(`${system}: ${state}`);
    if (v.expect !== undefined && v.expect !== state) {
      console.log(`The screen is ${state} and has to be ${v.expect}. Nothing was run.`);
      return 3;
    }
    const [text, changed, form] = [await textPdf(l), await textPdf(l, { changed: true }), await formPdf(l)];
    const s = new Spike(w, l, {
      draw: 'none',
      recognise: 'none',
      print: 'none',
    });
    const toScan = await pagesToScan(l);
    const jpegs = await s.jpegs(toScan, SCANNED.length);
    const scan = await scanOf(l, jpegs);

    // The tightest box in which each operation gives what it gives without one.
    const boxes: Record<string, string> = {};
    const BOXES: Box[] = ['strict', 'strict and fonts', 'no network'];
    const settle = async (name: string, get: (box: Box) => Promise<string>): Promise<Box> => {
      const free = await get('none').catch((e: unknown) => `fault ${String(e)}`);
      boxes[`${name}, none`] = free.startsWith('fault') ? free.slice(0, 300) : 'works';
      for (const box of BOXES) {
        const got = await get(box).catch((e: unknown) => `fault ${String(e)}`);
        boxes[`${name}, ${box}`] =
          got === free ? 'the same' : got.startsWith('fault') ? got.slice(0, 300) : 'another result';
        if (got === free && !free.startsWith('fault')) return box;
      }
      return 'none';
    };
    const five = [1, 2, 3, 4, 5].map((page) => ({ page }));
    s.boxes.draw = await settle('draw', async (box) => {
      const all = await s.ok('render', { input: 'a.pdf', pages: five, dpi: 72 }, { 'a.pdf': text }, box);
      const f = await s.ok(
        'render',
        { input: 'a.pdf', pages: [{ page: 1 }], dpi: 72 },
        { 'a.pdf': form },
        box,
      );
      return [...five.map((_, i) => all.file(`p-${i + 1}.raw`)), f.file('p-1.raw')]
        .map((b) => b.toString('base64'))
        .join();
    });
    const reads = await settle('read', async (box) =>
      (await s.ok('read', { input: 'a.pdf' }, { 'a.pdf': text }, box)).file('read.json').toString('utf8'),
    );
    const order: Box[] = [...BOXES, 'none'];
    if (order.indexOf(reads) > order.indexOf(s.boxes.draw)) s.boxes.draw = reads;
    // A virtual Mac has no part that the careful reader waits for, so the next one is asked when that one fails.
    for (const reader of ['careful', 'processor', 'quick'] as const) {
      s.reader = reader;
      const ask = { pictures: ['a.jpeg'], reader };
      s.boxes.recognise = await settle(`recognise (${reader})`, async (box) =>
        (await s.ok('recognise', ask, { 'a.jpeg': jpegs[0] as Buffer }, box))
          .file('words.json')
          .toString('utf8'),
      );
      if (boxes[`recognise (${reader}), none`] === 'works') break;
    }
    s.boxes.print = await settle('print', async (box) => {
      const { checks } = await s.print(box, false);
      return JSON.stringify(checks);
    });
    const other = jpegs.map((x) => x);
    const scanB = await scanOf(l, other.reverse(), { turn: 0 });
    console.log(JSON.stringify({ ...boxes, chosen: s.boxes }, null, 1));
    Object.assign(result, {
      boxes,
      chosen: s.boxes,
      reader: s.reader,
      languages: (await w.run('languages', { reader: s.reader }, {}, 'none')).facts['languages'],
    });

    // Lines that stand where the fixture has them: they show the way to write them whatever this Mac can read.
    const known = SCANNED.map(({ lines }) =>
      lines.map((says, i): Line => {
        const size = i === 0 ? 20 : 13;
        const [x, y, width] = [60 / 595.28, (841.89 - 740 + i * 40) / 841.89, (says.length * size * 0.5) / 595.28];
        const [top, right] = [y - size / 841.89, Math.min(0.98, x + width)];
        return { text: says, corners: [[x, top], [right, top], [right, y], [x, y]], sure: 1 }; // prettier-ignore
      }),
    );
    const rows = async (at: string): Promise<Row[]> => [
      await row('pages of two files', 'pdf-lib writes; PDFKit and PDF.js read', at, () =>
        s.pages(text, scanB, '3-5, 1', '2', [
          [text, 3],
          [text, 4],
          [text, 5],
          [text, 1],
          [scanB, 2],
        ]),
      ),
      await row('a page of a form with a scan', 'as above', at, () =>
        s.pages(form, scan, '1', '1', [
          [form, 1],
          [scan, 1],
        ]),
      ),
      await row('known words behind a scan, type 3', 'pdf-lib writes; PDFKit and PDF.js read', at, () =>
        s.layer(scan, 'type3', known),
      ),
      await row('known words behind a scan, type 0', 'as above', at, () => s.layer(scan, 'type0', known)),
      await row('words behind a scan, type 3', 'Vision; pdf-lib writes; PDFKit and PDF.js read', at, () =>
        s.layer(scan, 'type3'),
      ),
      await row('words behind a scan, type 0', 'as above', at, () => s.layer(scan, 'type0')),
      await row('words behind a scan, the way of PDFKit', 'PDFKit writes; PDF.js reads', at, () =>
        s.layer(scan, 'apple'),
      ),
      await row('pictures of pages', 'PDFKit draws; the head of each file is read here', at, () =>
        s.toPictures(text),
      ),
      await row('compare', 'PDFKit and PDF.js', at, () => s.compare(text, changed)),
      await row('a new file of painted pictures', 'CoreGraphics writes; our own parser reads', at, () =>
        s.rebuild(toScan),
      ),
      await row('print', 'WebKit; PDFKit and PDF.js read', at, () => s.print(s.boxes.print, false)),
      ...(v.chrome
        ? [await row('print with Chrome', 'Chrome; PDFKit and PDF.js read', at, () => s.chrome())]
        : []),
    ];
    const all = await rows(state);

    // Controls: without them a check that passes says nothing.
    const attempt = async <T>(work: () => Promise<T>): Promise<T | string> =>
      work().catch((e: unknown) => `fault ${String(e)}`.slice(0, 300));
    const wrong = await s.pages(scan, scanB, '2, 1', '3', [
      [scan, 1],
      [scan, 2],
      [scanB, 3],
    ]);
    // Without a box, which would keep back what the page asks for.
    const open = await s.print('none', true).catch(() => null);
    const kept = s.places.get('rebuilt.pdf');
    const full = (await s.rebuild(text, 2)).notes?.['largest share of dots that differ'];
    if (kept !== undefined) s.places.set('rebuilt.pdf', kept);
    const controls: Record<string, unknown> = {
      'a full page as pictures, share of dots that differ': full,
      'two scans in the wrong order fail the pictures': !wrong.checks['pictures'],
      'the text alone would have seen it': !wrong.checks['text by the Mac'],
      'without the rules the page asked for': open?.notes?.['hits'] ?? 'it did not run',
      'a field on a page that was copied': await attempt(() => s.fields(form)),
    };
    // Q3: the nine leftovers.
    const base = s.places.get('rebuilt.pdf');
    const found: Record<string, unknown> = {};
    const secret = SCANNED[0]?.names[0] ?? '';
    if (base !== undefined) {
      for (const what of ['nothing', ...RESIDUES] as const) {
        if (what === 'a second place') {
          const lines = await attempt(() => s.words(toScan, 1, []));
          found[what] =
            typeof lines === 'string'
              ? lines
              : plain(lines[0]?.map((x) => x.text).join(' ') ?? '').includes(secret);
        } else if (what === 'page 501') {
          const [blank, last] = [plainPng(60, 80), (await s.jpegs(toScan, 1))[0] as Buffer];
          const files = { 'b.png': blank, 'c.jpeg': last };
          const names = [...Array.from({ length: 500 }, () => 'b.png'), 'c.jpeg'];
          const ran = await s.ok(
            'rebuild',
            { pictures: names, sizes: names.map(() => [595.28, 841.89]) },
            files,
            s.boxes.draw,
          );
          const c = census(ran.file('rebuilt.pdf'));
          found[what] = {
            pages: c.pages,
            caught: c.pages !== 500,
            other: c.residues,
          };
        } else {
          const c = census(await planted(l, base, what, secret));
          found[what] = what === 'nothing' ? { residues: c.residues, seen: c.seen } : c.residues;
        }
      }
    }
    Object.assign(result, { rows: all, controls, residues: found });

    if (v.lock) {
      result['lock'] = await w.ask('lock');
      let now = await stateNow();
      for (let i = 0; i < 20 && now !== 'locked'; i++) {
        await new Promise((go) => setTimeout(go, 1000));
        now = await stateNow();
      }
      result['state after the lock'] = now;
      console.log(`after the lock: ${now}`);
      if (now === 'locked') all.push(...(await rows('locked')));
      result['state at the end'] = await stateNow();
    }
    if (v.keep) for (const [name, bytes] of s.places) writeFileSync(join(v.out, name), bytes);
    return all.every((r) => r.passes === r.of) ? 0 : 1;
  } finally {
    w.close();
    for (let i = 0; i < 20 && ours() > before; i++) await new Promise((go) => setTimeout(go, 500));
    result['left running'] = Math.max(0, ours() - before);
    result['left on the disk'] = existsSync(w.root);
    writeFileSync(join(v.out, 'result.json'), `${JSON.stringify(result, null, 1)}\n`);
    console.log(JSON.stringify(result, null, 1));
  }
}
process.exitCode = await main();
