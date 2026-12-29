import type { HomeView } from '../../bots/home-repo.ts';
import { labelsOfRun } from '../../bots/delegation/answer.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { dayIn } from '../../memory/dates.ts';
import type { Clock } from '../../ports.ts';
import type { BlobStore, Store, Tx } from '../../store/index.ts';
import type { ToolContext, ToolResult } from '../../tools/types.ts';
import type { ViewCards } from '../../views/module.ts';
import { ViewRows, readView } from '../../views/store.ts';
import { type TaskRun, taskRunAt, taskRunsOf, writeNote } from '../pick/runs.ts';
import type { TaskJson } from '../schema/types.ts';
import { taskOf } from '../teach/files.ts';
import { type Comparison, currenciesOf, guestText, pickText } from './compare.ts';
import { priceOf } from './offer.ts';
import { type DayRates, keptRates } from './rates.ts';
import { offersOf } from './store.ts';
import { comparisonIn } from './stored.ts';
import { viewOf } from './view.ts';

const DAY_MS = 86_400_000;
/** So many rows of each kind are told to the bot. The owner sees more of them, on the page behind the card. */
const TOLD = 12;

export interface ComparisonParts {
  clock: Clock;
  store: () => Store;
  blobs: () => BlobStore;
  view(r: Reader): HomeView | null;
  /** Null: this daemon has no views, and then the comparison is in words alone. */
  cards(): ViewCards | null;
  rates: Pick<DayRates, 'of'>;
}
interface Made {
  row: TaskRun;
  task: TaskJson;
  comparison: Comparison;
}

/** The comparisons of the runs: made by code from the rows that were read, shown once and then changed where they stand. */
export class Comparisons {
  readonly #p: ComparisonParts;
  readonly #rows: ViewRows;

  constructor(p: ComparisonParts) {
    this.#p = p;
    this.#rows = new ViewRows({ clock: p.clock, blobs: p.blobs });
  }

  #made(r: Reader, rows: readonly TaskRun[]): Made[] {
    return rows.flatMap((row) => {
      const task = taskOf(this.#p.view(r), row.bot, row.task);
      const comparison = task === null ? null : comparisonIn(r, row, task);
      return task === null || comparison === null ? [] : [{ row, task, comparison }];
    });
  }

  /** For the bot, when each place was read or given up. */
  async show(ctx: ToolContext): Promise<ToolResult> {
    const { clock } = this.#p;
    const store = this.#p.store();
    const { today, needs } = store.readTx((r) => ({
      today: dayIn(clock.now(), ownerZone(r)),
      needs: taskRunsOf(r, ctx.runId).flatMap((row) => {
        const currencies = currenciesOf(offersOf(r, row.runId));
        return currencies.length > 1 ? [{ id: row.id, currencies }] : [];
      }),
    }));
    // Only what is held against each other is worked out, so one currency asks no bank.
    const rates =
      needs.length === 0 ? null : await this.#p.rates.of(today, { runId: ctx.runId, signal: ctx.signal });
    return store.tx((t): ToolResult => {
      if (rates !== null)
        for (const { id, currencies } of needs) {
          const row = taskRunAt(t, id);
          if (row === null) continue;
          const look = row.look ?? { used: {}, over: [] };
          writeNote(t, row, { look: { ...look, rates: keptRates(rates, currencies) } });
        }
      const all = this.#made(t, taskRunsOf(t, ctx.runId));
      if (all.length === 0)
        throw new XinuError(
          'not_found',
          'nothing was read yet, so there is nothing to compare. Say which places were not checked, and why',
        );
      const isShown = all.map((x) => this.#draw(t, x)).every(Boolean);
      const told = {
        ...(isShown ? { shown: 'The owner sees all of this on a card. Do not write the table again.' } : {}),
        say: all.map((x) => pickText(x.comparison)).join('\n'),
        rule: 'Code writes `say` above your answer: do not repeat a pick, a price or what was not checked, and name no other winner. Add only what else the owner has to know of a pick, or ask.',
        account: all.flatMap((x) => guestText(x.comparison)).join('\n'),
        groups: all.flatMap(({ comparison: { groups, task } }) =>
          groups.map((g) => ({
            title: g.title,
            rows: g.rows.slice(0, TOLD).map(({ offer }) => ({
              where: task.sources.find((s) => s.id === offer.source)?.label ?? offer.source,
              price: priceOf(offer),
              ...offer.fields,
            })),
            ...(g.rows.length > TOLD ? { more: g.rows.length - TOLD } : {}),
          })),
        ),
      };
      return {
        ...{ origin: 'untrusted', content: [{ type: 'text', text: JSON.stringify(told) }] },
        labels: { ...labelsOfRun(t, readRun(t, ctx.runId)), untrusted: true },
      };
    });
  }

  /** At the end of a run, whatever ended it: what was read is shown, also when the bot did not come to it. */
  over(t: Tx, runId: string): void {
    for (const x of this.#made(t, taskRunsOf(t, runId))) this.#draw(t, x);
  }

  /** The owner has changed a task of this bot: its last comparison is drawn anew from the rows that are there (R-380). */
  redraw(t: Tx, bot: string): void {
    const last = t
      .prepare(
        `SELECT max(rowid) AS n, id FROM task_runs WHERE bot = ? AND created_at > ? AND plan ->> '$.look.view' IS NOT NULL
         GROUP BY task`,
      )
      .all([bot, this.#p.clock.now() - DAY_MS])
      .flatMap((x) => taskRunAt(t, String(x['id'])) ?? []);
    for (const x of this.#made(t, last)) this.#draw(t, x);
  }

  /** One card for a run, put once. False: there are no cards of this kind here. */
  #draw(t: Tx, { row, comparison }: Made): boolean {
    const cards = this.#p.cards();
    if (cards === null) return false;
    const run = readRun(t, row.runId);
    const seen = comparison.groups.flatMap((g) => g.rows.map((x) => x.offer.seenAt));
    const zone = ownerZone(t);
    const timeOf = (at: number): string =>
      Temporal.Instant.fromEpochMilliseconds(at)
        .toZonedDateTimeISO(zone)
        .toPlainDateTime()
        .toString({ smallestUnit: 'minute' });
    const labels = { ...labelsOfRun(t, run), untrusted: true };
    const asOf = seen.reduce((a, b) => Math.min(a, b), this.#p.clock.now());
    const raw = viewOf(comparison, asOf, timeOf);
    const view = t.cleanJson(raw as never, run.threadId) as unknown as typeof raw;
    const look = row.look ?? { used: {}, over: [] };
    const before = look.view === undefined ? null : readView(t, look.view);
    if (before !== null) {
      const { v, id, rev, ...was } = before.whole;
      // Its time alone is no change.
      if (JSON.stringify({ ...was, asOf }) === JSON.stringify({ ...view, asOf })) return true;
      this.#rows.next(t, before, { v, id, ...view, rev: rev + 1 }, { by: 'code', labels, untrusted: true });
      return true;
    }
    const cardId = cards.put(t, {
      ...{ bot: run.bot, space: run.space, threadId: run.threadId, runId: run.id, labels, view },
      fallback: [pickText(comparison), ...guestText(comparison)].filter((x) => x !== '').join('\n'),
    });
    const viewId = t.prepare('SELECT id FROM views WHERE card_id = ?').get([cardId])?.['id'];
    writeNote(t, row, { look: { ...look, ...(typeof viewId === 'string' ? { view: viewId } : {}) } });
    return true;
  }
}
