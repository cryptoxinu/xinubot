import type { JsonObject } from '@xinu/proto';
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
export const requests = (d: WholeDaemon, from: number): string =>
  JSON.stringify(d.server.calls().slice(from));
/** The texts of the owner in a thread, or of the bot, the first one first. */
export const textsOf = (d: WholeDaemon, threadId: string, role: 'owner' | 'bot'): string[] =>
  d
    .rows('SELECT blocks FROM messages WHERE thread_id = ? AND role = ? ORDER BY id', threadId, role)
    .map((m) =>
      (JSON.parse(String(m['blocks'])) as { type: string; text?: string }[])
        .map((b) => b.text ?? '')
        .join(''),
    );
