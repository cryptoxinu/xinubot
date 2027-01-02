import type { BrowserAct, FormFacts, PageNow, TabLease } from '../browser/types.ts';
import { XinuError } from '../errors.ts';
import { parseOutline } from '../browser/page/outline.ts';
import { labelKey } from './controls.ts';
import { mapOf } from './map.ts';
import { type Talk, openerMap, quietMap, talkOf } from './talk.ts';
import type { ErrandParts } from './parts.ts';
import { saidOn } from './outcome.ts';
import { findErrand, readErrand } from './store.ts';
import type { Errand, PageMap } from './types.ts';

/** One look at the page of an errand. Its references hold until the next one. */
export interface Look {
  facts: FormFacts;
  map: PageMap;
  /** Of a chat: its window, once it stands open. */
  talk?: Talk;
}

/**
 * What became of a file that a field was given. `up`: the site has answered its upload with success. `stands`: it lies in
 * its field and nothing of it has left. `held`: the page wanted to give it to somebody who is not on the sheet, and was not
 * let. `refused`: the site said no to it. `unknown`: it may have it.
 */
export interface FileGiven {
  digest: string;
  is: 'up' | 'stands' | 'held' | 'refused' | 'unknown';
}
/** Of one field: every file that it was ever given in this errand, by its digest, and the one that it was given last. */
interface FilesOf {
  last: string;
  all: ReadonlyMap<string, FileGiven>;
}
interface Open {
  lease: TabLease;
  look: Look | null;
  /** The newest look at the page, when it was one for its outline. The references are those of `look`. */
  seen?: string;
  /** Of a list that has come up in the page: each choice in it. */
  choices: ReadonlySet<string>;
  /** What stood there before the last press that sent something. */
  before: string[];
  files: ReadonlyMap<string, FilesOf>;
}

const MOST_PIECES = 6;
/** In the place of the digest of a file: the field was given the password that was made here. */
export const MADE_HERE = '';
/** The password that was made for the new account of a form, and by which name the vault has it. */
export interface Made {
  password: string;
  user?: string;
}

/** The tabs that errands hold, and the last look at each. A restart loses them with their pages. */
export class ErrandTabs {
  readonly #p: ErrandParts;
  readonly #open = new Map<string, Open>();
  /** By the form. It outlives its page, for the vault has it and the page is opened anew. */
  readonly #made = new Map<string, Made>();

