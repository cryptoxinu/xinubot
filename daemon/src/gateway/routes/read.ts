import type {
  HealthAnswer,
  Inbox,
  Json,
  LedgerAnswer,
  LedgerRequest,
  Snapshot,
  SnapshotQuery,
  StatePut,
  ThreadEventsPage,
  UsageQuery,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { visibleInHealth } from '../../runtime/antigravity-plan/open.ts';
import { OUT, PARTS } from '../../parts.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type Row, type Tx, cardRecord, cardWaits, eventRow, fitting } from '../../store/index.ts';
import { proofHolds } from '../identity.ts';
import { formerKeys } from '../meta.ts';
import { type Parts, asJson } from '../parts.ts';
import type { BotList } from '../ports.ts';
import type { Budget } from '../../engine/module.ts';
import { Visibility, frameFor, hidden } from '../private.ts';
import { putOwnerState } from '../state.ts';
import { PAGE_BYTES } from '../sync.ts';

const HISTORY = 100;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What follows `SELECT … FROM events` for those of a thread before one of its events, newest first; a limit comes last.
 * Both numbers of an event are given together, so in one thread `seq` and `tseq` have the same order, and only `tseq`
 * has an index, so that nothing is sorted. A number that is no event of this thread says only where `seq` ends.
 */
export function eventsBefore(
  t: Pick<Tx, 'prepare'>,
  thread: string,
  before?: number,
): { sql: string; values: (string | number)[] } {
  const newest = 'ORDER BY tseq DESC LIMIT ?';
  if (before === undefined) return { sql: `WHERE thread_id = ? ${newest}`, values: [thread] };
  const at = t.prepare('SELECT tseq FROM events WHERE seq = ? AND thread_id = ?').get([before, thread]);
  if (at === undefined) {
    return { sql: 'WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?', values: [thread, before] };
  }
  return { sql: `WHERE thread_id = ? AND tseq < ? ${newest}`, values: [thread, Number(at['tseq'])] };
}

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** What a device reads: the state, what came after a cursor, and what the owner looks up. */
export function mountReads(p: Parts): void {
  const h = p.host;

  mount<RouteInput<null, SnapshotQuery>, Snapshot>('GET /snapshot', {
    // Before the cut, inside which nothing can wait. While the module is off there are no bots, and `/health` says so.
    prepare: ({ query }) => (query.part === undefined ? p.owners.toRead('botList') : Promise.resolve(null)),
    handle(t, { query: { ledger = 0, part } }, c, prepared) {
      if (part !== undefined) return ok(p.sync.part(t, c.deviceId, part));
      const bots = (prepared as BotList | null)?.list(t) ?? [];
      return ok(p.sync.snapshot(t, c.deviceId, ledger, bots));
    },
  });

  mount<RouteInput<null, { after: number; epoch: number }>, unknown>('GET /sync', {
    handle: (t, q, c) => ok(p.sync.page(t, c.deviceId, q.query)),
  });

  mount<RouteInput<LedgerRequest>, LedgerAnswer>('POST /sync/ledger', {
    prepare: () => p.owners.port('ledgerPort'),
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
      const unproven = body.entries.filter((e) => !proven.includes(e));
      const { applied, open } = ledger.apply(t, c.deviceId, proven);
      if (unproven.length > 0) ledger.unproven?.(t, c.deviceId, unproven);
      return ok({ applied, open: [...open, ...unproven.map((e) => e.id)] });
    },
  });

  mount<RouteInput<null, { after: number }>, unknown>('GET /state', {
    handle: (t, q, c) => ok(p.sync.states(t, c.deviceId, q.query.after)),
  });

  mount<RouteInput<StatePut>, unknown>('PUT /state/{key}', {
    handle: (t, q, c) => {
      const { store, clock, log } = h();
      const parts = { store, clock, redactor: h().port('redactor'), t, deviceId: c.deviceId };
      // The owner writes, so a message may come that somebody has to read, and that memory is searched for by its meaning.
      // After this transaction, as whoever cannot start writes that down in one of its own.
      if (q.params['key']?.startsWith('unsent:') === true)
        void Promise.resolve()
          .then(() => {
            h().optional('vaultReader')?.wake();
            h().optional('embedder')?.wake();
          })
          .catch((e: unknown) => log.error('gateway.wake', e));
      return ok(putOwnerState(parts, q.params['key'] ?? '', q.body));
    },
  });

  mount<RouteInput<null, { before?: number; limit?: number }>, ThreadEventsPage>('GET /threads/{id}/events', {
    handle(t, q, c) {
      const id = q.params['id'] ?? '';
      const seen = new Visibility(t, c.deviceId);
      if (t.prepare('SELECT 1 FROM threads WHERE id = ?').get([id]) === undefined || !seen.thread(id)) {
        hidden('thread');
      }
      const { sql, values } = eventsBefore(t, id, q.query.before);
      const rows = (columns: string, limit: number): Row[] =>
        t.prepare(`SELECT ${columns} FROM events ${sql}`).all([...values, limit]);
      const limit = q.query.limit ?? HISTORY;
      const sizes = rows('octet_length(payload) AS size', limit + 1);
      const most = Math.min(limit, fitting(sizes, PAGE_BYTES));
      const more = sizes.length > most;
      const events = rows('*', most).map(eventRow).toReversed();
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
      // An archived thread asks for nothing.
      const cards = t
        .prepare(
          `SELECT cards.* FROM cards JOIN threads ON threads.id = cards.thread_id
           WHERE state = 'open' AND archived_at IS NULL ORDER BY cards.created_at, cards.id`,
        )
        .all();
      const { counts, badge } = h().store.inbox(c.deviceId);
      return ok({
        ...{ counts, badge, items: h().optional('inboxItems')?.(t, seen) ?? [] },
        cards: cards
          .map(cardRecord)
          .filter((x) => cardWaits(x) && seen.card(x))
          .map((x) => seen.cardForDevice(x)),
      });
    },
  });

  mount<RouteInput<null, UsageQuery>, Json>('GET /usage', {
    async prepare() {
      const module = h().moduleOf('port', 'budget');
      if (module === null) throw new XinuError('unsupported', 'nothing counts the cost yet');
      await p.owners.forRead(module);
      return h().port('budget');
    },
    handle(_t, { query }, c, budget) {
      const week = h().clock.now() - WEEK_MS;
      const askedMost = h().optional('policy')?.askedMost(week, c.deviceId) ?? null;
      const report = (budget as Budget).report(c.deviceId, query);
      return ok(asJson({ ...report, ...(askedMost === null ? {} : { askedMost }) }));
    },
  });

  mount<RouteInput, HealthAnswer>('GET /health', {
    handle() {
      const parts = p.owners.now('healthParts');
      const trouble = h().optional('pushStatus')?.trouble() ?? null;
      const push = trouble === null ? [] : [{ component: 'push.key', state: 'degraded', detail: trouble }];
      // Whether a notice can go out is known here at once, so what was reported of it says nothing more.
      const own = (parts?.components() ?? []).filter(
        (c) => c.component !== 'push.key' && visibleInHealth(c.component),
      );
      // Without room on the disk little else works, so the owner reads it before all the rest.
      const disk = own.filter((c) => c.component === 'disk');
      const modules = h()
        .health()
        .filter((m) => visibleInHealth(m.module))
        .filter((m) => m.state !== 'ready' || !own.some((c) => c.component === m.module))
        .map(({ module, state, reason, isOut }) => {
          const title = state === 'degraded' ? PARTS[module] : undefined;
          const detail = isOut === true ? OUT : reason;
          return {
            ...{ component: module, state },
            ...(title === undefined ? {} : { title }),
            ...(detail === undefined ? {} : { detail }),
          };
        });
      // The numbers since the start: how often each was done, and nothing of what (rule 24 of the vault).
      const numbers = (component: string, counts: object) => ({
        ...{ component, state: 'ok' },
        detail: Object.entries(counts)
          .map(([name, n]) => `${name} ${n}`)
          .join(', '),
      });
      const vault = [
        numbers('vault.intake', p.intake.counts),
        numbers('vault.reader', p.intake.readerCounts),
        numbers('vault.catch', p.late.counts),
      ];
      const components = [...disk, ...modules, ...push, ...vault, ...own.filter((c) => !disk.includes(c))];
      // Before the owner has signed whose computer this is, only how each part is (R-247).
      if (h().optional('installation')?.notice() === 'pending')
        return ok({
          components: components.map(({ component, state }) => ({ component, state })),
          dates: [],
        });
      return ok({ components, dates: parts?.dates() ?? [] });
    },
  });

  mount<RouteInput, unknown>('GET /devices', {
    handle: (t, _q, c) => ok(asJson({ devices: p.devices.listIn(t), ...p.newcomers.whatWaits(t, c) })),
  });
}
