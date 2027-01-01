import assert from 'node:assert/strict';
import type { JsonObject, MeetingAnswer, MeetingPage } from '@xinu/proto';
import { WRITE_UP } from '../../../src/meetings/service.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const TITLE = 'The new pier';
const SAID = ['We build the pier in stone.', 'Mara asks the harbour office by Friday.'];
const STILL = 'What did we say about the pier?';

const page = async ({ d }: World, id: string): Promise<MeetingPage> =>
  (await d.phone.call('GET', `/meetings/${id}`)) as unknown as MeetingPage;
async function isWhole(w: World, id: string): Promise<void> {
  const { meeting, transcript } = await page(w, id);
  assert.deepEqual([meeting.title, meeting.state], [TITLE, 'written'], 'the meeting is another one');
  assert.deepEqual(
    transcript.map((l) => l.text),
    SAID,
    'what was said is gone',
  );
  assert.deepEqual(meeting.notes?.tasks, [
    { text: 'Ask the harbour office', who: 'Mara', due: 'Friday', lines: [2] },
  ]);
}

/** What was said in a meeting, and the notes that a bot has made of it. The sound is nowhere, so nothing brings it back. */
export const meetings: Part = {
  ...{ name: 'meetings', letter: 'b' },
  talk: {
    [WRITE_UP]: [
      finds('meeting', 'write_up', {
        ...{ summary: 'The pier is built in stone.', questions: [] },
        decisions: [{ text: 'The pier is built in stone', lines: [1] }],
        tasks: [{ text: 'Ask the harbour office', who: 'Mara', due: 'Friday', lines: [2] }],
      }),
      says('The notes are written.'),
    ],
    [STILL]: [finds('meeting', 'read', {}), says('In stone.')],
  },
  async put(w) {
    const { d } = w;
    const thread = await w.thread();
    const { meeting } = (await d.phone.change('POST', '/meetings', {
      ...{ threadId: thread, title: TITLE, sound: 'microphone', startedAt: d.host.clock.now() },
    })) as unknown as MeetingAnswer;
    const lines = SAID.map((text, i) => ({ n: i + 1, at: i * 5000, who: 'room', text }));
    await d.phone.change('POST', `/meetings/${meeting.id}/lines`, { lines });
    await d.phone.change('POST', `/meetings/${meeting.id}/end`, { endedAt: d.host.clock.now() });
    const run = String(d.rows('SELECT id FROM runs WHERE thread_id = ?', thread)[0]?.['id']);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    await isWhole(w, meeting.id);
    return { id: meeting.id, thread };
  },
  async tries(w, found) {
    const { id, thread } = found as Record<'id' | 'thread', string>;
    await isWhole(w, id);
    await w.ask(thread, STILL);
    assert.match(w.shown(), /We build the pier in stone\./, 'the bot does not find it');
  },
  returns: (w, found: JsonObject) => isWhole(w, (found as Record<'id', string>).id),
};
