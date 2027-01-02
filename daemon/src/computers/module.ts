import { mountSocket } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { validateScreenHelpCard } from '@xinu/proto/validators';
import { registerBotCard } from '../tools/bot-cards.ts';
import { Computers } from './index.ts';
import { mountComputers } from './routes.ts';
import { computerSocket } from './socket.ts';

/** The view of the bots' computers (L54): one gate for each, whatever the computer is. Its sources come from other modules. */
export function computersModule(): DaemonModule {
  let all: Computers | null = null;
  const computers = (): Computers => {
    if (all === null) throw new Error('the module of the computers is not wired');
    return all;
  };
  return {
    name: 'computers',
    core: false,
    requires: ['ownerSigned', 'signals', 'labels', 'engine'],
    wire(h) {
      const { clock } = h;
      const log = () => h.log;
      const store = () => h.store;
      all = new Computers({
        ...{ clock, log, store },
        engine: () => h.port('engine'),
        signals: () => h.port('signals'),
        labels: () => h.port('labels'),
        signed: () => h.port('ownerSigned'),
        redactor: () => h.port('redactor'),
        ask: (o) => h.optional('notify')?.askBack(o),
      });
      h.provide('computers', all);
      h.provide('computerHolds', all);
      registerBotCard('screen_help', validateScreenHelpCard);
      mountComputers(computers);
      mountSocket('/computer/{id}', computerSocket({ computers, clock, log, store }));
    },
    work() {
      computers().begin();
      return Promise.resolve();
    },
    stop() {
      computers().close();
      return Promise.resolve();
    },
  };
}
