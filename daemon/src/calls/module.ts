import { registerSystemJob } from '../engine/registry.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import { TOOL, callTool } from '../tools/call/call-tool.ts';
import type { Phone } from './line.ts';
import type { Prices } from '../models/types.ts';
import { PARTS } from '../parts.ts';
import { type CallParts, NotCallable } from './parts.ts';
import { mountCalls } from './routes.ts';
import { Calls } from './service.ts';
import { CALL_STOP, stopAgain } from './stops.ts';

/** No call is prepared or dialled while this part of the daemon is off. */
const without = (part: 'models' | 'web'): never => {
  throw new NotCallable(
    `the part “${PARTS[part] ?? part}” is off, and nothing is called without it: Health says why`,
  );
};

/**
 * Calls to businesses, up to one dialling for one signed sheet (L97, first half). `phone`: only a test gives one. Without it
 * no bot has the tool and nothing can be signed, while what is kept is still moved, purged, put back and closed.
 */
export function callsModule({ phone }: { phone?: Phone } = {}): DaemonModule {
  let begin = (): void => undefined;
  let end = (): Promise<void> => Promise.resolve();
  return {
    name: 'calls',
    core: false,
    requires: ['toolRegistry', 'budget', 'revocationLedger'],
    wants: ['prices', 'addressRecord'],
    wire(h) {
      const { clock } = h;
      const prices = (): Prices => h.optional('prices') ?? without('models');
      const p: CallParts = {
        ...{ clock, newId: idMaker(clock), phone: phone ?? null, log: () => h.log, store: () => h.store },
        ...{ budget: () => h.port('budget'), prices },
        ...{ ledger: () => h.port('revocationLedger'), fetchPage: () => h.optional('fetchPage') },
      };
      const calls = new Calls(p);
      if (phone !== undefined)
        h.extend('toolRegistry', (r) =>
          r.register(callTool({ parts: p, addresses: () => h.optional('addressRecord') ?? without('web') })),
        );
      registerFacts(TOOL, '*', []);
      onCardAnswer('call', (t, card, answer, c) => calls.answered(t, card, answer, c));
      registerSystemJob('calls.upkeep', 'every@5m', () => Promise.try(() => calls.upkeep()));
      mountCalls(calls);
      begin = () => {
        calls.start();
        const off = h.store.onCommit((events) => {
          if (events.some((e) => e.type === 'system.paused')) calls.hangUpAll();
        });
        end = async () => {
          off();
          await calls.stop();
        };
      };
    },
    work() {
      begin();
      return Promise.resolve();
    },
    stop: () => end(),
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
