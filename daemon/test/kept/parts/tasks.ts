import assert from 'node:assert/strict';
import type { TaskList } from '@xinu/proto';
import { proposal } from '../../support/teach-day.ts';
import type { Part, World } from '../part.ts';

const TEACHES =
  'Whenever I ask you for a trip search, check award fares; also the rental costs at Kestrel; gather all rates and compare them.';
/** What the writer makes of it. */
export const TRIP = proposal({
  ...{ title: 'Trip search', when: 'Whenever I ask you for a trip search' },
  inputs: [{ name: 'place', type: 'place', required: true, choices: [], assume: null }],
  sources: [
    { label: 'award fares', name: null, site: null },
    { label: 'the rental costs at Kestrel', name: 'Kestrel', site: null },
  ],
  steps: [{ words: 'gather all rates and compare them', source: null }],
  result: { form: 'comparison', fields: [] },
});

const listOf = async ({ d }: World): Promise<TaskList['tasks']> =>
  ((await d.phone.call('GET', '/tasks/primary')) as unknown as TaskList).tasks;
/** Its route. The daemon gives it its name. */
export const tripOf = async (w: World): Promise<string> =>
  `/tasks/primary/${(await listOf(w))[0]?.name ?? assert.fail('there is no task')}`;

/** A job that the owner taught by talking, asked for by its name. */
export const tasks: Part = {
  ...{ name: 'tasks', letter: 'c' },
  async put(w) {
    const thread = await w.thread();
    await w.ask(thread, TEACHES);
    await w.ask(thread, 'Trip search to Porto.');
    return {};
  },
  async tries(w) {
    assert.deepEqual(
      (await listOf(w)).map((x) => [x.title, x.madeBy]),
      [['Trip search', 'owner']],
    );
    await w.ask(await w.thread(), 'Trip search to Lisbon.');
    // Its title, its name and what it is asked for: the words around them are ours and change.
    assert.match(
      w.shown(),
      /"Trip search" \(trip-search\)[^]*place: Lisbon \(from: message\)/,
      'the task does not run',
    );
  },
};
