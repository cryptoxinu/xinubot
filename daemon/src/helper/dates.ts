import type { DateRow, JsonObject, Labels } from '@xinu/proto';
import { noticeThread } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Store } from '../store/index.ts';
import type { Dates } from './ports.ts';

/** How long before a date the owner hears of it. */
export const NOTICE_MS = 14 * 24 * 60 * 60 * 1000;
const META_KEY = 'dates_noticed';
const LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

export class DateList implements Dates {
  readonly #sources = new Map<string, () => DateRow[]>();
  readonly #log: Logger;
  #open = true;

  constructor(log: Logger) {
    this.#log = log;
  }

  register(source: string, read: () => DateRow[]): void {
    if (!this.#open) throw new XinuError('conflict', `the dates of ${source} came after the list had closed`);
    if (this.#sources.has(source))
      throw new XinuError('conflict', `the dates of ${source} are there already`);
    this.#sources.set(source, read);
  }

  close(): void {
    this.#open = false;
  }

  read(): { rows: DateRow[]; notKnown: string[] } {
    const rows: DateRow[] = [];
    const notKnown: string[] = [];
    for (const [source, read] of this.#sources) {
      try {
        rows.push(...read());
      } catch (e) {
        this.#log.error('dates.source', e, { source });
        notKnown.push(source);
      }
    }
    return { rows: rows.sort((a, b) => a.at - b.at), notKnown };
  }
}

const nameOf = (r: DateRow): string => JSON.stringify([r.kind, r.name]);

/** Comes every month and asks nothing of the owner: it stands in the list, and no notice is made of it. */
const QUIET: ReadonlySet<string> = new Set(['relay_bill']);

/** Raises one notice for each date that is near. One that moved is a new date and is announced again. */
export function raiseNotices(o: { store: Store; dates: Dates; now: number }): number {
  const { rows } = o.dates.read();
  return o.store.tx((t) => {
    const stored = t.prepare('SELECT value FROM meta WHERE key = ?').get([META_KEY])?.['value'];
    const before = (typeof stored === 'string' ? JSON.parse(stored) : {}) as Record<string, number>;
    const due = rows.filter(
      (r) => !QUIET.has(r.kind) && r.at - NOTICE_MS <= o.now && before[nameOf(r)] !== r.at,
    );
    if (due.length === 0) return 0;
    const thread = noticeThread(t);
    if (thread === null) return 0;
    for (const r of due) {
      const days = Math.max(0, Math.ceil((r.at - o.now) / (24 * 60 * 60 * 1000)));
      const when = r.at <= o.now ? 'has passed' : `is in ${days} ${days === 1 ? 'day' : 'days'}`;
      t.putCard({
        ...{ threadId: thread, createdBy: 'engine', labels: LABELS, kind: 'notice' },
        body: { code: 'date_near', text: `${r.name}: the date ${when}. ${r.action}`, actions: ['ack'] },
      });
    }
    const now: JsonObject = { ...before, ...Object.fromEntries(due.map((r) => [nameOf(r), r.at])) };
    t.prepare(
      'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ).run([META_KEY, JSON.stringify(now), o.now]);
    return due.length;
  });
}
