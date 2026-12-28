import { duplexPair } from 'node:stream';
import type { TestContext } from 'node:test';
import type { HouseEvent, HouseOp, Requests } from '@xinu/proto/house';
import { type SimulatedHouse, simulatedHouse } from '../../../../fakes/house/index.ts';
import { systemClock } from '../../../src/clock.ts';
import { HouseClient } from '../../../src/house/links.ts';
import { type Played, loopbackDialer } from '../../../src/house/local/dialer.ts';
import { MatterDriver } from '../../../src/house/local/matter/driver.ts';
import { Authorities } from '../../../src/house/local/authority.ts';
import { HouseProgram } from '../../../src/house/local/program.ts';
import { dialedSigns } from '../../../src/house/local/signs.ts';
import { Things } from '../../../src/house/local/things.ts';
import type { MatterDialer, SecretSide } from '../../../src/house/ports.ts';
import type { LogFields, Logger } from '../../../src/log.ts';
import type { Clock } from '../../../src/ports.ts';
import { tempRoot } from '../../support/temp-store.ts';
import { until } from '../../support/scripted-client.ts';

/** The secrets of the helper, in memory, by name. */
export function secrets(): SecretSide & { readonly held: Map<string, Uint8Array> } {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    secretStore: (name, value) => Promise.resolve(void held.set(name, Uint8Array.from(value))),
    secretRead: (name) => Promise.resolve(held.get(name) ?? null),
  };
}
export function lines(): Logger & { readonly said: string[] } {
  const said: string[] = [];
  const say = (event: string, f?: LogFields): void => void said.push(JSON.stringify({ event, ...f }));
  return { said, info: say, error: (event, e, f) => say(event, { ...f, thrown: String(e) }) };
}

export interface Running {
  readonly house: SimulatedHouse;
  readonly events: HouseEvent[];
  readonly log: ReturnType<typeof lines>;
  readonly secrets: ReturnType<typeof secrets>;
  readonly dir: string;
  /** What the program knows of the owner's keys. */
  readonly authorities: Authorities;
  ask<O extends HouseOp>(op: O, params: Requests[O]['params']): Promise<Requests[O]['result']>;
  /** Waits for an event, among those that came already too. */
  event<E extends HouseEvent['event']>(
    name: E,
    is?: (e: Extract<HouseEvent, { event: E }>) => boolean,
  ): Promise<Extract<HouseEvent, { event: E }>>;
  /** Ends the program and starts it again with what it had stored. `meanwhile` can spoil that first. */
  restart(meanwhile?: () => void | Promise<void>): Promise<void>;
  stop(): Promise<void>;
}

/**
 * The program of the house as it runs, in this process, against a simulated house on the loopback interface. `dialer`
 * makes of the one that it has another, whose network does not do what it should. `plays`: the home it takes itself to be in.
 * `house`: one that is there already, and whose end is the business of whoever made it.
 */
export async function runningHouse(
  t: TestContext,
  {
    clock = systemClock,
    dialer: made = (d) => d,
    plays,
    house: shared,
  }: {
    clock?: Clock;
    dialer?: (d: MatterDialer) => MatterDialer;
    plays?: Played;
    house?: SimulatedHouse;
  } = {},
): Promise<Running> {
  const dir = tempRoot(t);
  const house = shared ?? (await simulatedHouse());
  let isUp = false;
  // Said before anything can fail: whatever stays open here keeps the file of the test from ending, and nobody says so.
  t.after(async () => {
    try {
      await stop();
    } finally {
      if (shared === undefined) await house.close();
    }
  });
  const log = lines();
  const store = secrets();
  const events: HouseEvent[] = [];
  const authorities = new Authorities(clock);
  let program: HouseProgram;
  let client: HouseClient;
  const start = async (): Promise<void> => {
    const [mine, theirs] = duplexPair();
    const dialer = made(
      loopbackDialer({ log, clock, hub: house.hub.port, ...(plays === undefined ? {} : { plays }) }),
    );
    const base = { clock, log };
    program = new HouseProgram({
      ...{ ...base, authorities, stream: theirs, signs: dialedSigns({ ...base, dialer }) },
      drivers: [
        new MatterDriver({ ...base, dir, dialer, secrets: store, things: new Things({ dir, ...base }) }),
      ],
    });
    client = new HouseClient({
      ...{ ...base, channel: { stream: mine, onEnd: (fn) => void mine.once('close', fn) } },
      ...{ onEvent: (e) => void (e.event === 'ready' || events.push(e)), onEnd: () => undefined },
    });
    isUp = true;
    await program.start();
  };
  const stop = async (): Promise<void> => {
    if (!isUp) return;
    isUp = false;
    await program.stop();
  };
  await start();
  return {
    stop,
    ...{ house, events, log, secrets: store, dir, authorities },
    ask: (op, params) => client.ask(op, params, 60_000),
    async event(name, is = () => true) {
      const find = () => events.find((e): e is never => e.event === name && is(e as never));
      await until(() => find() !== undefined, `the event ${name}`);
      return find() as never;
    },
    async restart(meanwhile) {
      await program.stop();
      await meanwhile?.();
      events.length = 0;
      await start();
    },
  };
}
