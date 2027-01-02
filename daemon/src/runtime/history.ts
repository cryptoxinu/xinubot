import type { Labels } from '@xinu/proto';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import { blockTokens } from '../prompt/estimate.ts';
import { NOTES } from '../prompt/volatile.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Called } from '../tools/types.ts';

/**
 * The conversation, in the one form in which it goes from the rows to every use: a request, a flush, the notes of a
 * compaction, a digest, a new session. Each part says what it is and where it comes from, so nothing has to be guessed
 * from its words, and no text can reach a model without its labels: a request takes entries and nothing else.
 */
export type PartKind =
  /** Words of the owner. `strange` are the spans in them that another hand wrote. */
  | 'owner'
  /** The line that names a file of the owner's, and the picture behind it. */
  | 'file'
  /** What a program wrote about such a picture, in its place. */
  | 'described'
  /** What a run that nobody watches was asked to do. */
  | 'task'
  | 'result'
  /** What a model said, called or thought. */
  | 'bot'
  /** The notes that a session begins with. */
  | 'notes'
  /** The time, what is recalled and what is open. */
  | 'volatile'
  /** The owner's rules for this job: never shortened, and never given to who writes the notes of a compaction. */
  | 'rules'
  /** News from code: a helper that has ended, a call that waited. */
  | 'told'
  /** What the owner has tapped on a view: code tells of it, and none of its words are theirs. */
  | 'tapped'
  /** What such a call has brought. */
  | 'brought'
  /** Work that the owner stopped, and its words when no model has read them. */
  | 'stopped'
  /** What code of ours answered the words before it, in the place of a model. */
  | 'answered'
  | 'nudge'
  | 'go_on'
  /** What code asks of a model in a turn aside. */
  | 'order';

/** A piece of a text, in UTF-16 units. */
export interface Span {
  start: number;
  end: number;
}

/** Only `part` makes one. */
declare const made: unique symbol;
export interface Part {
  readonly [made]: true;
  readonly kind: PartKind;
  readonly block: ContentBlock;
  readonly labels: Labels;
  readonly strange?: readonly Span[];
}
export interface Entry {
  readonly role: CanonicalMessage['role'];
  readonly parts: readonly Part[];
  /** When it was added, and by which run. */
  readonly at?: number;
  readonly run?: string;
  /** The owner has stopped that run. */
  readonly stopped?: true;
  /** A model has answered a request that held it. */
  readonly seen?: true;
  /** A provider keeps what it was sent up to here. */
  readonly mark?: true;
  /** The message in it that is for one model alone, whom the owner named: nobody else reads it before that one (R-736). */
  readonly named?: string;
}

/** Of something that does not say where it comes from. */
export const UNKNOWN: Labels = { ...NONE, private: true, untrusted: true };

export const part = (
  kind: PartKind,
  block: ContentBlock,
  labels: Labels,
  strange: readonly Span[] = [],
): Part => ({ kind, block, labels, ...(strange.length === 0 ? {} : { strange }) }) as Part;
export const textPart = (kind: PartKind, text: string, labels: Labels, strange?: readonly Span[]): Part =>
  part(kind, { type: 'text', text }, labels, strange);
/** A text of ours, marked as notes. */
export const noted = (kind: PartKind, text: string, labels: Labels): Part =>
  textPart(kind, `${NOTES}${text}`, labels);
export const resultPart = (
  callId: string,
  { content, isError = false, labels = UNKNOWN }: Pick<Called, 'content' | 'isError' | 'labels'>,
): Part => part('result', { type: 'tool_result', callId, content, isError }, labels);

export const userEntry = (...parts: Part[]): Entry => ({ role: 'user', parts });

export const labelsOf = (entries: readonly Entry[]): Labels => labelsOfParts(entries.flatMap((e) => e.parts));
export function labelsOfParts(parts: readonly Part[]): Labels {
  // Most parts share one of a few labels, and a long conversation has thousands.
  const seen = new Map<string, Labels>();
  for (const { labels } of parts) seen.set(JSON.stringify(labels), labels);
  return [...seen.values()].reduce(unionLabels, NONE);
}

