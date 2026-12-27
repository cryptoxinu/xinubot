import assert from 'node:assert/strict';
import { MadeRows, promptOf } from '../../../src/pictures/make/rows.ts';
import { NONE } from '../../../src/tools/labels.ts';
import { drawn, shaOf } from '../../pictures/support/painters.ts';
import type { Part } from '../part.ts';
import { says } from '../talk.ts';

const THANKS = 'Thanks for the picture of the lighthouse.';
const PROMPT = 'A lighthouse in the fog';
const PICTURE = drawn(7);
const REF = { provider: 'openai', model: 'gpt-image-2.6-flare' };

/** A picture that a model has made: the file as it came, its card, and the words that it was asked with (X57). */
export const madePictures: Part = {
  ...{ name: 'made pictures', letter: 'b' },
  talk: { [THANKS]: [says('You are welcome.')] },
  async put(w) {
    const { d } = w;
    const thread = await w.thread();
    await w.ask(thread, THANKS);
    const [run] = d.rows('SELECT id FROM runs WHERE thread_id = ?', thread);
    const runId = String(run?.['id']);
    // No vendor is asked here. The way there has a test of its own (`made.test.ts`).
    const { clock } = d.host;
    const rows = new MadeRows({ store: () => d.store, clock, newId: () => `mpc_${'7'.repeat(26)}` });
    const wanted = { op: 'make' as const, prompt: PROMPT, shape: null, source: null };
    const by = { space: 'personal', threadId: thread, runId, rootId: runId, stepId: 'none' };
    const id = rows.asked(null, wanted, by, { ref: REF, labels: NONE });
    const card = d.store.tx((t) => {
      const how = { mediaType: 'image/png', origin: 'agent' as const, labels: NONE };
      const { sha256: blob } = d.host.port('blobs').putIn(t, PICTURE, how);
      const cardId = t.putCard({
        ...{ kind: 'file', threadId: thread, runId, createdBy: 'bot', labels: NONE },
        body: { blob, name: 'A lighthouse in the fog.png', preview: 'Made by GPT Image 2.6 Flare · $0.03' },
      });
      rows.made(t, id, { blob, cardId, costMicro: 31_780, ref: REF });
      return cardId;
    });
    return { card };
  },
  async tries({ d }, { card }) {
    const got = await d.phone.raw('GET', `/blobs/${shaOf(PICTURE)}`);
    assert.deepEqual(Buffer.from(got.bytes), PICTURE, 'the picture is another one');
    assert.equal(
      d.store.readTx((r) => promptOf(r, card as string)),
      PROMPT,
      'nobody knows any more with what words it was made',
    );
  },
};
