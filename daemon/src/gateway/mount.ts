import { ROUTES, type CardKind, type RouteId } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import {
  type CardAnswer,
  type ExpandRef,
  type NoticeAct,
  type RequestCheck,
  type SocketHandler,
  type SocketRoute,
  type TransientHandler,
  answerRefs,
  cardAnswers,
  noticeActs,
  requestChecks,
  sockets,
  transients,
} from './ports.ts';

// What later lanes register with the gateway, in `wire` only. Ordinary routes go through `mount` of `routes.ts`.

export function mountTransient<Q>(route: RouteId, h: TransientHandler<Q>): void {
  if (!ROUTES[route].transient) throw new XinuError('invalid_argument', `${route} is not a transient route`);
  transients.add(route, h);
}

export function mountSocket(route: SocketRoute, h: SocketHandler): void {
  sockets.add(route, h);
}

/**
 * 'final' resolves the card, or that item of a digest, and `{ final }` does so with this as its body, in one change that
 * clients see as one event; 'stays' leaves it open. It throws `conflict` for what is stale.
 */
export function onCardAnswer(kind: CardKind, fn: CardAnswer): void {
  cardAnswers.add(kind, fn);
}

/** `expand` only reads, and throws `not_found` when the thing has ended (R-144). */
export function registerAnswerRef(ref: string, expand: ExpandRef): void {
  answerRefs.add(ref, expand);
}

/**
 * For a core module, whose own state may close the whole gateway: no handler and no upload path can miss it. It is asked
 * before a body is read and once more when one has come. When its answer changes, `openStreams.askAgain()` asks it about
 * what is open already.
 */
export function beforeEachRequest(name: string, check: RequestCheck): void {
  requestChecks.add(name, check);
}

/** The buttons "Undo", "Undo all" and "Raise" of the notices with this code. `alsoSettled`: after an "OK" too. */
export function onNoticeAction(code: string, act: NoticeAct, { alsoSettled = false } = {}): void {
  noticeActs.add(code, { act, alsoSettled });
}
