import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CardRecord, Json, JsonObject, MessageRecord, NoticeCard } from '@xinu/proto';
import { until } from '../support/scripted-client.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SOUL = 'bots/primary/SOUL.md';

/** The bodies as the iPhone writes them: `OwnerState.putOnce` and `Workspace.send`, every field of theirs included. */
test('phone.vault: what the iPhone types, sends and changes keeps its values out of the daemon', async (t) => {
  const x = await wholeDaemon(t, [{ events: [{ text: 'Noted.' }, { stop: 'end' }] }]);
  const { phone } = x;
  const talk = await x.thread();
  await phone.sync();
  await phone.connect();
  const draft = (text: string, start: number): Json => ({
    ...{ text, ranges: [{ start, end: text.length, kind: 'pasted' }], attachments: [] },
  });
  const said = 'the wifi at the cabin is on, password marmaladejar7';
  const key = `unsent:${talk}`;

  // A second after typing stops the app puts the text, a first half and then the whole.
  const half = await phone.putState(key, draft('the wifi at the cabin', 4), 0);
  assert.deepEqual([half['rev'], half['localOnly']], [1, undefined]);
  const whole = await phone.putState(key, draft(said, 29), 1);
  assert.deepEqual([whole['rev'], whole['value'], whole['localOnly']], [2, null, true]);

  // Send names the revision of that answer, and what was pasted.
  const { messageId, runId } = await phone.call('POST', `/threads/${talk}/messages`, {
    clientOpId: randomUUID(),
    composerRev: 2,
    blocks: [
      {
        type: 'text',
        text: said,
        inputKind: 'typed',
        ranges: [{ start: 29, end: said.length, kind: 'pasted' }],
      },
    ],
  });
  await x.settled(runId as string);
  const records = <T>(type: string, of: string): T[] =>
    phone
      .applied()
      .filter((e) => e.type === type)
      .map((e) => (e.payload as unknown as Record<string, T>)[of] as T);
  await until(() => records('message.created', 'message').length > 1, 'the answer is on the phone');
  const sent = records<MessageRecord>('message.created', 'message').find((m) => m.id === messageId);
  const [chip] = sent?.chips ?? [];
  assert.deepEqual([sent?.chips?.length, chip?.kind], [1, 'wifi']);
  const [block] = sent?.blocks ?? [];
  assert.ok(block?.type === 'text');
  const place = block.ranges?.find((r) => r.kind === 'vault');
  assert.match(block.text.slice(place?.start, place?.end), /^\[vault: /);

  // A file that the app changes: the quiet line comes as a card with the chip, and its Undo is one call.
  const { commit } = await phone.call('GET', `/home/file?path=${encodeURIComponent(SOUL)}`);
  const text = 'Kind.\nThe alarm code is 447182\n';
  await phone.change('POST', '/home/file', { path: SOUL, text, baseCommit: commit as string });
  const moved = (): CardRecord | undefined =>
    records<CardRecord>('card.created', 'card').find(
      (c) => (c.body as unknown as NoticeCard).code === 'vault_moved',
    );
  await until(() => moved() !== undefined, 'the line is on the phone');
  const card = moved();
  const { text: line, chips = [], actions } = card?.body as unknown as NoticeCard;
  assert.deepEqual(
    [line, actions, chips.length],
    ['I moved a code from Chief of staff’s notes to the vault.', ['ack'], 1],
  );

  assert.ok(x.script.seen.length > 0, 'the model was asked');
  const all = new Map<string, Buffer | string>([
    ...filesIn(x.root),
    ['the log', x.lines.join('')],
    ['the phone', JSON.stringify([phone.applied(), phone.state(), await phone.snapshot()])],
    ['the model', JSON.stringify(x.script.seen)],
  ]);
  for (const value of ['marmaladejar7', '447182']) assert.deepEqual(finds(value, all), []);

  await phone.change('POST', `/vault/items/${chips[0]?.item ?? ''}/put-back`, { cardId: card?.id ?? '' });
  const now: JsonObject = await phone.call('GET', `/home/file?path=${encodeURIComponent(SOUL)}`);
  assert.equal(now['text'], text);
});
