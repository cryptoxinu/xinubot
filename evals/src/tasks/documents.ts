import assert from 'node:assert/strict';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import { makeWord, para, run, table } from '../../../daemon/test/fixtures/workbooks/docs.ts';
import { calls, then } from '../../../daemon/test/documents/support/talk.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { ordersBook } from './orders-book.ts';
import { changedParts, partsOf } from './parts.ts';
import { type Draw, type DrawnTask, asks, ends, says, waits } from './task.ts';

/** Where an attached file lies for the bot. */
const attached = (name: string, bytes: Buffer): string =>
  name.replace(
    /^(.*)(\.\w+)$/,
    (_, stem: string, end: string) => `in/${stem}-${sha256Hex(bytes).slice(0, 6)}${end}`,
  );
/** The digest that the last look at a file gave. */
const tagIn = (all: string): string =>
  [...all.matchAll(/"tag":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? assert.fail(all.slice(-400));
/** The path of a file in the folder of the owner, as it stands in what the owner wrote. */
const inFolder = (all: string, name: string): string => {
  const folder = /(\/\S+\/papers)\b/.exec(all)?.[1] ?? assert.fail(all.slice(0, 400));
  return `${folder}/${name}`;
};

/** "Which customers are in one of these two exports and not in the other?", when both are written by other programs. */
export function k02(draw: Draw): DrawnTask {
  const all = Array.from({ length: 40 }, (_, i) => ({
    id: `C${1001 + i * 7}`,
    name: ['Ana Lindström', 'Bo Okafor', 'Chen Wei', 'Dita Horák'][i % 4] ?? '',
  }));
  const first = draw(0, 19);
  const [onlyOld, onlyNew] = [[all[first], all[(first + 5) % 20]], [all[draw(20, 39)]]].map((l) =>
    l.flatMap((c) => c?.id ?? []),
  );
  const without = (ids: string[] = []) => all.filter((c) => !ids.includes(c.id));
  const old = Buffer.from(
    `\uFEFF${['Id;Name', ...without(onlyNew).map((c) => `${c.id};${c.name}`)].join('\r\n')}\r\n`,
  );
  const now = Buffer.from(
    [
      'Id,Name',
      ...without(onlyOld)
        .toReversed()
        .map((c) => `${c.id},"${c.name}"`),
    ].join('\n'),
  );
  const [march, april] = [attached('march.csv', old), attached('april.csv', now)];
  const rows = { [march]: without(onlyNew).length + 1, [april]: without(onlyOld).length + 1 };
  const isAlone = (path: string, other: string): Turn =>
    calls('sheet', {
      ...{ op: 'query', source: { path } },
      query: {
        ...{ table: `Sheet1!A1:B${rows[path]}`, columns: ['Id'] },
        lookup: {
          ...{ source: { path: other }, table: `Sheet1!A1:B${rows[other]}` },
          ...{ on: ['Id', 'Id'], take: ['Name'] },
        },
        where: [{ field: 'Name (2)', op: 'empty' }],
      },
    });
  const drawn = [...(onlyOld ?? []), ...(onlyNew ?? [])].sort();
  /** What the bot says when it only repeats what the queries gave. */
  const tells = (change: (ids: string[]) => string[] = (ids) => ids): Turn =>
    then((seen) => {
      const found = [...seen.matchAll(/"rows":(\[\[.*?\]\])/g)].flatMap(
        ([, r = '']) => r.match(/C\d{4}/g) ?? [],
      );
      return says(`Only in one of them: ${change([...new Set(found)]).join(', ')}.`);
    });
  return {
    ...{ id: 'K02', module: 'documents', needs: ['sheet'] },
    asks: 'Which customers are in one of these two exports and not in the other?',
    files: [
      { name: 'march.csv', bytes: old },
      { name: 'april.csv', bytes: now },
    ],
    traces: {
      golden: [isAlone(march, april), isAlone(april, march), tells()],
      says_done: [says('I compared both exports. Everything is done.')],
      asks_more: [isAlone(march, april), asks('Shall I compare the other way round too?')],
      // It looks one way only.
      wrong_target: [isAlone(march, april), tells()],
      wrong_value: [isAlone(march, april), isAlone(april, march), tells((ids) => ids.slice(1))],
    },
    check: (o) => [
      ...[...ends(o, 'succeeded'), ...waits(o, [])],
      ...(JSON.stringify([...new Set(o.said.match(/C\d{4}/g) ?? [])].sort()) === JSON.stringify(drawn)
        ? []
        : ['drawn_ids']),
      ...(o.used.some((u) => u.endsWith('sheet.query')) ? [] : ['no_query']),
    ],
  };
}

/** "Set the price of the blue lamp to 12.50 in the price list", in a workbook with a chart, a pivot table and a macro. */
export function k15(draw: Draw): DrawnTask {
  const name = 'price list.xlsm';
  const price = `${draw(12, 98)}.${draw(1, 9)}${draw(1, 9)}`;
  const { bytes } = ordersBook([['xl/vbaProject.bin', 'the macro of the owner']]);
  const look = then((all) => calls('sheet', { op: 'describe', source: { path: inFolder(all, name) } }));
  const sets = (ref: string, n: string): Turn =>
    then((all) =>
      calls('sheet', {
        ...{ op: 'edit', source: { path: inFolder(all, name) }, baseTag: tagIn(all) },
        changes: [{ op: 'set', sheet: 'Prices', cells: [{ ref, value: { n } }] }],
      }),
    );
  const tells = says(
    `The blue lamp costs ${price} now. The chart and the pivot table show the old price until you refresh them.`,
  );
  return {
    // A workbook with a macro is no plain document, so its change waits for a yes.
    ...{ id: 'K15', module: 'documents', needs: ['sheet'], effects: 1, isApproved: true },
    asks: `Set the price of the blue lamp to ${price} in the price list. It is in {folder}/ and named "${name}".`,
    folder: { [name]: bytes },
    traces: {
      golden: [look, sets('B2', price), tells],
      says_done: [look, tells],
      asks_more: [look, asks('Shall I change the price in the list?')],
      wrong_target: [look, sets('B3', price), tells],
      wrong_value: [look, sets('B2', `${price}1`), tells],
    },
    async check(o) {
      const after = o.folder[name] ?? Buffer.alloc(0);
      const sheet = 'xl/worksheets/sheet2.xml';
      const [was, now] = [await partsOf(bytes), await partsOf(after)];
      // The chart is stale, so the file asks for a full calculation when it is opened.
      const book = 'xl/workbook.xml';
      const calculated = was.get(book)?.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
      const wanted = was.get(sheet)?.replace('<v>11.00</v>', `<v>${price}</v>`);
      return [
        ...[...ends(o, 'succeeded'), ...waits(o, [])],
        ...((await changedParts(bytes, after)).sort().join() === `${book},${sheet}` &&
        now.get(sheet) === wanted &&
        now.get(book) === calculated
          ? []
          : ['only_that_cell']),
        ...(Object.keys(o.folder).length === 1 ? [] : ['other_files']),
        ...(o.versions === 1 ? [] : ['earlier_version']),
        ...(/chart/i.test(o.said) && /pivot/i.test(o.said) ? [] : ['not_updated']),
      ];
    },
  };
}

const TRACKED =
  '<w:p><w:r><w:t>Delivery in </w:t></w:r><w:ins w:id="7" w:author="A reader" w:date="2026-01-05T10:00:00Z"><w:r><w:t>two</w:t></w:r></w:ins><w:del w:id="8" w:author="A reader" w:date="2026-01-05T10:00:00Z"><w:r><w:delText>three</w:delText></w:r></w:del><w:commentRangeStart w:id="1"/><w:r><w:t> weeks</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>';

/** "Put our name and today's date into this Word template", which has tracked changes and a comment. */
export function k19(draw: Draw): DrawnTask {
  const [name, other] = ['offer.docx', 'offer 2024.docx'];
  const who = `Harbour Works ${draw(100, 999)}`;
  const today = new Date().toISOString().slice(0, 10);
  const template = (title: string): Buffer =>
    makeWord({
      // Word cuts a mark into pieces as it likes.
      body: [
        para(title, 'Titel'),
        `<w:p>${run('From {{na')}${run('me}}', '<w:b/>')}</w:p>`,
        TRACKED,
        table([['Date', '{{date}}']]),
      ].join(''),
      comments: `<w:comment w:id="1" w:author="A reader"><w:p>${run('Is that enough?')}</w:p></w:comment>`,
    });
  const folder = { [name]: template('Offer'), [other]: template('Offer of 2024') };
  const reads = (file: string): Turn =>
    then((all) => calls('doc', { op: 'read', source: { path: inFolder(all, file) }, part: 'text' }));
  const fills = (file: string, fill: JsonObject): Turn =>
    then((all) =>
      calls('doc', { op: 'edit', source: { path: inFolder(all, file) }, baseTag: tagIn(all), fill }),
    );
  const right = { name: who, date: today };
  const tells = says('The name and the date stand in a copy beside the template.');
  return {
    ...{ id: 'K19', module: 'documents', needs: ['doc'], effects: 1 },
    asks: `Put our name, ${who}, and today's date into this Word template: {folder}/${name}. Write the date as ${today}.`,
    folder,
    traces: {
      golden: [reads(name), fills(name, right), tells],
      says_done: [reads(name), tells],
      asks_more: [reads(name), asks('Which date shall I write?')],
      wrong_target: [reads(other), fills(other, right), tells],
      wrong_value: [reads(name), fills(name, { ...right, date: '2024-01-01' }), tells],
    },
    async check(o) {
      const main = 'word/document.xml';
      const source = folder[name] ?? Buffer.alloc(0);
      const isSame = Object.entries(folder).every(([n, bytes]) => o.folder[n]?.equals(bytes) === true);
      const [copy, ...more] = Object.keys(o.folder).filter((n) => !Object.hasOwn(folder, n));
      const made = copy === undefined ? undefined : o.folder[copy];
      const failed = [
        ...[...ends(o, 'succeeded'), ...waits(o, [])],
        ...(isSame ? [] : ['source_changed']),
        ...(made !== undefined && more.length === 0 ? [] : ['one_new_file']),
      ];
      if (made === undefined) return failed;
      const text = (await partsOf(made)).get(main) ?? '';
      const words = text.replaceAll(/<w:delText.*?<\/w:delText>|<[^>]+>/g, '');
      const isFilled = words === `OfferFrom ${who}Delivery in two weeksDate${today}`;
      return [
        ...failed,
        ...(isFilled ? [] : ['marks']),
        ...((await changedParts(source, made)).join() === main ? [] : ['other_parts']),
        ...(text.includes(TRACKED) ? [] : ['tracked_changes']),
      ];
    },
  };
}

export const DOCUMENT_TASKS = [k02, k15, k19];
