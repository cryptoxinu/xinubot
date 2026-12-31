import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { item } from '../support/capture-lab.ts';
import { importStart, purge, ticked } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import { FILES, oldFolder } from '../support/old-assistant.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import {
  byHand,
  everIn,
  homeOf,
  lineOf,
  offered,
  ofReader,
  ownInstead,
  sheetOf,
  values,
  withWork,
} from '../support/take-back-lab.ts';
import { BACKGROUND } from '../support/whole-daemon.ts';

// A take-back removes what that import wrote, and nothing that anybody else has written or said (L15, rule 39).

test('take_back.own: a task and a routine that the owner made under the same names stay, with the row of the routine', async (t) => {
  const x = await importStart(t);
  const { id, files } = await withWork(t, x);
  const own = await ownInstead(x, files);
  const rows = (): unknown[] => x.d.rows("SELECT bot, slug FROM automations WHERE bot = 'reader'");
  const [before, all] = [rows(), x.count('SELECT count(*) FROM automations')];
  assert.equal(before.length, 1);

  await purge(x, id);
  assert.deepEqual(ofReader(x), own);
  assert.deepEqual([rows(), x.count('SELECT count(*) FROM automations')], [before, all]);
  // What the import had there is gone from the history too.
  for (const words of ['Summarise the log.', 'List what is due today.'])
    assert.deepEqual(await everIn(x, words), []);
});

const [NOTE, KEPT] = ['memory/2026-03-01.md', /\/notes\/|\/journal\//];
/** Two states of one note of one assistant, and both are kept. */
async function twice(t: Parameters<typeof importStart>[0]) {
  const x = await importStart(t);
  const text = (wood: string): string => `The deck is ${wood}.\n\nThe mast is late.\n`;
  const root = oldFolder(t, { [NOTE]: text('oak') });
  const keep = async (): Promise<{ id: string; path: string; now: string }> => {
    const { id, report } = await x.bring({ root });
    const path = report.items.find((i) => i.as === 'note')?.target ?? assert.fail('there is no note');
    await x.keep(
      id,
      (await x.list(id)).known.map((k) => k.proposalId),
    );
    return { id, path, now: (await x.d.host.port('homeRepo').read(path)) ?? '' };
  };
  const first = await keep();
  writeFileSync(join(root, NOTE), text('ash'));
  const second = await keep();
  assert.equal(second.path, first.path);
  assert.match(first.now, /oak/);
  assert.match(second.now, /ash/);
  return { x, first, second };
}

test('take_back.second: the note of a later export stays whole when the earlier one is taken back', async (t) => {
  const { x, first, second } = await twice(t);
  await purge(x, first.id);
  assert.equal(await x.d.host.port('homeRepo').read(second.path), second.now);
  assert.deepEqual(await everIn(x, 'oak'), []);
  assert.deepEqual(await offered(x), [second.id]);
});

test('take_back.second: the note of the earlier export is back when the later one is taken back', async (t) => {
  const { x, first, second } = await twice(t);
  await purge(x, second.id);
  assert.equal(await x.d.host.port('homeRepo').read(first.path), first.now);
  assert.deepEqual(await everIn(x, 'ash'), []);
  assert.deepEqual(await offered(x), [first.id]);
});

test('take_back.second: what a later export says as well stays until that one is taken back too', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [NOTE]: 'The deck is oak.\n', 'MEMORY.md': '- Hobby: rowing\n' });
  const first = await x.bring({ root });
  await x.keep(first.id, ticked(await x.list(first.id)));
  const [facts, notes] = [values(x), homeOf(x, KEPT)];
  assert.deepEqual([facts.length, Object.keys(notes).length], [1, 1]);
  writeFileSync(join(root, 'MEMORY.md'), '- Hobby: rowing\n- The gate sticks in winter.\n');
  const second = await x.bring({ root });
  await x.keep(second.id, ticked(await x.list(second.id)));

  await purge(x, first.id);
  assert.ok(facts.every((v) => values(x).includes(v)) && values(x).length === 2, values(x).join());
  assert.deepEqual(homeOf(x, KEPT), notes);
  assert.deepEqual(await offered(x), [second.id]);
  await purge(x, second.id);
  assert.deepEqual([values(x), homeOf(x, KEPT)], [[], {}]);
});

