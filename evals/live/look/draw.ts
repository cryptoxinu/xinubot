// `node evals/live/look/draw.ts <number> <folder>`: writes the pages that this number makes, for the test of `XinuKit`
// that draws them. It asks no model and costs nothing.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from '../../../tools/src/lib.ts';
import type { Drawing } from './look.ts';
import { type Page, pagesOf } from './pages.ts';

/** The number of a run, as the workflow gives it. */
export function numberOf(text: string | undefined): number {
  if (!/^\d{1,15}$/.test(text ?? '')) throw new Error('give the number that makes the pages');
  return Number(text) % 4_294_967_296;
}

/** Reads what was drawn: a picture for each page, and `times.json` with how long each took. */
export function readDrawings(folder: string, pages: readonly Page[]): Map<string, Drawing> {
  const times = JSON.parse(readFileSync(join(folder, 'times.json'), 'utf8')) as Record<string, number>;
  return new Map(
    pages.map(({ id }) => {
      const ms = times[id];
      if (ms === undefined) throw new Error(`${id} was not drawn`);
      return [id, { png: readFileSync(join(folder, `${id}.png`)), ms }];
    }),
  );
}

if (isMain(import.meta.url)) {
  const [number, folder] = process.argv.slice(2);
  const pages = pagesOf(numberOf(number));
  if (folder === undefined) throw new Error('give the folder');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'pages.json'), JSON.stringify(pages.map((p) => p.view)));
}
