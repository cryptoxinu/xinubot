import { othersFirst } from '../../../clock.ts';

export type Speaker = 'owner' | 'assistant';
export interface OldMessage {
  who: Speaker;
  text: string;
  /** Null when the file does not say it. */
  at: number | null;
  /** The same as the file writes it. Unlike `at` it hangs on no clock of this Mac, also where the file names no zone. */
  on?: string;
}
/** One conversation, with only what the two have said to each other. */
export interface OldChat {
  /** As the file calls it. */
  id?: string;
  said: OldMessage[];
  /** What else stood in it: text of the system, calls of tools and what they gave, attachments. */
  dropped: number;
}
type Fields = Readonly<Record<string, unknown>>;

const OWNER = new Set(['user', 'human', 'owner', 'me', 'you']);
const ASSISTANT = new Set(['assistant', 'ai', 'bot', 'model', 'agent']);
const WHO = ['role', 'sender', 'speaker', 'author', 'from'];
const WORDS = ['content', 'text', 'message', 'body'];
const WHEN = ['timestamp', 'created_at', 'createdAt', 'create_time', 'sent_at', 'time', 'date', 'ts'];
const CHAT_IDS = ['conversation_id', 'conversationId', 'session_id', 'sessionId', 'chat_id', 'chatId'];
const MESSAGES = ['messages', 'chat_messages', 'turns', 'entries', 'history'];
const CHATS = ['conversations', 'chats', 'sessions', 'data'];
const PLAIN_PARTS = new Set(['text', 'input_text', 'output_text']);
const AT_ONCE = 500;

const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const firstOf = (o: Fields, names: readonly string[]): unknown =>
  names.map((n) => o[n]).find((v) => v !== undefined && v !== null);

/** `null`: somebody else, such as the system or a tool. `undefined`: nothing here says who speaks. */
function speakerOf(name: string, names: ReadonlySet<string>): Speaker | null {
  const said = name.trim().toLowerCase();
  if (OWNER.has(said)) return 'owner';
  return ASSISTANT.has(said) || names.has(said) ? 'assistant' : null;
}
function whoOf(o: Fields, names: ReadonlySet<string>): Speaker | null | undefined {
  const said = firstOf(o, WHO);
  const name = isFields(said) ? firstOf(said, ['role', 'name', 'type']) : said;
  if (typeof name === 'string') return speakerOf(name, names);
  // Some call an entry by who has said it.
  const kind = typeof o['type'] === 'string' ? speakerOf(o['type'], names) : null;
  return kind ?? undefined;
}

const [EARLIEST, SECONDS] = [Date.UTC(2000, 0), 100_000_000_000];
/** A moment as such files write it: words, seconds or milliseconds. */
export function momentOf(v: unknown): number | null {
  const n = typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v) ? Number(v) : v;
  const at =
    typeof n === 'number' ? (n < SECONDS ? n * 1_000 : n) : typeof n === 'string' ? Date.parse(n) : NaN;
  return Number.isFinite(at) && at >= EARLIEST && at < 8.64e15 ? Math.round(at) : null;
}

type Moment = Pick<OldMessage, 'at' | 'on'>;
const NEVER: Moment = { at: null };
/** The moment that is written there, or this other one. */
function whenOf(v: unknown, other = NEVER): Moment {
  const at = momentOf(v);
  return at === null ? other : { at, on: String(v) };
}

/** The words of a message, and how many parts of it are none. */
function wordsOf(v: unknown, depth = 0): { text: string; dropped: number } {
  if (typeof v === 'string') return { text: v, dropped: 0 };
  if (depth > 3 || v === undefined || v === null) return { text: '', dropped: v == null ? 0 : 1 };
  if (Array.isArray(v)) {
    const all = v.map((part) => wordsOf(part, depth + 1));
    return {
      text: all
        .map((x) => x.text)
        .filter((x) => x !== '')
        .join('\n'),
      dropped: all.reduce((n, x) => n + x.dropped, 0),
    };
  }
  if (!isFields(v)) return { text: '', dropped: 1 };
  if (typeof v['type'] === 'string' && !PLAIN_PARTS.has(v['type'])) return { text: '', dropped: 1 };
  const inner = v['text'] ?? v['parts'] ?? v['content'];
  return inner === undefined ? { text: '', dropped: 1 } : wordsOf(inner, depth + 1);
}

