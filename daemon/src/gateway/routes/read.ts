import type {
  AuditEntry,
  AuditHead,
  AuditPage,
  HealthAnswer,
  Inbox,
  Json,
  LedgerAnswer,
  LedgerRequest,
  Snapshot,
  StatePut,
  ThreadEventsPage,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount, routes } from '../../routes.ts';
import { type Row, cardRecord, cardWaits, eventRow } from '../../store/index.ts';
import { proofHolds } from '../identity.ts';
import { formerKeys } from '../meta.ts';
import { type Parts, asJson } from '../parts.ts';
import { Visibility, frameFor, hidden } from '../private.ts';
import { putOwnerState } from '../state.ts';

const HISTORY = 100;
const AUDIT_PAGE = 200;

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

const auditEntry = (r: Row): AuditEntry => ({
  ...{
    n: Number(r['n']),
    prevHash: String(r['prev_hash']),
    hash: String(r['hash']),
    kind: String(r['kind']),
  },
  ...{
    body: JSON.parse(String(r['body'])) as Json,
    bodyDigest: String(r['body_digest']),
    at: Number(r['at']),
  },
});

/** What a device reads: the state, what came after a cursor, and what the owner looks up. */
export function mountReads(p: Parts): void {
  const h = p.host;

  mount<RouteInput<null, { ledger?: number }>, Snapshot>('GET /snapshot', {
    handle(t, q, c) {
      const bots = routes.get('GET /bots');
      const list = bots?.handle(t, { params: {}, query: {}, body: null }, c, undefined).response as
        { bots: Snapshot['bots'] } | undefined;
      return ok(p.sync.snapshot(t, c.deviceId, q.query.ledger ?? 0, list?.bots ?? []));
    },
  });

  mount<RouteInput<null, { after: number; epoch: number }>, unknown>('GET /sync', {
    handle: (t, q, c) => ok(p.sync.page(t, c.deviceId, q.query)),
  });

  mount<RouteInput<LedgerRequest>, LedgerAnswer>('POST /sync/ledger', {
    handle(t, { body }, c) {
      if (c.kind === 'cli' && body.entries.length > 0) {
        throw new XinuError('policy_blocked', 'a command line keeps no ledger');
      }
      const ledger = h().optional('ledgerPort');
      if (ledger === null) throw new XinuError('unsupported', 'there is no ledger yet');
      const keys = [h().port('identity').publicKey(), ...formerKeys(t)];
      const proven = body.entries.filter(({ kind, id, refs, proof }) =>
        proofHolds({ v: 1, kind, id, refs }, proof, keys),
      );
      const unproven = body.entries.filter((e) => !proven.includes(e)).map((e) => e.id);
      const { applied, open } = ledger.apply(t, c.deviceId, proven);
      return ok({ applied, open: [...open, ...unproven] });
    },
  });

  mount<RouteInput<null, { after: number }>, unknown>('GET /state', {
    handle: (t, q, c) => ok(p.sync.states(t, c.deviceId, q.query.after)),
  });

  mount<RouteInput<StatePut>, unknown>('PUT /state/{key}', {
    handle: (t, q, c) => {
      const { store, clock } = h();
      return ok(putOwnerState({ store, clock, t, deviceId: c.deviceId }, q.params['key'] ?? '', q.body));
    },
  });

  mount<RouteInput<null, { before?: number; limit?: number }>, ThreadEventsPage>('GET /threads/{id}/events', {
    handle(t, q, c) {
      const id = q.params['id'] ?? '';
      const seen = new Visibility(t, c.deviceId);
      if (t.prepare('SELECT 1 FROM threads WHERE id = ?').get([id]) === undefined || !seen.thread(id)) {
        hidden('thread');
      }
      const limit = q.query.limit ?? HISTORY;
      const rows = t
        .prepare('SELECT * FROM events WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?')
        .all([id, q.query.before ?? Number.MAX_SAFE_INTEGER, limit + 1])
        .map(eventRow);
      const more = rows.length > limit;
      const events = rows.slice(0, limit).toReversed();
      return ok({
        events: events.map((e) =>
          frameFor(e, seen, h().store, c.deviceId),
        ) as unknown as ThreadEventsPage['events'],
        more,
      });
    },
  });

  mount<RouteInput, Inbox>('GET /inbox', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const cards = t.prepare("SELECT * FROM cards WHERE state = 'open' ORDER BY created_at, id").all();
      const { counts, badge } = h().store.inbox(c.deviceId);
      return ok({
        ...{ counts, badge, items: [] },
        cards: cards.map(cardRecord).filter((x) => cardWaits(x) && seen.thread(x.threadId)),
      });
    },
  });

  mount<RouteInput<null, { after?: number; q?: string }>, AuditPage>('GET /audit', {
    handle(t, { query }, c) {
      const seen = new Visibility(t, c.deviceId);
      const like = `%${(query.q ?? '').replace(/[\\%_]/g, '\\$&')}%`;
      const read = t.prepare(
        "SELECT * FROM audit_log WHERE n > ? AND (kind LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') ORDER BY n LIMIT ?",
      );
      // A page that is hidden as a whole would leave the client without a number to go on from.
      for (let after = query.after ?? 0; ;) {
        const rows = read.all([after, like, like, AUDIT_PAGE + 1]).map(auditEntry);
        const more = rows.length > AUDIT_PAGE;
        const page = rows.slice(0, AUDIT_PAGE);
        const entries = page.filter((e) => seen.object(e.body));
        if (entries.length > 0 || !more) return ok({ entries, more });
        after = page.at(-1)?.n ?? after;
      }
    },
  });

  mount<RouteInput, AuditHead>('GET /audit/head', {
    handle(t) {
      const row = t.prepare('SELECT n, hash FROM audit_log ORDER BY n DESC LIMIT 1').get();
      return ok({ n: Number(row?.['n'] ?? 0), hash: String(row?.['hash'] ?? '') });
    },
  });

  mount<RouteInput, Json>('GET /usage', {
    handle(_t, _q, c) {
      const usage = h().optional('usage');
      if (usage === null) throw new XinuError('unsupported', 'nothing counts the cost yet');
      return ok(usage.report(c.deviceId));
    },
  });

  mount<RouteInput, HealthAnswer>('GET /health', {
    handle() {
      const parts = h().optional('healthParts');
      const modules = h()
        .health()
        .map(({ module, state, reason }) => ({
          ...{ component: module, state },
          ...(reason === undefined ? {} : { detail: reason }),
        }));
      return ok({ components: [...modules, ...(parts?.components() ?? [])], dates: parts?.dates() ?? [] });
    },
  });

  mount<RouteInput, unknown>('GET /devices', {
    handle: (t) => ok(asJson({ devices: p.devices.listIn(t) })),
  });
}
