import assert from 'node:assert/strict';
import type { JsonObject, VaultEnvelope, VaultWrap } from '@xinu/proto';
import type { Part, World } from '../part.ts';

const VALUE = 'marmaladejar7';
/** One in a note of a bot, and one that the owner wants to stay in the talk. */
const [IN_NOTE, STAYS] = ['Quill#Mast77x', 'tangerinejar4'];
const SAID = `the wifi at the lake is on, password ${STAYS}`;
export const CABIN = `the wifi at the cabin is on, password ${VALUE}`;
const noteOf = async ({ d }: World, path: string): Promise<JsonObject> =>
  d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`);

/** The owner says that what the vault took out of this conversation is no secret. */
export async function putsBack({ d }: World, thread: string): Promise<void> {
  const [take] = d.rows(
    `SELECT t.item_id, t.source FROM vault_takes t JOIN messages m ON m.id = t.source WHERE m.thread_id = ?`,
    thread,
  );
  const { runId } = await d.phone.change('POST', `/vault/items/${String(take?.['item_id'])}/put-back`, {
    messageId: String(take?.['source']),
  });
  if (typeof runId === 'string') assert.equal(await d.settled(runId), 'succeeded');
}

/** A password in a message or a note goes to the vault, and only Xinu Host can open it. One that was put back stays. */
export const vault: Part = {
  ...{ name: 'vault', letter: 'b' },
  async put(w) {
    await w.ask(await w.thread(), CABIN);
    assert.equal(w.d.rows('SELECT 1 FROM vault_versions').length, 1, 'nothing went to the vault');
    const { commit = '' } = await noteOf(w, 'bots/primary/SOUL.md');
    const text = `The cabin.\nThe wifi password is ${IN_NOTE}\n`;
    await w.d.phone.change('POST', '/bots/primary/files', {
      path: 'notes/cabin.md',
      text,
      baseCommit: commit,
    });

    const thread = await w.thread();
    await w.ask(thread, SAID);
    await putsBack(w, thread);
    return { thread };
  },
  async tries(w, found) {
    const values = opens(w).flatMap((open) => Object.values(open()));
    for (const value of [VALUE, IN_NOTE])
      assert.ok(values.includes(value), 'the vault opens and holds something else');
    await isKept(w, found);
  },
  /** The key of the vault never leaves the Mac that has it, so on another one the items are there and shut. */
  async returns(w, found, way) {
    if (way === 'back') return vault.tries(w, found);
    const shut = opens(w);
    assert.ok(shut.length >= 2, 'an item of the vault is gone');
    for (const open of shut) assert.throws(open, 'another Mac opens the vault');
    await isKept(w, found);
  },
};

/** For each item what opens it with the key of this Mac. */
const opens = ({ d }: World): (() => Record<string, string>)[] =>
  d.rows('SELECT envelope, host_wrap FROM vault_versions').map((row) => {
    const read = <T>(name: string): T => JSON.parse(String(row[name])) as T;
    return () => d.mac.vault.read(read<VaultEnvelope>('envelope'), read<VaultWrap>('host_wrap'));
  });

/** No value stands in the open, and what the owner has put back stays out of the vault. */
async function isKept(w: World, { thread }: JsonObject): Promise<void> {
  const { d } = w;
  assert.equal(d.rows("SELECT 1 FROM messages WHERE blocks LIKE '%' || ? || '%'", VALUE).length, 0);
  const [there] = d.rows('SELECT path, stand_in FROM vault_files');
  const { text } = await noteOf(w, String(there?.['path']));
  assert.ok(
    (text as string).includes(String(there?.['stand_in'])),
    'nobody knows where in the note it stood',
  );
  await w.ask(thread as string, 'Is it still on?');
  assert.ok(w.shown().includes(STAYS), 'what the owner has put back is held back again');
  await w.ask(thread as string, SAID);
  const open = d.rows("SELECT 1 FROM messages WHERE role = 'owner' AND blocks LIKE '%' || ? || '%'", STAYS);
  assert.equal(
    open.length,
    2,
    'what the owner has said is no secret goes to the vault when they say it again',
  );
}
