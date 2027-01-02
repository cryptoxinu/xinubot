import { createHash } from 'node:crypto';
import type { Json, JsonObject } from '@xinu/proto';
import type { RedactHit, Redactor } from '../ports.ts';
import { NOTES } from '../prompt/volatile.ts';
import type { EndpointProfile } from './profiles.ts';
import type { CanonicalMessage, ContentBlock, ModelRequest, SystemBlock, ToolSchema } from './types.ts';
import type { WireBlock, WireMessage } from './wire.ts';

export interface Clean {
  system: SystemBlock[];
  messages: CanonicalMessage[];
  tools: ToolSchema[];
  output: JsonObject | null;
  hits: RedactHit[];
}

const PLACE = 'provider';

/**
 * Takes secrets out of everything that is about to leave (R-113, SEC-113). Pure, so the same request gives the same
 * bytes. When something changed in what the model itself had said, all provider state goes too: a provider that binds
 * its state to the history would refuse the edited one (rule 27, row 1).
 */
export function redactRequest(redactor: Redactor, req: ModelRequest): Clean {
  const hits = new Map<RedactHit['kind'], number>();
  const count = (found: RedactHit[]): boolean => {
    for (const h of found) hits.set(h.kind, (hits.get(h.kind) ?? 0) + h.count);
    return found.length > 0;
  };
  let rewritten = false;
  const thread = req.threadId;
  const text = (s: string, isOwners = false): string => {
    const r = redactor.redact(s, PLACE, { thread, isOwners });
    count(r.hits);
    return r.text;
  };
  const json = <T extends Json>(v: T): T => {
    const r = redactor.redactJson(v, PLACE, { thread, inMemory: true });
    count(r.hits);
    return r.value as T;
  };
  /** Text blocks that stand side by side also read as one, so a secret split over two of them is found. */
  const joined = (blocks: ContentBlock[], isOwners: boolean): ContentBlock[] => {
    const out: ContentBlock[] = [];
    for (let i = 0; i < blocks.length;) {
      const end = blocks.findIndex((b, n) => n >= i && b.type !== 'text');
      const run = blocks
        .slice(i, end < 0 ? undefined : end)
        .flatMap((b) => (b.type === 'text' ? [b.text] : []));
      if (run.length > 1) {
        const whole = redactor.redact(run.join(''), PLACE, { thread, isOwners });
        if (count(whole.hits)) out.push({ type: 'text', text: whole.text });
        else out.push(...run.map((t) => ({ type: 'text' as const, text: t })));
      } else out.push(...run.map((t) => ({ type: 'text' as const, text: t })));
      i += run.length;
      const other = blocks[i];
      if (other !== undefined && other.type !== 'text') {
        out.push(other);
        i += 1;
      }
    }
    return out;
  };
  const block = (b: ContentBlock, isOwners: boolean): ContentBlock => {
    // What code writes beside the owner's words can repeat them, and there they are none of the owner's.
    if (b.type === 'text') return { ...b, text: text(b.text, isOwners && !b.text.startsWith(NOTES)) };
    if (b.type === 'tool_call') return { ...b, args: json(b.args) };
    if (b.type === 'tool_result')
      return {
        ...b,
        content: joined(
          b.content.map((x) => block(x, false)),
          false,
        ),
      };
    if (b.type === 'provider_state') {
      const said = openState(b)?.state['text'];
      if (typeof said === 'string' && count(redactor.redact(said, PLACE, { thread }).hits)) rewritten = true;
    }
    return b;
  };
  const total = (): number => [...hits.values()].reduce((a, n) => a + n, 0);
  const messages = req.messages.map((m): CanonicalMessage => {
    const before = total();
    // On the user's side stand the owner's words, among a few of ours that read as they do.
    const isOwners = m.role === 'user';
    const content = joined(
      m.content.map((b) => block(b, isOwners)),
      isOwners,
    );
    if (m.role === 'assistant' && total() > before) rewritten = true;
    return { ...m, content };
  });
  return {
    system: req.system.map((s) => ({ ...s, text: text(s.text) })),
    messages: rewritten
      ? messages.map((m) => ({ ...m, content: m.content.filter((b) => b.type !== 'provider_state') }))
      : messages,
    tools: req.tools.map((t) => ({
      ...t,
      ...{ description: text(t.description), parameters: json(t.parameters) },
    })),
    output: req.output === undefined ? null : json(req.output),
    hits: [...hits].map(([kind, n]) => ({ kind, count: n })),
  };
}

