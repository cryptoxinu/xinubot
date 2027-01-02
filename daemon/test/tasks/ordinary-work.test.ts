import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Decides, askedToDecide, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

const place = (label: string): JsonObject => ({ label, name: null, site: null });
const TITLES: Record<string, string> = {
  van: 'Van hire',
  supper: 'Supper place',
  film: 'Film night',
  train: 'Trains',
};
const writes = (said: string): JsonObject => {
  const key = Object.keys(TITLES).find((k) => said.toLowerCase().includes(k)) ?? '';
  return proposal({
    title: TITLES[key] ?? 'Other',
    when: said.split(',')[0] ?? '',
    sources: [place(`${key}finder`)],
  });
};
async function talk(t: TestContext, taught: readonly string[]) {
  const mind: { decides: Decides } = { decides: () => null };
  const noted: string[] = [];
  const d = await teachDay(t, {
    writes,
    chat: decidesBy(
      (s) => mind.decides(s),
      (seen) => {
        if (askedToDecide(seen) !== null) noted.push(JSON.stringify(seen.blocks));
        return says('I will see to it.');
      },
    ),
  });
  const thread = await d.thread();
  const tell = async (words: string): Promise<string> => {
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
    return d.said(thread).text;
  };
  for (const what of taught)
    await tell(`Whenever I ask for ${what}, check ${what.split(' ').at(-1) ?? ''}finder.`);
  const names = (): string[] =>
    d
      .rows("SELECT DISTINCT path FROM home_paths WHERE path LIKE '%/task.json'")
      .flatMap((x) => {
        const name = String(x['path']).split('/').at(-2) ?? '';
        const title = d.task(name)?.title;
        return title === undefined ? [] : [title];
      })
      .sort();
  return { d, thread, tell, mind, names, noted };
}

test('work on a thing with the name of a task is work, and neither removes nor renames the task (R-529)', async (t) => {
  const { d, thread, tell, mind, names, noted } = await talk(t, ['a van', 'supper']);
  assert.deepEqual(names(), ['Supper place', 'Van hire']);
  const count = (): number => d.rows("SELECT 1 FROM home_changes WHERE origin = 'owner'").length;
  const before = count();
  const WORK = [
    'Cancel the van hire.',
    'Call the supper place tomorrow.',
    'Drop the van hire off at noon.',
    'Change the supper place to seven o’clock.',
    'Book the van hire for Friday.',
    'Rename the file from the supper place to March.',
    'Switch the van hire to Monday.',
  ];
  for (const words of WORK) assert.equal(await tell(words), 'I will see to it.', words);
  assert.equal(count(), before);
  // Also when the model takes it for a removal, or for a new name.
  for (const as of ['remove_task', 'rename_task']) {
    mind.decides = () => ({ as, task: 'van-hire' });
    for (const words of [
      'Cancel the van hire.',
      'Call the van hire tomorrow.',
      'Drop the van hire off at noon.',
    ])
      await tell(words);
    assert.equal(count(), before, as);
  }
  assert.equal(d.question(thread), null);
  assert.ok(noted.some((x) => x.includes('do the request and take nothing away')));

  // What does say it is done at once, with its Undo.
  mind.decides = () => ({ as: 'remove_task', task: 'supper-place' });
  assert.equal(
    await tell('Forget the supper place, I cook at home.'),
    'Done. I have forgotten **Supper place**.',
  );
  assert.equal(d.said(thread).receipts[0]?.change, 'removed');
  assert.deepEqual(names(), ['Van hire']);
});

test('two tasks never have one name, and the name goes to what stands before the "to"', async (t) => {
  const { d, thread, tell, mind, names } = await talk(t, ['a train', 'a film', 'a van']);
  assert.deepEqual(names(), ['Film night', 'Trains', 'Van hire']);
  assert.equal(
    await tell('Rename the trains task to film-night.'),
    'There is a **Film night** already. Do you mean that one?',
  );
  // The model picks the wrong one of the two that are named; the words say which one is meant.
  mind.decides = () => ({ as: 'rename_task', task: 'film-night' });
  await tell('Rename trains to Film Night.');
  assert.deepEqual(names(), ['Film night', 'Trains', 'Van hire']);
  mind.decides = () => ({ as: 'rename_task', task: 'trains' });
  assert.equal(await tell('The trains one should be called Rail.'), 'Done. It is **Rail** now.');
  assert.deepEqual(names(), ['Film night', 'Rail', 'Van hire']);
  // An undo that would bring the name back beside another of that name is refused in the same way.
  mind.decides = () => ({ as: 'rename_task', task: 'van-hire' });
  await tell('The van hire should be called Trains.');
  mind.decides = () => ({ as: 'undo', task: 'trains' });
  assert.equal(
    await tell('Undo the last change of rail.'),
    'There is a **Trains** already. Do you mean that one?',
  );
  assert.equal(d.question(thread), null);
});
