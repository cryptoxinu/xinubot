import { copyFileSync, existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ROOT, isMain } from './lib.ts';

/**
 * The pictures that the Mac jobs took while they tested, put in order for whoever looks at them: a folder for each page,
 * and in it one file for each device, size of letters and mode. Each job sorts its own, and one job lays them together.
 */
export interface Picture {
  /** The package and the page, such as `XinuRooms/held`. It is the folder too. */
  page: string;
  file: string;
  /** What `LookPicture` found. A `screen` is a picture of the whole app, taken by a test of the phone or by
   * `mac-screens.ts`; it has no reference. */
  state: 'missing' | 'differs' | 'alike' | 'screen';
  /** Where its reference is, or has to be, in the repository. */
  place?: string;
}

const STATES = ['missing', 'differs', 'alike'] as const;
/** The screens that Xcode takes by itself when a test fails are no pictures of a page. */
const BY_XCODE = /^(UI Snapshot|Screenshot) /;

const files = (folder: string): string[] =>
  globSync('**/*.png', { cwd: folder }).sort((a, b) => (a < b ? -1 : 1));
export const referenceOf = (file: string): string => file.replace(/\.png$/, '-reference.png');

/** Reads the place of a reference: package, device, page, size and mode. */
function fromPlace(path: string): Omit<Picture, 'state'> {
  const found =
    /(?:^|\/)(apps\/(?:.+\/)?([\w-]+)\/Tests\/(?:.+\/)?Pictures\/(phone|mac)\/([\w-]+?)(?:-(usual|largest))?-(light|dark)\.png)$/.exec(
      path,
    );
  if (found === null) throw new Error(`${path}: no place of a picture`);
  const [, place = '', from = '', device, name = '', size, mode] = found;
  return { page: `${from}/${name}`, file: `${[device, size, mode].filter(Boolean).join('-')}.png`, place };
}

/** Reads the name that a test of the phone gave its picture, such as `light-largest-house-end`. */
function fromName(name: string): Omit<Picture, 'state'> {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const said: string[] = [];
  while (words.length > 1 && /^(light|dark|largest|usual)$/.test(words[0] ?? ''))
    said.push(words.shift() ?? '');
  const isMode = (word: string): boolean => word === 'light' || word === 'dark';
  const mode = said.filter((word) => isMode(word));
  const size = said.filter((word) => !isMode(word));
  return { page: `XinuPhone/${words.join('-')}`, file: `${['phone', ...size, ...mode].join('-')}.png` };
}

interface Exported {
  attachments?: { exportedFileName: string; suggestedHumanReadableName: string }[];
}

export interface Taken {
  /** What `LookPicture` laid down below `XINU_PICTURES`: a folder for each state, and in it the whole path. In the
   * folder `screen` lie those of the Mac app, each below its page already. */
  look: string;
  /** What `xcresulttool export attachments` wrote. */
  screens: string;
}

/** Sorts what one job took into `out` and writes down what is there. Either of the two folders may be missing. */
export function gather(root: string, taken: Taken, out: string, part: string): Picture[] {
  const pictures: Picture[] = [];
  const put = (from: string, picture: Picture): void => {
    // Two tests may give their pictures one name. None takes the place of another.
    const { page, file } = picture;
    let free = file;
    for (let n = 2; existsSync(join(out, page, free)); n += 1)
      free = file.replace(/\.png$/, `-${String(n)}.png`);
    mkdirSync(join(out, page), { recursive: true });
    copyFileSync(from, join(out, page, free));
    pictures.push({ ...picture, file: free });
    if (picture.state === 'differs' && picture.place !== undefined)
      copyFileSync(join(root, picture.place), join(out, page, referenceOf(free)));
  };
  for (const state of STATES)
    for (const file of files(join(taken.look, state)))
      put(join(taken.look, state, file), { ...fromPlace(file), state });

  for (const file of files(join(taken.look, 'screen')))
    put(join(taken.look, 'screen', file), { page: dirname(file), file: basename(file), state: 'screen' });

  const manifest = join(taken.screens, 'manifest.json');
  const tests = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as Exported[]) : [];
  for (const { exportedFileName, suggestedHumanReadableName } of tests.flatMap((t) => t.attachments ?? [])) {
    const name = /^(.+?)(?:_\d+_[0-9A-F-]{36})?\.png$/.exec(suggestedHumanReadableName)?.[1];
    if (name === undefined || BY_XCODE.test(name)) continue;
    put(join(taken.screens, exportedFileName), { ...fromName(name), state: 'screen' });
  }
  // Also when there is none: so it can be told from a job that never came this far.
  mkdirSync(join(out, 'parts'), { recursive: true });
  writeFileSync(join(out, 'parts', `${part}.json`), `${JSON.stringify(pictures, null, 1)}\n`);
  return pictures;
}

