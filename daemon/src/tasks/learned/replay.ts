import type { BrowserAct } from '../../browser/classify.ts';
import type { Browser } from '../../browser/service.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import type { Snapshot } from '../../browser/types.ts';
import { XinuError } from '../../errors.ts';
import type { InputValue } from '../inputs/resolve.ts';
import { requireSearch } from '../lookup/control.ts';
import { type PageLine, type PageRow, outsideOf, rowsOf } from '../lookup/page.ts';
import { type Used, isOtherField, shows, spelt } from '../lookup/planned.ts';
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
/** All lines of a page, its address, and its frames of another origin. */
export interface WholePage {
  lines: PageLine[];
  url: string;
  frames: { ref: string; origin: string }[];
}
export interface ReplayParts {
  browser: Browser;
  tab: OpenTab;
  /** What the owner calls the place. */
  label: string;
  inputs: readonly Pick<InputValue, 'name' | 'value'>[];
  signal: AbortSignal;
  /** Before each act: whether the run still goes on. */
  going(): void;
  wait(ms: number): Promise<void>;
  /** The page as it is now, from its first line to its last. */
  whole(): Promise<WholePage>;
  /** Keeps the page as the proof of its rows. */
  capture?(): Promise<string | undefined>;
  /** The names of the cells without one of which a line is no row. */
  needs: readonly string[];
}
const LOOK_AGAIN_MS = 1_000;
/** So often a page of results without a row is looked at again. */
const ROWS_COME = 4;
const originOf = (url: string): string => URL.parse(url)?.origin ?? '';

/**
 * Takes the learned steps on a page that stands at the front of its site (rule 84). It knows the steps of the closed list
 * and nothing else, types values of the plan alone, and looks after each step whether that came about. What the page says
 * is compared with names and never followed. The steps are good for the one origin at which they were proved: the page, the
 * control that is used and the rows that are read are all of it, and "www." before its name is another one.
 */
export async function replay(
  { origin, steps }: Pick<LearnedSteps, 'origin' | 'steps'>,
  p: ReplayParts,
): Promise<Replayed> {
  const { browser: b, tab, label, signal } = p;
  const controls = new Map<string, Control>();
  const out: Replayed = { read: [], used: [] };
  /** What was put into the page since it was last sent off. */
  let filled: { at: Control; isIt: (now: string) => boolean }[] = [];
  const requireHere = (is: string): void => {
    if (is !== origin) throw new PageChanged('it leads to another site');
  };
  const seen = (s: Snapshot): Snapshot => {
    if (s.refusal !== undefined || (s.challenge?.kind === 'wall' && !s.challenge.solved)) throw new Met(s);
    requireHere(originOf(s.url));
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
      // It can stand in a frame of the page.
      requireHere(now.origin);
      requireSearch(now, { origin, label, name: c.name });
    };
    check(await b.judge(tab, id, act, signal));
    const done = await b.carry(tab, { id, act, check }, signal);
    if (done.seen !== undefined) seen(done.seen);
  };
  const requireFilled = async ({ at, isIt }: (typeof filled)[number]): Promise<void> => {
    const { text, entry = '' } = await b.text(b.tabs.view(tab), await one(at));
    if (!isIt(text) && !isIt(entry)) throw new PageChanged('a field holds something else than was put in');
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
    const used: Used = { ...of, text };
    const its = { at: c, isIt: (now: string) => shows(now, used, value ?? '') };
    await requireFilled(its);
    filled.push(its);
    out.used.push(used);
  };
  /** A page can change one field when another one is filled in, so all of them are looked at right before it goes off. */
  const presses = async (c: Control): Promise<void> => {
    if (filled.length > 0) await look();
    for (const x of filled) await requireFilled(x);
    filled = [];
    await does(c, (ref) => ({ kind: 'click', ref }));
    await look();
  };

  await look();
  for (const [n, step] of steps.entries()) {
    p.going();
    switch (step.do) {
      case 'open': {
        // The place was opened at its front already.
        if (n === 0 && step.path === '/') break;
        const to = new URL(step.path, origin);
        requireHere(to.origin);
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
        await presses(controlOf(step.ref));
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
          const { lines, url, frames } = await p.whole();
          requireHere(originOf(url));
          const others = new Set(frames.filter((f) => f.origin !== origin).map((f) => f.ref));
          return { kind: step.into, url, ...rowsOf(outsideOf(lines, others), row, step.cells, p.needs) };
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
