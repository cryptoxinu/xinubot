import type { Labels } from '@xinu/proto';
import type { Browser } from '../../browser/service.ts';
import type { HomeView } from '../../bots/home-repo.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { BlobStore, Store, Tx } from '../../store/index.ts';
import { offersOf } from '../compare/store.ts';
import { type TaskRun, taskRunsOf, writeNote, writeReached } from '../pick/runs.ts';
import type { NotChecked, SourceRow } from '../plan-types.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import { type SiteEntry, entryOf, searchLink } from '../sites/list.ts';
import { endTurn, noteRefusal } from '../sites/pace.ts';
import { taskOf } from '../teach/files.ts';
import { stepIds } from '../teach/keep-parts.ts';
import type { AtSite } from '../learned/book.ts';
import type { Trace } from '../learned/build.ts';
import { type Doing, runCard } from './card.ts';
import { type Used, spelt } from './planned.ts';

/** So many places of a run are in work at once, and each for so long, without the time that it waits for the owner. */
export const AT_ONCE = 2;
export const SOURCE_MS = 3 * 60_000;
export type SiteSource = TaskSource & { origin: string };

export interface DeskParts {
  clock: Clock;
  store(): Store;
  blobs(): BlobStore;
  browser(): Browser;
  view(r: Reader): HomeView | null;
  labels(r: Reader, runId: string): Labels;
  sites: readonly SiteEntry[];
  /** Whether the learned steps of a place want somebody to look at them. */
  needsLook(r: Reader, at: AtSite): boolean;
  failed(what: string, e: unknown): void;
}
/** A place that a run looks at now. */
export interface Work {
  runId: string;
  source: SiteSource;
  tab: OpenTab | null;
  doing: Doing;
  /** What the owner was asked for there, and until when it waits. */
  waits?: { needs: 'sign_in' | 'challenge'; cardId: string; until: number };
  used: Used[];
  /** What its page said last, and what it said before the search. */
  seen: string[];
  before: string[];
  /** What was done there, for code to learn the way. Null: a part of it is no step (rule 83). */
  trace: Trace[] | null;
  /** The learned steps were taken there, which happens once. */
  isTaken?: true;
  /** What the run had cost when they led nowhere. */
  missedAt?: number;
  timer: { cancel(): void } | null;
}
export interface TaskAt {
  row: TaskRun;
  task: TaskJson;
}
const isSite = (s: TaskSource): s is SiteSource => s.origin !== undefined;
const plain = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** The places at work, for each run. What outlives this process is in the row of the run. */
export class Desk {
  readonly #p: DeskParts;
  readonly #work = new Map<string, Work[]>();

  /** Places of a run that were searched with a code of the owner, whatever the site made of it. */
  readonly #coded = new Map<string, Set<string>>();

  constructor(p: DeskParts) {
    this.#p = p;
  }
  of(runId: string): readonly Work[] {
    return this.#work.get(runId) ?? [];
  }
  find(runId: string, source: string): Work | undefined {
    return this.of(runId).find((w) => w.source.id === source);
  }

  searchedWithCode(runId: string, source: string): void {
    this.#coded.set(runId, new Set([...(this.#coded.get(runId) ?? []), source]));
  }
  wasSearchedWithCode = (runId: string, source: string): boolean =>
    this.#coded.get(runId)?.has(source) === true;