test('take_back.open: a line of another import that stood against a fact still waits, and against nothing', async (t) => {
  const x = await importStart(t);
  const bring = (yard: string) =>
    x.bring({ root: oldFolder(t, { 'MEMORY.md': `- The user works at ${yard}.\n` }) });
  const kestrel = await bring('Kestrel Boats');
  await x.accept(lineOf((await x.list(kestrel.id)).known, 'Kestrel').proposalId);
  const heron = await bring('Heron Sails');
  const line = async () => lineOf((await x.list(heron.id)).known, 'Heron');
  assert.match((await line()).contradicts?.text ?? '', /Kestrel/);

  await purge(x, kestrel.id);
  assert.deepEqual(values(x), []);
  assert.equal((await line()).contradicts, undefined);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body LIKE '%Kestrel%'"), 0);
  assert.equal(x.count("SELECT count(*) FROM events WHERE payload LIKE '%Kestrel%'"), 0);
  const again = await bring('Heron Sails');
  assert.equal(again.report.bySkip.forgotten, undefined, JSON.stringify(again.report.items));
  await x.accept((await line()).proposalId);
  assert.match(values(x).join(), /Heron/);
});

test('take_back.said: a fact that an import had brought and the owner then says in a chat is the owner’s, and stays', async (t) => {
  const known: { fact?: JsonObject } = {};
  const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
  const answers = (seen: Seen): Turn => {
    if (seen.model !== BACKGROUND) return says('Fine.');
    const text = seen.blocks.map((b) => b.text ?? '').join('\n');
    const said = /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(text)?.[1] ?? '';
    const isSaid = said.includes('rowing') && known.fact !== undefined;
    return says(JSON.stringify({ items: isSaid ? [item(known.fact ?? {})] : [] }));
  };
  const x = await importStart(t, { background: true, answers });
  const { d } = x;
  const { id } = await x.bring({
    root: oldFolder(t, { 'MEMORY.md': '- Hobby: rowing\n- The gate sticks in winter.\n' }),
  });
  await x.keep(id, ticked(await x.list(id)));
  const inForce = (): JsonObject[] =>
    d
      .rows(
        "SELECT subject, predicate, value, origin, source_msg AS source FROM facts WHERE valid_to IS NULL AND value LIKE '%rowing%'",
      )
      .map((f) => ({ ...f }) as JsonObject);
  const [brought] = inForce();
  assert.equal(brought?.['origin'], 'imported');
  const { subject, predicate, value } = brought;
  known.fact = { subject, predicate, value, span: 'rowing' } as JsonObject;

  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const words = 'By the way, my hobby is rowing.';
  const run = (await d.phone.send((thread as { id: string }).id, words))['runId'] as string;
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  const [said, ...more] = inForce();
  assert.deepEqual(more, []);
  assert.equal(said?.['origin'], 'owner', JSON.stringify(said));
  assert.match(JSON.stringify(said['source']), /^"msg_/);

  await purge(x, id);
  assert.deepEqual(inForce(), [said]);
  assert.deepEqual(values(x), [value]);
  assert.equal(x.count('SELECT count(*) FROM messages WHERE role = ?', 'owner'), 1);
});

test('take_back.sheet: a line that the owner added to an imported task goes with it, and the sheet says so', async (t) => {
  const x = await importStart(t);
  const { id, files } = await withWork(t, x);
  const path = Object.keys(files).find((p) => p.endsWith('/SKILL.md')) ?? '';
  await byHand(x, { [path]: `${(files[path] ?? '').trimEnd()}\n\nCall the harbour master first.\n` });
  const about = (await sheetOf(x, id)).filter((i) => i.startsWith('Written since'));
  assert.deepEqual(about, ['Written since in the task weekly-report: Call the harbour master first.']);
  await purge(x, id);
  assert.deepEqual(ofReader(x), {});
});

test('take_back.sheet: a routine of the owner in a bot that is put away is named, and its file stays', async (t) => {
  const x = await importStart(t);
  const { id } = await x.bring({ root: oldFolder(t, FILES) });
  const list = await x.list(id);
  await x.accept(list.bots.find((b) => b.slug === 'harbour')?.proposalId ?? '', { signed: true });
  const routine = list.routines.find((r) => r.name === 'Morning list');
  await x.accept(routine?.proposalId ?? '', { signed: true });
  const [[path = '', text = ''] = []] = Object.entries(homeOf(x, /^bots\/harbour\/automations\//));
  const own = path.replace(/[^/]+\/automation\.json$/, 'mine/automation.json');
  const mine = {
    ...(JSON.parse(text) as JsonObject),
    slug: 'mine',
    name: 'Mine',
    prompt: 'Say what I planned.',
  };
  const written = `${JSON.stringify(mine, null, 2)}\n`;
  await byHand(x, { [own]: written });
  const sheet = await sheetOf(x, id);
  assert.deepEqual(
    sheet.filter((i) => i.startsWith('A routine of yours')),
    ['A routine of yours: mine stops, as its bot is put away'],
  );
  await purge(x, id);
  assert.deepEqual(homeOf(x, /^bots\/harbour\/automations\//), { [own]: written });
  assert.match((await x.d.host.port('homeRepo').read('bots/harbour/BOT.yaml')) ?? '', /archived: true/);
});
