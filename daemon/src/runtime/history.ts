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
  /** What a run that nobody watches was asked to do. */
  | 'task'
  | 'result'
  /** What a model said, called or thought. */
  | 'bot'
  /** The notes that a session begins with. */
  | 'notes'
  /** The time, what is recalled and what is open. */
  | 'volatile'
  /** News from code: a helper that has ended, a call that waited. */
  | 'told'
  /** Work that the owner stopped, and its words when no model has read them. */
  | 'stopped'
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

/** The messages of a request. The one place where parts lose what they say of themselves. */
export const forModel = (entries: readonly Entry[]): CanonicalMessage[] =>
  entries.map(({ role, parts, mark }) => ({
    ...{ role, content: parts.map((p) => p.block) },
    ...(mark === true ? { cacheMark: true } : {}),
  }));

export const tokensOf = (entries: readonly Entry[], but?: PartKind): number =>
  entries.reduce(
    (n, e) => n + e.parts.reduce((k, p) => k + (p.kind === but ? 0 : blockTokens(p.block)), 0),
    0,
  );

type Text = Extract<ContentBlock, { type: 'text' }>;
export const isText = (b: ContentBlock): b is Text => b.type === 'text';
export const plainText = (content: readonly ContentBlock[]): string =>
  content.flatMap((b) => (isText(b) ? [b.text] : [])).join('\n');
/** The texts of some kinds of part. */
export const textsOf = (e: Entry, ...kinds: PartKind[]): string[] =>
  e.parts.flatMap((p) => (kinds.includes(p.kind) && isText(p.block) ? [p.block.text] : []));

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
/** An entry with which a run began, or in which the owner spoke. */
export const beginsRun = (e: Entry): boolean =>
  e.role === 'user' && !has(e, 'result') && has(e, 'owner', 'file', 'task', 'volatile');

const isState = (p: Part): boolean => p.block.type === 'provider_state';
export const hasState = (e: Entry): boolean => e.parts.some(isState);
export const withoutState = (e: Entry): Entry =>
  hasState(e) ? { ...e, parts: e.parts.filter((p) => !isState(p)) } : e;

/** Puts more of the user's side behind what is there: results and new words go out in one message. */
export function joined(entries: readonly Entry[], parts: readonly Part[]): Entry[] {
  if (parts.length === 0) return [...entries];
  const last = entries.at(-1);
  if (last?.role !== 'user') return [...entries, userEntry(...parts)];
  return [...entries.slice(0, -1), { ...last, parts: [...last.parts, ...parts] }];
}

/** The input of a step with its volatile text, which comes after any results and before the owner's words. */
export function withVolatile(input: readonly Entry[], volatile: Part | null): Entry[] {
  if (volatile === null) return [...input];
  const [first, ...rest] = input;
  if (first === undefined) return [userEntry(volatile)];
  const at = first.parts.findLastIndex((p) => p.kind === 'result') + 1;
  return [{ ...first, parts: [...first.parts.slice(0, at), volatile, ...first.parts.slice(at)] }, ...rest];
}
export const withoutVolatile = (e: Entry): Entry =>
  has(e, 'volatile') ? { ...e, parts: e.parts.filter((p) => p.kind !== 'volatile') } : e;

/** The entries without what holds for one request alone, as they are stored. */
export const bare = ({ role, parts, at, run, stopped }: Entry): Entry => ({
  ...{ role, parts },
  ...(at === undefined ? {} : { at }),
  ...(run === undefined ? {} : { run }),
  ...(stopped === undefined ? {} : { stopped }),
});
