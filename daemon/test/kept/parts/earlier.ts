import assert from 'node:assert/strict';
import type { ImportList } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { until } from '../../support/model-lab.ts';
import { zipOf } from '../../support/old-assistant.ts';
import type { Part } from '../part.ts';
import { says, uses } from '../talk.ts';

const TEXT = 'You keep the lantern oil in the blue shed.\nThe weather vane points at the chapel.';
const ASKS = 'Where is the lantern oil?';

const TALK = [
  { role: 'user', content: 'Which rope holds the ferry?', timestamp: '2026-04-03T08:00:00Z' },
  { role: 'assistant', content: 'The tarred one from Aldmoor.', timestamp: '2026-04-03T08:01:00Z' },
];
const PAST = 'What did we say about the ferry rope?';

/** What an earlier assistant had known: one thing of it kept, one that still waits, and an old conversation. */
export const earlier: Part = {
  ...{ name: 'earlier', letter: 'b' },
  talk: { [PAST]: [uses('memory', { op: 'search', query: 'ferry rope' }), says('The tarred one.')] },
  async put({ d }) {
    assert.equal(await d.host.need('importer'), 'ready');
    const { importId } = await d.phone.change('POST', '/imports', {
      ...{ kind: 'folder', input: { text: TEXT, space: 'personal' } },
    });
    const id = importId as string;
    const ends = (one: string): Promise<void> =>
      until(
        'the import',
        () => d.rows('SELECT state FROM imports WHERE id = ?', one)[0]?.['state'] !== 'reading',
      );
    await ends(id);
    const { known } = (await d.phone.call('GET', `/imports/${id}/list`)) as unknown as ImportList;
    const [oil] = known.filter((k) => k.text.includes('lantern oil'));
    assert.ok(oil !== undefined, JSON.stringify(known));
    await d.phone.change('POST', `/imports/${id}/keep`, { proposalIds: [oil.proposalId] });
    const zip = zipOf([
      { name: 'old/sessions/ferry.jsonl', data: TALK.map((m) => JSON.stringify(m)).join('\n') },
    ]);
    await d.phone.raw('POST', '/blobs', zip, { headers: { 'content-type': 'application/zip' } });
    const { importId: talks } = await d.phone.change('POST', '/imports', {
      ...{ kind: 'folder', input: { archive: sha256Hex(zip), space: 'personal' } },
    });
    await ends(talks as string);
    const { importId: by } = await d.phone.change('POST', `/imports/${talks as string}/keep`, {
      ...{ proposalIds: [], conversations: true },
    });
    await ends(by as string);
    return { id };
  },
  async tries(w, found) {
    const id = found['id'] as string;
    const { state, kept } = (await w.d.phone.call('GET', `/imports/${id}/list`)) as unknown as ImportList;
    assert.deepEqual([state, kept], ['ready', 1], 'the import is not what it was');
    await w.ask(await w.thread(), ASKS);
    assert.match(w.shown(), /<recall[^]*blue shed/, 'what was kept of it does not come to mind');
    await w.ask(await w.thread(), PAST);
    assert.match(
      w.shown(),
      /From your earlier assistant, 2026-04-03[^]*from Aldmoor/,
      'an old conversation is lost',
    );
  },
};
