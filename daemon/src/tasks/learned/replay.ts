import type { BrowserAct } from '../../browser/classify.ts';
import type { Browser } from '../../browser/service.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import type { Snapshot } from '../../browser/types.ts';
import { XinuError } from '../../errors.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { InputValue } from '../inputs/resolve.ts';
import { requireSearch } from '../lookup/control.ts';
import { type PageLine, type PageRow, rowsOf } from '../lookup/page.ts';
import { type Used, isOtherField, spelt } from '../lookup/planned.ts';
import type { Control } from './build.ts';
import { type LearnedStep, type LearnedSteps, inputOf } from './types.ts';

/** The page is not as it was when the steps were learned: a model has to look (rule 84). */
export class PageChanged extends XinuError {
  constructor(what: string) {
    super('tool_failed', `the page has changed: ${what}`, { reason: 'page_changed' });
    this.name = 'PageChanged';
  }
}
/** The site has sent the browser away, or asks for a person. What follows is not up to the steps. */
export class Met extends Error {
  readonly page: Snapshot;
  constructor(page: Snapshot) {
    super('the site lets nobody on');
    this.name = 'Met';
    this.page = page;
  }
}
export interface ReadByCode {
  kind: string;
  rows: PageRow[];
  rest: PageLine[];
  url: string;
  /** The page as it was, where it was kept. */
  capture?: string;
}
export interface Replayed {
  read: ReadByCode[];
  used: Used[];
}
export interface ReplayParts {
  browser: Browser;
  tab: OpenTab;
  source: { origin: string; label: string };
  inputs: readonly Pick<InputValue, 'name' | 'value'>[];
  signal: AbortSignal;
  /** Before each act: whether the run still goes on. */
  going(): void;
  wait(ms: number): Promise<void>;
  /** The page as it is now, from its first line to its last. */
  whole(): Promise<{ lines: PageLine[]; url: string }>;
  /** Keeps the page as the proof of its rows. */
  capture?(): Promise<string | undefined>;
  /** The names of the cells without one of which a line is no row. */
  needs: readonly string[];
}
const LOOK_AGAIN_MS = 1_000;
/** So often a page of results without a row is looked at again. */
const ROWS_COME = 4;

/**
 * Takes the learned steps on a page that stands at the front of its site (rule 84). It knows the steps of the closed list
 * and nothing else, types values of the plan alone, and looks after each step whether that came about. What the page says
 * is compared with names and never followed.
 */
export async function replay({ steps }: Pick<LearnedSteps, 'steps'>, p: ReplayParts): Promise<Replayed> {
  const { browser: b, tab, source, signal } = p;
  const controls = new Map<string, Control>();
  const out: Replayed = { read: [], used: [] };
  const seen = (s: Snapshot): Snapshot => {
    if (s.refusal !== undefined || (s.challenge?.kind === 'wall' && !s.challenge.solved)) throw new Met(s);
    if (siteKey(URL.parse(s.url)?.origin ?? '') !== siteKey(source.origin))
      throw new PageChanged('it leads to another site');
    return s;
  };
  const look = async (): Promise<Snapshot> => seen(await b.look(tab, { signal }));
  const all = ({ role, name }: Control) => b.locate(b.tabs.view(tab), { role, name });
  const one = async (c: Control): Promise<{ snapshotId: string; ref: string }> => {
    const [first, ...more] = await all(c);
    if (first === undefined) throw new PageChanged(`there is no ${c.role} of that name`);
    if (more.length > 0) throw new PageChanged(`there are several of one name (${c.role})`);
    return first;
  };
  const controlOf = (ref: string): Control => {
    const c = controls.get(ref);
    if (c === undefined) throw new PageChanged('a step names nothing');
    return c;
  };
  const does = async (c: Control, make: (ref: string) => BrowserAct): Promise<void> => {
    const { snapshotId: id, ref } = await one(c);
    const act = make(ref);
    const check = (now: Parameters<typeof requireSearch>[0]): void => {
      p.going();
      requireSearch(now, { ...source, name: c.name });
    };
    check(await b.judge(tab, id, act, signal));
    const done = await b.carry(tab, { id, act, check }, signal);
    if (done.seen !== undefined) seen(done.seen);
  };
  const types = async (step: Extract<LearnedStep, { do: 'type' | 'choose' }>): Promise<void> => {
    const c = controlOf(step.ref);
    const of = inputOf(step.input);
    const value = p.inputs.find((i) => i.name === of?.input)?.value;
    const text = of === null || value === undefined ? null : spelt(value, of.part, of.as);
    // The plan of today has no such value, so this way is not the one for it.
    if (of === null || text === null) throw new PageChanged('it wants a value that the plan does not have');
    if (isOtherField(c.name)) throw new PageChanged('a field asks for something else than before');
    await does(c, (ref) =>
      step.do === 'choose'
        ? { kind: 'select', ref, values: [text] }
        : { kind: 'type', ref, text, replace: true },
    );
    await look();
    const { text: now } = await b.text(b.tabs.view(tab), await one(c));
    if (now.trim() === '') throw new PageChanged('a field took nothing');
    out.used.push({ ...of, text });
  };

  await look();
  for (const [n, step] of steps.entries()) {
    p.going();
    switch (step.do) {
      case 'open': {
        // The place was opened at its front already.
        if (n === 0 && step.path === '/') break;
        const to = new URL(step.path, source.origin);
        if (siteKey(to.origin) !== siteKey(source.origin)) throw new PageChanged('a step leads elsewhere');
        seen(await b.visit(tab, to.href, { signal }));
        break;
      }
      case 'find':
        controls.set(step.ref, { role: step.role, name: step.label });
        await one({ role: step.role, name: step.label });
        break;
      case 'type':
      case 'choose':
        await types(step);
        break;
      case 'press_search':
      case 'next_page':
        await does(controlOf(step.ref), (ref) => ({ kind: 'click', ref }));
        await look();
        break;
      case 'wait': {
        const c = { role: step.forRole, name: step.forLabel };
        for (let s = 0; (await all(c)).length === 0; s++) {
          if (s >= step.seconds) throw new PageChanged('what was waited for did not come');
          await p.wait(LOOK_AGAIN_MS);
          await look();
        }
        break;
      }
      case 'expect':
        if ((await all({ role: step.role, name: step.label })).length === 0)
          throw new PageChanged(`there is no ${step.role} of that name`);
        break;
      case 'read': {
        const row = { role: step.rowRole, ...(step.rowHas === undefined ? {} : { has: step.rowHas }) };
        const reads = async (): Promise<ReadByCode> => {
          const { lines, url } = await p.whole();
          if (siteKey(URL.parse(url)?.origin ?? '') !== siteKey(source.origin))
            throw new PageChanged('it leads to another site');
          return { kind: step.into, url, ...rowsOf(lines, row, step.cells, p.needs) };
        };
        let found = await reads();
        // A page can bring its rows a moment after it is there.
        for (let s = 0; found.rows.length === 0; s++) {
          if (s >= ROWS_COME) throw new PageChanged('no row stands where the rows were');
          await p.wait(LOOK_AGAIN_MS);
          found = await reads();
        }
        const capture = await p.capture?.();
        out.read.push({ ...found, ...(capture === undefined ? {} : { capture }) });
      }
    }
  }
  return out;
}
