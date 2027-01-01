import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { signed as putSigned } from '../support/engine-start.ts';
import { ownerRoot } from '../support/folders.ts';
import { says } from '../support/loop-lab.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { PIPELINE } from '../trackers/support/lab.ts';
import { builds, logOf, passes, signed, system, systemDay, tries } from './day.ts';
import { BOOK, COUNTS, type Sample, byHand } from './samples.ts';

// Whatever a system was given of the owner's keeps its mark: in what is read of its runs, in a trial that fails, and in
// what its steps have saved for each other and for later versions. Beside each stands one that was given nothing.

const TRACKER = 'tracker:personal/pipeline';
const PAPER = 'the boiler is from Alder';
const HOST = 'api.example.com';

/** A tracker with one firm, a folder with one paper, and a site that tells a rate. */
async function lab(t: TestContext) {
  const next: Turn[] = [];
  const y = await systemDay(t, () => next.shift(), {
    swap: onOneDisk,
    sites: (web) =>
      web.set(`${HOST}/v1/rate`, { type: 'application/json', body: JSON.stringify({ value: 1.1 }) }),
  });
  const { d, web } = y;
  for (const part of ['bots', 'trackers', 'core-tools']) assert.equal(await d.host.need(part), 'ready');
  d.store.tx((tx) => {
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
      files: [{ path: 'spaces/personal/trackers/pipeline.yaml', text: PIPELINE }],
    });
  });
  await d.phone.change('POST', '/trackers/personal/pipeline/records', {
    op: { type: 'upsert', values: { firm: 'Birch', stage: 'meeting' } },
  });
  const papers = join(ownerRoot(t), 'papers');
  mkdirSync(papers);
  writeFileSync(join(papers, 'old.txt'), PAPER);
  await openFolder(d, papers);
  const folder = String(d.rows('SELECT id FROM folders')[0]?.['id']);
  return {
    ...{ ...y, papers, folder },
    /** Asks in a new chat for these calls, and says what that chat holds since. */
    async asks(...turns: Turn[]): Promise<{ thread: string; labels: Labels }> {
      next.push(...turns);
      const thread = await d.thread();
      assert.equal(await d.ask(thread, 'Look at it for me.'), 'succeeded', `${y.back()}${logOf(d)}`);
      return { thread, labels: ofThread(d, thread) };
    },
    /** Builds it in a new chat. Gives the sheet that the owner has signed for it. */
    async signs(s: Sample): Promise<{ thread: string; sheet: string }> {
      next.push(...builds(s));
      const thread = await d.thread();
      return { thread, sheet: await signed(y, thread) };
    },
    hits: (): number => web.asked.filter((a) => a.host === HOST).length,
  };
}
const labelsIn = (x: Record<string, unknown> | undefined): Labels =>
  JSON.parse(String(x?.['labels'])) as Labels;
const ofThread = (d: WholeDaemon, id: string): Labels =>
  labelsIn(d.rows('SELECT labels FROM threads WHERE id = ?', id)[0]);
const isFrom = (labels: Labels, source: string, what: string): void => {
  assert.equal(labels.private, true, what);
  assert.ok(labels.privateSources.includes(source), `${what}: ${JSON.stringify(labels)}`);
};
const isOfNobody = (labels: Labels, what: string): void =>
  assert.deepEqual([labels.private, labels.privateSources], [false, []], what);
const named = (s: Sample, slug: string): Sample => ({ ...s, manifest: { ...s.manifest, slug, name: slug } });

const FIRMS = `const { rows } = JSON.parse(readFileSync(input.trackers.pipeline, 'utf8'));
const firms = rows.map((r) => r.values.firm);`;
const TELLS_FIRMS = byHand(
  `${FIRMS}
console.log(firms.join());
gives({ result: 'report', text: 'There are ' + firms.length, rows: firms.map((key) => ({ key, values: { n: 1 } })) });`,
  { reads: { trackers: ['pipeline'] } },
);
const readsPaper = (folder: string, then: string): Sample =>
  byHand(
    `const paper = readFileSync(input.folders['${folder}'] + '/old.txt', 'utf8');
${then}`,
    { reads: { folders: [folder] } },
  );

