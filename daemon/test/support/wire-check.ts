import type { WireRequest } from './scripted-provider/wire-server.ts';

interface Block {
  type: string;
  id?: string;
  tool_use_id?: string;
  text?: string;
}
interface Message {
  role: string;
  content: Block[];
}

export const messagesIn = (r: Pick<WireRequest, 'body'>): Message[] =>
  (JSON.parse(r.body) as { messages: Message[] }).messages;

/**
 * Why the vendor of the format `anthropic` would refuse this conversation, or null: it begins with the user, the roles
 * take turns, no message is empty, and each call has exactly one result, at the start of the next message.
 */
export function refusalOf(messages: readonly Message[]): string | null {
  let open: string[] = [];
  for (const [i, m] of messages.entries()) {
    if (m.role !== (i % 2 === 0 ? 'user' : 'assistant')) return `message ${i} is of ${m.role}`;
    if (m.content.length === 0) return `message ${i} is empty`;
    if (m.content.some((b) => b.type === 'text' && (b.text ?? '').trim() === ''))
      return `message ${i} has an empty text`;
    const results = m.content.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id ?? '');
    if ([...results].sort().join() !== [...open].sort().join())
      return `message ${i} answers [${results.join()}] and not [${open.join()}]`;
    if (m.content.slice(0, results.length).some((b) => b.type !== 'tool_result'))
      return `message ${i} has something before its results`;
    open = m.content.filter((b) => b.type === 'tool_use').map((b) => b.id ?? '');
    if (new Set(open).size !== open.length) return `message ${i} has one id twice`;
  }
  if (open.length > 0) return 'the last calls have no result';
  return messages.at(-1)?.role === 'user' ? null : 'it does not end with the user';
}
