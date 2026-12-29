import { join } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import type { Clock } from '../../ports.ts';
import { NONE } from '../../tools/labels.ts';
import { readWhole, sha256 } from '../../tools/files/hash.ts';
import type { Trigger } from '../automation.ts';
import type { Parts } from '../parts.ts';
import { FolderEars, type WatchFolder, watchFolder } from './folder-ears.ts';
import type { Looked, OwnPlaces } from './places.ts';
import type { FoundFiring, TriggerSource, Watch } from './port.ts';
import { placeOf, placesOf } from './rows.ts';

type FileTrigger = Extract<Trigger, { kind: 'file' }>;
interface Change {
  name: string;
  change: 'new' | 'changed' | 'gone';
}
interface Was {
  warned?: boolean;

  /** How often it has fired, so that a file that goes and comes back as it was fires again. */
  n: number;
  /** Since when nothing has fired. */
  since: number;
  entries: Record<string, string>;
  /** Something has changed: how it was when somebody looked last, and when that was. */
  seen?: string;
  at?: number;
}

/** While somebody still writes, it is not done. */
const QUIET_MS = 2000;
/** What the system does not tell of, as on a disk in the network, is found so. */
const EVERY_MINUTES = 5;
const SAID = 50;
/** The clock of a disk is coarse, and a command ends after its last word. */
const NEAR_MS = 1000;

/** A file, or what lies directly in a folder (rule 38). */
export class FileSource implements TriggerSource<FileTrigger> {
  readonly #p: Pick<Parts, 'store'> & { clock: Clock; places: OwnPlaces; tell: () => void };
  readonly #ears: FolderEars;

  constructor(
    p: Pick<Parts, 'store'> & { clock: Clock; places: OwnPlaces; tell: () => void },
    watch: WatchFolder = watchFolder,
  ) {
    this.#p = p;
    const isWanted = (place: string): boolean =>
      p
        .store()
        .readTx((r) => placesOf(r, 'file'))
        .includes(place);
    this.#ears = new FolderEars({ clock: p.clock, tell: p.tell, isWanted, watch });
  }

  close(): void {
    this.#ears.close();
  }

  everyMinutes(): number {
    return EVERY_MINUTES;
  }
  check(_: Reader, w: Watch<FileTrigger>): void {
    this.#p.places.real(w.space, w.trigger.path);
  }
  nextAt(_: Watch<FileTrigger>, state: Json): number | null {
    const { at } = state as unknown as Was;
    return at === undefined ? null : at + QUIET_MS;
  }

  async poll(w: Watch<FileTrigger>, state: Json | null) {
    const { clock, places } = this.#p;
    let found = await places.look(w.space, w.trigger.path);
    // Looked at once more when somebody listens there, so that nothing falls between the two.
    if (!found.hosted && this.#ears.follow(placeOf(w), found.folder))
      found = await places.look(w.space, w.trigger.path);
    const now = clock.now();
    const was = state as unknown as Was | null;
    const answer = (firings: FoundFiring[], next: Was) => ({
      firings,
      state: { ...next, warned: was?.warned || !!found.truncated } as unknown as Json,
      ...(found.truncated && !was?.warned
        ? { tells: ['I can watch only the first 5,000 items in this folder. The routine will keep running.'] }
        : {}),
    });
    const { entries } = found;
    if (was === null) return answer([], { n: 0, since: now, entries });
    const { n, since, seen, at = now } = was;
    const mark = digestOf(entries);
    if (mark === digestOf(was.entries)) return answer([], { n, since, entries });
    if (seen !== mark) return answer([], { n, since, entries: was.entries, seen: mark, at: now });
    if (Math.abs(now - at) < QUIET_MS) return answer([], was);
    const by = Map.groupBy(
      await this.#behind(
        w,
        found,
        changesIn(was.entries, entries).filter((c) => !found.truncated || c.change !== 'gone'),
        { since, at },
      ),
      (c) => c.run,
    );
    const key = `f:${sha256Hex(found.real).slice(0, 16)}:${mark.slice(0, 16)}:${n + 1}`;
    return answer(
      [...by].map(([run, changes], i) => ({
        ...{ key: i === 0 ? key : `${key}:${i}`, event: eventOf(found, changes), labels: NONE },
        ...(run === null ? {} : { byRun: run }),
      })),
      { n: n + 1, since: now, entries },
    );
  }

  /** Each change with the run of ours that made it, so that nobody is started by their own work. */
  async #behind(
    w: Watch,
    { folder, entries }: Looked,
    changes: readonly Change[],
    { since, at }: { since: number; at: number },
  ) {
    const all: (Change & { run: string | null })[] = [];
    for (const c of changes) {
      const path = join(folder, c.name);
      // When it was written; of what is gone only when somebody saw that.
      const when = Number(entries[c.name]?.split(':')[1] ?? at);
      const found = this.#p.store().readTx((r) => keptBy(r, path, since) ?? commandAt(r, w.space, when));
      const isOurs = found === null || c.change === 'gone' || (await stillAs(path, found.digest));
      all.push({ ...c, run: found !== null && isOurs ? found.run : null });
    }
    return all;
  }
}

const digestOf = (entries: Was['entries']): string => sha256Hex(canonicalJson(entries));
function changesIn(before: Was['entries'], now: Was['entries']): Change[] {
  const names = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort();
  return names.flatMap((name) => {
    const [was, is] = [before[name], now[name]];
    if (was === is) return [];
    return [{ name, change: was === undefined ? 'new' : is === undefined ? 'gone' : 'changed' } as const];
  });
}
const eventOf = ({ folder }: Looked, changes: readonly Change[]): JsonObject => ({
  folder,
  changes: changes.slice(0, SAID).map(({ name, change }) => ({ name, change })),
  count: changes.length,
});

/** What the file tools wrote or moved there since then, and did not take back. */
function keptBy(r: Reader, path: string, since: number): { run: string; digest: string | null } | null {
  const row = r
    .prepare(
      `SELECT run_id, kind, new_digest FROM kept_files
       WHERE (path = ?1 OR moved_to = ?1) AND created_at >= ?2 AND state IN ('kept', 'written', 'crossed')
       ORDER BY id DESC LIMIT 1`,
    )
    .get([path, since]);
  if (row === undefined) return null;
  return { run: String(row['run_id']), digest: row['kind'] === 'change' ? String(row['new_digest']) : null };
}
/** A command writes without a word to us, so what changed while one was at work in this space counts as its doing. */
function commandAt(r: Reader, space: string, at: number): { run: string; digest: null } | null {
  const row = r
    .prepare(
      `SELECT s.run_id FROM steps s JOIN runs x ON x.id = s.run_id
       WHERE s.tool = 'shell' AND x.space = ? AND s.started_at <= ? AND (s.ended_at IS NULL OR s.ended_at >= ?)
       ORDER BY s.id DESC LIMIT 1`,
    )
    .get([space, at, at - NEAR_MS]);
  return row === undefined ? null : { run: String(row['run_id']), digest: null };
}
/** The owner may have changed it after the bot did. */
async function stillAs(path: string, digest: string | null): Promise<boolean> {
  if (digest === null) return true;
  try {
    return sha256((await readWhole(path)).data) === digest;
  } catch {
    return true;
  }
}
