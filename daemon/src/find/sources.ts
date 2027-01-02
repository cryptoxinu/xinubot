import type { Labels } from '@xinu/proto';
import { plain } from '../connections/identity.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { Registry } from '../registry.ts';
import type { Asked, Asker, FileSource, Found, Looked, LookedState, SourceHit } from './types.ts';

/** Of each source, for one search (rule 1). */
export const MOST_HITS = 20;
export const MOST_MS = 4000;
const NAME = 255;

export type MakeSources = (a: Asker) => FileSource[];
const makers = new Registry<string, MakeSources>('place with files');
/**
 * Another place with files. In `wire` only. `make` is asked at each search for the places of this run's space, one for
 * each account or folder; it asks nobody outside.
 */
export const registerFileSource = (name: string, make: MakeSources): void => makers.add(name, make);

/** All places that this run may look in. One of another space is dropped, whoever made it. */
export const sourcesFor = (a: Asker): FileSource[] =>
  makers.keys().flatMap((name) => (makers.get(name)?.(a) ?? []).filter((s) => s.space === a.space));

export interface Heard {
  hits: Found[];
  looked: Looked[];
  /** Of those that answered: also that nothing was found is something that they told. */
  labels: Labels[];
}
export interface SearchParts {
  clock: Clock;
  /** Only ids and codes. */
  failed: (source: string, error: unknown) => void;
}

/** Every place at once, each with its own search. One that does not answer in its time is cut, and said to be so. */
export async function searchAll(
  { clock, failed }: SearchParts,
  sources: readonly FileSource[],
  q: Asked,
  signal: AbortSignal,
): Promise<Heard> {
  const each = await Promise.all(sources.map((s) => ask(s)));
  signal.throwIfAborted();
  return {
    hits: each.flatMap((e) => e.hits),
    looked: each.map((e) => e.looked),
    labels: each.flatMap((e) => (e.looked.state === 'searched' ? [e.labels] : [])),
  };

  async function ask(source: FileSource): Promise<{ hits: Found[]; looked: Looked; labels: Labels }> {
    const { id, label, labels } = source;
    const told = (state: LookedState, hits: Found[] = [], more: Partial<Looked> = {}) => ({
      ...{ hits, labels },
      looked: {
        source: id,
        label,
        state,
        found: hits.length,
        ...(source.mac ? { mac: source.mac } : {}),
        ...more,
      },
    });
    const stop = new AbortController();
    let timer: { cancel(): void } | undefined;
    const late = new Promise<null>((done) => {
      timer = clock.setTimer(MOST_MS, () => done(null));
    });
    // A source that does not look at the signal holds up no stop.
    const ended = new Promise<null>((done) => {
      signal.addEventListener('abort', () => done(null), { once: true, signal: stop.signal });
    });
    const under = AbortSignal.any([signal, stop.signal]);
    try {
      const work = Promise.resolve().then(() => source.search(q, { limit: MOST_HITS, signal: under }));
      // One that is cut may still fail, and nobody waits for it then.
      work.catch(() => undefined);
      const got = await Promise.race([work, late, ended]);
      if (got === null) return told('timed_out');
      if (got.error !== undefined) return told(got.error);
      if (got.coverage === 'none') return told('not_covered');
      const hits = got.hits.slice(0, MOST_HITS).map((h) => ({ ...cleaned(h), source }));
      return told('searched', hits, {
        ...(got.coverage === 'names_only' ? { namesOnly: true } : {}),
        ...(got.truncated || got.hits.length > MOST_HITS ? { cut: true } : {}),
        ...((got.limits ?? []).length > 0 ? { limits: [...new Set(got.limits)] } : {}),
      });
    } catch (e) {
      if (!signal.aborted) failed(id, e);
      return told(stateOf(e));
    } finally {
      timer?.cancel();
      stop.abort();
    }
  }
}
/** Lines and signs that nobody sees could make another name of it on the card. */
export const shownName = (name: string): string => plain(name, NAME) || 'a file without a name';
const cleaned = (h: SourceHit): SourceHit => ({
  ...{ ...h, name: shownName(h.name) },
  ...(h.folder === undefined ? {} : { folder: plain(h.folder, NAME) }),
  ...(h.who === undefined ? {} : { who: plain(h.who, NAME) }),
  ...(h.sharedBy === undefined ? {} : { sharedBy: plain(h.sharedBy, NAME) }),
});
function stateOf(e: unknown): LookedState {
  if (!(e instanceof XinuError)) return 'offline';
  if (e.code === 'needs_sign_in') return 'needs_sign_in';
  if (['paused', 'policy_blocked', 'not_found'].includes(e.code)) return 'no_permission';
  return e.code === 'timeout' ? 'timed_out' : 'offline';
}
