import type { Budget } from '../engine/types.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Revocations } from '../ledger/port.ts';
import type { Prices } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import type { CallNow } from '@xinu/proto';
import type { Phone } from './line.ts';

/** What the parts of the calls share. Everything but the clock and the phone is there once the daemon is wired. */
export interface CallParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  /** Null while the switch in `open.ts` is off. */
  phone: Phone | null;
  /** This build and the connected line both support answering with a time limit. */
  canAnswer: boolean;
  log: () => Logger;
  store: () => Store;
  budget: () => Pick<Budget, 'beside'>;
  prices: () => Prices;
  ledger: () => Pick<Revocations, 'stopped'>;
  fetchPage: () => FetchPage | null;
  /** To the apps that are open now. Null: nobody looks. */
  deltas: () => { call(threadId: string, now: CallNow, o?: 'always'): void } | null;
  /**
   * Calls that the owner has asked to forget, from that moment on in this process: nothing more is written of them, told or
   * sent. What is on its way out of the rows goes with the purge itself, also after a start.
   */
  forgotten: Set<string>;
  /** The lock screens that follow a call are brought up to date. */
  followed: () => void;
}

/** No sheet, or no call. `why` is for the owner. `owners`: they can still call there themselves. */
export class NotCallable extends Error {
  readonly why: string;
  readonly owners: boolean;
  constructor(why: string, { owners = false }: { owners?: boolean } = {}) {
    super(why);
    this.why = why;
    this.owners = owners;
  }
}
