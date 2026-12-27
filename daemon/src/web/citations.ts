import type { BlobStore, Store } from '../store/index.ts';
import { type StoredCall, readJson } from '../tools/stored.ts';
import { citedIn } from './results.ts';
import type { Citation } from './types.ts';

declare module '../host.ts' {
  interface PortMap {
    /** Turns the marks of sources into links. Optional: without the web there are no sources. */
    citations: Citations;
  }
}

interface List {
  byRef: Map<string, Citation>;
  byUrl: Map<string, string>;
  /** The steps that gave each source. */
  steps: Map<string, Set<string>>;
}
function given(list: List, ref: string, stepId: string): void {
  const there = list.steps.get(ref);
  if (there === undefined) list.steps.set(ref, new Set([stepId]));
  else there.add(stepId);
}
const KEPT_RUNS = 100;
const WEB_TOOLS = ['web_search', 'web_fetch', 'browser', 'weather', 'places'];

/** The sources of each run, numbered in the order in which they were found (rule 28). */
export class Citations {
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  readonly #runs = new Map<string, List>();
  readonly #loading = new Map<string, Promise<List>>();

  constructor(o: { store: () => Store; blobs: () => BlobStore }) {
    this.#store = o.store;
    this.#blobs = o.blobs;
  }

  /** Reads what the run has found so far, once for each run and start of the daemon. */
  load(runId: string): Promise<List> {
    const there = this.#runs.get(runId);
    if (there !== undefined) return Promise.resolve(there);
    let loading = this.#loading.get(runId);
    if (loading === undefined) {
      loading = this.#read(runId).finally(() => this.#loading.delete(runId));
      this.#loading.set(runId, loading);
    }
    return loading;
  }

  async #read(runId: string): Promise<List> {
    const steps = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT id, result_blob, ended_at FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done'
             AND tool IN (${WEB_TOOLS.map(() => '?').join(', ')}) AND result_blob IS NOT NULL ORDER BY n`,
        )
        .all([runId, ...WEB_TOOLS]),
    );
    const list: List = { byRef: new Map(), byUrl: new Map(), steps: new Map() };
    for (const s of steps) {
      const { result } = await readJson<StoredCall>(this.#blobs(), String(s['result_blob']));
      for (const c of result === undefined ? [] : citedIn(result, Number(s['ended_at']))) {
        list.byRef.set(c.ref, c);
        list.byUrl.set(c.url, c.ref);
        given(list, c.ref, String(s['id']));
      }
    }
    if (this.#runs.size >= KEPT_RUNS) this.#runs.delete([...this.#runs.keys()][0] ?? '');
    this.#runs.set(runId, list);
    return list;
  }

  /** The marks of these sources. One that the run has already keeps its own. `stepId`: the step whose result has them. */
  async mark(runId: string, found: readonly Omit<Citation, 'ref'>[], stepId?: string): Promise<string[]> {
    const list = await this.load(runId);
    return found.map((c) => {
      const there = list.byUrl.get(c.url);
      if (there !== undefined) {
        if (stepId !== undefined) given(list, there, stepId);
        return there;
      }
      const last = Math.max(0, ...[...list.byRef.keys()].map((k) => Number(k.slice(1))));
      const ref = `s${last + 1}`;
      list.byRef.set(ref, { ref, ...c });
      list.byUrl.set(c.url, ref);
      if (stepId !== undefined) given(list, ref, stepId);
      return ref;
    });
  }

  /** The steps that gave one of these sources, so that nobody has to open the results of the others. */
  async stepsOf(runId: string, refs: Iterable<string>): Promise<ReadonlySet<string>> {
    const { steps } = await this.load(runId);
    return new Set([...refs].flatMap((ref) => [...(steps.get(ref) ?? [])]));
  }

  /** Text of a bot with `[s3]` as a link to the third source. Code stays as it is. */
  render(runId: string, text: string): string {
    if (!text.includes('[s')) return text;
    const list = this.#runs.get(runId);
    return text
      .split(CODE)
      .map((part, i) =>
        i % 2 === 1 ? part : part.replaceAll(MARK, (_, refs: string) => linksOf(list, refs)),
      )
      .join('');
  }

  /** The same with `[s3]` as the name of the site, in brackets. Without a source in the run it is no mark. */
  named(runId: string, text: string): string {
    const list = this.#runs.get(runId);
    if (!text.includes('[s') || list === undefined || list.byRef.size === 0) return text;
    return text.replaceAll(MARK, (_, refs: string) => `(${sitesOf(list, refs)})`);
  }
}

/** The sites of these sources, for a place that draws no links. */
const sitesOf = (list: List, refs: string): string =>
  refs
    .split(/\s*[,;]\s*/)
    .map((ref) => URL.parse(list.byRef.get(ref)?.url ?? '')?.host.replace(/^www\./, '') ?? 'source not found')
    .join(', ');

/** Fenced code, or code in a line; the split leaves it at the odd places. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
const MARK = /\[(s\d{1,4}(?:\s*[,;]\s*s\d{1,4})*)\](?!\()/g;

const linksOf = (list: List | undefined, refs: string): string =>
  refs
    .split(/\s*[,;]\s*/)
    .map((ref) => {
      const c = list?.byRef.get(ref);
      const u = URL.parse(c?.url ?? '');
      // The name of the site and not the title: a title is written by whoever wants to be believed.
      return u === null ? '[source not found]' : `[${u.host.replace(/^www\./, '')}](${linkable(u)})`;
    })
    .join(' ');
const linkable = (u: URL): string =>
  u.href.replaceAll(/[()[\]<>\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
