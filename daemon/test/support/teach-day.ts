import type { TestContext } from 'node:test';
import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import type { TaskJson } from '../../src/tasks/schema/types.ts';
import { type Seen, type Turn, nothingToKeep } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

type Block<K extends MessageBlock['type']> = Extract<MessageBlock, { type: K }>;
type Options = NonNullable<Parameters<typeof wholeDaemon>[2]>;

/** What the owner said, as the writer of a task was shown it; null for any other request. */
export const toWriter = (seen: Seen): string | null =>
  seen.head.some((h) => h.body.includes('You write down how the owner wants a job'))
    ? (/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(seen.blocks.map((b) => b.text ?? '').join('\n'))?.[1] ??
      '')
    : null;

export interface TeachDay extends WholeDaemon {
  /** What the bot said last in this thread: its words and the quiet lines under them. */
  said(thread: string): { text: string; receipts: Block<'receipt'>[] };
  /** The requests of the chat, and those of the writer. */
  chats(): Seen[];
  writers(): Seen[];
  task(name: string, bot?: string): TaskJson | null;
  file(path: string): string | null;
  /** The open question of code or of a bot. */
  question(thread: string): { id: string; prompt: string; options: string[] } | null;
}

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
/** What a model makes of a sentence that code has left to it. Null: it is no teaching, and is just answered. */
export type Decides = (sentence: string) => { as: string; task?: string } | null;
/** The sentences that the note beside the last message asks the model to decide, by their numbers. */
export function askedToDecide(seen: Seen): { id: string; sentences: [number, string][] } | null {
  // What stood beside an earlier message is still in the talk.
  const since = seen.blocks.findLastIndex((b) => b.role === 'assistant') + 1;
  const words = seen.blocks
    .slice(since)
    .map((b) => b.text ?? b.body)
    .join('\n');
  const at = words.lastIndexOf('Decide what the owner means by:');
  if (at < 0) return null;
  const note = words.slice(at);
  const id = /call skill\.teach with messageIds \["(msg_\w+)"\]/.exec(note)?.[1];
  const found = [...note.matchAll(/- sentence (\d+): "([^\n]*?)"(?: Perhaps [^\n]*)?(?=\n)/g)];
  return id === undefined ? null : { id, sentences: found.map((m) => [Number(m[1]), m[2] ?? '']) };
}
/** A model that decides as the test says, with nothing but what the real note gives it, and says no more after that. */
export const decidesBy =
  (decides: Decides, otherwise: (seen: Seen) => Turn = () => says('All right.')) =>
  (seen: Seen): Turn => {
    const last = seen.blocks.at(-1)?.body ?? '';
    // An answer of any other tool is for whoever asked for it.
    if (last.includes('tool_result') && !/The owner has read this answer|Nothing was kept/.test(last))
      return otherwise(seen);
    // Code has answered the owner, or it has kept nothing and the sentence is answered like any other.
    if (last.includes('tool_result')) return last.includes('Nothing was kept') ? otherwise(seen) : says('');
    const asked = askedToDecide(seen);
    const meant = (asked?.sentences ?? []).flatMap(([sentence, words]) => {
      const found = decides(words);
      return found === null ? [] : [{ messageIds: [asked?.id ?? ''], sentence, ...found }];
    });
    if (meant.length === 0) return otherwise(seen);
    return {
      events: [
        ...meant.map((args) => ({
          tool_call: { name: 'tool_call', args: { op: 'call', name: 'skill', operation: 'teach', args } },
        })),
        { stop: 'tool_calls' as const },
      ],
    };
  };
/** Nothing in particular, so that a test has to say what it wants of a task. */
export const proposal = (p: JsonObject): JsonObject => ({
  ...{ title: '', when: '', exact: false, inputs: [], sources: [], steps: [], rules: [] },
  ...{ result: { form: 'text', fields: [] }, ...p },
});

interface Answers {
  /** What the writer makes of these words. Without an answer it fails, and code makes the task by itself. */
  writes?: (said: string) => Json | Turn | undefined;
  chat?: (seen: Seen) => Turn | undefined;
  /** What the second reading of a talk that is over finds in it. Without an answer it finds nothing. */
  atEnd?: (seen: Seen) => Json | undefined;
  /** What the reading of a message finds, and what it answers about an end. Without an answer there is nothing to keep. */
  reads?: (request: string) => Json | undefined;
}
/** Answers each request by who asks: the writer of a task, the memory pass, or a bot in a chat. */
export const answersOf =
  ({ writes, chat, atEnd, reads }: Answers) =>
  (seen: Seen): Turn | undefined => {
    const said = toWriter(seen);
    // A request of the memory pass has no tools; a chat may hold a page that looks like one.
    if (seen.tools.length === 0 && seen.head.some((h) => h.body.includes('This talk is over.'))) {
      const found = atEnd?.(seen);
      if (found !== undefined) return says(JSON.stringify(found));
    }
    if (said === null && seen.tools.length === 0) {
      const found = reads?.(seen.blocks.map((b) => b.text ?? '').join('\n'));
      if (found !== undefined) return says(JSON.stringify(found));
    }
    if (said === null)
      return (seen.tools.length === 0 ? nothingToKeep(seen) : null) ?? chat?.(seen) ?? says('All right.');
    const made = writes?.(said);
    if (made === undefined) return { events: [{ error: { code: 'provider_error', status: 400 } }] };
    return typeof made === 'object' && made !== null && 'events' in made
      ? (made as unknown as Turn)
      : says(JSON.stringify(made));
  };

/** The whole daemon and a phone, with a writer and a bot that answer as the test says. */
export async function teachDay(
  t: TestContext,
  o: Omit<Options, 'background'> & Answers = {},
): Promise<TeachDay> {
  const d = await wholeDaemon(t, answersOf(o), { ...o, background: true });
  const blocks = (thread: string): MessageBlock[] => {
    const [row] = d.rows(
      "SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY n DESC LIMIT 1",
      thread,
    );
    return JSON.parse((row?.['blocks'] ?? '[]') as string) as MessageBlock[];
  };
  const file = (path: string): string | null =>
    d.store.readTx((r) => d.host.port('homeRepo').view(r)?.read(path) ?? null);
  return {
    ...d,
    said(thread) {
      const all = blocks(thread);
      return {
        text: all.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'),
        receipts: all.filter((b) => b.type === 'receipt'),
      };
    },
    writers: () => d.script.seen.filter((s) => toWriter(s) !== null),
    // The memory pass asks the same model, without a tool.
    chats: () => d.script.seen.filter((s) => s.model === 'main' && s.tools.length > 0),
    file,
    task(name, bot = 'primary') {
      const text = file(`bots/${bot}/skills/${name}/task.json`);
      return text === null ? null : (JSON.parse(text) as TaskJson);
    },
    question(thread) {
      const [card] = d.rows(
        "SELECT id, body FROM cards WHERE kind = 'question' AND state = 'open' AND thread_id = ? ORDER BY id DESC",
        thread,
      );
      if (card === undefined) return null;
      const { prompt, options = [] } = JSON.parse(card['body'] as string) as {
        prompt: string;
        options?: string[];
      };
      return { id: card['id'] as string, prompt, options };
    },
  };
}
