import { setMeta } from '../bots/home-log.ts';
import type { Reader } from '../engine/rows.ts';
import { findAutomation } from '../scheduler/rows.ts';
import type { Tx } from '../store/index.ts';
import { MANIFEST, manifestText } from './manifest.ts';
import type { SystemParts } from './parts.ts';
import { type SystemId, findSystem, versionsOf } from './rows.ts';

/** Set while a purge has ended and the history of `home/` was not looked through for what it took out. */
const OWED = 'systems_history';
const FILE = /^bots\/([^/]+)\/systems\/([^/]+)\/(.+)$/;
const STEP = /^bots\/([^/]+)\/automations\/(sys-[^/]+)\//;

/** The system that a file of `home/` belongs to. */
export function systemOf(path: string): SystemId | null {
  const [, bot, slug] = FILE.exec(path) ?? [];
  return bot === undefined || slug === undefined ? null : { bot, slug };
}

/** In the transaction in which a purge ends, so that a stop after it loses nothing. */
export function oweHistory(t: Tx, now: number): void {
  const has = t
    .prepare(
      `SELECT 1 AS n FROM home_paths
       WHERE path GLOB 'bots/*/systems/*' OR path GLOB 'bots/*/automations/sys-*' LIMIT 1`,
    )
    .get();
  if (has !== undefined) setMeta(t, OWED, String(now), now);
}
const owedOf = (r: Reader): string | null => {
  const value = r.prepare('SELECT value FROM meta WHERE key = ?').get([OWED])?.['value'];
  return typeof value === 'string' ? value : null;
};

/** Whether a text of the history belongs to a version that is still there, or to a step of one. */
function isKept(r: Reader, path: string, text: string, byHand: boolean): boolean {
  const [, bot = '', slug = '', file = ''] = FILE.exec(path) ?? [];
  if (file !== '') {
    const id = { bot, slug };
    if (findSystem(r, id) === null) return false;
    return (
      byHand ||
      versionsOf(r, id).some(
        ({ draft }) => (file === MANIFEST ? manifestText(draft.system) : draft.files[file]) === text,
      )
    );
  }
  const [, of, step] = STEP.exec(path) ?? [];
  return of === undefined || step === undefined || findAutomation(r, { bot: of, slug: step }) !== null;
}

/**
 * After a purge the history of `home/` holds no code of a version that is gone. The purge itself looks for words of the
 * owner, and code has none of them. It reads the rows for each file, for a system may come while the history is written.
 */
export async function cleanHistory(p: SystemParts): Promise<void> {
  const store = p.store();
  const owed = store.readTx(owedOf);
  if (owed === null) return;
  const keeps = (path: string, text: string, byHand: boolean): boolean =>
    store.readTx((r) => isKept(r, path, text, byHand));
  const done = (t: Tx): void => {
    t.prepare(
      `DELETE FROM home_paths WHERE path GLOB 'bots/*/systems/*' AND NOT EXISTS (
         SELECT 1 FROM systems s WHERE home_paths.path GLOB 'bots/' || s.bot || '/systems/' || s.slug || '/*')`,
    ).run();
    t.prepare(
      `DELETE FROM home_paths WHERE path GLOB 'bots/*/automations/sys-*' AND NOT EXISTS (
         SELECT 1 FROM automations a WHERE home_paths.path GLOB 'bots/' || a.bot || '/automations/' || a.slug || '/*')`,
    ).run();
    // Another purge that has ended meanwhile is looked after by itself.
    if (owedOf(t) === owed) setMeta(t, OWED, null, p.clock.now());
  };
  let isStale = false;
  for await (const { path, text } of p.home().versions()) {
    isStale = !keeps(path, text, false);
    if (isStale) break;
  }
  if (isStale)
    await p.home().rebuildHistory((path, _, text, byHand) => (keeps(path, text, byHand) ? text : null), done);
  else store.tx(done);
}
