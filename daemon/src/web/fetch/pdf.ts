import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
// @ts-expect-error: the package has no types for it, and it is only handed on.
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Read } from './extract-job.ts';
import { visible } from './visible.ts';

// We are in a program of our own already. Given this, it starts no thread and looks for no file.
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

/** How the letters of some scripts are numbered. The bundler copies the folder beside the bundle. */
function charMaps(): string {
  const beside = join(import.meta.dirname, 'cmaps');
  if (existsSync(beside)) return `${beside}/`;
  return `${join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps')}/`;
}

export const MOST_PAGES = 50;

/** The text of a PDF, page by page. Nothing in it is run or drawn, and no file that it names is looked up. */
export async function readPdf(bytes: Uint8Array): Promise<Read> {
  const task = getDocument({
    ...{ data: bytes, verbosity: 0, isEvalSupported: false, disableFontFace: true, useSystemFonts: false },
    ...{ cMapUrl: charMaps(), cMapPacked: true, enableXfa: false, stopAtErrors: false },
  });
  try {
    const doc = await task.promise;
    const { info } = await doc.getMetadata();
    const { Title: title } = info as { Title?: unknown };
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MOST_PAGES); n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      const text = items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('');
      if (text.trim() !== '') pages.push(`## Page ${n}\n\n${text.trim()}`);
      page.cleanup();
    }
    return {
      ...{ title: typeof title === 'string' ? visible(title).slice(0, 300) : '', site: '', scripts: 0 },
      ...{ payers: false, text: visible(pages.join('\n\n')) },
      ...(doc.numPages > MOST_PAGES ? { pagesLeft: doc.numPages - MOST_PAGES } : {}),
    };
  } finally {
    await task.destroy();
  }
}
