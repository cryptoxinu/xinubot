import type {
  AccountAnswer,
  AccountRequest,
  AccountsAnswer,
  AccountsQuery,
  Json,
  OAuthFinishRequest,
  OAuthStart,
  OAuthStartRequest,
  Operation,
  ReauthRequest,
  RouteId,
  SignInAnswer,
} from '@xinu/proto';
import type { SitePages } from '../../browser/owner-pages.ts';
import type { By } from '../../connections/attempt.ts';
import type { FinishRequest } from '../../connections/flow.ts';
import type { Connections } from '../../connections/service.ts';
import type { Begun } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Store } from '../../store/index.ts';
import { mountTransient } from '../mount.ts';

const idOf = ({ params }: RouteInput): string => params['id'] ?? '';

/** Accounts and their sign-ins. The module of Connections calls this, so that a request waits for it (R-101). */
export function mountAccounts(o: {
  connections: () => Connections;
  store: () => Store;
  /** Where the owner signs in to a site by its page. Null: there is no browser. */
  pages: () => SitePages | null;
}): void {
  const all = (): Connections => o.connections();

  mount<RouteInput<unknown, AccountsQuery>, AccountsAnswer>('GET /accounts', {
    prepare: ({ query }, c) => all().list(c.deviceId, query.choices, query.conversation),
    handle: (_t, _q, _c, prepared) => ({ status: 200, response: prepared as AccountsAnswer }),
  });

  mount<RouteInput<AccountRequest>, { ids: string[] }>('POST /accounts', {
    prepare: ({ body }) => all().prepare(body),
    undo: (begun) => (begun as Begun | null)?.undo(),
    handle: (t, { body }, _, begun) => ({
      status: 201,
      response: { ids: all().create(t, body, begun as Begun | null) },
    }),
    after: ({ ids }) => all().begun(ids),
    // The rows are read when the answer goes out, so that a repeated request gives them as they are then.
    present: (t, { ids }, c) => all().show(t, ids, c.deviceId) satisfies AccountAnswer as unknown as Json,
  });

  mount<RouteInput<Operation>, { id: string }>('DELETE /accounts/{id}', {
    handle(t, q) {
      all().remove(t, idOf(q));
      return { status: 200, response: { id: idOf(q) } };
    },
  });

  mount<RouteInput<Operation>, { id: string }>('POST /accounts/{id}/pause', {
    handle(t, q) {
      all().pause(t, idOf(q));
      return { status: 200, response: { id: idOf(q) } };
    },
    after: ({ id }) => all().stopped(id),
  });

  /** What `client_ops` keeps of these routes: which row it was, and in which state (rule 48). */
  function noted<B extends { clientOpId: string }>(route: RouteId, q: RouteInput<B>, c: CallContext): By {
    const by = { deviceId: c.deviceId, clientOpId: q.body.clientOpId };
    const accountId = idOf(q);
    o.store().setOp(
      { ...by, route },
      { status: 'begun', accountId, generation: all().generationOf(accountId) },
    );
    return by;
  }
  const pages = (): SitePages => {
    const its = o.pages();
    if (its === null) throw new XinuError('unsupported', 'there is no browser here', { notYet: 'sites' });
    return its;
  };
  const over = (): never => {
    throw new XinuError('conflict', 'this request has ended');
  };

  mountTransient<RouteInput<OAuthStartRequest>>('POST /accounts/{id}/oauth/start', {
    async run(q, c) {
      const { redirect, use } = q.body;
      const by = noted('POST /accounts/{id}/oauth/start', q, c);
      return answer(await all().start(idOf(q), { redirect, ...(use === undefined ? {} : { use }) }, by));
    },
    present: (op, c) =>
      op.accountId === undefined ? over() : answer(all().presentStart(op.accountId, c.deviceId)),
  });

  mountTransient<RouteInput<OAuthFinishRequest>>('POST /accounts/{id}/oauth/finish', {
    async run(q, c) {
      const by = noted('POST /accounts/{id}/oauth/finish', q, c);
      return answer(await all().finish(idOf(q), finishOf(q.body), by));
    },
    present: (op, c) =>
      op.accountId === undefined ? over() : answer(all().presentFinish(op.accountId, c.deviceId)),
  });

  mountTransient<RouteInput<ReauthRequest>>('POST /accounts/{id}/reauth', {
    async run(q, c) {
      const { mode, redirect, use } = q.body;
      const by = noted('POST /accounts/{id}/reauth', q, c);
      if (mode === 'check') return answer(await all().check(idOf(q), by, use));
      if (all().site(idOf(q)) !== null) return answer(await pages().open(idOf(q)));
      if (redirect === undefined) throw new XinuError('invalid_argument', 'a sign-in names its way back');
      return answer(await all().start(idOf(q), { redirect, ...(use === undefined ? {} : { use }) }, by));
    },
    async present({ accountId }, c, q) {
      if (accountId === undefined) return over();
      const site = q.body.mode === 'sign_in' ? all().site(accountId) : null;
      if (site === null) return answer(all().presentAny(accountId, c.deviceId));
      return answer((await pages().shown(accountId)) ?? (site.isSignedIn ? { status: 'connected' } : over()));
    },
  });
}

const answer = (response: OAuthStart | SignInAnswer | object): { status: number; response: Json } => ({
  status: 200,
  response: response as Json,
});

/** One of three: a code, an error, or a choice. Anything between them is refused (rule 47). */
function finishOf(b: OAuthFinishRequest): FinishRequest {
  const { state, code, iss, error, choiceId, choice } = b;
  const isChoice = choiceId !== undefined && choice !== undefined;
  if (isChoice && [state, code, iss, error].every((x) => x === undefined)) return { choiceId, choice };
  if (state !== undefined && choiceId === undefined && choice === undefined) {
    if (code !== undefined && error === undefined)
      return { state, code, ...(iss === undefined ? {} : { iss }) };
    if (error !== undefined && code === undefined) return { state, error };
  }
  throw new XinuError('invalid_argument', 'a sign-in ends with a code, an error or a choice');
}