type State = Extract<ContentBlock, { type: 'provider_state' }>;

function openState(b: State): { to: string; state: JsonObject } | null {
  try {
    const v = JSON.parse(b.data) as { to?: unknown; state?: unknown } | null;
    if (typeof v?.to !== 'string' || typeof v.state !== 'object' || v.state === null) return null;
    return { to: v.to, state: v.state as JsonObject };
  } catch {
    return null;
  }
}

/** Names the one target that may see a state again: endpoint, profile, model and key. */
export const targetOf = (p: EndpointProfile, model: string, key: string | null): string =>
  createHash('sha256')
    .update(JSON.stringify([p.provider, p.profile, p.socket ?? p.baseUrl, model, key]))
    .digest('hex')
    .slice(0, 32);

export const sealState = (p: EndpointProfile, model: string, to: string, state: JsonObject): State => ({
  ...{ type: 'provider_state', provider: p.provider, model, data: JSON.stringify({ to, state }) },
});

/** The messages for one target. Its own provider state goes along; that of any other is left out. */
export function toWire(
  messages: readonly CanonicalMessage[],
  to: string,
  images: ReadonlyMap<string, { bytes: Uint8Array; mediaType: string }>,
): WireMessage[] {
  const names = new Map<string, string>();
  const one = (b: ContentBlock): WireBlock[] => {
    if (b.type === 'tool_call') names.set(b.id, b.name);
    if (b.type === 'image')
      return [
        { type: 'image', ...(images.get(b.blob) ?? { bytes: new Uint8Array(), mediaType: b.mediaType }) },
      ];
    if (b.type === 'tool_result') {
      const name = names.get(b.callId) ?? 'unknown';
      return [{ ...b, name, content: b.content.flatMap(one) }];
    }
    if (b.type !== 'provider_state') return [b];
    const s = openState(b);
    return s?.to === to ? [{ type: 'state', state: s.state }] : [];
  };
  return messages.map((m) => ({ role: m.role, content: m.content.flatMap(one), mark: m.cacheMark === true }));
}

/** The same messages with each text of an answer of a tool as `fn` makes it. */
export function inTexts(messages: readonly WireMessage[], fn: (text: string) => string): WireMessage[] {
  const one = (b: WireBlock, isAnswer: boolean): WireBlock => {
    if (b.type === 'tool_result') return { ...b, content: b.content.map((x) => one(x, true)) };
    return isAnswer && b.type === 'text' ? { ...b, text: fn(b.text) } : b;
  };
  return messages.map((m) => ({ ...m, content: m.content.map((b) => one(b, false)) }));
}

/**
 * Which marks to place when there is room for `most`: system marks go from the first onward, and the last of them and
 * those of the messages stay (rule 12).
 */
export function placeMarks(
  system: readonly SystemBlock[],
  messages: readonly WireMessage[],
  most: number,
): { system: { text: string; mark: boolean }[]; messages: WireMessage[] } {
  const inSystem = system.flatMap((s, i) => (s.cacheMark === true ? [i] : []));
  const inMessages = messages.flatMap((m, i) => (m.mark ? [i] : []));
  const last = inSystem.slice(-1);
  const room = Math.max(0, most - last.length);
  const forMessages = most === 0 || room === 0 ? [] : inMessages.slice(-room);
  const left = Math.max(0, most - last.length - forMessages.length);
  const earlier = left === 0 ? [] : inSystem.slice(0, -1).slice(-left);
  const keepSystem = new Set(most === 0 ? [] : [...earlier, ...last]);
  const keepMessages = new Set(forMessages);
  return {
    system: system.map((s, i) => ({ text: s.text, mark: keepSystem.has(i) })),
    messages: messages.map((m, i) => ({ ...m, mark: keepMessages.has(i) })),
  };
}
