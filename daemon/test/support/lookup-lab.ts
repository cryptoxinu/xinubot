import assert from 'node:assert/strict';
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
import { NO_STEPS } from '../../src/tasks/learned/book.ts';
import { Desk } from '../../src/tasks/lookup/desk.ts';
import { lookupTool } from '../../src/tasks/lookup/tool.ts';
import { reopen, taskRunsOf, writeNote } from '../../src/tasks/pick/runs.ts';
import type { Used } from '../../src/tasks/lookup/planned.ts';
import type { TaskJson, TaskSource } from '../../src/tasks/schema/types.ts';
import { mendedFor } from '../../src/tasks/ends/close.ts';
import { textOf } from '../../src/tasks/teach/files.ts';
import { NONE } from '../../src/tools/labels.ts';
import type { ToolContext, ToolResult, ToolWait, WaitEnd } from '../../src/tools/types.ts';
import type { VaultCodesPort } from '../../src/vault/use/port.ts';
import { settle } from './fake-clock.ts';
import { finished } from './finished-run.ts';
import { tempStore } from './temp-store.ts';

interface RunOf {
  attended?: boolean;
  place?: string;
  after?: string;
}
/** What stands in the vault as a code. Only a page that was given it shows it. */
export const CODE = 'canary-9917';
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
  const files = new Map<string, string>([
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
  const signedInWith: string[] = [];
  /** The codes that a run may have typed, and the tabs that one was typed in. */
  const kept: { item: string; title: string; origin: string }[] = [];
  const coded = new Set<string>();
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
  const hostOf = (tab: OpenTab): string => URL.parse(tab.address)?.host ?? '';
  /** The card has a row, for both the engine and the tool go by that. */
  const asks = (tab: OpenTab, is: 'sign_in' | 'challenge'): { cardId: string; until: number } => {
    const until = clock.now() + 24 * 3_600_000;
    const runId = String(tab.runId);
    const cardId = store.tx((tx) => {
      const thread = tx.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'];
      const about = { threadId: String(thread), runId, createdBy: 'engine', labels: NONE } as const;
      return tx.putCard(
        is === 'sign_in' && tab.as !== 'public'
          ? { ...about, kind: 'sign_in', body: { accountId: tab.as.account, reason: 'expired', of: 'site' } }
          : {
              ...{ ...about, kind: 'challenge' },
              body: { leaseId: tab.id, site: hostOf(tab), reason: 'a puzzle', pinnedUntil: until },
            },
      );
    });
    waiting.set(tab.id, { cardId, tab });
    cards.push({ is, at: hostOf(tab) });
    return { cardId, until };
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
      signedInWith.push(as === 'public' ? 'guest' : as.account);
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
    // Where they have a login there is a way in. Any other login would be a new one, which a look-up does not begin.
    doorTo: () => ({ door: choice() === null ? 'new' : 'there', place: null }),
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
    ...{ ...parts, sites: [], labels: () => NONE, needsLook: () => false },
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
  const codes: VaultCodesPort = {
    at: (_, _run, origin, among) =>
      kept.flatMap((k) =>
        k.origin === origin && among.includes(k.item) ? [{ item: k.item, title: k.title }] : [],
      ),
    isIn: (_, tab) => coded.has(tab),
  };
  const tool = lookupTool({
    ...{ ...parts, newId, desk, sites: [], comparisons, steps: NO_STEPS },
    failed: (what, e) => {
      throw new Error(what, { cause: e });
    },
    ...{ codes: () => codes, scrub: (_, text) => Promise.resolve(text.replaceAll(CODE, '[vault: code]')) },
    browser: () => played as unknown as Browser,
  });

  /** `place`: what the plan holds as the input of that name. `after`: a run of the same talk. */
  const run = ({ attended = true, place, after }: RunOf = {}): string =>
    store.tx((tx) => {
      const id = finished(newId, tx, { bot: 'primary', state: 'running' });
      if (after !== undefined) {
        tx.prepare("UPDATE runs SET state = 'succeeded', ended_at = ? WHERE id = ?").run([
          clock.now(),
          after,
        ]);
        tx.prepare('UPDATE runs SET thread_id = (SELECT thread_id FROM runs WHERE id = ?) WHERE id = ?').run([
          after,
          id,
        ]);
      }
      const inputs = place === undefined ? [] : [{ name: 'place', value: place, from: 'message' }];
      const plan = JSON.stringify({ inputs, missing: [], steps: [], sources: [] });
      tx.prepare('UPDATE runs SET ended_at = NULL, attended = ? WHERE id = ?').run([attended ? 1 : 0, id]);
      tx.prepare(
        "INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at) VALUES (?, ?, 'primary', ?, '', 1, ?, ?)",
      ).run([newId('trn'), id, task.id, plan, clock.now()]);
      return id;
    });
  const context = (runId: string, stepId: string = newId('stp')): ToolContext => {
    const { signal } = new AbortController();
    const row = store.readTx((r) =>
      r.prepare('SELECT thread_id, attended FROM runs WHERE id = ?').get([runId]),
    );
    return {
      ...{ runId, stepId, threadId: String(row?.['thread_id']), bot: 'primary' },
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
    /** The owner keeps a code for a site, and the vault may be used. */
    keepsCode: (item: string, origin: string): number =>
      kept.push({ item, title: '[vault: code ending 17]', origin }),
    /** The vault has typed it into the page of this place. */
    typesCode(runId: string, source: string): void {
      const tab = desk.find(runId, source)?.tab ?? assert.fail(`${source} is not open`);
      coded.add(tab.id);
    },
    /** An account that the owner has at a site, by its name in Connections. `mine`: this bot may use it. */
    account(label: string, origin: string, o: { mine?: boolean; state?: string } = {}): string {
      const id = newId('acc');
      const config = JSON.stringify(o.mine === false ? {} : { namedTo: ['primary'] });
      store.tx((tx) =>
        tx
          .prepare(
            "INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, origin_url, created_at) VALUES (?, 'personal', 'site', ?, ?, 0, 1, 1, 1, ?, ?, 1)",
          )
          .run([id, label, o.state ?? 'ok', config, origin]),
      );
      return id;
    },
    /** The accounts with which each tab was opened, in their order. */
    signedInWith,
    /** The places of the task from here on. */
    sources(all: TaskSource[]): void {
      task.sources = all;
      files.set('bots/primary/skills/trip-search/task.json', JSON.stringify(task));
    },
    chooses: (fn: () => SiteChoice) => (choice = fn),
    does: (runId: string, op: string, args: JsonObject): Promise<ToolResult> =>
      done(Promise.resolve(tool.run(op, args, context(runId)))),
    /** The engine goes on with a call that waited, as it does once `waitEnd` has said by what. */
    resumes: (runId: string, args: JsonObject, wait: ToolWait, by: WaitEnd['by'] = 'answer') => {
      const stepId = newId('stp');
      const resume = tool.resume?.bind(tool) ?? assert.fail('it waits and cannot go on');
      const asked = 'cards' in wait ? wait.cards : [];
      return done(Promise.resolve(resume('open', args, context(runId, stepId), { stepId, by, wait, asked })));
    },
    /** What the plan was typed as at a place, which only a real page can take. */
    typed: (runId: string, source: string, used: Used[]): void =>
      store.tx((tx) => {
        const [row] = taskRunsOf(tx, runId);
        const look = row?.look ?? { used: {}, over: [] };
        writeNote(tx, row ?? assert.fail('no such run'), {
          look: { ...look, used: { ...look.used, [source]: used } },
        });
      }),
    /** The bot answers after the comparison was shown. What the owner reads comes back. */
    answers: (runId: string, words: string): string =>
      store.tx((tx) => {
        const [row] = taskRunsOf(tx, runId);
        const look = row?.look ?? { used: {}, over: [] };
        writeNote(tx, row ?? assert.fail('no such run'), {
          look: { ...look, view: look.view ?? newId('crd') },
        });
        const text = mendedFor(tx, () => view, runId, words);
        const thread = tx.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'];
        tx.putMessage({
          ...{ role: 'bot', source: 'bot', origin: 'agent' },
          ...{ threadId: String(thread), runId, blocks: [{ type: 'text', text }] },
        });
        return text;
      }),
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
    /** The owner has done what a card asks for, or its time is over. `host`: only at this site. */
    ownerDid(end: 'solved' | 'expired' = 'solved', host?: string): void {
      for (const [id, { cardId, tab }] of waiting) {
        if (host !== undefined && hostOf(tab) !== host) continue;
        store.tx((tx) => {
          tx.updateCard(cardId, end === 'solved' ? { state: 'resolved', resolvedBy: null } : { state: end });
        });
        ends.set(cardId, end);
        waiting.delete(id);
      }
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