  constructor(p: ErrandParts) {
    this.#p = p;
  }
  has(e: Pick<Errand, 'id'>): boolean {
    return this.#open.has(e.id);
  }
  lease(e: Errand): TabLease {
    const there = this.#open.get(e.id);
    if (there === undefined) throw new XinuError('not_found', 'the page of this form is not open any more');
    return there.lease;
  }
  last(e: Errand): Look | null {
    return this.#open.get(e.id)?.look ?? null;
  }
  /** The last look, when the model speaks of that one. */
  at(e: Errand, snapshotId: string): Look {
    const there = this.#open.get(e.id);
    if (there?.look == null || (there.seen ?? there.look.map.snapshotId) !== snapshotId)
      throw new XinuError('stale_reference', 'the page was read anew since: use the newest `snapshotId`');
    return there.look;
  }
  /** What stood on the page when it was sent. */
  before(e: Errand): readonly string[] {
    return this.#open.get(e.id)?.before ?? [];
  }
  /** Keeps what stands there now, so that a word which was there before is no answer of the site. */
  mark(e: Errand, look: Look): void {
    const there = this.#open.get(e.id);
    if (there !== undefined) there.before = saidOn(look.facts, e.record?.receives ?? []);
  }
  /** The file that this field was given last. */
  file(e: Errand, field: string): FileGiven | undefined {
    const of = this.#open.get(e.id)?.files.get(field);
    return of?.all.get(of.last);
  }
  /** What became of this very file in this very field, however many others came after it. */
  fateOf(e: Errand, field: string, digest: string): FileGiven['is'] | undefined {
    return this.#open.get(e.id)?.files.get(field)?.all.get(digest)?.is;
  }
  gave(e: Errand, field: string, file: FileGiven): void {
    const there = this.#open.get(e.id);
    if (there === undefined) return;
    const all = new Map(there.files.get(field)?.all).set(file.digest, file);
    there.files = new Map(there.files).set(field, { last: file.digest, all });
  }
  /** Nothing more is asked of its page, so nothing that stood on it is kept. */
  forget(id: string): void {
    this.#open.delete(id);
    this.#made.delete(id);
  }
  made(id: string): Made | undefined {
    return this.#made.get(id);
  }
  keepMade(id: string, made: Made): void {
    this.#made.set(id, made);
  }
  /** The vault has it, and nothing here goes on with it. A field that still holds it does not hold what it should. */
  dropMade(id: string): void {
    this.#made.delete(id);
    const there = this.#open.get(id);
    if (there !== undefined)
      there.files = new Map([...there.files].filter(([, of]) => of.last !== MADE_HERE));
  }
  /** What a page shows of the password that was typed into it goes no further than here. */
  #without<T extends string | FormFacts>(id: string, seen: T): T {
    const word = this.#made.get(id)?.password;
    if (word === undefined) return seen;
    return JSON.parse(JSON.stringify(seen).replaceAll(word, '•••')) as T;
  }
  /** The same for each one that was purged meanwhile. */
  sweep(): void {
    const mine = new Set([...this.#open.keys(), ...this.#made.keys()]);
    if (mine.size === 0) return;
    const gone = this.#p
      .store()
      .readTx((r) => [...mine].filter((id) => (findErrand(r, id)?.address ?? '') === ''));
    for (const id of gone) this.forget(id);
  }
  isChoice(e: Errand, ref: string): boolean {
    return this.#open.get(e.id)?.choices.has(ref) ?? false;
  }
  /** The lists that are open in the page, choice by choice, and nothing else of it: the rest holds what was typed. */
  async choices(e: Errand): Promise<{ snapshotId: string; outline: string }> {
    const there = this.#open.get(e.id);
    let page = await this.#p.browser().snapshot(this.lease(e));
    const parts = [page.outline];
    // A list of countries can be longer than one piece of an outline.
    while (page.nextOffset !== undefined && parts.length < MOST_PIECES) {
      page = await this.#p.browser().snapshot(this.lease(e), { offset: page.nextOffset });
      parts.push(page.outline);
    }
    const { snapshotId } = page;
    const all = this.#without(e.id, parts.join('\n'))
      .split('\n')
      .flatMap((row) => {
        // An outline as it is shown has no sign before each line.
        const [line] = parseOutline(`- ${row.trim()}`);
        return line !== undefined && line.ref !== null && CHOICES.has(line.role)
          ? [{ row, ref: line.ref }]
          : [];
      });
    if (there !== undefined) [there.seen, there.choices] = [snapshotId, new Set(all.map((x) => x.ref))];
    return { snapshotId, outline: all.map((x) => x.row.trim()).join('\n') };
  }

  /** Opens the address of the errand in a tab that nobody else touches (rule 15). */
  async open(e: Errand, signal: AbortSignal): Promise<TabLease> {
    const browser = this.#p.browser();
    await this.close(e);
    const { as } = e.plan;
    const lease = await browser.lease(e.runId, as === undefined ? 'public' : { account: as.account }, {
      ...{ space: e.space, wait: true, signal },
    });
    try {
      browser.pin(lease.id, e.plan.limit.until, 'errand');
      await browser.open(lease, e.address);
    } catch (error) {
      await browser.release(lease.id).catch(() => undefined);
      throw error;
    }
    this.#open.set(e.id, { lease, look: null, choices: new Set(), before: [], files: new Map() });
    return lease;
  }
  async look(e: Errand, page = e.plan.at): Promise<Look> {
    const lease = this.lease(e);
    let facts = await this.#p.browser().form(lease);
    // A part that was busy may tell what it is the second time.
    if (facts.unread > 0) facts = await this.#p.browser().form(lease);
    facts = this.#without(e.id, facts);
    const talk =
      this.#p.store().readTx((r) => readErrand(r, e.id)).plan.chat === undefined ? null : talkOf(facts);
    const map = this.#mapOf(e, facts, page);
    const look: Look = talk === null ? { facts, map } : { facts, map: quietMap(map, talk), talk };
    const { before = [], files = new Map<string, FilesOf>() } = this.#open.get(e.id) ?? {};
    this.#open.set(e.id, { lease, look, choices: new Set(), before, files });
    return look;
  }
  /** The same page a moment before something goes out, under the references of the last look. */
  async again(e: Errand, now: PageNow): Promise<PageMap> {
    return this.#mapOf(e, this.#without(e.id, await now.form()), e.plan.at);
  }
  #mapOf(e: Errand, facts: FormFacts, page: number): PageMap {
    const { plan } = this.#p.store().readTx((r) => readErrand(r, e.id));
    const chosen = [...plan.pages, ...plan.more].flatMap((k) => k.button?.id ?? []);
    const { classed, chat } = plan;
    const map = mapOf(facts, {
      ...{ key: this.#p.key.now(), formDigest: e.formDigest, page, classed, chosen },
      isChat: chat !== undefined,
    });
    const isClosed = chat !== undefined && chat.isOpened !== true && talkOf(facts) === null;
    return (isClosed ? openerMap(map, facts) : null) ?? map;
  }
  async close(e: Errand): Promise<void> {
    const there = this.#open.get(e.id);
    this.#open.delete(e.id);
    if (there === undefined) return;
    try {
      this.#p.browser().unpin(there.lease.id);
      await this.#p.browser().release(there.lease.id);
    } catch {
      // It went with its page.
    }
  }
}

/** What stands in a list that a page draws. A button is none, for it can send. */
const CHOICES: ReadonlySet<string> = new Set([
  ...['option', 'radio', 'menuitemradio', 'menuitemcheckbox', 'menuitem', 'treeitem', 'gridcell'],
]);
export const refOf = (map: PageMap, field: string, value: string): string => {
  const f = map.fields.find((x) => x.id === field);
  if (f === undefined) throw new XinuError('stale_reference', 'this field is not on the page any more');
  return f.refs?.[value] ?? f.ref;
};
export const click = (ref: string): BrowserAct => ({ kind: 'click', ref });
export const wordOf = labelKey;