/** Who wrote a text. `code`: Xinu Bot itself, in a text that says so. */
export type Hand = 'owner' | 'pasted' | 'attached' | 'described' | 'task' | 'brought' | 'bot' | 'code';
const HANDS: Readonly<Partial<Record<PartKind, Hand>>> = {
  ...{
    owner: 'owner',
    file: 'attached',
    described: 'described',
    task: 'task',
    brought: 'brought',
    bot: 'bot',
  },
};
/** How a text begins that tells who wrote what follows. */
export const WROTE: Readonly<Record<Exclude<Hand, 'bot' | 'code'>, string>> = {
  owner: 'the owner wrote',
  pasted: 'the owner pasted words of somebody else',
  attached: 'the owner attached',
  described: 'a program described what the owner had attached',
  task: 'was asked by a program',
  brought: 'a call brought',
};
/**
 * Whose words stand in these parts, in their order. A digest, a log or a note takes the words from here and nowhere
 * else, so that none of them can give the words of another hand to the owner.
 */
export const saidIn = (parts: readonly Part[]): { by: Hand; text: string }[] =>
  parts
    .flatMap((p): { by: Hand; text: string }[] => {
      if (!isText(p.block)) return [];
      const { own, strange } = hands(p);
      return [
        { by: HANDS[p.kind] ?? 'code', text: own },
        { by: 'pasted', text: strange },
      ];
    })
    .filter(({ text }) => text.trim() !== '');

const END = '[end of these words]';
/** The words of another hand among those of the owner. They cannot say themselves that they are over. */
export const framed = (by: keyof typeof WROTE, text: string): string =>
  `[${WROTE[by]}:]\n${text.replaceAll(END, '(end of these words)')}\n${END}`;

/**
 * A part as a model reads it: what stands on the owner's side and is not from them says so. `cut` shortens a text before
 * it gets its frame, as one that is cut afterwards could lose the line that says whose it is.
 */
export function inWords(p: Part, cut: (s: string, by: 'own' | 'strange') => string = (s) => s): ContentBlock {
  const { block, kind, strange = [] } = p;
  if (!isText(block)) return block;
  if (kind === 'described' || kind === 'task' || kind === 'brought')
    return { ...block, text: framed(kind, cut(block.text, 'strange')) };
  if (strange.length === 0) return { ...block, text: cut(block.text, 'own') };
  let text = '';
  let at = 0;
  const line = (s: string): string => (s === '' || s.endsWith('\n') ? s : `${s}\n`);
  for (const { start, end } of strange) {
    const own = cut(block.text.slice(at, start), 'own');
    text = `${line(text + own)}${framed('pasted', cut(block.text.slice(start, end), 'strange'))}\n`;
    at = end;
  }
  return { ...block, text: `${text}${cut(block.text.slice(at), 'own')}`.trimEnd() };
}

/** The messages of a request. The one place where parts turn into what a provider gets. */
export const forModel = (entries: readonly Entry[]): CanonicalMessage[] =>
  entries.map(({ role, parts, mark }) => ({
    ...{ role, content: parts.map((p) => inWords(p)) },
    ...(mark === true ? { cacheMark: true } : {}),
  }));

export const tokensOf = (entries: readonly Entry[], ...but: PartKind[]): number =>
  entries.reduce(
    (n, e) => n + e.parts.reduce((k, p) => k + (but.includes(p.kind) ? 0 : blockTokens(inWords(p))), 0),
    0,
  );

type Text = Extract<ContentBlock, { type: 'text' }>;
export const isText = (b: ContentBlock): b is Text => b.type === 'text';
export const plainText = (content: readonly ContentBlock[]): string =>
  content.flatMap((b) => (isText(b) ? [b.text] : [])).join('\n');
/** A text of the owner without what another hand wrote in it, and that alone. */
export function hands(p: Part): { own: string; strange: string } {
  if (!isText(p.block)) return { own: '', strange: '' };
  const { text } = p.block;
  const own: string[] = [];
  const strange: string[] = [];
  let at = 0;
  for (const { start, end } of p.strange ?? []) {
    own.push(text.slice(at, start));
    strange.push(text.slice(start, end));
    at = end;
  }
  own.push(text.slice(at));
  return {
    own: own
      .map((s) => s.trim())
      .filter((s) => s !== '')
      .join(' […] '),
    strange: strange.join('\n'),
  };
}

