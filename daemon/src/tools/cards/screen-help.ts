import type { Json, ScreenHelpCard } from '@xinu/proto';
import { plainLine } from '../../computers/status.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { facts } from '../files/parts.ts';
import type { Operation, ToolContext, ToolResult, WaitEnd } from '../types.ts';

/** So often may one run ask for the owner at its computer (L54, rule 39). */
export const HELPS = 3;
const QUESTION = 200;
const ANSWER_MS = 24 * 60 * 60_000;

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
    properties: { question: { type: 'string', minLength: 1, maxLength: QUESTION } },
    required: ['question'],
    additionalProperties: false,
  },
};

/** One card that opens the computer in which the bot is stuck. The run waits until the owner has given it back. */
export function askForHelp(
  o: { place: HelpPort | null },
  args: { question: string },
  ctx: ToolContext,
): ToolResult {
  const place = o.place?.placeOf(ctx.runId) ?? null;
  if (place === null)
    throw new XinuError('conflict', 'you are at work in no computer now, so there is nothing to show');
  const question = plainLine(args.question, QUESTION);
  if (question === '') throw new XinuError('invalid_argument', 'say in words what you need');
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
    const { at, ...where } = place;
    const body: ScreenHelpCard = { ...where, ...(at === undefined ? {} : { at }), question };
    return { body: body as unknown as Json };
  });
  return {
    ...{ origin: 'system', content: facts({ cardId, status: 'waiting' }) },
    wait: { needs: 'question', expiresAt: ctx.clock.now() + ANSWER_MS },
  };
}

export function afterHelp(store: Store, ctx: ToolContext, { by }: WaitEnd): ToolResult {
  const card = store.tx((t) => {
    const row = t
      .prepare(
        `SELECT id, state FROM cards WHERE run_id = ? AND thread_id = ? AND kind = 'screen_help'
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get([ctx.runId, ctx.threadId]);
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