test('labels.logs: a new chat that reads the runs of a system has read what they were made from', async (t) => {
  const y = await lab(t);
  const tellsPaper = readsPaper(
    y.folder,
    "gives({ result: 'report', text: 'It says ' + paper, rows: [{ key: paper, values: { n: 1 } }] });",
  );
  await y.signs(named(TELLS_FIRMS, 'firms'));
  await y.signs(named(tellsPaper, 'papers'));
  await y.asks(...builds(named(byHand(COUNTS), 'plain')));
  const all = ['firms', 'papers', 'plain'];
  for (const [i, slug] of all.entries()) {
    await y.start(slug, 'count');
    await y.kept(i + 1);
  }
  assert.deepEqual(
    y.runs().map((r) => r['result']),
    ['report', 'report', 'report'],
    y.failed(),
  );
  for (const op of ['logs', 'status']) {
    const after = async (slug: string): Promise<Labels> =>
      (await y.asks(system(op, { slug }), says('There it is.'))).labels;
    const firms = await after('firms');
    if (op === 'logs') assert.match(y.back(), /Birch/);
    isFrom(firms, TRACKER, `${op} after a tracker`);
    const papers = await after('papers');
    if (op === 'logs') assert.match(y.back(), /the boiler is from Alder/);
    isFrom(papers, `folder:${y.folder}`, `${op} after a folder`);
    isOfNobody(await after('plain'), `${op} of one that was given nothing`);
  }
});

test('labels.failed: a trial that fails after it was given a file is as private as that file', async (t) => {
  const y = await lab(t);
  const fails = readsPaper(y.folder, 'console.log(paper); throw new Error(paper);');
  const { labels } = await y.asks(tries(fails), says('It does not work.'));
  assert.match(y.back(), /it failed, and nothing was kept/);
  assert.match(y.back(), /the boiler is from Alder/);
  isFrom(labels, `folder:${y.folder}`, 'the words of the file came back');
  // The same way out of one that was given nothing: from outside, and nothing of the owner's.
  const plain = await y.asks(tries(byHand("throw new Error('so not');")), says('Nor does this.'));
  assert.match(y.back(), /it failed, and nothing was kept/);
  assert.equal(plain.labels.untrusted, true);
  isOfNobody(plain.labels, 'a failure of code that was given nothing');
});

test('labels.steps: a step that reads what another has saved is as private as what that one was given', async (t) => {
  const y = await lab(t);
  const { d } = y;
  // Only the step that the file starts is given that file.
  const saves = byHand(
    `const [f] = input.event?.files ?? [];
gives({ result: 'nothing', state: { last: f === undefined ? 'nothing yet' : readFileSync(f.path, 'utf8') } });`,
    {},
    { trigger: { kind: 'file', path: { folderId: y.folder, relPath: '' } } },
  );
  const [first = {}] = saves.manifest['steps'] as JsonObject[];
  const second = {
    ...{ name: 'tells', run: [['node', 'src/tells.mjs']], trigger: { kind: 'manual' }, delivery: 'inbox' },
  };
  await y.signs({
    manifest: { ...saves.manifest, steps: [first, second] },
    files: {
      ...saves.files,
      'src/tells.mjs': `import { readFileSync, writeFileSync } from 'node:fs';
const { steps } = JSON.parse(readFileSync('in/input.json', 'utf8'));
writeFileSync('out/result.json', JSON.stringify({ v: 1, result: 'report', text: 'Last: ' + (steps.count?.last ?? 'none') }));
`,
    },
  });
  const last = () => y.runs("WHERE step = 'tells'").at(-1);
  await y.start('counter', 'tells');
  await y.kept(1);
  assert.match(y.cards().at(-1) ?? '', /Last: none/);
  isOfNobody(labelsIn(last()), 'nothing was saved yet');

  writeFileSync(join(y.papers, 'new.txt'), 'Alder comes on Monday');
  await passes(y, 'the file has started the first', () => y.runs().length > 1);
  await y.kept(2);
  await y.start('counter', 'tells');
  await y.kept(3);
  assert.match(y.cards().at(-1) ?? '', /Last: Alder comes on Monday/, y.failed());
  isFrom(labelsIn(last()), `folder:${y.folder}`, 'its run');
  const [card] = d.rows("SELECT labels FROM cards WHERE kind = 'text' ORDER BY rowid DESC LIMIT 1");
  isFrom(labelsIn(card), `folder:${y.folder}`, 'its card');
});

