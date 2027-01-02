import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { HostAnswer, JsonObject, OwnerSigned } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { holdsOf } from '../../src/engine/rows.ts';
import { HostMemory } from './host-memory.ts';
import { until } from './model-lab.ts';
import { samePhone } from './same-phone.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import type { FakeTool } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const BOOTED = { bootTime: Date.now() - 24 * HOUR };

/** Who holds everything back, the owner first, or null. */
export const pausedBy = (d: WholeDaemon): string | null =>
  d.host.store.readTx((r) => holdsOf(r).map((h) => h.holder)).join('+') || null;
export const signedRestart = (d: WholeDaemon, expectedBackAt: number, key = d.phone.approve): OwnerSigned =>
  d.phone.own({ kind: 'restart', expectedBackAt }, key);
/** The owner's "Resume", or "Do not restart it". */
export const goOn = (d: WholeDaemon, only?: 'restart'): Promise<JsonObject> => {
  const authority = d.phone.own({ kind: 'resume', ...(only === undefined ? {} : { only }) });
  return d.phone.change('POST', '/resume', { authority: authority as unknown as JsonObject });
};
export const prepare = async (d: WholeDaemon, authority: unknown, by = d.phone): Promise<HostAnswer> =>
  (await by.change('POST', '/host/restart/prepare', {
    authority: authority as JsonObject,
  })) as unknown as HostAnswer;

export interface Told {
  code: string;
  text: string;
  opens?: JsonObject;
}
export const notices = (d: WholeDaemon, code: string): { state: string; text: string; body: Told }[] =>
  d
    .rows("SELECT state, body FROM cards WHERE kind = 'notice' ORDER BY id")
    .map((c) => ({ state: String(c['state']), body: JSON.parse(String(c['body'])) as Told }))
    .filter((c) => c.body.code === code)
    .map((c) => ({ ...c, text: c.body.text }));
export const tail = (d: WholeDaemon): string => d.lines.slice(-10).join('');

/** Time goes on until the answer is there. */
export async function ends<T>(d: WholeDaemon, what: Promise<T>): Promise<T> {
  let isOver = false;
  const over = what.finally(() => (isOver = true));
  over.catch(() => undefined);
  await until(
    'everything is stopped',
    () => d.host.store.readTx((r) => holdsOf(r)).some((h) => h.holder === 'restart') || isOver,
  );
  await d.waited(31_000);
  return over;
}

/** Xinu Host says how the Mac is fed, and the daemon has done what follows from it. */
export async function feeds(d: WholeDaemon, power: Partial<WholeDaemon['mac']['power']>): Promise<void> {
  Object.assign(d.mac.power, power);
  await d.mac.call('daemon.power_changed', { ...d.mac.power });
}
export const LAPTOP = { onMains: true, hasBattery: true, percent: 80 };

/** The Mac was off, and Xinu Bot starts again on it `awayMs` later. The phone is the same one. */
export async function returns(
  t: TestContext,
  old: WholeDaemon,
  turns: (seen: Seen) => Turn | undefined,
  o: { awayMs: number; restarted: boolean; tools?: FakeTool[]; broken?: string },
): Promise<WholeDaemon> {
  await old.phone.sync();
  await old.stop();
  // What it still said while it ended is of before.
  old.phone.cursor = Number(old.rows('SELECT max(seq) AS n FROM events')[0]?.['n']);
  const memory = HostMemory.from(old.mac.memory.kept());
  const d = await wholeDaemon(t, turns, {
    again: {
      ...{ root: old.root, secrets: Object.fromEntries(old.mac.secrets) },
      mac: { memory, vault: old.mac.vault },
    },
    clockOff: o.awayMs,
    ...(o.restarted ? { bootTime: Date.now() + o.awayMs - MINUTE } : {}),
    ...(o.tools === undefined ? {} : { tools: o.tools }),
    ...(o.broken === undefined ? {} : { broken: o.broken }),
  });
  samePhone(old.phone, d.phone);
  return d;
}

/** Time goes on in small steps until something is so. After a long one the Mac has a moment for its answer. */
export async function passes(d: WholeDaemon, what: string, isSo: () => boolean, step = 1000): Promise<void> {
  const end = performance.now() + 15_000;
  while (!isSo()) {
    if (performance.now() > end) assert.fail(`it never came: ${what} ${tail(d)}`);
    await d.waited(step);
    await new Promise<void>((resolve) =>
      step < MINUTE ? setImmediate(resolve) : systemClock.setTimer(20, resolve),
    );
  }
}
