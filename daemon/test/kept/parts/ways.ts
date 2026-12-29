import assert from 'node:assert/strict';
import type { WaysAnswer } from '@xinu/proto';
import type { Part, World } from '../part.ts';

const SAID = 'I take no meetings before 10:30';
const page = async ({ d }: World): Promise<WaysAnswer> =>
  (await d.phone.call('GET', '/ways?space=personal')) as unknown as WaysAnswer;
const act = ({ d }: World, body: Record<string, string | boolean>): Promise<unknown> =>
  d.phone.change('POST', '/ways', { space: 'personal', ...body });

/** What the owner said of how they decide still holds, and an area that they switched off stays off. */
export const ways: Part = {
  ...{ name: 'ways', letter: 'b' },
  async put(w) {
    assert.equal(await w.d.host.need('ways'), 'ready', w.d.lines.slice(-8).join(''));
    await act(w, { act: 'correct', key: 'start', text: SAID });
    await act(w, { act: 'area', area: 'tone', on: false });
    return {};
  },
  async tries(w) {
    const { ways: all, off } = await page(w);
    assert.equal(all.find((x) => x.key === 'start')?.text, SAID, 'what they said is forgotten');
    assert.deepEqual(off, ['tone'], 'an area is learned from again');
  },
};
