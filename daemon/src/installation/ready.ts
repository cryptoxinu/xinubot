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
  commit?: string;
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
  put(t, { version: said.version, digest: said.digest, commit: said.commit, state: 'saving' }, now);
}

/** An inconclusive read blocks placement, never consumes another signature. */
function unavailable(e: unknown): boolean {
  return !['approval_mismatch', 'withdrawn', 'wrong_digest', 'no_provenance', 'no_copy'].includes(whyOf(e));
}

/** Repeat the live check when the operator asks to place. A late answer cannot revive a superseded approval. */
export async function checkedReady(h: Host, digest: string, changed: (t: Tx) => void): Promise<boolean> {
  const ready = h.store.readTx(readyIn);
  if (ready?.state !== 'ready' || ready.digest !== digest) return false;
  const same = (r: Reader): boolean => {
    const now = readyIn(r);
    return now?.state === 'ready' && now.digest === digest && now.at === ready.at;
  };
  try {
    await h.port('updates').confirmForOperator(ready, true);
  } catch (e) {
    h.log.error('installation.check', e, { version: ready.version });
    h.store.tx((t) => {
      if (!same(t)) return;
      if (unavailable(e)) {
        if (ready.reason === 'not_reached') return;
        putMeta(t, KEY, JSON.stringify({ ...ready, reason: 'not_reached' }), h.clock.now());
      } else put(t, { ...ready, state: 'failed', reason: whyOf(e) }, h.clock.now());
      changed(t);
    });
    return false;
  }
  return h.store.tx((t) => {
    if (!same(t)) return false;
    if (ready.reason !== undefined) {
      const confirmed = { ...ready };
      delete confirmed.reason;
      putMeta(t, KEY, JSON.stringify(confirmed), h.clock.now());
      changed(t);
    }
    return true;
  });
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
      put(
        t,
        { version, digest, commit: said.commit, state, ...(reason === undefined ? {} : { reason }) },
        clock.now(),
      ),
    );
  try {
    await h.port('helper').call('system.update.agree', { authority });
    try {
      await h.port('updates').confirmForOperator(said, false);
    } catch (e) {
      if (!unavailable(e)) throw e;
      // The signature is valid. Finish the local backup, then wait for the live check in report().
      log.error('installation.waiting', e, { version });
    }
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
    // report() checks the offer and snapshot again before it may name this build.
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