/** `null`: the entry is no message. Otherwise what was said in it, if one of the two has said anything. */
function messageOf(
  o: unknown,
  names: ReadonlySet<string>,
  other = NEVER,
): { said: OldMessage | null; dropped: number } | null {
  if (!isFields(o)) return null;
  const when = whenOf(firstOf(o, WHEN), other);
  // An envelope around the message itself.
  if (isFields(o['message']) && whoOf(o['message'], names) !== undefined)
    return messageOf(o['message'], names, when);
  const who = whoOf(o, names);
  const words = WORDS.map((n) => o[n]).filter((v) => v !== undefined && v !== null);
  if (who === undefined || words.length === 0) return null;
  if (who === null) return { said: null, dropped: 1 };
  // Some write an empty list of parts beside the text.
  const read = words.map((v) => wordsOf(v));
  const { text, dropped } = read.find((x) => x.text.trim() !== '') ?? read[0] ?? { text: '', dropped: 1 };
  const calls = Array.isArray(o['tool_calls']) ? o['tool_calls'].length : 0;
  const more = dropped + calls + (Array.isArray(o['attachments']) ? o['attachments'].length : 0);
  return text.trim() === ''
    ? { said: null, dropped: Math.max(more, 1) }
    : { said: { who, text: text.trim(), ...when }, dropped: more };
}

const idOf = (o: Fields, names: readonly string[]): string | undefined => {
  const id = firstOf(o, names);
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
};
function add(chat: OldChat, entry: unknown, names: ReadonlySet<string>, other = NEVER): boolean {
  const m = messageOf(entry, names, other);
  chat.dropped += m === null ? 1 : m.dropped;
  if (m?.said != null) chat.said.push(m.said);
  return m !== null;
}

/** What the two have said in the entry of a tree. Beside it stand thoughts, code for a tool and lines that nobody saw. */
const SAID_AS = new Set(['text', 'multimodal_text']);
function isSaid(m: Fields): boolean {
  const { recipient = 'all', content, metadata } = m;
  const form = isFields(content) ? (content['content_type'] ?? 'text') : 'text';
  const isHidden = isFields(metadata) && metadata['is_visually_hidden_from_conversation'] === true;
  return recipient === 'all' && !isHidden && typeof form === 'string' && SAID_AS.has(form);
}
/**
 * The entries of a conversation that is kept as a tree, where a question that was asked anew stands beside the first one:
 * those on the way to the entry that was open last. What is no word of the two has nobody who said it.
 */
function onBranch(o: Fields): unknown[] | undefined {
  const { mapping, current_node: last } = o;
  if (!isFields(mapping)) return undefined;
  const nodes = new Map(
    Object.entries(mapping).flatMap(([id, n]) => (isFields(n) ? [[id, n] as const] : [])),
  );
  const timeOf = (n: Fields): number =>
    isFields(n['message']) ? (momentOf(n['message']['create_time']) ?? 0) : 0;
  const parents = new Set([...nodes.values()].map((n) => n['parent']));
  const leaves = [...nodes].filter(([id]) => !parents.has(id)).sort(([, a], [, b]) => timeOf(b) - timeOf(a));
  let at: unknown = typeof last === 'string' && nodes.has(last) ? last : leaves[0]?.[0];
  const way: unknown[] = [];
  for (
    const seen = new Set<unknown>();
    typeof at === 'string' && !seen.has(at);
    at = nodes.get(at)?.['parent']
  ) {
    seen.add(at);
    const m = nodes.get(at)?.['message'];
    if (isFields(m)) way.push(isSaid(m) ? m : { role: 'tool', content: '' });
  }
  return way.reverse();
}

/** An object that holds the messages of one conversation. */
function chatIn(o: unknown, names: ReadonlySet<string>): OldChat | null {
  if (!isFields(o)) return null;
  const all =
    (MESSAGES.map((n) => o[n]).find((v) => Array.isArray(v)) as unknown[] | undefined) ?? onBranch(o);
  if (all === undefined) return null;
  const id = idOf(o, ['id', 'uuid', ...CHAT_IDS]);
  const chat: OldChat = { ...(id === undefined ? {} : { id }), said: [], dropped: 0 };
  const when = whenOf(firstOf(o, WHEN));
  const known = all.map((m) => add(chat, m, names, when)).filter((is) => is).length;
  return all.length > 0 && known === 0 ? null : chat;
}