/** Says the rate, and what an earlier version has saved. */
const RATE: Sample = (() => {
  const s = byHand(
    `import { ask } from '../kit/ask.mjs';
const { value } = ask({ use: 'rate', path: '/v1/rate' }).json();
gives({ result: 'report', text: value + ' and ' + JSON.stringify(input.state), rows: [{ key: 'rate', values: { value } }] });`,
    {
      uses: [{ name: 'rate', origin: `https://${HOST}`, operation: { method: 'GET', pathPrefix: '/v1' } }],
    },
    { expects: { minRows: 1 } },
  );
  const answers = [{ use: 'rate', path: '/v1/rate', gives: { text: '{"value":1.5}' } }];
  return { ...s, files: { ...s.files, 'tests/count.given.json': JSON.stringify({ answers }) } };
})();

test('labels.versions: what one version has saved of the owner’s is still theirs when the next one asks a site', async (t) => {
  const y = await lab(t);
  const { d } = y;
  const saves = byHand(`${FIRMS}\ngives({ result: 'nothing', state: { firms } });`, {
    reads: { trackers: ['pipeline'] },
  });
  await y.signs(named(saves, 'firms'));
  await y.asks(...builds(named(byHand(COUNTS), 'plain')));
  await y.start('firms', 'count');
  await y.kept(1);
  await y.start('plain', 'count');
  await y.kept(2);

  const theirs = await y.signs(named(RATE, 'firms'));
  assert.doesNotMatch(theirs.sheet, /sees nothing of yours/);
  assert.match(theirs.sheet, /made from things of yours, and that can reach these sites too/);
  isFrom(ofThread(d, theirs.thread), TRACKER, 'its trial was given what is saved');
  const plain = await y.signs(named(RATE, 'plain'));
  assert.match(plain.sheet, /sees nothing of yours/);
  assert.doesNotMatch(plain.sheet, /made from things of yours/);
  isOfNobody(ofThread(d, plain.thread), 'nothing of theirs was saved');

  const last = async (slug: string, n: number) => {
    await y.start(slug, 'count');
    await y.kept(n);
    return y.runs().at(-1);
  };
  const run = await last('firms', 3);
  assert.equal(run?.['result'], 'report', y.failed());
  assert.match(y.cards().at(-1) ?? '', /Birch/);
  isFrom(labelsIn(run), TRACKER, 'it reads nothing itself, and says what was saved');
  isOfNobody(labelsIn(await last('plain', 4)), 'the other one');
  assert.equal(y.hits(), 2);

  // From now on nothing of the owner's leaves this space (R-266), however it came to that code.
  d.store.tx((tx) =>
    putSigned(tx, {
      ...{ kind: 'thing_setting', key: 'local_only.personal', value: true, at: d.host.clock.now() },
    }),
  );
  assert.equal((await last('firms', 5))?.['reason'], 'access');
  assert.equal(y.hits(), 2, 'the site was not asked');
  assert.equal((await last('plain', 6))?.['result'], 'report', y.failed());
  assert.equal(y.hits(), 3);
});

test('labels.book: a book on paper has the labels of the runs that wrote in it, and not of what is saved later', async (t) => {
  const y = await lab(t);
  const buys = byHand(
    `gives({
  result: 'report',
  text: 'It buys',
  marks: [{ instrument: 'AAA', price: 101, at: input.now }],
  orders: [{ id: 'first', instrument: 'AAA', side: 'buy', quantity: '1', limit: 105, currency: 'USD' }],
});`,
    { book: BOOK },
  );
  // It saves first, and writes in the book once something is saved.
  const reads = byHand(
    `${FIRMS}
const marks = [{ instrument: 'AAA', price: 102, at: input.now }];
gives({ result: 'nothing', ...((input.state ?? null) === null ? { state: { firms } } : { marks }) });`,
    { book: BOOK, reads: { trackers: ['pipeline'] } },
  );
  const labelsAt = (stream: string): Labels =>
    labelsIn(y.d.rows("SELECT position -> '$.labels' AS labels FROM cursors WHERE stream GLOB ?", stream)[0]);
  const runs = async (n: number): Promise<void> => {
    await y.start('paper', 'count');
    await y.kept(n);
    assert.notEqual(y.runs().at(-1)?.['result'], 'failed', y.failed());
  };
  await y.asks(...builds(named(buys, 'paper')));
  await runs(1);
  isOfNobody(labelsAt('book_labels:*'), 'the book');
  await y.signs(named(reads, 'paper'));
  await runs(2);
  isFrom(labelsAt('state_labels'), TRACKER, 'what it saved');
  isOfNobody(labelsAt('book_labels:*'), 'the book that was there before');
  await runs(3);
  isFrom(labelsAt('book_labels:*'), TRACKER, 'the book in which it has written since');
});
