import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { CardRecord } from '@xinu/proto';
import type { DaemonProcess } from './daemon-process.ts';
import { sameInternet } from './mail-daemon.ts';
import type { SlackDaemon } from './slack-daemon.ts';

/**
 * Starts the daemon of `x` again as a program of its own, which a test can kill at a point. One process holds one daemon
 * at a time, so that programs of several tests can run side by side only after this.
 */
export async function programsOf({
  d,
  web,
}: SlackDaemon): Promise<(killedAt?: string) => Promise<DaemonProcess>> {
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  const env = sameInternet(web, folder);
  await d.phone.snapshot();
  await d.stop();
  return (killedAt) =>
    d.asProcess({ ...env, ...(killedAt === undefined ? {} : { XINU_FAULT: `${killedAt}:1` }) });
}
/** It ends as it does when the Mac is shut down. Only then can `rows` read what it held. */
export async function ends(p: DaemonProcess): Promise<void> {
  p.child.kill('SIGTERM');
  assert.equal((await p.ended).code, 0, p.lines().slice(-5).join('\n'));
}

/**
 * Waits until it was killed at its point while it did what it was asked, whose answer may be lost with it. Where it never
 * comes by, this fails and says what it answered.
 */
export async function diesAt(p: DaemonProcess, point: string, asked: Promise<unknown>): Promise<void> {
  let answer = 'nothing yet';
  asked.then(
    (said) => (answer = `yes: ${JSON.stringify(said)}`),
    (e: unknown) => (answer = `no: ${String(e)}`),
  );
  const over = new AbortController();
  const lines = (): string =>
    p
      .lines()
      .filter((l) => !l.includes('"module.ready"'))
      .slice(-12)
      .join('\n');
  const never = wait(60_000, undefined, { signal: over.signal }).then(
    () => assert.fail(`it never came to ${point}. It answered ${answer}\n${lines()}`),
    () => undefined,
  );
  try {
    await Promise.race([p.ended, never]);
  } finally {
    over.abort();
  }
  assert.equal((await p.ended).signal, 'SIGKILL', point);
}

/**
 * Lets every one of these come to its end before it fails for any of them. A test that is over while one still works would
 * leave the daemons that this one starts afterwards.
 */
export async function allOf(work: Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(work)).flatMap((w) =>
    w.status === 'rejected' ? [w.reason as unknown] : [],
  );
  if (failed.length > 0) throw new AggregateError(failed, failed.map(String).join('\n\n'));
}

/** The cards of this kind as the phone has them, each in its last state. */
export function cardsOnPhone<K extends CardRecord['kind']>(
  { d: { phone } }: Pick<SlackDaemon, 'd'>,
  kind: K,
): Extract<CardRecord, { kind: K }>[] {
  const last = new Map<string, CardRecord>();
  for (const { payload } of phone.applied() as unknown as { payload: { card?: CardRecord } }[])
    if (payload.card?.kind === kind) last.set(payload.card.id, payload.card);
  return [...last.values()] as Extract<CardRecord, { kind: K }>[];
}
/** Waits until the phone has a card of this kind for which `fits` holds, and gives it. */
export async function cardOnPhone<K extends CardRecord['kind']>(
  x: Pick<SlackDaemon, 'd'>,
  kind: K,
  what: string,
  fits: (card: Extract<CardRecord, { kind: K }>) => boolean,
): Promise<Extract<CardRecord, { kind: K }>> {
  for (const end = performance.now() + 90_000; performance.now() < end; await wait(50)) {
    await x.d.phone.sync();
    const card = cardsOnPhone(x, kind).find(fits);
    if (card !== undefined) return card;
  }
  return assert.fail(`the phone never showed ${what}: ${JSON.stringify(cardsOnPhone(x, kind)).slice(-1500)}`);
}