/** A list of messages, a list of conversations, or one conversation. */
function inJson(value: unknown, names: ReadonlySet<string>): OldChat[] | null {
  const list = Array.isArray(value)
    ? (value as unknown[])
    : isFields(value)
      ? (CHATS.map((n) => value[n]).find((v) => Array.isArray(v)) as unknown[] | undefined)
      : undefined;
  if (list === undefined) {
    const one = chatIn(value, names);
    return one === null ? null : [one];
  }
  const chats = list.map((x) => chatIn(x, names));
  if (chats.some((c) => c !== null)) return chats.filter((c) => c !== null);
  const chat: OldChat = { said: [], dropped: 0 };
  const known = list.map((m) => add(chat, m, names)).some((is) => is);
  return known ? [chat] : null;
}

/** From here on a text is walked through before it is read, as a program can write all that was ever said into one file. */
const LONG = 2_000_000;
const LONG_LINE = 200_000;
/** After so much of it the others get their turn. */
const PART = 500_000;
/** A conversation is no deeper than this, and has no more signs in one piece. A text that has more is none, and not read. */
const [MOST_DEPTH, MOST_SIGNS] = [200, 6_000_000];
const MARK = /["[\]{},]/g;
/** Time for the others. */
const BREATH = Symbol('breath');
/** The entries of a list, or of an object, each as its text. Null at the end: it is not whole. Throws for one that nobody reads. */
function* entriesOf(text: string): Generator<string | null | typeof BREATH> {
  const mark = new RegExp(MARK);
  let [depth, from, signs, rested] = [0, 0, 0, 0];
  for (let found = mark.exec(text); found !== null; found = mark.exec(text)) {
    const [sign] = found;
    if (++signs > MOST_SIGNS) throw new RangeError('more signs in one piece than anybody reads');
    if (found.index - rested > PART) {
      rested = found.index;
      yield BREATH;
    }
    if (sign === '"') {
      let end = text.indexOf('"', mark.lastIndex);
      const isEscaped = (at: number): boolean => {
        let n = 0;
        while (text[at - 1 - n] === '\\') n++;
        return n % 2 === 1;
      };
      while (end >= 0 && isEscaped(end)) {
        end = text.indexOf('"', end + 1);
        if (end - rested <= PART) continue;
        rested = end;
        yield BREATH;
      }
      if (end < 0) break;
      mark.lastIndex = end + 1;
      continue;
    }
    if (sign === '[' || sign === '{') {
      if (++depth === 1) from = found.index + 1;
      if (depth > MOST_DEPTH) throw new RangeError('deeper than anybody reads');
      continue;
    }
    if (sign !== ',') depth--;
    if (depth > 1 || (depth === 1 && sign !== ',')) continue;
    const entry = text.slice(from, found.index);
    if (entry.trim() !== '') yield entry;
    [from, signs] = [found.index + 1, 0];
    if (depth <= 0) return;
  }
  yield null;
}
/** Whether a long text is whole, and can be read in one go. */
async function isReadable(text: string): Promise<boolean> {
  for (const entry of entriesOf(text)) {
    if (entry === null) return false;
    if (entry === BREATH) await othersFirst();
  }
  return true;
}
/** What a long list holds: conversations, or the messages of one. Undefined: it is not whole. */
async function inLongList(text: string, names: ReadonlySet<string>): Promise<OldChat[] | null | undefined> {
  const chats: OldChat[] = [];
  const one: OldChat = { said: [], dropped: 0 };
  let isOne = false;
  for (const entry of entriesOf(text)) {
    if (entry === null) return undefined;
    if (entry === BREATH) {
      await othersFirst();
      continue;
    }
    const value: unknown = JSON.parse(entry);
    const chat = chatIn(value, names);
    if (chat !== null) chats.push(chat);
    else if (chats.length === 0 && add(one, value, names)) isOne = true;
  }
  return chats.length > 0 ? chats : isOne ? [one] : null;
}

/** One entry on each line: a message, or a whole conversation. */
async function inLines(text: string, names: ReadonlySet<string>): Promise<OldChat[] | null> {
  const chats = new Map<string, OldChat>();
  const whole: OldChat[] = [];
  let known = false;
  let own = '';
  let lost = 0;
  let read = 0;
  for (let at = 0, n = 0; at < text.length; n++) {
    const end = text.indexOf('\n', at);
    const line = text.slice(at, end < 0 ? text.length : end).trim();
    at = end < 0 ? text.length : end + 1;
    read += line.length;
    if (n % AT_ONCE === AT_ONCE - 1 || read > PART) {
      read = 0;
      await othersFirst();
    }
    if (line === '') continue;
    if (line.length > LONG_LINE && !(await isReadable(line))) {
      lost++;
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      lost++;
      continue;
    }
    const all = chatIn(entry, names);
    if (all !== null) {
      whole.push(all);
      known = true;
      continue;
    }
    // The first line of some names the conversation that all the others are of.
    if (isFields(entry) && entry['type'] === 'session') own = idOf(entry, ['id', ...CHAT_IDS]) ?? own;
    const id = (isFields(entry) ? idOf(entry, CHAT_IDS) : undefined) ?? own;
    const chat = chats.get(id) ?? { ...(id === '' ? {} : { id }), said: [], dropped: 0 };
    chats.set(id, chat);
    if (add(chat, entry, names)) known = true;
  }
  const all = [...whole, ...chats.values()];
  const [first] = all;
  if (first !== undefined) first.dropped += lost;
  return known ? all : null;
}

const TIME = String.raw`\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?`;
/** `**User:** Good morning`, `## Assistant (2026-03-01 09:00)`, `[2026-03-01 09:00] User: Good morning`. */
const TURN = new RegExp(
  String.raw`^(?<head>#{1,6} +)?(?:[[(](?<before>${TIME})[\])] *)?(?<bold>\*\*|__)?(?<name>\p{L}[\p{L}\p{N} _-]{0,30})` +
    String.raw`(?:\k<bold>)?(?: *[[(](?<after>${TIME})[\])])?(?<colon> *:(?:\k<bold>)?)?(?<rest>.*)$`,
  'u',
);
const OTHERS = new Set([
  'system',
  'developer',
  'tool',
  'tool call',
  'tool result',
  'tool output',
  'function',
]);
const FENCE = /^ {0,3}(?:```|~~~)/;

/** So many lines of a transcript are looked at in one go. */
const LINES_AT_ONCE = 2_000;

/** A transcript, with who speaks at the start of a line. A file of 20 MB takes seconds, so the others get their turns. */
async function inMarkdown(text: string, names: ReadonlySet<string>): Promise<OldChat[] | null> {
  const chat: OldChat = { said: [], dropped: 0 };
  let open: { who: Speaker | null; when: Moment; lines: string[] } | null = null;
  let isCode = false;
  const close = (): void => {
    const words = open?.lines.join('\n').trim() ?? '';
    if (open?.who != null && words !== '') chat.said.push({ who: open.who, text: words, ...open.when });
    else if (open?.who === null) chat.dropped++;
  };
  for (let at = 0, n = 1; at <= text.length; n++) {
    const end = text.indexOf('\n', at);
    const line = text.slice(at, end < 0 ? text.length : end);
    at = end < 0 ? text.length + 1 : end + 1;
    if (n % LINES_AT_ONCE === 0) await othersFirst();
    if (FENCE.test(line)) isCode = !isCode;
    const turn = isCode ? undefined : TURN.exec(line.trimEnd())?.groups;
    const { name = '', rest = '', head, colon, before, after } = turn ?? {};
    const isMark = colon !== undefined || (head !== undefined && rest.trim() === '');
    const said = name.trim().toLowerCase();
    const who = isMark && turn !== undefined ? speakerOf(said, names) : null;
    if (who === null && !(isMark && OTHERS.has(said))) {
      open?.lines.push(line);
      continue;
    }
    close();
    open = { who, when: whenOf(before ?? after), lines: [rest] };
  }
  close();
  const speaks = (who: Speaker): boolean => chat.said.some((m) => m.who === who);
  return speaks('owner') && speaks('assistant') ? [chat] : null;
}

/**
 * The conversations of a file, or null when nothing in it looks like one: then nobody guesses. `names`: what the bots of
 * the old assistant were called, as some write that and not "assistant".
 */
export async function chatsIn(
  path: string,
  text: string,
  names: ReadonlySet<string>,
): Promise<OldChat[] | null> {
  const plain = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  if (/\.md$/i.test(path)) return await inMarkdown(plain, names);
  if (/\.jsonl$/i.test(path)) return await inLines(plain, names);
  try {
    if (plain.length < LONG) return inJson(JSON.parse(plain), names);
    if (plain.trimStart().startsWith('[')) {
      const all = await inLongList(plain, names);
      if (all !== undefined) return all;
    } else if (await isReadable(plain)) return inJson(JSON.parse(plain), names);
    return await inLines(plain, names);
  } catch {
    // Some write one entry on each line and call it `.json` all the same.
    return await inLines(plain, names);
  }
}
