import { registerSystemJob } from '../engine/registry.ts';
import { mountSocket, onCardAnswer } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import type { Reader } from '../engine/rows.ts';
import { openOf } from '../store/index.ts';
import { TOOL, callTool } from '../tools/call/call-tool.ts';
import { Answers } from './answer/answers.ts';
import { Keeper } from './answer/keeper.ts';
import { type AdapterOptions, adapters } from './adapters.ts';
import { chosenOf } from './choice.ts';
import { LEAVES_MS } from './follow.ts';
import type { Phone } from './line.ts';
import { STOP_MS } from './lines/exchange.ts';
import { CALLS } from './open.ts';
import { CallsPage } from './page.ts';
import type { Prices } from '../models/types.ts';
import { PARTS } from '../parts.ts';
import { type CallParts, NotCallable } from './parts.ts';
import { mountCalls } from './routes.ts';
import { Calls } from './service.ts';
import { callSocket } from './sound.ts';
import { CALL_STOP, stopAgain } from './stops.ts';
import { followedCall } from './talk/face.ts';
import { findTalk } from './talk/lines.ts';
import { Live, callsIn } from './talk/live.ts';
import { tellWanted } from './wanted.ts';

/** The calendars of the owner in which an appointment can be made. */
const calendarsOf = (r: Reader): { accountId: string; label: string }[] =>
  r
    .prepare("SELECT id, label FROM accounts WHERE kind = 'calendar' AND state = 'ok' ORDER BY id LIMIT 50")
    .all([])
    .map((a) => ({ accountId: String(a['id']), label: String(a['label']).slice(0, 300) }));
/** With somebody on the line a stop takes no longer than this. */
const CALLS_STOP_MS = LEAVES_MS + STOP_MS;
const WANTS: NonNullable<DaemonModule['wants']> = ['connections', 'guardedDialer'];
/** Who has this number in the address book. */
const personAt = (h: Host, r: Reader, space: string, number: string): string | null =>
  h.optional('people')?.byHandle(r, { space }, { kind: 'phone', value: number })?.name ?? null;

/** No call is prepared or dialled while this part of the daemon is off. */
const without = (part: 'models' | 'web'): never => {
  throw new NotCallable(
    `the part “${PARTS[part] ?? part}” is off, and nothing is called without it: Health says why`,
  );
};

/**
 * Calls to businesses, up to one dialling for one signed sheet, and the owner's telephone (L97). `phone`: a test gives one,
 * and `adapters.ts` makes the real one once `open.ts` lets it. Without it no bot has the tool and nothing can be signed, while what is kept is
 * still moved, purged, put back and closed.
 */
