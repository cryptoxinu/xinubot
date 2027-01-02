import { registerConnection } from '../connections/registry.ts';
import { findRow } from '../connections/rows.ts';
import type { Host } from '../host.ts';
import { Http } from '../web/http.ts';
import { chosenOf } from './choice.ts';
import { entriesIn, lineConnection, voiceConnection } from './connect.ts';
import type { Phone } from './line.ts';
import { PhoneDoor } from './lines/door.ts';
import { Exchange } from './lines/exchange.ts';
import { Loans } from './lines/loans.ts';
import { telnyx } from './lines/telnyx.ts';
import { wiresBy } from './lines/wire.ts';
import { noteCallPrices } from './prices.ts';
import { lastSheet, lineOn } from './sheets.ts';
import { gemini } from './voices/gemini.ts';
import { grok } from './voices/grok.ts';
import { openai } from './voices/openai.ts';

export interface AdapterOptions {
  /** Where the phone service comes in on this Mac. Null: nowhere, so nothing can be called. */
  port: number | null;
  /** A test can supply a service with its own clock for incoming calls. */
  carrier?: typeof telnyx;
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}
export interface Adapters {
  phone: Phone;
  door: PhoneDoor;
  /** Whether somebody is on a line now. */
  readonly isBusy: boolean;
  /** Opens the way in while a phone service is signed for, and shuts it after that. */
  look(): Promise<void>;
  begin(): void;
  stop(): Promise<void>;
}

/**
 * The real phone service and the real voices. In `wire`, and only once `open.ts` lets them: before that nobody is offered
 * their connections, no door is open, and no key can be given.
 */
export function adapters(h: Host, o: AdapterOptions): Adapters {
  const { clock } = h;
  const dialer = () => h.port('guardedDialer');
  const ca = o.ca === undefined ? {} : { ca: o.ca };
  const carrier = (o.carrier ?? telnyx)(new Http({ clock, dialer, ...ca }));
  const wires = wiresBy(dialer, o.ca);
  const voices = [gemini(wires), openai(wires), grok(wires, clock)];
  registerConnection(lineConnection(clock, carrier));
  for (const v of voices) registerConnection(voiceConnection(clock, v));

  const signed = (): { accountId: string; number: string } | null => {
    const sheet = h.store.readTx(lineOn);
    return sheet === null ? null : { accountId: sheet.service.accountId, number: sheet.number };
  };
  const exchange = new Exchange({
    ...{ clock, carrier, voices, signed },
    loans: new Loans({ store: () => h.store, connections: () => h.optional('connections') ?? null }),
    log: (what, data) => h.log.info(`calls.${what}`, data ?? {}),
    last: () => h.store.readTx((r) => lastSheet(r, 'line')?.sheet.service.accountId ?? null),
    account: (id) =>
      h.store.readTx((r) => {
        const a = findRow(r, id);
        return a === null ? null : entriesIn(a);
      }),
    voiceNow: () => h.store.readTx((r) => chosenOf(r).voice),
    read: (fn) => h.store.readTx(fn),
    meets: (outside) => door.meets(outside),
  });
  const door: PhoneDoor = new PhoneDoor({
    ...{ port: o.port, clock, log: () => h.log },
    told: (x) => exchange.told(x),
    mayEnter: (x) => exchange.mayEnter(x),
    enters: (wire) => exchange.enters(wire),
  });
  return {
    ...{ phone: exchange, door },
    get isBusy() {
      return exchange.isBusy;
    },
    look: () => door.set(signed() !== null || exchange.isBusy),
    begin: () => noteCallPrices(h.store, clock, { line: carrier, voices }),
    async stop() {
      await exchange.stop();
      await door.set(false);
    },
  };
}
