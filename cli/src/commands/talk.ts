import type {
  Inbox,
  JsonObject,
  MessageBlock,
  MessageRecord,
  ThreadEventsPage,
  ThreadRecord,
} from '@xinu/proto';
import type { Client } from '../client.ts';
import { type Output, inputText, when } from '../io.ts';
import { cardLine } from './cards.ts';
import { Failure } from '../failure.ts';

/** How often a snapshot that ends early is begun. */
const SNAPSHOT_TRIES = 3;

/** The text of a message, its attachments and cards by name. */
export const wordsOf = (blocks: readonly MessageBlock[]): string =>
  blocks
    .map((b) => {
      if (b.type === 'text') return b.text;
      if (b.type === 'attachment') return `[${b.name}]`;
      if (b.type === 'view_action') return `[tapped: ${b.label}]`;
      if (b.type === 'receipt')
        return [
          `[${b.title ?? 'a rule'}: ${b.change.replace('_', ' ')}]`,
          ...b.lines.map((l) => l.text),
        ].join('\n');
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
  for (const t of await listed(client)) {
    if (t.archivedAt !== undefined && !out.json) continue;
    out.put(t, `${t.id}  ${t.bot}/${t.space}  ${t.title}`);
  }
}

/** All threads of one snapshot. One that ends early is begun again, and nothing of it is kept. */
async function listed(client: Client): Promise<ThreadRecord[]> {
  for (let tries = 1; ; tries++) {
    const all: ThreadRecord[] = [];
    try {
      for await (const part of client.snapshot()) {
        all.push(...part.threads);
        // The messages come last, and nobody needs them here.
        if (part.messages.length > 0) break;
      }
      return all;
    } catch (e) {
      const gone = e instanceof Failure && e.code === 'snapshot_required';
      if (!gone || tries === SNAPSHOT_TRIES) throw e;
    }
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
