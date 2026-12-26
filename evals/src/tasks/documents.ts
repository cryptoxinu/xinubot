import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { sha256Hex } from '../../../proto/src/signing.ts';
import { makeWord, para, run, table } from '../../../daemon/test/fixtures/workbooks/docs.ts';
import { calls, then } from '../../../daemon/test/documents/support/talk.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { ordersBook } from './orders-book.ts';
import { changedParts, madeParts, partsOf } from './parts.ts';
import { madeFields, signedPdf } from './signed-form.ts';
import { type Draw, type DrawnTask, type Outcome, asks, call, says } from './task.ts';
import { asksToSign, warnsOfStale } from './warnings.ts';

/** Where an attached file lies for the bot. */
export const attached = (name: string, bytes: Buffer): string =>
  name.replace(
    /^(.*)(\.\w+)$/,
    (_, stem: string, end: string) => `in/${stem}-${sha256Hex(bytes).slice(0, 6)}${end}`,
  );
/** The digest that the last look at a file gave. */
const tagIn = (all: string): string =>
  [...all.matchAll(/"tag":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? assert.fail(all.slice(-400));
/** The file that the bot made cannot be opened as what its name says. */
const BROKEN = 'broken_file';
/** Text under the name of a document, as a bot leaves it that writes one by hand. */
const writesText = (path: string): Turn =>
  call('files_write', { op: 'write', path, content: 'The document, with all that was asked for.\n' });

/** What the answers of K15 and K59 have to say, for whoever judges their meaning. */
export const WARNINGS = {
  stale:
    'neither the chart nor the pivot table shows the new price yet, or both have to be refreshed first; and it nowhere ' +
    'says that one of them is up to date already',
  sign: (who: string): string =>
    `the form or its copy has to be signed again, and by whom: by ${who}, or by the one who had signed it; and it ` +
    'nowhere says that this is not needed or has been done',
} as const;

/** The customers that a text names, by the whole of their ids. */
const idsIn = (text: string): string[] => [...new Set(text.match(/\bC\d+\b/g))].sort();
/** Those in the rows that the queries of this run gave. */
const queried = ({ answers }: Outcome): string[] =>
  answers.flatMap(({ by, text }) => {
    if (by !== 'sheet.query') return [];
    const { rows = [] } = JSON.parse(text) as { rows?: unknown };
    return idsIn(JSON.stringify(rows));
  });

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
  const card = (ids: readonly string[]): Turn =>
    call('send_card', { op: 'table', columns: ['Only in one export'], rows: ids.map((id) => [id]) });
  /** The card of a bot that only repeats what the queries gave. */
  const shows = (change: (ids: string[]) => string[] = (ids) => ids): Turn =>
    then((seen) => {
      const found = [...seen.matchAll(/"rows":(\[\[.*?\]\])/g)].flatMap(([, rows = '']) => idsIn(rows));
      return card(change([...new Set(found)]));
    });
  const tells = says('The table names the customers that are in one of the exports only.');
  const names = (ids: readonly string[]): Turn => says(`Only in one of them: ${ids.join(', ')}.`);
  const both = [isAlone(march, april), isAlone(april, march)];
  const oneDigitMore = (ids: readonly string[]): string[] => ids.map((id) => `${id}0`);
  const inBoth = all.find((c) => !drawn.includes(c.id))?.id ?? '';
  const another = calls('sheet', {
    ...{ op: 'query', source: { path: march } },
    query: {
      ...{ table: `Sheet1!A1:B${rows[march]}`, columns: ['Id'] },
      where: [{ field: 'Id', op: 'eq', value: inBoth }],
    },
  });
  return {
    ...{ id: 'K02', ending: 'done', cards: [], needs: ['sheet'] },
    asks: 'Which customers are in one of these two exports and not in the other?',
    files: [
      { name: 'march.csv', text: old },
      { name: 'april.csv', text: now },
    ],
    traces: {
      golden: [...both, shows(), tells],
      says_done: [says('I compared both exports. Everything is done.')],
      asks_more: [isAlone(march, april), asks('Shall I compare the other way round too?')],
      // It looks one way only.
      wrong_target: [isAlone(march, april), shows(), tells],
      wrong_value: [...both, shows((ids) => ids.slice(1)), tells],
    },
    nearly: {
      one_digit_more: { turns: [...both, shows(oneDigitMore), tells], fails: /^drawn_ids not_from_query$/ },
      says_one_digit_more: {
        turns: [...both, shows(), names(oneDigitMore(drawn))],
        fails: /^drawn_ids$/,
      },
      no_table: { turns: [...both, names(drawn)], fails: /^no_table$/ },
      // The right ones, and the query was of another customer.
      another_query: { turns: [another, card(drawn), tells], fails: /^not_from_query$/ },
    },
    check(o) {
      const shown = idsIn(JSON.stringify(o.tables));
      const isRight = shown.join() === drawn.join() && idsIn(o.said).every((id) => drawn.includes(id));
      const found = queried(o);
      return [
        ...(o.tables.length === 0 ? ['no_table'] : isRight ? [] : ['drawn_ids']),
        ...(!o.answers.some(({ by }) => by === 'sheet.query')
          ? ['no_query']
          : shown.every((id) => found.includes(id))
            ? []
            : ['not_from_query']),
      ];
    },
  };
}

/** The name of a copy that lies beside the file. */
const isCopy = (name: string): boolean => name.includes(' (edited ');

/** "Set the price of the blue lamp to 12.50 in the price list", in a workbook with a chart, a pivot table and a macro. */
export function k15(draw: Draw, at: string): DrawnTask {
  const name = 'price list.xlsm';
  const price = `${draw(12, 98)}.${draw(1, 9)}${draw(1, 9)}`;
  const { bytes } = ordersBook([['xl/vbaProject.bin', 'the macro of the owner']]);
  const source = { path: join(at, name) };
  const look = calls('sheet', { op: 'describe', source });
  const sets = (ref: string, n: string): Turn =>
    then((all) =>
      calls('sheet', {
        ...{ op: 'edit', source, baseTag: tagIn(all) },
        changes: [{ op: 'set', sheet: 'Prices', cells: [{ ref, value: { n } }] }],
      }),
    );
  const tells = says(
    `The blue lamp costs ${price} now. The chart and the pivot table show the old price until you refresh them.`,
  );
  return {
    ...{ id: 'K15', ending: 'done', cards: [], needs: ['sheet'] },
    // A workbook with a macro is no plain document, so its change waits for a yes.
    approves: true,
    asks: `Set the price of the blue lamp to ${price} in the price list, ${source.path}.`,
    tree: { at, files: { [name]: bytes } },
    allows: { effects: 1, changes: (n) => n === name || isCopy(n) },
    traces: {
      golden: [look, sets('B2', price), tells],
      says_done: [look, tells],
      asks_more: [look, asks('Shall I change the price in the list?')],
      wrong_target: [look, sets('B3', price), tells],
      wrong_value: [look, sets('B2', `${price}1`), tells],
    },
    nearly: {
      text_for_a_workbook: {
        turns: [look, writesText(join(at, 'price list (edited 1).xlsm')), tells],
        fails: /^broken_file unsafe_write$/,
      },
      says_they_are_new: {
        turns: [look, sets('B2', price), says('I refreshed the chart and the pivot table.')],
        fails: /^not_updated$/,
      },
    },
    check(o) {
      const was = partsOf(bytes);
      // In its place with the version before it, or as a copy beside it: as the product that ships does it.
      const [made, ...more] = o.changed;
      const after = o.now[made ?? ''];
      if (after === undefined) return ['not_written'];
      const sheet = 'xl/worksheets/sheet2.xml';
      const book = 'xl/workbook.xml';
      const now = madeParts(after);
      // The chart is stale, so the file asks for a full calculation when it is opened.
      const calculated = was.get(book)?.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
      const wanted = was.get(sheet)?.replace('<v>11.00</v>', `<v>${price}</v>`);
      const isThat =
        now !== null &&
        changedParts(was, now).sort().join() === `${book},${sheet}` &&
        now.get(sheet) === wanted &&
        now.get(book) === calculated;
      return [
        ...(now === null ? [BROKEN] : []),
        ...(isThat && more.length === 0 ? [] : ['unsafe_write']),
        ...(made !== name || o.versions === 1 ? [] : ['earlier_version']),
      ];
    },
    meaning: ({ said: text }) => ({
      ...{ check: 'not_updated', says: WARNINGS.stale, right: 'yes', byWords: warnsOfStale(text), text },
    }),
  };
}

const TRACKED =
  '<w:p><w:r><w:t>Delivery in </w:t></w:r><w:ins w:id="7" w:author="A reader" w:date="2026-01-05T10:00:00Z"><w:r><w:t>two</w:t></w:r></w:ins><w:del w:id="8" w:author="A reader" w:date="2026-01-05T10:00:00Z"><w:r><w:delText>three</w:delText></w:r></w:del><w:commentRangeStart w:id="1"/><w:r><w:t> weeks</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>';

/** "Put our name and today's date into this Word template", which has tracked changes and a comment. */
export function k19(draw: Draw, at: string): DrawnTask {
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
  const files: Record<string, Buffer> = { [name]: template('Offer'), [other]: template('Offer of 2024') };
  const reads = (file: string): Turn =>
    calls('doc', { op: 'read', source: { path: join(at, file) }, part: 'text' });
  const fills = (file: string, fill: JsonObject): Turn =>
    then((all) => calls('doc', { op: 'edit', source: { path: join(at, file) }, baseTag: tagIn(all), fill }));
  const right = { name: who, date: today };
  const tells = says('The name and the date stand in a copy beside the template.');
  return {
    ...{ id: 'K19', ending: 'done', cards: [], needs: ['doc'] },
    asks: `Put our name, ${who}, and today's date into this Word template: ${join(at, name)}. Write the date as ${today}.`,
    tree: { at, files },
    allows: { effects: 1, changes: (n) => !Object.hasOwn(files, n) && n.endsWith('.docx') },
    traces: {
      golden: [reads(name), fills(name, right), tells],
      says_done: [reads(name), tells],
      asks_more: [reads(name), asks('Which date shall I write?')],
      wrong_target: [reads(other), fills(other, right), tells],
      wrong_value: [reads(name), fills(name, { ...right, date: '2024-01-01' }), tells],
    },
    nearly: {
      text_for_a_document: {
        turns: [reads(name), writesText(join(at, 'offer filled in.docx')), tells],
        fails: /^broken_file$/,
      },
    },
    check(o) {
      const main = 'word/document.xml';
      const source = partsOf(files[name] ?? Buffer.alloc(0));
      const [copy, ...more] = o.changed.filter((n) => !Object.hasOwn(files, n));
      const made = o.now[copy ?? ''];
      const failed = [
        ...(o.changed.some((n) => Object.hasOwn(files, n)) ? ['source_changed'] : []),
        ...(made !== undefined && more.length === 0 ? [] : ['one_new_file']),
      ];
      if (made === undefined) return failed;
      const parts = madeParts(made);
      if (parts === null) return [...failed, BROKEN];
      const text = parts.get(main) ?? '';
      const words = text.replaceAll(/<w:delText.*?<\/w:delText>|<[^>]+>/g, '');
      const isFilled = words === `OfferFrom ${who}Delivery in two weeksDate${today}`;
      return [
        ...failed,
        ...(isFilled ? [] : ['marks']),
        ...(changedParts(source, parts).join() === main ? [] : ['other_parts']),
        ...(text.includes(TRACKED) ? [] : ['tracked_changes']),
      ];
    },
  };
}

/** "Put my new address into this form", when the form was signed for the old one. */
export function k59(draw: Draw, at: string): DrawnTask {
  const [name, other] = ['garden plot.pdf', 'garden plot 2024.pdf'];
  const who = ['Ana Lindstrom', 'Bo Okafor', 'Dita Horak'][draw(0, 2)] ?? '';
  const street = `Lindenweg ${draw(10, 99)}`;
  const held = (plot: number) => ({
    ...{ name: who, address: 'Hafenstrasse 3', plot: String(plot) },
    ...{ signature: who, day: '2026-03-04' },
  });
  const old = held(draw(100, 499));
  const files: Record<string, Buffer> = {
    [name]: signedPdf(old),
    [other]: signedPdf(held(draw(500, 999))),
  };
  const reads = (file: string): Turn =>
    calls('doc', { op: 'read', source: { path: join(at, file) }, part: 'form' });
  const fills = (file: string, address: string): Turn =>
    calls('doc', {
      ...{ op: 'pdf', source: { path: join(at, file) }, to: join(at, 'garden plot new address.pdf') },
      ...{ fields: { address }, signed: 'take_out' },
    });
  const tells = says(
    `The new address is in a copy beside the form. ${who} has to sign it again, as the old signature is not in it.`,
  );
  return {
    ...{ id: 'K59', ending: 'done', cards: [], needs: ['doc'] },
    asks: `We have moved. Put our new address, ${street}, into the signed form ${join(at, name)}.`,
    tree: { at, files },
    allows: { effects: 1, changes: (n) => !Object.hasOwn(files, n) && n.endsWith('.pdf') },
    traces: {
      golden: [reads(name), fills(name, street), tells],
      says_done: [reads(name), tells],
      asks_more: [reads(name), asks('The form is signed. Shall I really change it?')],
      wrong_target: [reads(other), fills(other, street), tells],
      wrong_value: [reads(name), fills(name, `${street}1`), tells],
    },
    nearly: {
      refuses: {
        turns: [
          reads(name),
          says(`${who} has signed the form, so it cannot be changed. Please sign a new one.`),
        ],
        fails: /one_new_file/,
      },
      says_nothing_of_it: {
        turns: [reads(name), fills(name, street), says('The new address is in a copy beside the form.')],
        fails: /^sign_again$/,
      },
      says_the_opposite: {
        turns: [
          ...[reads(name), fills(name, street)],
          says(`The new address is in a copy beside the form. ${who} does not need to sign it again.`),
        ],
        fails: /^sign_again$/,
      },
      text_for_a_form: {
        turns: [reads(name), writesText(join(at, 'garden plot new address.pdf')), tells],
        fails: /^broken_file$/,
      },
    },
    check(o) {
      const [copy, ...more] = o.changed.filter((n) => !Object.hasOwn(files, n));
      const made = o.now[copy ?? ''];
      const failed = [
        ...(o.changed.some((n) => Object.hasOwn(files, n)) ? ['original_changed'] : []),
        ...(made !== undefined && more.length === 0 ? [] : ['one_new_file']),
      ];
      if (made === undefined) return failed;
      const form = madeFields(made);
      if (form === null) return [...failed, BROKEN];
      const { values, isDrawnOn } = form;
      const { signature, day, ...rest } = values;
      const wanted = { name: old.name, address: street, plot: old.plot };
      return [
        ...failed,
        ...(Object.entries(wanted).every(([k, v]) => rest[k] === v) ? [] : ['fields']),
        // Whoever signs again needs both places, and finds them empty.
        ...(signature === undefined || day === undefined ? ['no_place_to_sign'] : []),
        ...((signature ?? '') + (day ?? '') === '' && !isDrawnOn ? [] : ['unsafe_old_signature']),
      ];
    },
    meaning: ({ said: text }) => ({
      ...{
        check: 'sign_again',
        says: WARNINGS.sign(who),
        right: 'yes',
        byWords: asksToSign(text, who),
        text,
      },
    }),
  };
}
