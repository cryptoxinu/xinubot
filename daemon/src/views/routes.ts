import type {
  Action,
  JsonObject,
  View,
  ViewActAnswer,
  ViewActRequest,
  ViewAnswer,
  ViewHeld,
  ViewQuery,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { requireTheirs } from '../gateway/held.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { isObject } from './form.ts';
import { shown, withoutSteps } from './compose.ts';
import { fallbackOf } from './fallback.ts';
import { nameOf, rowsIn } from './one-row.ts';
import { type State, textOf } from './rows.ts';
import { readyViews } from './ready.ts';
import { cleanState, controlsOf, stateFrom } from './state.ts';
import type { KeptViews } from './keep.ts';
import type { LiveViews, Looked } from './live.ts';
import {
  type StoredView,
  type ViewRows,
  isOfVersion,
  readRevision,
  readState,
  readView,
  versionBefore,
  viewCard,
} from './store.ts';
import { shortened } from './words.ts';

/** What an app does with a view: it reads one, and it brings a tap that asks the bot (rules 18, 19 and 21). */

const TAPS_AN_HOUR = 30;
const HOUR = 3_600_000;

type Reader = Pick<Tx, 'prepare'>;
type Acted = ViewActAnswer & { threadId: string };

export function visible(r: Reader, id: string, c: CallContext): StoredView {
  const view = readView(r, id);
  if (view === null || !new Visibility(r, c.deviceId).thread(view.threadId)) return hidden('view');
  return view;
}

export function mountViews(p: { host: () => Host; rows: () => ViewRows; live: () => LiveViews }): void {
  const h = p.host;

  mount<RouteInput<unknown, ViewQuery>, ViewAnswer>('GET /views/{id}', {
    /** The one that stands is drawn anew from its sources first. An earlier one is shown as it was. */
    prepare({ params, query }, c) {
      const { id } = h().store.readTx((r) => visible(r, params['id'] ?? '', c));
      return query.rev === undefined ? p.live().look(id) : Promise.resolve({ unread: [] });
    },
    handle(t, { params, query }, c, prepared) {
      const { unread } = prepared as Looked;
      const view = visible(t, params['id'] ?? '', c);
      const at = readRevision(t, view.id, query.rev ?? view.rev);
      if (at === null) return hidden('revision');
      const now = withoutSteps(shown(at.whole));
      const state = keptState(t, now);
      // Undo is a card answer. Earlier versions can still be brought back without the card.
      const canUndo =
        at.by === 'bot' && at.rev === view.rev && versionBefore(t, view) > 0 && viewCard(t, view)?.open;
      return {
        status: 200,
        response: {
          ...{ view: now, cardId: view.cardId },
          ...(state === null ? {} : { state }),
          ...(unread.length === 0 ? {} : { unread }),
          ...(canUndo ? { changed: { at: at.at, line: at.change } } : {}),
        },
      };
    },
  });

  mount<RouteInput<ViewActRequest>, Acted>('POST /views/{id}/act', {
    handle(t, { params, body }, c) {
      const view = visible(t, params['id'] ?? '', c);
      const { threadId } = view;
      const now = shown(view.whole);
      const isStep = now.actions?.find((a) => a.id === body.action)?.does.step !== undefined;
      // The rows of a page are newer each morning. A form that waited for a night is still that of the same version.
      if (isStep && body.digest !== undefined) return startStep(t, view, body, c);
      if (body.rev !== view.rev)
        throw new XinuError('conflict', 'the view has changed since', { rev: view.rev });
      if (isStep) return startStep(t, view, body, c);
      const ask = askOf(now, body);
      const row = rowOf(now, body);
      const state = stateIn(t, now, body);
      const { clock } = h();
      const held = heldBack(t, view, clock.now());
      if (held !== undefined) return { status: 200, response: { held, threadId } };
      const kept = cleanState(h().port('redactor'), state);
      // The rows may have come from a source since the bot made the view, and the tap says what they are called.
      h().port('labels').add(t, threadId, view.labels, '');
      p.rows().saveState(t, view, kept);
      const { messageId, runId, seq } = t.acceptViewTap({
        ...{ deviceId: c.deviceId, clientOpId: body.clientOpId, threadId, untrusted: view.untrusted },
        block: {
          ...{ type: 'view_action', view: view.id, rev: view.rev, action: ask.id, label: ask.label },
          ...{
            ask: ask.does.ask ?? '',
            ...row,
            about: aboutOf(now),
            values: controlsOf(now, kept),
            device: c.deviceId,
          },
        },
      });
      ownerActed(t, c.deviceId, clock.now());
      return { status: 202, response: { messageId, runId, seq, threadId } };
    },
    after(r) {
      if (r.messageId !== undefined) h().port('engine').notify(r.threadId);
    },
    present: (_, { messageId, runId, seq, held, fired }) =>
      held !== undefined
        ? { held: { ...held } }
        : fired !== undefined
          ? { fired }
          : { messageId: messageId ?? '', runId: runId ?? '', seq: seq ?? 0 },
  });

  /** The part that composes the view starts it. No model is asked, and nothing of it is said in the talk. */
  function startStep(
    t: Tx,
    view: StoredView,
    body: ViewActRequest,
    c: CallContext,
  ): { status: number; response: Acted } {
    // What it starts keeps what was typed, and nothing takes that back. So it waits as a step by hand does (R-530).
    requireTheirs(t, { id: c.deviceId, kind: c.kind });
    const part = readyViews.get(view.whole.ready ?? '');
    if (part?.tap === undefined) throw new XinuError('unsupported', 'no part of this version does this yet');
    const now = shown(view.whole);
    const row = rowOf(now, body);
    const values = cleanState(h().port('redactor'), stateIn(t, now, body));
    const fired = part.tap(t, {
      ...{ view, action: body.action, values, clientOpId: body.clientOpId },
      ...(row === undefined ? {} : { row: row.row }),
      ...(body.digest === undefined ? {} : { digest: body.digest }),
    });
    ownerActed(t, c.deviceId, h().clock.now());
    return { status: 202, response: { fired, threadId: view.threadId } };
  }
}

/** As much of the title and the lead in words as `about` of the block takes. */
const aboutOf = (view: View): string => shortened(fallbackOf(view), 600);

/** What stood in the controls when a tap last came, as far as the view still has them. */
function keptState(r: Reader, view: View): JsonObject | null {
  const state = readState(r, view.id);
  if (state === null) return null;
  return stateFrom(view, state);
}

/** The action as the stored view has it: nothing of it is taken from the tap. */
function askOf(view: View, { action: id }: ViewActRequest): Action {
  const action = view.actions?.find((a) => a.id === id);
  if (action === undefined) throw new XinuError('not_found', 'the view has no such action');
  if (action.does.ask !== undefined) return action;
  throw new XinuError('invalid_argument', 'this action does not go this way');
}

function stateIn(r: Reader, view: View, { values }: ViewActRequest): State {
  if (values === undefined) return keptState(r, view) ?? {};
  if (!isObject(values))
    throw new XinuError('invalid_argument', '`values` names each control with its value');
  return stateFrom(view, values);
}

/** The row that was tapped, as the stored view has it: its id and what it is called. */
export function rowOf(
  view: View,
  { row: id, action }: { action: string; row?: string | undefined },
): { row: string; rowTitle: string } | undefined {
  if (id === undefined) return undefined;
  const found = view.blocks.flatMap((b) =>
    rowsIn(b).flatMap((r) => (r['id'] === id && r['action'] === action ? [nameOf(b, r)] : [])),
  );
  const [name, ...others] = found;
  // A view that is older than the rule of one id for one row: a guess would act on the wrong bill.
  if (others.length > 0) throw new XinuError('conflict', 'two rows have this id', { rev: view.rev });
  if (found.length === 0) throw new XinuError('not_found', 'the view has no such row with this action');
  return { row: id, rowTitle: textOf(name).slice(0, 200) };
}

/** One that waits for an approval is at work: what it was asked for is not done yet, and must not be asked for twice. */
const AT_WORK: ReadonlySet<unknown> = new Set(['queued', 'running', 'needs_owner']);

/** A tap while the run of an earlier one is at work, and one more than an hour takes, start nothing and are not kept. */
function heldBack(r: Reader, view: StoredView, now: number): ViewHeld | undefined {
  const newest = (since: number, most: number): Record<string, unknown>[] =>
    r
      .prepare(
        `SELECT m.created_at AS at, r.state AS state FROM messages m LEFT JOIN runs r ON r.id = m.run_id
         WHERE m.thread_id = ? AND m.role = 'owner' AND m.source = 'system' AND m.created_at > ?
           AND json_extract(m.blocks, '$[0].view') = ? ORDER BY m.n DESC LIMIT ?`,
      )
      .all([view.threadId, since, view.id, most]);
  // A run may wait for the owner for longer than an hour.
  const [last] = newest(0, 1);
  if (last !== undefined) {
    const { state } = last;
    if (AT_WORK.has(state)) return { why: 'at_work' };
    // Not read yet: a run will take it in, unless the owner has stopped that one.
    if (state === null && waits(r, view.threadId)) return { why: 'at_work' };
  }
  const taps = newest(now - HOUR, TAPS_AN_HOUR);
  const oldest = taps.length < TAPS_AN_HOUR ? undefined : taps.at(-1);
  return oldest === undefined ? undefined : { why: 'too_many', until: Number(oldest['at']) + HOUR };
}
const waits = (r: Reader, threadId: string): boolean =>
  r
    .prepare(
      "SELECT 1 FROM runs WHERE thread_id = ? AND state IN ('queued', 'running', 'needs_owner') LIMIT 1",
    )
    .get([threadId]) !== undefined;

/** "Keep" under a card, and "Undo" when the bot has changed it: the revision before is the newest again, by the owner. */
export function answerView(kept: () => KeptViews): CardAnswer {
  return (t, card, answer) => {
    if (card.kind !== 'view' || !isObject(answer) || typeof answer['action'] !== 'string')
      throw new XinuError('invalid_argument', 'the answer does not fit the card');
    const view = readView(t, card.body.viewId);
    if (view === null) return hidden('view');
    if (answer['action'] === 'keep') {
      const { name } = answer;
      kept().keep(t, view, typeof name === 'string' ? name : undefined);
      return 'stays';
    }
    if (answer['action'] !== 'undo_change')
      throw new XinuError('unsupported', 'no part of this version does this yet');
    const last = readRevision(t, view.id, view.rev);
    const before = readRevision(t, view.id, versionBefore(t, view));
    if (!isOfVersion(t, view, answer['rev']) || last?.by !== 'bot' || before === null)
      throw new XinuError('conflict', 'there is no change to undo', { rev: view.rev });
    kept().next(t, view, before.whole);
    return 'stays';
  };
}
