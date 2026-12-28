import assert from 'node:assert/strict';
import type { ImportList, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { until } from '../../support/model-lab.ts';
import { zipOf } from '../../support/old-assistant.ts';
import type { WholeDaemon } from '../../support/whole-daemon.ts';
import type { Part } from '../part.ts';
import { says, uses } from '../talk.ts';

const TEXT = 'You keep the lantern oil in the blue shed.\nThe weather vane points at the chapel.';
const ASKS = 'Where is the lantern oil?';

const TALK = [
  { role: 'user', content: 'Which rope holds the ferry?', timestamp: '2026-04-03T08:00:00Z' },
  { role: 'assistant', content: 'The tarred one from Aldmoor.', timestamp: '2026-04-03T08:01:00Z' },
];
/** One that the owner has had removed since. */
const [GATE, GATE_FILE] = ['Where is the key of the gate?', 'sessions/gate.jsonl'];
const REMOVED = [
  { role: 'user', content: GATE, timestamp: '2026-04-04T08:00:00Z' },
  { role: 'assistant', content: 'Under the third stone.', timestamp: '2026-04-04T08:01:00Z' },
];
const PAST = 'What did we say about the ferry rope?';

/** Both of them, as the old assistant gives them out. */
async function sends(d: WholeDaemon): Promise<JsonObject> {
  const lines = (all: readonly JsonObject[]): string => all.map((m) => JSON.stringify(m)).join('\n');
  const zip = zipOf([
    { name: 'old/sessions/ferry.jsonl', data: lines(TALK) },
    { name: `old/${GATE_FILE}`, data: lines(REMOVED) },
  ]);
  await d.phone.raw('POST', '/blobs', zip, { headers: { 'content-type': 'application/zip' } });
  return { archive: sha256Hex(zip), space: 'personal' };
}
const ends = (d: WholeDaemon, id: string): Promise<void> =>
  until('the import', () => d.rows('SELECT state FROM imports WHERE id = ?', id)[0]?.['state'] !== 'reading');

/**
 * What an earlier assistant had known: one thing of it kept, one that still waits, an old conversation, and one that was
 * removed.
 */
export const earlier: Part = {
  ...{ name: 'earlier', letter: 'b' },
  talk: { [PAST]: [uses('memory', { op: 'search', query: 'ferry rope' }), says('The tarred one.')] },
  async put({ d }) {
    assert.equal(await d.host.need('importer'), 'ready');
    const { importId } = await d.phone.change('POST', '/imports', {
      ...{ kind: 'folder', input: { text: TEXT, space: 'personal' } },
    });
    const id = importId as string;
    await ends(d, id);
    const { known } = (await d.phone.call('GET', `/imports/${id}/list`)) as unknown as ImportList;
    const [oil] = known.filter((k) => k.text.includes('lantern oil'));
    assert.ok(oil !== undefined, JSON.stringify(known));
    await d.phone.change('POST', `/imports/${id}/keep`, { proposalIds: [oil.proposalId] });
    const { importId: talks } = await d.phone.change('POST', '/imports', {
      ...{ kind: 'folder', input: await sends(d) },
    });
    await ends(d, talks as string);
    const { importId: by } = await d.phone.change('POST', `/imports/${talks as string}/keep`, {
      ...{ proposalIds: [], conversations: true },
    });
    await ends(d, by as string);
    const [gate] = d.rows('SELECT chat FROM imported_chats WHERE text = ?', GATE);
    const refs = [`och:${String(gate?.['chat'])}`];
    const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
    const { tombstoneId } = await d.phone.change('POST', '/memory/purge', { refs, authority });
    await until(
      'the purge',
      () =>
        d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done' AND target = ?", tombstoneId as string)
          .length === 1,
    );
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
    // The same archive once more: the one is here, and the other one stays away.
    const { importId } = await w.d.phone.change('POST', '/imports', {
      ...{ kind: 'folder', input: await sends(w.d) },
    });
    await ends(w.d, importId as string);
    const { report } = (await w.d.phone.call('GET', `/imports/${importId as string}`)) as unknown as {
      report: { items: { source: string; outcome: string; reason?: string }[] };
    };
    assert.deepEqual(
      report.items.map((i) => [i.source.replace(/^old\//, ''), i.reason ?? i.outcome]).sort(),
      [
        ['sessions/ferry.jsonl', 'unchanged'],
        [GATE_FILE, 'forgotten'],
      ],
      'what was removed is asked for again',
    );
  },
};
