import type {
  AnsweringSheet,
  AnsweringWish,
  CallTextQuery,
  CallsChoice,
  CallsNumber,
  Json,
  Operation,
  PhoneLineSheet,
  PhoneLineWish,
  SignedOperation,
} from '@xinu/proto';
import { type RouteInput, mount } from '../routes.ts';
import type { Answers } from './answer/answers.ts';
import type { CallsPage } from './page.ts';
import type { Calls } from './service.ts';
import { endSheet } from './sheets.ts';

type Body<B> = RouteInput<B>;
const ok = (response: object): { status: number; response: Json } => ({
  status: 200,
  response: response as unknown as Json,
});

/** Each signature is for one sheet, and the body is that sheet, unchanged. */
export function mountCalls(o: { calls: Calls; page: CallsPage; answers: Answers }): void {
  const { calls, page, answers } = o;
  mount<Body<SignedOperation>, Json>('POST /calls/{id}/sign', {
    prepare: ({ params }, c) => calls.hold(params['id'] ?? '', c),
    undo: (held) => {
      if (typeof held === 'string') calls.release(held);
    },
    handle(t, { params, body }, c, held) {
      const o = { authority: body.authority, reservationId: String(held) };
      const { id, state } = calls.sign(t, params['id'] ?? '', o, c);
      return { status: 200, response: { callId: id, state } };
    },
  });
  mount<RouteInput, Json>('GET /calls', { handle: (t) => ok(page.view(t)) });
  mount<Body<CallsChoice>, Json>('POST /calls/choice', { handle: (t, { body }) => ok(page.choose(t, body)) });
  mount<Body<CallsNumber>, Json>('POST /calls/number', { handle: (t, { body }) => ok(page.number(t, body)) });
  mount<Body<PhoneLineWish>, Json>('POST /calls/line/offer', {
    prepare: ({ body }) => page.offerLine(body),
    handle: (t, _q, _c, sheet) => ok(page.putLine(t, sheet as PhoneLineSheet)),
  });
  mount<Body<SignedOperation>, Json>('POST /calls/line', {
    handle: (t, { body }, c) => ok(page.signLine(t, body.authority, c)),
  });
  mount<Body<Operation>, Json>('POST /calls/line/off', { handle: (t) => ok(page.lineOff(t)) });
  mount<Body<AnsweringWish>, Json>('POST /calls/answering/offer', {
    prepare: ({ body }) => answers.offer(body),
    handle: (t, _q, _c, sheet) => ok(answers.put(t, sheet as AnsweringSheet)),
  });
  mount<Body<SignedOperation>, Json>('POST /calls/answering', {
    handle(t, { body }, c) {
      answers.sign(t, body.authority, c);
      return ok(page.view(t));
    },
  });
  mount<Body<Operation>, Json>('POST /calls/answering/off', {
    handle(t) {
      endSheet(t, 'answering', 'off');
      return ok(page.view(t));
    },
  });
  mount<RouteInput<unknown, CallTextQuery>, Json>('GET /calls/{id}/text', {
    handle: (t, { params, query }, c) =>
      ok(page.text(t, params['id'] ?? '', { after: Number(query.after ?? 0), deviceId: c.deviceId })),
  });
}
