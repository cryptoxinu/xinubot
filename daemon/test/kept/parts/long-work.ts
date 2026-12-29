import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { ASKS_CHECKPOINT, checkpoint } from '../../support/checkpoints.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const TASK = 'Add up the costs of the trip in my cloud folder.';
/** Something that is not built yet (L31). Once it is, another one that says `notYet` goes here. */
const TRIES = finds('shell', 'run', { command: 'ls', environment: 'container' });
/** What an installation of before holds is what was not built then. */
const WISHED = /"(?:shell|file_job)"/;

const cardOf = ({ d }: World, thread: string): { id: string; run: string } => {
  const [row] = d.rows(
    `SELECT id, run_id FROM cards WHERE thread_id = ? AND state = 'open' AND kind = 'notice'
       AND json_extract(body, '$.code') = 'long_work_waits'`,
    thread,
  );
  assert.ok(row !== undefined, 'no card asks whether the work goes on');
  return { id: String(row['id']), run: String(row['run_id']) };
};

async function isWished({ d }: World): Promise<void> {
  const { wishes } = (await d.phone.call('GET', '/wishes')) as { wishes?: JsonObject[] };
  assert.match(JSON.stringify(wishes), WISHED, 'what it could not do is forgotten');
}

/** Long work that came no further and waits for the owner, and what it could not do. "Go on" takes it up after the update. */
export const longWork: Part = {
  ...{ name: 'long work', letter: 'e' },
  talk: {
    [ASKS_CHECKPOINT]: [says(checkpoint('The costs are not read.', 'open the file'))],
    // The same call three times in a row ends a leg.
    [TASK]: [TRIES, TRIES, TRIES, says('No command can run in a container yet.')],
  },
  async put(w) {
    const thread = await w.thread();
    await w.ask(thread, TASK, 'needs_owner');
    cardOf(w, thread);
    return { thread };
  },
  async tries(w, { thread }) {
    const { d } = w;
    const { id, run } = cardOf(w, thread as string);
    await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'go_on' } });
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.match(w.shown(), /The costs are not read\./, 'the next leg does not know how far the work came');
    const legs = d.rows('SELECT leg, ended_by FROM run_legs WHERE run_id = ? ORDER BY leg', run);
    assert.deepEqual(
      legs.map((l) => [l['leg'], l['ended_by']]),
      [
        [1, 'repeated_call'],
        [2, 'end'],
      ],
    );
    await isWished(w);
  },
  /** What was under way is over and does not begin again by itself. The owner can ask for it once more, where it was. */
  async returns(w, found) {
    const thread = found['thread'] as string;
    const runs = (): Record<string, unknown>[] =>
      w.d.rows(
        `SELECT state, state_reason, leg FROM runs WHERE thread_id = ? AND parent_id IS NULL ORDER BY rowid`,
        thread,
      );
    assert.throws(() => cardOf(w, thread), /no card asks/, 'work that is over can still be told to go on');
    assert.deepEqual(
      runs().map((r) => [r['state'], r['state_reason'], r['leg']]),
      [['failed', 'restore', 1]],
      'it went on by itself',
    );
    await isWished(w);
    await w.ask(thread, TASK, 'needs_owner');
    cardOf(w, thread);
  },
};