export function callsModule({
  phone: given,
  isOpen = CALLS.open,
  answering = CALLS.answering,
  ...way
}: { phone?: Phone; isOpen?: boolean; answering?: boolean } & Partial<AdapterOptions> = {}): DaemonModule {
  let begin = (): void => undefined;
  let end = (): Promise<void> => Promise.resolve();
  let isBusy = (): boolean => false;
  let left: Promise<void> | null = null;
  const leave = (): Promise<void> => (left ??= end());
  return {
    name: 'calls',
    core: false,
    requires: ['toolRegistry', 'budget', 'revocationLedger'],
    wants: ['prices', 'addressRecord', ...(isOpen && given === undefined ? WANTS : [])],
    wire(h) {
      const { clock } = h;
      const prices = (): Prices => h.optional('prices') ?? without('models');
      const real = isOpen && given === undefined ? adapters(h, { port: null, ...way }) : null;
      const phone = given ?? real?.phone;
      const p: CallParts = {
        ...{ clock, newId: idMaker(clock), phone: phone ?? null, log: () => h.log, store: () => h.store },
        ...{ budget: () => h.port('budget'), prices },
        ...{ ledger: () => h.port('revocationLedger'), fetchPage: () => h.optional('fetchPage') },
        ...{ deltas: () => h.optional('deltas'), followed: () => h.optional('pushStatus')?.look() },
        canAnswer: answering && phone !== undefined,
        forgotten: new Set(),
      };
      const lines = new Live(p);
      const forget = (callId: string): void => {
        p.forgotten.add(callId);
        lines.over(callId, []);
        void phone?.line.forget(callId).catch((e: unknown) => h.log.error('calls.forget', e));
      };
      h.extend('purger', (x) =>
        x.onRecord((t, refs) => {
          openOf(t).afterCommit.push(() => callsIn(refs).forEach(forget));
        }),
      );
      const wanted = (callId: string, need: Parameters<typeof tellWanted>[1]['need']): void => {
        const takes = h.store.tx((t) => {
          const threadId = findTalk(t, callId)?.threadId;
          if (threadId !== undefined) tellWanted(t, { callId, threadId, need });
          return chosenOf(t).takes;
        });
        p.followed();
        if (takes === 'phone') calls.talk(callId)?.ringOwner();
      };
      const keeper = new Keeper(p, {
        calendar: () => h.optional('calendar')?.connector ?? null,
        changed: (callId) => answers.redraw(callId),
      });
      const answers: Answers = new Answers(p, {
        ...{ lines, wanted, keeper },
        personAt: (r, space, number) => personAt(h, r, space, number),
      });
      const calls: Calls = new Calls(p, {
        lines,
        wanted,
        answered: answers,
        order: () => h.optional('ownerOrder'),
      });
      const page = new CallsPage(p, {
        ...{ calendars: calendarsOf, lineChanged: () => void real?.look(), goOn: () => calls.goOn() },
      });
      if (phone !== undefined)
        h.extend('toolRegistry', (r) =>
          r.register(
            callTool({
              ...{ parts: p, addresses: () => h.optional('addressRecord') ?? without('web') },
              goByOrder: (id, stepId) => calls.goByOrder(id, stepId),
            }),
          ),
        );
      // The line is hung up, and an appointment that was promised is written, with accounts of the owner.
      h.extend('connections', (c) => c.lastsUntil(leave));
      registerFacts(TOOL, '*', []);
      onCardAnswer('call', (t, card, answer, c) => calls.answered(t, card, answer, c));
      registerSystemJob('calls.upkeep', 'every@5m', () =>
        Promise.try(() => {
          calls.upkeep();
          answers.recover();
          void real?.look();
          h.store.tx((t) => answers.upkeep(t, clock.now()));
        }),
      );
      mountCalls({ calls, page, answers });
      mountSocket('/calls/{id}/sound', callSocket({ p, talk: (id) => calls.talk(id) }));
      h.provide('followedCall', followedCall);
      isBusy = () => calls.isBusy || answers.isBusy || page.isBusy || real?.isBusy === true;
      begin = () => {
        real?.begin();
        void real?.look();
        calls.start();
        answers.start();
        const off = h.store.onCommit((events) => {
          if (events.some((e) => e.type === 'connection.changed')) answers.recover();
          if (!events.some((e) => e.type === 'system.paused')) return;
          calls.hangUpAll();
          answers.hangUpAll();
        });
        end = async () => {
          off();
          await Promise.all([calls.stop(), answers.stop(), page.stop()]);
          await real?.stop();
        };
      };
    },
    work() {
      begin();
      return Promise.resolve();
    },
    stop: leave,
    // Whoever is on the telephone hears a goodbye. With nobody there this much would be taken from the requests.
    stopsFor: () => (isBusy() ? CALLS_STOP_MS : 0),
  };
}

/**
 * Who does not want to be called is known again from the ledger in every start, also in one that does no other work. It is a
 * core part: without it the ledger could not do these lines again, and somebody would be called who had said no.
 */
export function callStopsModule(): DaemonModule {
  return {
    ...{ name: 'call-stops', core: true, requires: ['revocationLedger'] },
    wire(h) {
      h.extend('revocationLedger', (l) =>
        l.onStopped(CALL_STOP, (t, line) => stopAgain(t, line, h.clock.now())),
      );
    },
  };
}
