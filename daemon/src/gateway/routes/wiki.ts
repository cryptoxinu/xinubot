import type {
  WikiAnswer,
  WikiLineAnswer,
  WikiLineRequest,
  WikiOfferAnswer,
  WikiOfferRequest,
  WikiPageAnswer,
  WikiPageKind,
  WikiPageRequest,
  WikiPageView,
  WikiSourceAnswer,
  WikiSourceRequest,
  WikiSourceView,
} from '@xinu/proto';
import { isSpace } from '../../bots/names.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Adding } from '../../wiki/add.ts';
import { correctLine } from '../../wiki/correct.ts';
import type { OwnParts } from '../../wiki/own.ts';
import { decline } from '../../wiki/offer.ts';
import type { WikiReader } from '../../wiki/read.ts';
import { readPage } from '../../wiki/rows.ts';
import { type StartParts, changePage, startPage } from '../../wiki/start.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const spaceOf = ({ params }: RouteInput): string => {
  const { space } = params;
  if (!isSpace(space)) throw new XinuError('not_found', 'there is no such space');
  return space;
};
const idOf = ({ params }: RouteInput): string => params['id'] ?? '';
/** An app gives a request 20 seconds. */
const SOURCE_MS = 15_000;

export interface WikiRoutes {
  clock: Clock;
  store: () => Store;
  reader: () => WikiReader;
  start: StartParts;
  adding: Adding;
  own: Pick<OwnParts, 'redactor'>;
  newId: (p: 'wkl') => string;
}

/** The wiki for the apps. Its switch is a policy item, and what is taken out goes by the routes of memory. */
export function mountWiki(p: WikiRoutes): void {
  mount<RouteInput<unknown, { kind?: WikiPageKind; q?: string }>, WikiAnswer>('GET /wiki/{space}', {
    handle: (t, q) =>
      ok(
        p.reader().answer(t, spaceOf(q), {
          ...(q.query.kind === undefined ? {} : { kind: q.query.kind }),
          ...(q.query.q === undefined ? {} : { query: q.query.q }),
        }),
      ),
  });
  mount<RouteInput, WikiPageView>('GET /wiki/{space}/pages/{id}', {
    prepare(q) {
      const space = spaceOf(q);
      const page = p.store().readTx((r) => readPage(r, space, idOf(q)));
      return page === null ? Promise.resolve(null) : p.reader().nextOf(space, page);
    },
    handle: (t, q, _, next) => ok(viewIn(p, t, spaceOf(q), idOf(q), next as string | null)),
  });
  mount<RouteInput, WikiSourceView>('GET /wiki/{space}/sources/{id}', {
    async prepare(q) {
      const over = new AbortController();
      const timer = p.clock.setTimer(SOURCE_MS, () => {
        over.abort();
      });
      try {
        return await p.reader().source(spaceOf(q), idOf(q), over.signal);
      } finally {
        timer.cancel();
      }
    },
    handle(_, __, ___, found) {
      if (found === null) throw new XinuError('not_found', 'there is no such source');
      return ok((found as { view: WikiSourceView }).view);
    },
  });
  mount<RouteInput<WikiPageRequest>, WikiPageAnswer>('POST /wiki/{space}/pages', {
    handle(t, q) {
      const space = spaceOf(q);
      const { name, pageId, kind, title, alias, domain } = q.body;
      if (pageId === undefined) return ok(startPage(p.start, t, space, name ?? ''));
      return ok(
        changePage(p.start, t, space, pageId, {
          ...(kind === undefined ? {} : { kind }),
          ...(title === undefined ? {} : { title }),
          ...(alias === undefined ? {} : { alias }),
          ...(domain === undefined ? {} : { domain }),
        }),
      );
    },
  });
  mount<RouteInput<WikiSourceRequest>, WikiSourceAnswer>('POST /wiki/{space}/sources', {
    handle(t, q) {
      const space = spaceOf(q);
      const { blob, name, url, source, message, pages = [] } = q.body;
      if (blob !== undefined)
        return ok(p.adding.file(t, space, { sha256: blob, name: name ?? null }, { pages }));
      if (url !== undefined) return ok(p.adding.address(t, space, url, { pages }));
      if (source !== undefined) return ok(p.adding.again(t, space, source, pages));
      return ok(p.adding.message(t, space, message ?? '', { pages }));
    },
  });
  mount<RouteInput<WikiLineRequest>, WikiLineAnswer>('PUT /wiki/{space}/pages/{id}/lines/{line}', {
    handle(t, q) {
      const space = spaceOf(q);
      const { rev, text } = q.body;
      const change = { space, pageId: idOf(q), line: q.params['line'] ?? '', rev, text };
      const parts = { newId: p.newId, now: p.clock.now(), redactor: p.own.redactor() };
      return ok({ rev: correctLine(t, change, parts) });
    },
  });
  mount<RouteInput<WikiOfferRequest>, WikiOfferAnswer>('POST /wiki/{space}/offer', {
    handle: (t, q) => ok({ kinds: decline(t, spaceOf(q), q.body.kinds, p.clock.now()) }),
  });
}
function viewIn(p: WikiRoutes, t: Tx, space: string, id: string, next: string | null): WikiPageView {
  const found = p.reader().page(t, space, id);
  if (found === null) throw new XinuError('not_found', 'there is no such page');
  return { ...found.view, ...(next === null ? {} : { next }) };
}
