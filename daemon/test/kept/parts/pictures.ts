import assert from 'node:assert/strict';
import { sends } from '../../documents/support/talk.ts';
import { Eyes } from '../../pictures/support/eyes.ts';
import { until } from '../../support/model-lab.ts';
import type { Part } from '../part.ts';
import { says } from '../talk.ts';

/** What Xinu Host sees in a picture. A later build is not asked to read this one again. */
export const eyes = new Eyes();
const LOOKS = 'Look at my whiteboard, please.';
const AGAIN = 'What stood on the whiteboard?';
const WORDS = 'ROADMAP Q3';

/** A photo that a model has seen once: its words, what the model said of it, and that it counts for the day. */
export const pictures: Part = {
  ...{ name: 'pictures', letter: 'b' },
  talk: { [LOOKS]: [says('Four boxes and an arrow.')], [AGAIN]: [says('A roadmap.')] },
  async put(w) {
    const { d } = w;
    const { bytes, blob } = eyes.picture({ text: WORDS, coverage: 5 });
    const thread = await w.thread();
    const run = await sends(d.phone, thread, LOOKS, 'whiteboard.png', bytes);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    const [ref] = d.rows('SELECT id, state, description FROM picture_refs WHERE blob = ?', blob);
    assert.equal(ref?.['state'], 'shown', 'the model has not seen it');
    assert.equal(ref['description'], 'Four boxes and an arrow.');
    await until('its entry', () => d.host.port('indexer').has(String(ref['id'])));
    return { thread, blob };
  },
  async tries(w, { thread, blob }) {
    const { d } = w;
    const { bytes } = await d.phone.raw('GET', `/blobs/${blob as string}`);
    assert.match(Buffer.from(bytes).toString('latin1'), /picture/, 'a photo of the owner is another one');
    const [ref] = d.rows('SELECT id FROM picture_refs WHERE blob = ?', blob as string);
    assert.ok(d.host.port('indexer').has(String(ref?.['id'])), 'nobody finds the photo any more');
    await w.ask(thread as string, AGAIN);
    assert.ok(w.shown().includes(WORDS), 'a talk does not know any more what stood in its photo');
  },
};
