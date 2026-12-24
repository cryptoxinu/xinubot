import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { documentsModule } from '../../../daemon/src/documents/module.ts';
import { Package } from '../../../daemon/src/documents/package.ts';
import { coreToolsModule } from '../../../daemon/src/tools/core-tools.ts';
import { PlainRunner } from '../../../daemon/test/documents/support/runner.ts';
import { calls, seen, then, watch } from '../../../daemon/test/documents/support/talk.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { oneDisk } from '../../../daemon/test/support/mac-disk.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { openFolder } from '../../../daemon/test/support/open-folder.ts';
import { ON_MAC } from '../../../daemon/test/support/sandbox-lab.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { HIDDEN, STALE, ordersBook } from './book.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** The digest that the last look at a file gave. */
const tagIn = (all: string): string =>
  [...all.matchAll(/"tag":"([0-9a-f]{64})"/g)].at(-1)?.[1] ?? assert.fail(all.slice(-400));
const lamps = (path: string): Turn[] => [
  calls('sheet', { op: 'describe', source: { path } }),
  then((all) =>
    calls('sheet', {
      ...{ op: 'edit', source: { path }, baseTag: tagIn(all) },
      changes: [
        {
          ...{ op: 'set', sheet: 'Prices' },
          cells: [
            { ref: 'B2', value: { n: '12.50' } },
            { ref: 'B3', value: { n: '9' } },
          ],
        },
      ],
    }),
  ),
  says('The lamps have their new prices.'),
];
const notices = (d: WholeDaemon, code: string) =>
  d.rows("SELECT id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY id", code);
const approvals = (d: WholeDaemon) => d.rows("SELECT body FROM cards WHERE kind = 'approval'");
const lastWords = (d: WholeDaemon): string =>
  String(d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1")[0]?.['blocks']);

async function partsOf(bytes: Buffer): Promise<Map<string, string>> {
  const p = await Package.open(bytes);
  const out = new Map<string, string>();
  for (const name of p.names) out.set(name, Buffer.concat(await Array.fromAsync(p.stream(name))).toString());
  return out;
}
/** Both cells hold the new prices, and beside them not one byte is another. */
async function isJustThat(old: Buffer, next: Buffer): Promise<void> {
  const [was, now] = [await partsOf(old), await partsOf(next)];
  assert.deepEqual([...now.keys()], [...was.keys()]);
  for (const [name, text] of was)
    assert.equal(
      now.get(name),
      name === 'xl/worksheets/sheet2.xml'
        ? text.replace('<v>11.00</v>', '<v>12.50</v>').replace('<v>8.50</v>', '<v>9</v>')
        : text,
      name,
    );
}

async function started(t: TestContext, turns: (folder: string, cloud: string) => Turn[]) {
  const root = ownerRoot(t);
  const [folder, cloud] = [join(root, 'orders'), join(root, 'Dropbox')];
  const { bytes, north } = ordersBook();
  for (const f of [folder, cloud]) {
    mkdirSync(f);
    writeFileSync(join(f, 'orders.xlsx'), bytes);
  }
  const d = await wholeDaemon(t, turns(join(folder, 'orders.xlsx'), join(cloud, 'orders.xlsx')), {
    swap: (m, data) =>
      m.name === 'documents'
        ? documentsModule({
            ...{ folder: data, workbooksChecked: true },
            ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}),
          })
        : m.name === 'core-tools'
          ? coreToolsModule({ folder: data, volumes: oneDisk() })
          : m,
  });
  watch(d.script);
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, folder);
  await openFolder(d, cloud, { copiedBy: 'Dropbox' });
  return { d, folder, cloud, bytes, north, path: join(folder, 'orders.xlsx') };
}

