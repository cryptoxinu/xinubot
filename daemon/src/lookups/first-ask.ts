import type { QuestionCard } from '@xinu/proto';
import type { OpenServices } from '../connections/open-services.ts';
import { readRun } from '../engine/rows.ts';
import { isCoveredByAccess } from '../policy/access.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { ToolContext, ToolResult, Unsupported, WaitEnd } from '../tools/types.ts';
import { SERVICES, type Service } from './services.ts';

/**
 * The one tap before a public service gets its first question (SEC-410), and the question for a place that nobody has
 * named. Both stand on one card when both are missing, so the owner is asked once.
 */

const ANSWER_MS = 24 * 60 * 60_000;
const YES = 'Yes';
const NOT_NOW = 'Not now';

export interface AskParts {
  store: () => Store;
  services: () => OpenServices;
}
interface Wanted {
  service: Service;
  tool: string;
  operation: string;
  /** The question for the place, when it is needed and nobody knows it: "Which town is it for?" */
  place?: string;
}
const NEAREST = 'A page that shows it can be read when you send its address.';
/** What `Tool.notYet` of both tools says. */
export const CANNOT: Readonly<Record<string, Unsupported>> = Object.fromEntries(
  (['weather', 'places'] as const).flatMap((id) => {
    const { name, asks } = SERVICES[id];
    const row = (what: string): Unsupported => ({ kind: 'needs_you', what, nearest: NEAREST });
    return [
      [`${id}_off`, row(`${name} is switched off under Connections. Resume it there to ask ${asks} again.`)],
      [`${id}_no`, row(`You said not now to asking ${asks}. Ask me again when you want it.`)],
      [`${id}_first`, row(`I have never asked ${asks} for you. Ask me once in a chat and say yes there.`)],
      [`${id}_screen`, row(`The first yes to asking ${asks} is a tap on your phone or your Mac.`)],
      [`${id}_where`, row('I do not know which place is meant. Name it.')],
    ];
  }),
);
/** Every result of this file is in words of ours. */
const OURS = { origin: 'system', labels: NONE } as const;
const cannot = (notYet: string): ToolResult => ({ content: [], ...OURS, notYet });

/** Null: go on. Else the result of the call: it waits for the owner, or says why it cannot be done. */
export function askFirst(p: AskParts, w: Wanted, ctx: ToolContext): ToolResult | null {
  const { service, place } = w;
  const store = p.store();
  const state = store.tx((t) => {
    const now = p.services().state(t, service);
    if (now !== 'new' || !isCoveredByAccess(t, readRun(t, ctx.runId), w.tool, w.operation)) return now;
    // The owner has signed that such things need no question.
    p.services().turnOn(t, service);
    return 'on';
  });
  if (state === 'off') return cannot(`${service}_off`);
  if (state === 'on' && place === undefined) return null;
  if (!ctx.attended) return cannot(`${service}_${state === 'on' ? 'where' : 'first'}`);
  if (state === 'new' && saidNo(store, ctx)) return cannot(`${service}_no`);
  const { asks, note } = SERVICES[service];
  const cardId = ctx.cards.create('question', {
    prompt: [
      place ?? `May I ask ${asks} for this, now and from here on?`,
      ...(state === 'on' ? [] : [`I ask ${note} You can switch it off under Connections.`]),
    ].join(' '),
    allowFreeText: place !== undefined,
    ...(state === 'on' ? {} : { options: place === undefined ? [YES, NOT_NOW] : [NOT_NOW] }),
  });
  return {
    ...OURS,
    content: [{ type: 'text', text: JSON.stringify({ cardId, status: 'waiting' }) }],
    wait: { needs: 'question', expiresAt: ctx.clock.now() + ANSWER_MS },
  };
}

/**
 * After a yes in the same call: the engine would take that yes for the answer to a second card, so the bot asks in its own
 * words.
 */
export const askInWords = (place: string): ToolResult => ({
  ...OURS,
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        found: false,
        note: `Nobody knows the place, and nobody was asked about it yet. Ask the owner now: "${place}" Then call again with the name of it.`,
      }),
    },
  ],
});

/** What the owner has said to it. `go`: the call goes on, with the place that he named. */
export function answered(
  p: AskParts,
  service: Service,
  ctx: ToolContext,
  { by }: WaitEnd,
): { go: { place?: string } } | { stop: ToolResult } {
  return p.store().tx((t) => {
    const card = lastQuestion(t, ctx);
    if (card?.state === 'open') t.updateCard(card.id, { state: by === 'expired' ? 'expired' : 'superseded' });
    const { answer = '', allowFreeText = false } = card?.body ?? {};
    if (card?.state !== 'resolved' || answer.trim() === '') return { stop: noAnswer(by) };
    if (answer === NOT_NOW) return { stop: cannot(`${service}_no`) };
    if (!allowFreeText && answer !== YES) return { stop: noAnswer(by) };
    if (p.services().state(t, service) === 'new') {
      // What runs on this Mac can answer as the command line does, so that is no tap of the owner.
      if (!card.onScreen) return { stop: cannot(`${service}_screen`) };
      p.services().turnOn(t, service, card.by);
    }
    return { go: allowFreeText ? { place: answer.trim() } : {} };
  });
}

const noAnswer = (by: WaitEnd['by']): ToolResult => ({
  ...OURS,
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        status: by === 'expired' ? 'expired' : 'cancelled',
        note: 'The owner has not answered the card, so nobody was asked. If what they wrote instead names the place, call again with it.',
      }),
    },
  ],
});

interface Asked {
  id: string;
  state: string;
  body: Partial<QuestionCard>;
  by?: string;
  /** Answered on a screen of the owner. */
  onScreen: boolean;
}
/** A run asks one question at a time, so it is the last one. */
function lastQuestion(t: Pick<Tx, 'prepare'>, ctx: ToolContext): Asked | null {
  const row = t
    .prepare(
      `SELECT c.id, c.state, c.body, d.id AS device, d.kind, d.is_owners FROM cards c
       LEFT JOIN devices d ON d.id = c.resolved_by
       WHERE c.run_id = ? AND c.thread_id = ? AND c.kind = 'question' ORDER BY c.rowid DESC LIMIT 1`,
    )
    .get([ctx.runId, ctx.threadId]);
  if (row === undefined) return null;
  return {
    ...{ id: String(row['id']), state: String(row['state']) },
    body: JSON.parse(String(row['body'])) as Partial<QuestionCard>,
    ...(row['device'] === null ? {} : { by: String(row['device']) }),
    onScreen: row['is_owners'] === 1 && row['kind'] !== 'cli',
  };
}
/** In this run already: nobody is asked twice for the same. */
function saidNo(store: Store, ctx: ToolContext): boolean {
  const last = store.readTx((r) => lastQuestion(r, ctx));
  return last?.state === 'resolved' && last.body.answer === NOT_NOW;
}