type ToolCallBlock = Extract<ContentBlock, { type: 'tool_call' }>;
export const callsOf = (e: Entry | null | undefined): ToolCallBlock[] =>
  e?.parts.flatMap((p) => (p.block.type === 'tool_call' ? [p.block] : [])) ?? [];

export const has = (e: Entry, ...kinds: PartKind[]): boolean => e.parts.some((p) => kinds.includes(p.kind));
const OWNERS: ReadonlySet<PartKind> = new Set(['owner', 'file', 'described']);
/** What the owner sent: their words, a file, or what stands in the place of its picture. */
export const isOwners = (p: Part): boolean => OWNERS.has(p.kind);
export const fromOwner = (e: Entry): boolean => e.parts.some(isOwners);
/** An entry with which a run began, or in which the owner spoke. */
export const beginsRun = (e: Entry): boolean =>
  e.role === 'user' && !has(e, 'result') && (fromOwner(e) || has(e, 'tapped', 'task', 'volatile'));

const NO_ASK: ReadonlySet<PartKind> = new Set(['result', 'volatile', 'rules']);
/** An entry that says something new, and not only what calls came to or what stands beside every message. */
export const isAsk = (e: Entry): boolean => e.role === 'user' && e.parts.some((p) => !NO_ASK.has(p.kind));

/** Kinds that a request too long for every model does not leave behind. What a call came to is no part of a message. */
const REFUSED: ReadonlySet<PartKind> = new Set([
  ...([
    'owner',
    'file',
    'described',
    'tapped',
    'answered',
    'task',
    'volatile',
    'rules',
    'nudge',
    'go_on',
  ] as const),
]);
/**
 * The conversation without what a run had read when it ended with `context_too_long`: whatever stands behind its last
 * answer, for no model has taken it, and the next request would be refused for it again.
 */
export function withoutRefused(entries: readonly Entry[], refused: ReadonlySet<string>): Entry[] {
  if (refused.size === 0) return [...entries];
  const answered = new Map(
    entries.flatMap((e, i) => (e.role === 'assistant' ? [[e.run ?? '', i] as const] : [])),
  );
  return entries.flatMap((e, i) => {
    const run = e.run ?? '';
    if (!refused.has(run) || e.role !== 'user' || i < (answered.get(run) ?? -1)) return [e];
    const parts = e.parts.filter((p) => !REFUSED.has(p.kind));
    return parts.length === 0 ? [] : [{ ...e, parts }];
  });
}

/** The conversation without these messages, each of which was for one model alone. What a call came to stays. */
export const withoutNamed = (entries: readonly Entry[], messages: ReadonlySet<string>): Entry[] =>
  entries.flatMap((e) => {
    if (e.role !== 'user' || e.named === undefined || !messages.has(e.named)) return [e];
    const parts = e.parts.filter((p) => !REFUSED.has(p.kind));
    return parts.length === 0 ? [] : [{ ...e, parts }];
  });
/** Which of its own entries says what a run was asked. Words that were left over can stand before what is for it alone. */
export function askedFirst([first, second]: readonly Entry[]): Entry | undefined {
  return second?.named !== undefined && second.at === first?.at ? second : first;
}

const isState = (p: Part): boolean => p.block.type === 'provider_state';
export const hasState = (e: Entry): boolean => e.parts.some(isState);
export const withoutState = (e: Entry): Entry =>
  hasState(e) ? { ...e, parts: e.parts.filter((p) => !isState(p)) } : e;

/** The calls of an answer and what they brought, without its words. Null: it has none. */
export function workIn(answer: Entry | null): Entry | null {
  const parts = answer?.parts.filter((p) => ['tool_call', 'tool_result'].includes(p.block.type)) ?? [];
  return answer === null || parts.length === 0 ? null : { ...answer, parts };
}

/**
 * The plan lane writes a turn's tool calls and their results into one assistant entry; the native lane keeps a call's
 * result in a user entry right behind the call that made it. When the native lane takes over a history the plan lane
 * wrote (a fallback to the next model, LN-29), move each assistant entry's tool results into a user entry right behind
 * the entry that holds its OWN call — not merely behind the entry the result sat in — so a result that an approved send
 * recorded in a later turn ("Sent it.") lands directly behind the call it answers, as a vendor requires. A call keeps
 * exactly one result: a later real result replaces an earlier "still waiting" placeholder, so no call carries two. Only
 * results the plan lane wrote into assistant entries move; results already in user entries (a native-written history)
 * are left as they are, so the split is idempotent.
 */
