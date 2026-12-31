import type { ScreenHelpCard } from '@xinu/proto';
import { plainLine } from '../../computers/status.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { facts } from '../files/parts.ts';
import { cardOf } from '../outcome.ts';
import type { Operation, ToolContext, ToolResult, WaitEnd } from '../types.ts';
import { forAnswer, notAsked } from './answer-time.ts';

/** So often may one run ask for the owner at its computer (L54, rule 39). */
export const HELPS = 3;
const QUESTION = 200;

/** The computer in which a run is at work, and its tab. */
export interface HelpPort {
  placeOf(runId: string): { computer: ScreenHelpCard['computer']; at?: ScreenHelpCard['at'] } | null;
}

export const screenHelp: Operation = {
  effect: 'internal_write',
  deletes: false,
  labels: { readsPrivate: false, returnsUntrusted: false },
  schema: {
    type: 'object',
    properties: {
      question: { type: 'string', minLength: 1, maxLength: QUESTION },
      another: { type: 'boolean' },
    },
    required: ['question'],
    additionalProperties: false,
  },
};

/** One card that opens the computer in which the bot is stuck. The run waits until the owner has given it back. */
export function askForHelp(
  o: { place: HelpPort | null; store: Store },
  args: { question: string; another: boolean | undefined },
  ctx: ToolContext,
): ToolResult {
  const place = o.place?.placeOf(ctx.runId) ?? null;
  if (place === null)
    throw new XinuError('conflict', 'you are at work in no computer now, so there is nothing to show');
  const question = plainLine(args.question, QUESTION);
  if (question === '') throw new XinuError('invalid_argument', 'say in words what you need');
  const { at, ...where } = place;
  const body = { ...where, ...(at === undefined ? {} : { at }), question };
  const no = notAsked(o.store, ctx, { kind: 'screen_help', words: question, body, another: args.another });
  if (no !== null) return no;
  const cardId = ctx.cards.create('screen_help', (t) => {
    const asked = Number(
      t
        .prepare("SELECT count(*) AS n FROM cards WHERE run_id = ? AND kind = 'screen_help'")
        .get([ctx.runId])?.['n'],
    );
    if (asked >= HELPS)
      throw new XinuError(
        'policy_blocked',
        `the owner was asked ${HELPS} times for this work already; go on without their hand, or say what is in the way`,
      );
    return { body };
  });
  return {
    ...{ origin: 'system', content: facts({ cardId, status: 'waiting' }) },
    wait: forAnswer(cardId),
  };
}

export function afterHelp(store: Store, { by, wait }: WaitEnd): ToolResult {
  const card = store.tx((t) => {
    const row = t
      .prepare("SELECT id, state FROM cards WHERE id = ? AND kind = 'screen_help'")
      .get([cardOf(wait) ?? '']);
    if (row === undefined) return null;
    const [cardId, state] = [String(row['id']), String(row['state'])];
    // Nobody waits any more, so the card opens nothing any more.
    if (state === 'open') t.updateCard(cardId, { state: by === 'expired' ? 'expired' : 'superseded' });
    return { cardId, state };
  });
  const cardId = card?.cardId ?? null;
  const [status, note] =
    card?.state === 'resolved'
      ? ['given_back', 'The owner had the computer and has given it back. Look again before you act.']
      : by === 'expired'
        ? ['expired', 'The owner did not come in time.']
        : ['cancelled', 'The owner did something else, which follows.'];
  return { origin: 'system', content: facts({ cardId, status, note }) };
}