  /** The task of a run and one of its places, by its id or by what the owner calls it. */
  at(r: Reader, runId: string, name?: string): TaskAt & { source: SiteSource | null } {
    const all = taskRunsOf(r, runId).flatMap((row): TaskAt[] => {
      const task = taskOf(this.#p.view(r), row.bot, row.task);
      return task === null ? [] : [{ row, task }];
    });
    const [first] = all;
    if (first === undefined)
      throw new XinuError(
        'not_found',
        'this run works on no task that the owner taught: load its skill first',
      );
    if (name === undefined) return { ...first, source: null };
    for (const x of all) {
      const source = x.task.sources.find((s) => s.id === name || plain(s.label) === plain(name));
      if (source === undefined) continue;
      if (!isSite(source))
        throw new XinuError('invalid_argument', `${source.label} is no site: use its own tool for it`);
      return { ...x, source };
    }
    const names = all.flatMap((x) => x.task.sources.filter(isSite).map((s) => s.label));
    throw new XinuError('invalid_argument', `that is no place of the task. Its places: ${names.join(', ')}`);
  }

  begin(runId: string, source: SiteSource, doing: Doing): Work {
    const nothing = { tab: null, used: [], seen: [], before: [], trace: [], timer: null };
    const w: Work = { runId, source, doing, ...nothing };
    this.#work.set(runId, [...this.of(runId), w]);
    this.#arm(w);
    return w;
  }
  /** Its three minutes stand still while the owner is asked for something, there or anywhere in the run. */
  #arm(w: Work): void {
    w.timer?.cancel();
    w.timer = this.#p.clock.setTimer(SOURCE_MS, () => {
      try {
        if (!this.of(w.runId).includes(w)) return;
        const waits = this.#p.store().readTx((r) => readRun(r, w.runId).state !== 'running');
        if (waits || w.waits !== undefined || w.doing.is === 'waiting') this.#arm(w);
        else this.end(w, 'timed_out');
      } catch (e) {
        this.#p.failed('tasks.lookup_timer', e);
      }
    });
  }
  now(w: Work, doing: Doing): void {
    // The time that it waited does not count.
    if (w.doing.is !== 'looking' && doing.is === 'looking') this.#arm(w);
    w.doing = doing;
    this.draw(w.runId);
  }

  /** The place is done, by its rows or with why it has none. `isOver`: nothing opens it again in this run. */
  end(w: Work, why?: NotChecked, isOver = false): void {
    w.timer?.cancel();
    this.#work.set(
      w.runId,
      this.of(w.runId).filter((x) => x !== w),
    );
    if (w.tab !== null)
      void this.#p
        .browser()
        .drop(w.tab)
        .catch((e: unknown) => {
          this.#p.failed('tasks.lookup_tab', e);
        });
    this.#p.store().tx((t) => {
      endTurn(t, w.source.origin, { runId: w.runId, now: this.#p.clock.now() });
      this.note(t, w.runId, w.source, { ...(why === undefined ? {} : { why }), used: w.used, isOver });
    });
  }
  /** Writes down how it stands with a place, and draws the card. True: this site has refused so often that it is said. */
  note(
    t: Tx,
    runId: string,
    source: SiteSource,
    o: { why?: NotChecked; used?: readonly Used[]; isOver?: boolean; isRefusal?: boolean },
  ): boolean {
    const { row, task } = this.at(t, runId, source.id);
    const rows = offersOf(t, row.runId).filter((x) => x.source === source.id).length;
    const reached = row.reached ?? { steps: [], sources: [] };
    const { why } = o;
    const now: SourceRow =
      rows > 0
        ? { id: source.id, state: 'read', rows }
        : why === undefined
          ? { id: source.id, state: 'searching', rows }
          : { id: source.id, state: why === 'blocked' ? 'blocked' : 'not_checked', why, rows };
    const ids = stepIds(task.steps);
    const mine = new Set(task.steps.flatMap((s, i) => (s.source === source.id ? (ids[i] ?? []) : [])));
    writeReached(t, row, {
      ...reached,
      sources: [...reached.sources.filter((s) => s.id !== source.id), now],
      // A page that was opened and gave nothing has done no step.
      steps:
        rows > 0 || why === undefined
          ? reached.steps
          : [
              ...reached.steps.filter((s) => !mine.has(s.id)),
              ...[...mine].map((id) => ({ id, state: 'closed' as const, why })),
            ],
    });
    const look = row.look ?? { used: {}, over: [] };
    const isOver = o.isOver === true && !look.over.includes(source.id);
    writeNote(t, row, {
      look: {
        ...look,
        used: rows > 0 && o.used !== undefined ? { ...look.used, [source.id]: [...o.used] } : look.used,
        over: isOver ? [...look.over, source.id] : look.over,
      },
    });
    this.#draw(t, runId);
    return o.isRefusal === true && noteRefusal(t, source.origin, { runId, now: this.#p.clock.now() });
  }

  draw(runId: string): void {
    this.#p.store().tx((t) => {
      this.#draw(t, runId);
    });
  }
  /** One card from the first place to the end, put right where it stands. */
  #draw(t: Tx, runId: string): void {
    const { row, task } = this.at(t, runId);
    const offers = offersOf(t, row.runId);
    const value = (input: string): string | null => {
      const [name = '', part, as] = input.split('.');
      const i = row.inputs.find((x) => x.name === name);
      return i === undefined ? null : spelt(i.value, part as Used['part'], as as Used['as']);
    };
    const body = runCard(task, row, {
      doing: new Map(this.of(runId).map((w) => [w.source.id, w.doing])),
      rows: new Map(
        [...Map.groupBy(offers, (o) => o.source)].map(([id, of]) => [
          id,
          {
            ...{ n: of.length, kind: of[0]?.kind ?? '', isGuest: of.some((o) => o.account === null) },
            code: (['no', 'unknown', 'yes'] as const).find((c) => of.some((o) => o.code === c)),
          },
        ]),
      ),
      odd: new Set(
        task.sources
          .filter(isSite)
          .flatMap((source) => (this.#p.needsLook(t, { row, task, source }) ? [source.id] : [])),
      ),
      links: new Map(
        task.sources.filter(isSite).flatMap((s) => {
          const entry = entryOf(this.#p.sites, s.origin);
          return entry === null ? [] : [[s.id, searchLink(entry, value)] as const];
        }),
      ),
    });
    const look = row.look ?? { used: {}, over: [] };
    if (look.card !== undefined) {
      const was = t.prepare('SELECT body FROM cards WHERE id = ?').get([look.card])?.['body'];
      if (was !== undefined && String(was) !== JSON.stringify(body)) t.updateCard(look.card, { body });
      return;
    }
    const { threadId } = readRun(t, runId);
    const card = t.putCard({
      ...{ kind: 'progress', threadId, runId, createdBy: 'bot', body },
      labels: this.#p.labels(t, runId),
    });
    writeNote(t, row, { look: { ...look, card } });
  }

  /** The run is over: what was still open there is, too. In the transaction of that end. */
  over(t: Tx, runId: string): void {
    const left = this.of(runId);
    this.#work.delete(runId);
    this.#coded.delete(runId);
    for (const w of left) {
      w.timer?.cancel();
      endTurn(t, w.source.origin, { runId, now: this.#p.clock.now() });
      this.note(t, runId, w.source, {
        why: w.waits === undefined ? 'no_answer' : w.waits.needs === 'sign_in' ? 'sign_in' : 'blocked',
        used: w.used,
      });
    }
  }
  /** Whether a site sent the browser away in this run, so that no way leads there any more (rule 61). */
  isOver(r: Reader, runId: string, origin: string): boolean {
    return taskRunsOf(r, runId).some((row) => {
      const task = taskOf(this.#p.view(r), row.bot, row.task);
      return (row.look?.over ?? []).some((id) => {
        const at = task?.sources.find((s) => s.id === id)?.origin;
        return at !== undefined && siteKey(at) === siteKey(origin);
      });
    });
  }
  stop(): void {
    for (const all of this.#work.values()) for (const w of all) w.timer?.cancel();
  }
}
