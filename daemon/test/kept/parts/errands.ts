import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import {
  VALUES,
  asksFor,
  fillsForm,
  formCard,
  formState,
  goesThrough,
  signsForm,
} from '../../support/form-owner.ts';
import { until } from '../../support/model-lab.ts';
import { FORMS, LOST } from '../../support/played-forms.ts';
import type { Part, World } from '../part.ts';

/** The engine asks for the last time this long after a press of which nobody knows the end. */
const LOOKS_MS = 30_000;
const [DONE, WAITS] = [`${FORMS}/one`, `${FORMS}/two`];

/** One form that was sent, one that waits for a signature, and one of which nobody knows whether it arrived. */
export const errands: Part = {
  ...{ name: 'errands', letter: 'e' },
  talk: Object.fromEntries([DONE, WAITS, LOST].map((address) => [asksFor(address), goesThrough(address)])),
  async put(w) {
    const found: JsonObject = {};
    for (const [name, address, ends] of [
      ['done', DONE, 'accepted'],
      ['waits', WAITS, 'waiting_owner'],
      ['lost', LOST, 'unconfirmed'],
    ] as const) {
      const thread = await w.thread('primary', 'work');
      await w.ask(thread, asksFor(address), 'needs_owner');
      const id = await fillsForm(w.d, thread);
      if (name !== 'waits') await signsForm(w.d, thread);
      await until(`the form is ${ends}`, () => formState(w.d, id) === ends, 80_000);
      if (name !== 'waits') await isOver(w, thread, name === 'lost' ? 'outcome_unknown' : 'succeeded');
      found[name] = { id, thread };
    }
    return found;
  },
  async tries(w, found) {
    const { d } = w;
    const { waits } = found as unknown as Found;
    await isListed(w, found);
    // What the owner typed stands on the sheet as they left it, and they can put it away.
    const sheet = formCard(d, waits.thread);
    assert.deepEqual(
      sheet.body.record?.lines.map((l) => [l.label, l.shown]),
      Object.entries(VALUES),
    );
    await d.phone.change('POST', `/cards/${sheet.id}/answer`, { answer: { kind: 'close' } });
    assert.equal(formState(d, waits.id), 'closed');
    await isKnownAgain(w, found);
  },
  /** The page is gone with the run, so the form that waited is over. What went out is known as before. */
  async returns(w, found) {
    const { d } = w;
    const { waits } = found as unknown as Found;
    await isListed(w, found);
    assert.equal(formState(d, waits.id), 'interrupted', 'a form waits whose page is gone');
    assert.equal(formCard(d, waits.thread).body.offer, undefined, 'it can still be signed');
    await isKnownAgain(w, found);
  },
};

/**
 * The run that sent it has ended. While the engine still looks for the answer to a press, a run waits in the middle of a
 * step, and one that is stopped there never ends in this process.
 */
async function isOver({ d }: World, thread: string, ends: string): Promise<void> {
  const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1', thread);
  if (ends === 'outcome_unknown') await d.waited(LOOKS_MS);
  assert.equal(await d.settled(String(run?.['id']), 'needs_owner'), ends);
}

type Found = Record<'done' | 'waits' | 'lost', { id: string; thread: string }>;

async function isListed({ d }: World, found: JsonObject): Promise<void> {
  const { done, lost } = found as unknown as Found;
  const { errands: all } = (await d.phone.call('GET', '/errands')) as unknown as {
    errands: { errandId: string; address: string; state: string; pressed: boolean; reference?: string }[];
  };
  assert.deepEqual(
    [done.id, lost.id].map((id) => {
      const e = all.find((x) => x.errandId === id);
      return [e?.address, e?.state, e?.pressed, e?.reference];
    }),
    [
      [DONE, 'accepted', true, 'AB-20417'],
      [LOST, 'unconfirmed', true, undefined],
    ],
    'what was sent is not known any more',
  );
}
/** The same request is known again, so it does not go out twice by mistake. */
async function isKnownAgain(w: World, found: JsonObject): Promise<void> {
  const next = await w.thread('primary', 'work');
  await w.ask(next, asksFor(LOST), 'needs_owner');
  assert.deepEqual(
    formCard(w.d, next).body.earlier.map((e) => e.errandId),
    [(found as unknown as Found).lost.id],
    'nobody knows any more that this form went out before',
  );
}
