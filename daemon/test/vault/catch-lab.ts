import type { JsonObject } from '@xinu/proto';
import { openOf } from '../../src/store/index.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { filesIn, withTables } from '../support/spellings.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
/** What the model that answers does with a secret that it sees after all. */
export const catches = (quote: string, more: JsonObject = {}): Turn =>
  calls('tool_call', { op: 'call', name: 'vault_catch', operation: 'catch', args: { quote, ...more } });

/** Everything that the daemon keeps, and what it gives an app that starts anew. */
export async function everywhere(d: WholeDaemon): Promise<Map<string, Buffer | string>> {
  return new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ['a snapshot', JSON.stringify(await d.phone.snapshot())],
    ['the calls to Xinu Host as they are noted', JSON.stringify(d.mac.calls)],
  ]);
}
export const items = (d: WholeDaemon): Record<string, unknown>[] =>
  d.rows('SELECT * FROM vault_items ORDER BY id');
/** What went out to the provider. Without the port of the server and the count of bytes: they can be the number looked for. */
export const requests = (d: WholeDaemon, from: number): string =>
  JSON.stringify(d.server.calls().slice(from), (key, value: unknown) =>
    key === 'host' || key === 'content-length' ? undefined : value,
  );
/** Puts messages into the database as if they had been there for long: no run answers them, and nobody reads them. */
export function older(
  d: { store: Pick<WholeDaemon['store'], 'tx'> },
  all: readonly { id: string; threadId: string; by: 'owner' | 'bot'; text: string }[],
): void {
  d.store.tx((t) => {
    const { db } = openOf(t);
    const add = db.prepare(
      `INSERT INTO messages (id, thread_id, role, blocks, source, origin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const index = db.prepare('INSERT INTO messages_fts (id, text) VALUES (?, ?)');
    for (const { id, threadId, by, text } of all) {
      const block = { type: 'text', text, ...(by === 'owner' ? { inputKind: 'typed' } : {}) };
      const origin = by === 'owner' ? 'owner' : 'agent';
      add.run([id, threadId, by, JSON.stringify([block]), by, origin, Date.now() - 60_000]);
      index.run([id, text]);
    }
  });
}
/** The texts of the owner in a thread, or of the bot, the first one first. */
export const textsOf = (d: WholeDaemon, threadId: string, role: 'owner' | 'bot'): string[] =>
  d
    .rows('SELECT blocks FROM messages WHERE thread_id = ? AND role = ? ORDER BY id', threadId, role)
    .map((m) =>
      (JSON.parse(String(m['blocks'])) as { type: string; text?: string }[])
        .map((b) => b.text ?? '')
        .join(''),
    );
