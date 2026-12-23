import type {
  CardRecord,
  Inbox,
  JsonObject,
  MessageBlock,
  MessageRecord,
  Snapshot,
  ThreadEventsPage,
} from '@xinu/proto';
import type { Client } from '../client.ts';
import { type Output, inputText, when } from '../io.ts';
import { cardLine } from './cards.ts';

/** The text of a message, its attachments and cards by name. */
export const wordsOf = (blocks: readonly MessageBlock[]): string =>
  blocks
    .map((b) => {
      if (b.type === 'text') return b.text;
      if (b.type === 'attachment') return `[${b.name}]`;
      return `[card ${b.cardId}]`;
    })
    .join('\n');

const typed = (text: string): JsonObject => ({ blocks: [{ type: 'text', text, inputKind: 'typed' }] });

export interface Sent {
  messageId: string;
  runId: string;
  seq: number;
}
export const sendText = (client: Client, threadId: string, text: string, op?: string): Promise<Sent> =>
  client.change<Sent>(`/threads/${encodeURIComponent(threadId)}/messages`, typed(text), op);

export async function threads(client: Client, out: Output): Promise<void> {
  const s = await client.get<Snapshot>('/snapshot');
  for (const t of s.threads) {
    if (t.archivedAt !== undefined && !out.json) continue;
    out.put(t, `${t.id}  ${t.bot}/${t.space}  ${t.title}`);
  }
}

export async function newThread(
  client: Client,
  out: Output,
  bot: string,
  space: string,
  op?: string,
): Promise<void> {
  const { thread } = await client.change<{ thread: { id: string } }>('/threads', { bot, space }, op);
  out.put(thread, thread.id);
}

export async function send(client: Client, out: Output, threadId: string, op?: string): Promise<void> {
  const sent = await sendText(client, threadId, await inputText(), op);
  out.put(sent, `sent ${sent.messageId}, run ${sent.runId}`);
}

/** The whole thread from its events, the oldest message first. */
export async function read(client: Client, out: Output, threadId: string): Promise<void> {
  const pages: ThreadEventsPage['events'][] = [];
  for (let before = ''; ;) {
    const path = `/threads/${encodeURIComponent(threadId)}/events${before}`;
    const page = await client.get<ThreadEventsPage>(path);
    pages.unshift(page.events);
    const first = page.events[0]?.seq;
    if (!page.more || first === undefined) break;
    before = `?before=${first}`;
  }
  const messages = new Map<string, MessageRecord>();
  for (const e of pages.flat()) {
    if (e.type === 'message.created') messages.set(e.payload.message.id, { ...e.payload.message });
    if (e.type === 'message.block') {
      const m = messages.get(e.payload.messageId);
      if (m !== undefined)
        m.blocks = Object.assign([...m.blocks], { [e.payload.blockIndex]: e.payload.block });
    }
  }
  for (const m of messages.values()) {
    out.put(m, `${when(m.createdAt)}  ${m.role === 'owner' ? 'you' : m.role}: ${wordsOf(m.blocks)}`);
  }
}

export async function inbox(client: Client, out: Output): Promise<void> {
  const { cards, items, badge } = await client.get<Inbox>('/inbox');
  for (const c of cards) out.put(c, cardLine(c));
  for (const i of items) out.put({ item: i }, JSON.stringify(i));
  if (cards.length + items.length === 0) out.say('Nothing waits.');
  else out.say(`${badge} in all`);
}

/** A card by its id, from those that are open. */
export async function openCard(client: Client, id: string): Promise<CardRecord | null> {
  const { cards } = await client.get<Snapshot>('/snapshot');
  return cards.find((c) => c.id === id) ?? null;
}
