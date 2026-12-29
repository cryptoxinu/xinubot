import type { InstallationView, OwnerBody, OwnerSigned } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';

const KEY = 'installation_ready';
/** What went out has so long to get its answer. */
const DISPATCH_MS = 30_000;
const LOOK_MS = 500;
/** The backup of a large installation takes a while. The pause ends with it in any case. */
const AWAY_MS = 30 * 60_000;

/** What became of the build that the owner agreed to last (R-254). */
interface Ready extends NonNullable<InstallationView['ready']> {
  digest: string;
  at?: number;
}
type Release = Extract<OwnerBody, { kind: 'release' }>;

export function readyIn(r: Reader): Ready | null {
  const text = metaOf(r, KEY);
  return text === null ? null : (JSON.parse(text) as Ready);
}
const put = (t: Tx, ready: Ready, now: number): void =>
  putMeta(t, KEY, JSON.stringify({ ...ready, at: now }), now);

/** In the transaction that spends the signature. */
export function acceptReady(t: Tx, said: Release, now: number): void {
  if (readyIn(t)?.state === 'saving')
    throw new XinuError('conflict', 'a version is being made ready now', { reason: 'busy' });
  put(t, { version: said.version, digest: said.digest, state: 'saving' }, now);
}

/** A start finds what the last process did not end. The owner agrees once more. */
export function interrupted(t: Tx, now: number): void {
  const ready = readyIn(t);
  if (ready?.state === 'saving') put(t, { ...ready, state: 'failed', reason: 'interrupted' }, now);
}

/** The operator went back from this build. Whoever wants it again agrees again, as what was saved for it is used up. */
export function wentBack(t: Tx, back: { from: string; at: number } | undefined, now: number): void {
  const ready = readyIn(t);
  if (back === undefined || ready?.version !== back.from || (ready.at ?? 0) > back.at) return;
  putMeta(t, KEY, null, now);
}

/**
 * Makes ready for the build: Xinu Host checks the signature and the build itself, then everything pauses for a backup and
 * the copy that a way back needs. Only when all of it worked is the build named to the one who puts it in place.
 */
export async function makeReady(
  h: Host,
  said: Release,
  authority: OwnerSigned,
  changed: () => Promise<void>,
): Promise<void> {
  const { clock, log, store } = h;
  const { version, digest } = said;
  const end = (state: 'ready' | 'failed', reason?: string): void =>
    store.tx((t) =>
      put(t, { version, digest, state, ...(reason === undefined ? {} : { reason }) }, clock.now()),
    );
  try {
    await h.port('helper').call('system.update.agree', { authority });
    await h.port('engine').pause('update', clock.now() + AWAY_MS);
    try {
      await answered(h);
      const backups = h.port('backupService');
      if (backups.running) await backups.idle();
      await backups.run('pre_update');
      await h.port('updates').makeWayBack();
    } finally {
      await h.port('engine').resume('update');
    }
    end('ready');
  } catch (e) {
    const reason = whyOf(e);
    log.error('installation.not_ready', e, { version, reason });
    end('failed', reason);
  }
  await changed();
}

async function answered({ clock, store }: Host): Promise<void> {
  const until = clock.elapsed() + DISPATCH_MS;
  const isOpen = (): boolean =>
    store.readTx((r) => r.prepare("SELECT 1 FROM actions WHERE state = 'dispatched' LIMIT 1").get()) !==
    undefined;
  while (isOpen() && clock.elapsed() < until)
    await new Promise<void>((resolve) => void clock.setTimer(LOOK_MS, resolve));
}

function whyOf(e: unknown): string {
  if (!(e instanceof XinuError)) return 'failed';
  const reason = e.details?.['reason'];
  return typeof reason === 'string' ? reason : e.code;
}