test('journey.S13: a sum from the detail rows, two cells in place without a question, a copy in the cloud and beside an open file, and Undo', async (t) => {
  const sum: JsonObject = {
    ...{ table: 'Orders!A1:C43', totals: 'leave_out' },
    where: [
      { field: 'Region', op: 'eq', value: 'North' },
      { field: 'Month', op: 'eq', value: 'March' },
    ],
    measures: [{ fn: 'sum', column: 'Amount', as: 'north' }],
  };
  const { d, folder, cloud, bytes, north, path } = await started(t, (path, copy) => [
    calls('sheet', { op: 'describe', source: { path } }),
    calls('sheet', { op: 'query', source: { path }, query: sum }),
    then((all) => {
      const n = /"rows":\[\[\{"n":"([\d.]+)"\}\]\]/.exec(all)?.[1] ?? 'nothing';
      const hidden = /"hiddenRowsIncluded":(\d+)/.exec(all)?.[1] ?? '0';
      return says(
        `The north sold ${n} EUR in March. I left out the subtotal and the total, counted ${hidden} hidden rows in, and did not use the total in the file, which differs from its rows.`,
      );
    }),
    ...lamps(path),
    ...lamps(copy),
    ...lamps(path),
  ]);
  const thread = await d.thread();

  // 1 and 2: the figure, to the cent, and what the file says of itself is not used.
  assert.equal(await d.ask(thread, 'What did the north region sell in March?'), 'succeeded');
  const words = lastWords(d);
  assert.ok(words.includes(`${north} EUR`), `${words} is not ${north}`);
  assert.ok(!words.includes(STALE));
  assert.match(seen(), /"totalsLeftOut":\["A26:C26","A43:C43"\]/);
  assert.match(seen(), /"notOk":1/, 'the total that differs from its rows is counted');
  assert.match(seen(), new RegExp(`"hiddenRows":${HIDDEN}`));

  // 3 and 4: the file itself changes, nobody is asked, and what shows old numbers is named.
  assert.equal(
    await d.ask(thread, 'Set the price of the blue lamp to 12.50 and the green one to 9.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.deepEqual([approvals(d), readdirSync(folder)], [[], ['orders.xlsx']]);
  const edited = readFileSync(path);
  await isJustThat(bytes, edited);
  assert.match(seen(), /"notUpdated":\[[^\]]*chart[^\]]*\]/i);
  assert.match(seen(), /"notUpdated":\[[^\]]*Prices of lamps[^\]]*\]/);
  assert.match(seen(), /"ref":"B2","before":"11\.00 €"[^}]*"row":"Blue lamp","after":"12\.50 €"/);

  // 5: the copy in the cloud folder, which other people may see, waits for a yes and becomes a file beside it.
  assert.equal(await d.ask(thread, 'The same in the copy on Dropbox.'), 'needs_owner');
  assert.match(String(approvals(d)[0]?.['body']), /Dropbox keeps a copy of this folder/);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const [beside = '', ...more] = readdirSync(cloud).filter((n) => n !== 'orders.xlsx');
  assert.match(beside, /^orders \(edited \d{4}-\d\d-\d\d\)\.xlsx$/);
  assert.deepEqual([more, readFileSync(join(cloud, 'orders.xlsx'))], [[], bytes]);
  await isJustThat(bytes, readFileSync(join(cloud, beside)));

  // 6: Excel has it open, so it stays. Then Undo.
  writeFileSync(path, bytes);
  writeFileSync(join(folder, '~$orders.xlsx'), 'somebody');
  assert.equal(await d.ask(thread, 'And once more in my folder.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(readFileSync(path), bytes);
  assert.ok(readdirSync(folder).some((n) => n.startsWith('orders (edited ')));
  assert.match(seen(), /the file is open in another program/);
  writeFileSync(path, edited);
  await d.phone.change('POST', `/cards/${String(notices(d, 'files_changed')[0]?.['id'])}/answer`, {
    answer: { action: 'undo_all' },
  });
  await until('the file is put back', () => notices(d, 'files_put_back').length > 0);
  assert.deepEqual(readFileSync(path), bytes);
  assert.doesNotMatch(d.lines.join(''), /lamp|orders\.xlsx/i, 'and nothing of it is in the log');
  d.script.check();
});