export function splitResults(entries: readonly Entry[]): Entry[] {
  // The first assistant entry that holds each call, so a result lands directly behind its own call.
  const callAt = new Map<string, number>();
  entries.forEach((e, i) => {
    if (e.role !== 'assistant') return;
    for (const p of e.parts)
      if (p.block.type === 'tool_call' && !callAt.has(p.block.id)) callAt.set(p.block.id, i);
  });
  // Each call's result the plan lane wrote, deduped so a later result (the real one) replaces an earlier "still waiting"
  // placeholder of the same id. A Map keeps the last seen, which is the real result (LN-29).
  const kept = new Map<string, { part: Part; from: Entry }>();
  for (const e of entries) {
    if (e.role !== 'assistant') continue;
    for (const p of e.parts)
      if (p.kind === 'result' && p.block.type === 'tool_result')
        kept.set(p.block.callId, { part: p, from: e });
  }
  if (kept.size === 0) return [...entries];
  // Which results are emitted right after each original entry index: behind the entry holding the call, or — when no
  // such call entry is found — behind the entry the result sat in, as the old split did.
  const after = new Map<number, { part: Part; from: Entry }[]>();
  for (const [callId, r] of kept) {
    const at = callAt.get(callId) ?? entries.indexOf(r.from);
    const here = after.get(at) ?? [];
    here.push(r);
    after.set(at, here);
  }
  const userBehind = (r: { part: Part; from: Entry }): Entry => ({
    role: 'user',
    parts: [r.part],
    ...(r.from.at === undefined ? {} : { at: r.from.at }),
    ...(r.from.run === undefined ? {} : { run: r.from.run }),
  });
  const out: Entry[] = [];
  entries.forEach((e, i) => {
    if (e.role === 'assistant' && has(e, 'result')) {
      const rest = e.parts.filter((p) => p.kind !== 'result');
      if (rest.length > 0) out.push({ ...e, parts: rest });
    } else {
      out.push(e);
    }
    for (const r of after.get(i) ?? []) out.push(userBehind(r));
  });
  return out;
}

/** Puts more of the user's side behind what is there: results and new words go out in one message. */
export function joined(entries: readonly Entry[], parts: readonly Part[]): Entry[] {
  if (parts.length === 0) return [...entries];
  const last = entries.at(-1);
  if (last?.role !== 'user') return [...entries, userEntry(...parts)];
  return [...entries.slice(0, -1), { ...last, parts: [...last.parts, ...parts] }];
}

/** The input of a step with its volatile texts, which come after any results and before the owner's words. */
export function withVolatile(input: readonly Entry[], volatile: readonly Part[]): Entry[] {
  if (volatile.length === 0) return [...input];
  const [first, ...rest] = input;
  if (first === undefined) return [userEntry(...volatile)];
  const at = first.parts.findLastIndex((p) => p.kind === 'result') + 1;
  return [{ ...first, parts: [...first.parts.slice(0, at), ...volatile, ...first.parts.slice(at)] }, ...rest];
}
const without = (e: Entry, ...kinds: PartKind[]): Entry =>
  has(e, ...kinds) ? { ...e, parts: e.parts.filter((p) => !kinds.includes(p.kind)) } : e;
export const withoutVolatile = (e: Entry): Entry => without(e, 'volatile', 'rules');
/** As who shortens a conversation gets it: the rules for a job are held by code and by nobody's notes (R-376). */
export const withoutRules = (e: Entry): Entry => without(e, 'rules');

/** The entries without what holds for one request alone, as they are stored. */
export const bare = ({ role, parts, at, run, stopped, named }: Entry): Entry => ({
  ...{ role, parts },
  ...(at === undefined ? {} : { at }),
  ...(run === undefined ? {} : { run }),
  ...(stopped === undefined ? {} : { stopped }),
  ...(named === undefined ? {} : { named }),
});