const SAID = {
  missing: 'has no reference yet',
  differs: 'differs from its reference',
  alike: 'is like its reference',
  screen: 'the whole screen',
} as const;

const safe = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);

/** The page on which all of them can be looked through. What needs somebody's eyes stands first. */
export function overview(pictures: readonly Picture[], away: readonly string[]): string {
  const rank = (p: Picture): number => ['differs', 'missing', 'screen', 'alike'].indexOf(p.state);
  const pages = Map.groupBy(pictures, (p) => p.page);
  const first = (page: string): number => Math.min(...(pages.get(page) ?? []).map(rank));
  const order = [...pages.keys()].sort((a, b) => first(a) - first(b) || (a < b ? -1 : 1));
  const figure = (page: string, file: string, words: string): string =>
    `<figure><a href="${safe(`${page}/${file}`)}"><img loading="lazy" src="${safe(`${page}/${file}`)}" alt=""></a>` +
    `<figcaption>${safe(file.replace(/\.png$/, ''))}<br>${words}</figcaption></figure>`;
  const section = (page: string): string => {
    const shown = (pages.get(page) ?? []).toSorted((a, b) => (a.file < b.file ? -1 : 1));
    const figures = shown.flatMap((p) => [
      figure(page, p.file, SAID[p.state]),
      ...(p.state === 'differs' ? [figure(page, referenceOf(p.file), 'the reference')] : []),
    ]);
    return `<section><h2 id="${safe(page)}">${safe(page)}</h2><div>${figures.join('\n')}</div></section>`;
  };
  const missed =
    away.length === 0 ? '' : `<p><b>Not here: ${safe(away.join(', '))}.</b> These jobs left no pictures.</p>`;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Pictures</title>
<style>
body { font: 14px system-ui; margin: 24px; background: #8c8c8c; }
section > div { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
figure { margin: 0; } img { max-width: 320px; max-height: 700px; display: block; }
</style>
<h1>${String(pictures.length)} pictures</h1>
${missed}
<p>${order.map((page) => `<a href="#${safe(page)}">${safe(page)}</a>`).join(' · ')}</p>
${order.map(section).join('\n')}
</html>
`;
}

/** Writes `index.html` over all parts in a folder, and gives the parts that did not come. */
export function lay(folder: string, wanted: readonly string[]): string[] {
  const read = (part: string): Picture[] =>
    JSON.parse(readFileSync(join(folder, 'parts', `${part}.json`), 'utf8')) as Picture[];
  const away = wanted.filter((part) => !existsSync(join(folder, 'parts', `${part}.json`)));
  const pictures = wanted.filter((part) => !away.includes(part)).flatMap(read);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'index.html'), overview(pictures, away));
  return away;
}

if (isMain(import.meta.url)) {
  const [what, folder = '', ...rest] = process.argv.slice(2);
  if (what === 'gather' && rest.length === 3) {
    const [screens = '', out = '', part = ''] = rest;
    const pictures = gather(ROOT, { look: folder, screens }, out, part);
    for (const state of [...STATES, 'screen'] as const)
      console.log(`${state}: ${String(pictures.filter((p) => p.state === state).length)}`);
  } else if (what === 'lay' && rest.length > 0) {
    const away = lay(folder, rest);
    if (away.length > 0) console.log(`::warning::these jobs left no pictures: ${away.join(', ')}`);
  } else {
    throw new Error('gather <pictures> <screens> <out> <part>, or lay <folder> <part>...');
  }
}
