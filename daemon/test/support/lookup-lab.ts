import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { HomeView } from '../../src/bots/home-repo.ts';
import type { SiteChoice } from '../../src/browser/new-site.ts';
import type { Browser } from '../../src/browser/service.ts';
import type { OpenTab } from '../../src/browser/tabs.ts';
import type { Snapshot } from '../../src/browser/types.ts';
import { XinuError } from '../../src/errors.ts';
import { Comparisons } from '../../src/tasks/compare/make.ts';
import { pickText } from '../../src/tasks/compare/compare.ts';
import { comparisonIn } from '../../src/tasks/compare/stored.ts';
import { Desk } from '../../src/tasks/lookup/desk.ts';
import { lookupTool } from '../../src/tasks/lookup/tool.ts';
import { reopen, taskRunsOf } from '../../src/tasks/pick/runs.ts';
import type { TaskJson, TaskSource } from '../../src/tasks/schema/types.ts';
import { textOf } from '../../src/tasks/teach/files.ts';
import { NONE } from '../../src/tools/labels.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { settle } from './fake-clock.ts';
import { finished } from './finished-run.ts';
import { tempStore } from './temp-store.ts';

/** What a site answers whoever opens it. */
export type Answer = Partial<Snapshot> | XinuError;
export const pageOf = (...lines: string[]): Partial<Snapshot> => ({
  outline: ['list', ...lines.flatMap((s) => ['  listitem', `    text: ${s}`])].join('\n'),
});

/**
 * The lookup of a taught task on a store of its own, with a browser that is played: which site answers what, and what the
 * owner does, a test says. What a real Chrome does with real pages is for `places.chrome.test.ts`.
 */
