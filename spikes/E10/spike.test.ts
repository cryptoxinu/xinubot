import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from '../../daemon/src/documents/pdf/library.ts';
import { openPdf } from '../../daemon/src/documents/pdf/read.ts';
import { OF_THE_MAC, census } from './census.ts';
import { SCANNED, formPdf, pagesToScan, plainPng, textPdf } from './fixtures.ts';
import { type Line, type Way, withWords } from './layer.ts';

const own = import.meta.dirname;
const sources = [own, join(own, 'worker')].flatMap((folder) =>
  readdirSync(folder)
    .filter((name) => /\.(?:ts|swift|sh)$/.test(name) && name !== 'spike.test.ts')
    .map((name) => [name, readFileSync(join(folder, name), 'utf8')] as const),
);

void test('fixtures.synthetic: every fixture is made by the script, and none lies in the folder', async () => {
  const kept = readdirSync(own, { recursive: true }).map(String);
  assert.deepEqual(
    kept.filter((name) => /\.(?:pdf|png|jpe?g|docx|xlsx)$/i.test(name)),
    [],
  );
  const l = await library();
  for (const [bytes, count] of [
    [await textPdf(l), 5],
    [await formPdf(l), 1],
    [await pagesToScan(l), 4],
  ] as const)
    assert.equal((await openPdf(bytes)).count, count);
});

void test('no_vendor_app: no bundle id of a vendor and no Apple event', () => {
  for (const [name, text] of sources)
    assert.doesNotMatch(
      text,
      /com\.adobe|com\.microsoft|com\.apple\.(?:Preview|iWork|shortcuts)|NSAppleScript|osascript|AESend|NSAppleEventDescriptor|NSWorkspace/,
      name,
    );
});

for (const way of ['type3', 'type0'] as Way[])
  void test(`the words behind a page are read again, and the old bytes stand (${way})`, async () => {
    const l = await library();
    const pdf = await l.PDFDocument.create();
    for (const turn of [0, 90, 180, 270]) pdf.addPage([400, 600]).setRotation(l.degrees(turn));
    const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
    const lines: Line[] = SCANNED.map(({ names }, i) => ({
      text: names.join(' '),
      corners: [
        [0.1, 0.1 + i / 10],
        [0.8, 0.1 + i / 10],
        [0.8, 0.13 + i / 10],
        [0.1, 0.13 + i / 10],
      ],
      sure: 1,
    }));
    const made = await withWords(l, bytes, new Map([0, 1, 2, 3].map((n) => [n, lines])), way);
    assert.ok(made.subarray(0, bytes.length).equals(bytes));
    const doc = await openPdf(made);
    for (let i = 0; i < 4; i++) {
      // On a page that is turned the reader ends the line behind each word.
      const text = (await doc.unit(i)).text.replaceAll(/\s+/g, ' ');
      for (const { names } of SCANNED) assert.ok(text.includes(names.join(' ')), `page ${i + 1}: ${text}`);
    }
  });

void test('the census follows a file to its end, and refuses one with anything else in it', async () => {
  const l = await library();
  const pdf = await l.PDFDocument.create({ updateMetadata: false });
  pdf.addPage([60, 80]).drawImage(await pdf.embedPng(plainPng(60, 80)), {
    x: 0,
    y: 0,
    width: 60,
    height: 80,
  });
  const made = census(Buffer.from(await pdf.save({ useObjectStreams: false })));
  assert.equal(made.pages, 1);
  assert.equal(made.pictures, 1);
  assert.ok(census(await textPdf(l)).residues.length > 0);
  assert.ok(census(await formPdf(l)).residues.length > 0);
});

void test('a file of the Mac is known by its producer, which has a mark before each bracket', () => {
  assert.match(String.raw`macOS Version 27.0.1 \(Build 26A434\) Quartz PDFContext`, OF_THE_MAC);
  assert.doesNotMatch('Some Writer 3 (Build 26A434)', OF_THE_MAC);
});
