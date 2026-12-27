import type {
  AddFactAnswer,
  AddFactRequest,
  AudienceAnswer,
  AudienceRequest,
  ForgetRequest,
  JsonObject,
  MemorySearchQuery,
  PurgeRequest,
  TombstoneAnswer,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Forgetter } from '../../memory/forget.ts';
import type { Ledger } from '../../memory/ledger.ts';
import type { ByHand } from '../../memory/pass/capture.ts';
import type { Result } from '../../memory/pass/apply.ts';
import type { Kept } from '../../memory/types.ts';
import type { DataPurger, Gathered } from '../../memory/purge/purger.ts';
import type { SheetQuery } from '../../memory/sheet.ts';
import type { OwnerAuthority } from '../../policy/types.ts';
import type { Clock } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { Visibility, hidden } from '../private.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};

export interface MemoryRoutes {
  clock: Clock;
  ledger: Ledger;
  forgetter: Forgetter;
  sheet: (t: Tx, q: SheetQuery) => JsonObject;
  /** Before a conversation with an earlier assistant is shown: a search finds it from now on. */
  opened: (chat: string) => void;
  /** Reads what was written by hand; the answer writes it. */
  read: (o: Omit<ByHand, 'near' | 'run'>) => Promise<(t: Tx) => Result[]>;
  /** Whether the bot is there and in that space. */
  hasBot: (t: Tx, bot: string, space?: string) => boolean;
  /** What follows when the owner changed who knows a thing. */
  steered: (t: Tx) => void;
  purger: () => DataPurger;
}

/** The memory sheet of the apps: what is known, who knows it, and how it goes. */
export function mountMemory(o: MemoryRoutes): void {
  mount<RouteInput<unknown, MemorySearchQuery>, JsonObject>('GET /memory/search', {
    async prepare({ query }, c) {
      if (query.chat !== undefined) o.opened(query.chat);
      return query.places === undefined ? null : await o.purger().card(refsIn(query.refs), c.deviceId);
    },
    handle(t, { query }, _, card) {
      if (query.places !== undefined) return ok(card as JsonObject);
      const { space, bot, q, before, chat } = query;
      if (space === undefined) return wrong('space', 'is missing');
      return ok(
        o.sheet(t, {
          ...{ space, bot: bot ?? null },
          ...(q === undefined ? {} : { q }),
          ...(before === undefined ? {} : { before }),
          ...(chat === undefined ? {} : { chat }),
        }),
      );
    },
  });

  mount<RouteInput<ForgetRequest>, TombstoneAnswer>('POST /memory/forget', {
    handle(t, { body: { refs, reason = '', undo } }, c) {
      if ((undo === undefined) === (refs === undefined)) wrong('refs', 'or undo is needed, and not both');
      if (undo === undefined) {
        const [first = '', ...more] = refs ?? [];
        const seen = new Visibility(t, c.deviceId);
        if (![first, ...more].every((ref) => seen.shows('messageId', ref))) return hidden('item');
        // One message is forgotten from its thread, so the line with the undo stands there.
        const threadId = more.length === 0 ? seen.threadOf('messageId', first) : null;
        return ok({
          tombstoneId: o.forgetter.begin(t, refs ?? [], reason, threadId === null ? {} : { threadId }),
        });
      }
      o.forgetter.undoIn(t, undo);
      return ok({ tombstoneId: undo });
    },
    after: () => o.forgetter.redo(),
  });

  mount<RouteInput<AudienceRequest>, AudienceAnswer>('POST /memory/audience', {
    handle(t, { body: { refs, to, bot, undo } }) {
      if ((undo === undefined) === (refs === undefined)) wrong('refs', 'or undo is needed, and not both');
      if (undo !== undefined) return ok(o.ledger.undoAudience(t, undo));
      if (to === undefined) return wrong('to', 'is missing');
      if (to === 'bot' && (bot === undefined || !o.hasBot(t, bot))) return wrong('bot', 'is none of yours');
      const done = o.ledger.audience(t, refs ?? [], to === 'all' ? { to } : { to, bot: bot ?? '' }, 'owner');
      o.steered(t);
      return ok(done);
    },
  });

  mount<RouteInput<AddFactRequest>, AddFactAnswer>('POST /memory/facts', {
    prepare: async ({ body: { space, bot, text, to, instead, clientOpId } }, c) => {
      const said = { at: o.clock.now(), source: `op:${c.deviceId}:${clientOpId}` };
      // What is right in the place of a row is about the same thing: nobody has to read what it is about.
      if (instead !== undefined)
        return (t: Tx): AddFactAnswer[] => [kept(o.ledger.correct(t, instead, text, said))];
      const read = await o.read({ ...{ space, bot, text }, ...said, ...(to === undefined ? {} : { to }) });
      return (t: Tx): AddFactAnswer[] => read(t).map(({ status, id }) => ({ status: STATUS[status], id }));
    },
    handle(t, { body: { space, bot } }, _, write) {
      if (!o.hasBot(t, bot, space)) return wrong('bot', 'is not in this space');
      const [first] = (write as (t: Tx) => AddFactAnswer[])(t);
      return first === undefined ? wrong('text', 'holds nothing that is kept here') : ok(first);
    },
  });
}
const STATUS = {
  ...{ saved: 'applied', closed: 'applied', known: 'duplicate' },
  ...{ asked: 'queued', waiting: 'queued' },
} as const satisfies Record<Result['status'], AddFactAnswer['status']>;
const kept = ({ status, id }: Kept): AddFactAnswer => ({ status, id });
const refsIn = (refs = ''): string[] => refs.split(',').filter((ref) => ref !== '');

/** Purging, with the owner's signature over the very same ids. */
export function mountPurge(o: { purger: () => DataPurger; authority: () => OwnerAuthority }): void {
  mount<RouteInput<PurgeRequest>, TombstoneAnswer>('POST /memory/purge', {
    prepare: ({ body }, c) => o.purger().gatherFor(body.refs, c.deviceId),
    handle(t, { body: { refs, keepOldSets = false } }, c, gathered) {
      o.authority().require(c, 'purge', { refs });
      return ok({ tombstoneId: o.purger().begin(t, gathered as Gathered, keepOldSets) });
    },
    after: ({ tombstoneId }) => o.purger().written(tombstoneId),
  });
}