export function lookupLab(t: TestContext, o: { sources: TaskSource[]; steps: [string, string][] }) {
  const { store, newId, blobs, clock } = tempStore(t);
  const task: TaskJson = {
    ...{
      v: 1,
      id: newId('tsk').toLowerCase().replace('_', '-'),
      name: 'trip-search',
      title: 'Trip search',
      when: 'When I name a place',
    },
    ...{ notFor: [], inputs: [], sources: o.sources, exact: false, rules: [], madeBy: 'owner' },
    steps: o.steps.map(([source, text], i) => ({ n: i + 1, text, source, from: [] })),
    ...{ result: { form: 'comparison' }, taughtAt: '2027-01-01T00:00:00Z' },
  };
  const files = new Map([
    ['bots/primary/skills/trip-search/task.json', JSON.stringify(task)],
    ['bots/primary/skills/trip-search/SKILL.md', textOf(task, 'personal')],
  ]);
  const view: HomeView = {
    commit: 'c1',
    read: (path) => files.get(path) ?? null,
    list: (folder) => [...files.keys()].filter((p) => p.startsWith(folder)),
    files: () => new Map(),
  };

  /** By host: what a site answers without an account, and with one. */
  const guests = new Map<string, () => Answer>();
  const members = new Map<string, () => Answer>();
  const visits: string[] = [];
  const waiting = new Map<string, { cardId: string; tab: OpenTab }>();
  const ends = new Map<string, string>();
  const cards: { is: string; at: string }[] = [];
  let choice: () => SiteChoice = () => null;
  const tabs = new Map<string, OpenTab>();
  const shows = (tab: OpenTab): Snapshot => {
    const at = tab.as === 'public' ? guests : members;
    const answer = at.get(URL.parse(tab.address)?.host ?? '')?.() ?? pageOf();
    if (answer instanceof XinuError) throw answer;
    const plain = { tab: tab.id, url: tab.address, title: '', outline: '', truncated: false };
    return { snapshotId: 's1', ...plain, ...answer };
  };
  const asks = (tab: OpenTab, is: string): { cardId: string; until: number } => {
    const cardId = newId('crd');
    waiting.set(tab.id, { cardId, tab });
    cards.push({ is, at: URL.parse(tab.address)?.host ?? '' });
    return { cardId, until: clock.now() + 24 * 3_600_000 };
  };
  const played = {
    tabs: {
      get: (id: string) => tabs.get(id),
      view: (tab: OpenTab) => tab,
    },
    line: () => null,
    labelsOf: () => NONE,
    take: ({ runId, as }: { runId: string; as: OpenTab['as'] }) => {
      const tab = { id: newId('lse'), runId, as, address: '' } as OpenTab;
      tabs.set(tab.id, tab);
      return Promise.resolve(tab);
    },
    drop: (tab: OpenTab) => Promise.resolve(void tabs.delete(tab.id)),
    visit: (tab: OpenTab, url: string) =>
      Promise.try(() => {
        tab.address = url;
        visits.push(`${tab.as === 'public' ? 'guest' : 'member'} ${URL.parse(url)?.host ?? ''}`);
        return shows(tab);
      }),
    look: (tab: OpenTab) => Promise.try(() => shows(tab)),
    form: () => Promise.resolve({}),
    capture: ({ address }: OpenTab) =>
      Promise.resolve(
        store.tx((tx) =>
          blobs.putIn(tx, new TextEncoder().encode(address), {
            ...{ mediaType: 'application/pdf', origin: 'untrusted', labels: NONE },
          }),
        ),
      ),
    chooseSite: () => choice(),
    siteFor: (account: string) => ({ account }),
    doorOver: () => Promise.resolve(),
    isSignedIn: () => Promise.resolve(false),
    signedIn: () => Promise.resolve(),
    byOwner: (tab: OpenTab) => Promise.resolve(asks(tab, 'challenge')),
    bySignIn: (tab: OpenTab) => {
      const at = o.sources.find(
        (s) => s.origin !== undefined && members.has(URL.parse(s.origin)?.host ?? ''),
      );
      tab.address = `${at?.origin ?? ''}/`;
      return Promise.resolve(asks(tab, 'sign_in'));
    },
    challenges: {
      isWaiting: (tab: string) => waiting.has(tab),
      look: () => Promise.resolve(false),
      endOf: (cardId: string) => ends.get(cardId) ?? null,
    },
  };
  const parts = { clock, store: () => store, blobs: () => blobs, view: () => view };
  const desk = new Desk({
    ...{ ...parts, sites: [], labels: () => NONE },
    browser: () => played as unknown as Browser,
    failed: (what, e) => {
      throw new Error(what, { cause: e });
    },
  });
  const comparisons = new Comparisons({
    ...parts,
    cards: () => null,
    rates: { of: () => Promise.resolve(null) },
  });
  const tool = lookupTool({
    ...{ ...parts, newId, desk, sites: [], comparisons },
    browser: () => played as unknown as Browser,
  });

  const run = (attended = true): string =>
    store.tx((tx) => {
      const id = finished(newId, tx, { bot: 'primary', state: 'running' });
      tx.prepare('UPDATE runs SET ended_at = NULL, attended = ? WHERE id = ?').run([attended ? 1 : 0, id]);
      tx.prepare(
        "INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at) VALUES (?, ?, 'primary', ?, '', 1, ?, ?)",
      ).run([newId('trn'), id, task.id, '{"inputs":[],"missing":[],"steps":[],"sources":[]}', clock.now()]);
      return id;
    });
  const context = (runId: string): ToolContext => {
    const { signal } = new AbortController();
    const row = store.readTx((r) =>
      r.prepare('SELECT thread_id, attended FROM runs WHERE id = ?').get([runId]),
    );
    return {
      ...{ runId, stepId: newId('stp'), threadId: String(row?.['thread_id']), bot: 'primary' },
      ...{ space: 'personal', attended: row?.['attended'] === 1, signal, stopping: signal, clock, blobs },
      progress: () => undefined,
      commit: (fn: never) => fn,
    } as unknown as ToolContext;
  };
  /** Waits for nothing that is not the clock's: the courtesy between two looks passes at once. */
  const done = async <T>(work: Promise<T>): Promise<T> => {
    let isOver = false;
    const end = work.finally(() => (isOver = true));
    end.catch(() => undefined);
    for (let i = 0; i < 20 && !isOver; i++) {
      await settle();
      if (!isOver) await clock.advance(1_000);
    }
    return end;
  };
  return {
    ...{ store, clock, newId, blobs, desk, task, run, visits, cards, guests, members, comparisons },
    chooses: (fn: () => SiteChoice) => (choice = fn),
    does: (runId: string, op: string, args: JsonObject): Promise<ToolResult> =>
      done(Promise.resolve(tool.run(op, args, context(runId)))),
    /** Somebody was signed in there, as far as anybody knows. */
    isSignedIn: (account: string): void =>
      store.tx(
        (tx) =>
          void tx
            .prepare(
              "INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at) VALUES (?, 'personal', 'site', 'Larkwing', 'ok', 0, 1, 1, 1, '{}', 1)",
            )
            .run([account]),
      ),
    /** The owner has done what the card asks for, or its time is over. */
    ownerDid(end: 'solved' | 'expired' = 'solved'): void {
      for (const { cardId } of waiting.values()) ends.set(cardId, end);
      waiting.clear();
    },
    goesOn: (runId: string): void =>
      store.tx((tx) => {
        for (const x of taskRunsOf(tx, runId)) reopen(tx, x, true);
      }),
    /** What stands on the line of each place. */
    lines: (runId: string): Record<string, string> => {
      const body = store.readTx((r) =>
        r.prepare("SELECT body FROM cards WHERE run_id = ? AND kind = 'progress'").get([runId]),
      )?.['body'];
      const { steps = [] } = JSON.parse(String(body ?? '{}')) as {
        steps?: { label: string; note: string }[];
      };
      return Object.fromEntries(steps.map((s) => [s.label, s.note]));
    },
    said: (runId: string): string =>
      store.readTx((r) => {
        const [row] = taskRunsOf(r, runId);
        const c = row === undefined ? null : comparisonIn(r, row, task);
        return c === null ? '' : pickText(c);
      }),
  };
}
