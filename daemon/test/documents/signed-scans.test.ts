import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { PDFName } from '@cantoo/pdf-lib';
import { asks } from './support/hands.ts';

const MB = 1024 * 1024;
const [WIDE, HIGH] = [2480, 3508];

/** Twelve sheets of A4 with 300 dots for each inch in colour take 300 MB when all of them are held at once. */
it('pdf.scans_memory: a form on twelve scanned pages is looked at page by page, within 300 MB', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-scans-'));
  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const old = await asks(['Amount'], {}, (pdf) => {
    const { context } = pdf;
    for (let n = 1; n <= 12; n++) {
      const page = pdf.addPage([595, 842]);
      const dots = Buffer.alloc(WIDE * HIGH * 3, 255);
      // A line across each page, at another height, so that no two pages share one picture.
      dots.fill(20, WIDE * 3 * 100 * n, WIDE * 3 * (100 * n + 4));
      const kind = { Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', BitsPerComponent: 8 };
      const image = context.stream(deflateSync(dots, { level: 1 }), {
        ...{ ...kind, Width: WIDE, Height: HIGH, Filter: 'FlateDecode' },
      });
      page.node.setXObject(PDFName.of('Scan'), context.register(image));
      page.node.addContentStream(context.register(context.flateStream('q 595 0 0 842 0 0 cm /Scan Do Q')));
      page.drawText('Initials', { x: 400, y: 40, size: 10 });
      page.drawText('The rules of the garden that every tenant keeps to', { x: 50, y: 400, size: 10 });
    }
  });
  const path = join(folder, 'scans.pdf');
  writeFileSync(path, old);
  const { stdout } = await promisify(execFile)(process.execPath, [
    ...['--max-old-space-size=440', join(import.meta.dirname, 'support/peak.ts'), path, 'q0'],
  ]);
  const { peak, notes } = JSON.parse(stdout.slice(stdout.indexOf('{'))) as { peak: number; notes: string[] };
  t.diagnostic(`${Math.round(peak / MB)} MB at most`);
  assert.deepEqual(notes, [], 'nobody has to look at any of them');
  assert.ok(peak < 300 * MB, `${Math.round(peak / MB)} MB`);
});
