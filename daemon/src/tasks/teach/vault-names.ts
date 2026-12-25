import type { Reader } from '../../engine/rows.ts';
import type { Kind } from '../../vault/kinds.ts';
import { addressedTo } from '../route/read.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { TaskJson } from '../schema/types.ts';
import { placesOf } from './items.ts';
import { known } from './keep.ts';

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const hostOf = (origin: string): string => URL.parse(origin)?.host.replace(/^www\./u, '') ?? '';

/** What a list of the vault of one space shows: the name of each item, and its site. No value and no hint. */
function itemsOf(r: Reader, space: string): { title: string; origins: string[] }[] {
  return r
    .prepare(
      "SELECT title, places FROM vault_items WHERE space = ? AND state <> 'removed' ORDER BY updated_at DESC LIMIT 200",
    )
    .all([space])
    .map((x) => ({
      title: String(x['title']),
      origins: (JSON.parse(String(x['places'])) as { kind?: string; origin?: string }[]).flatMap((p) =>
        p.kind === 'site' && p.origin !== undefined ? [p.origin] : [],
      ),
    }));
}
/** What the writer may find in the owner's words (R-371, point 3). */
export function namesOfVault(r: Reader, space: string): { items: string[]; sites: string[] } {
  const items = itemsOf(r, space);
  const once = (all: string[]): string[] => [...new Set(all.filter((x) => x !== ''))];
  return { items: once(items.map((i) => i.title)), sites: once(items.flatMap((i) => i.origins.map(hostOf))) };
}
/** The site of a kept item that goes by this name, when there is exactly one such site (R-498, point 2). */
export function siteOfItem(r: Reader, space: string, name: string): { origin: string } | null {
  const wanted = letters(name);
  if (wanted.length < 3) return null;
  const found = itemsOf(r, space).flatMap(({ title, origins }) =>
    origins.filter((o) => {
      const host = hostOf(o);
      return [title, host, host.split('.')[0] ?? ''].some((x) => letters(x) === wanted);
    }),
  );
  const [only, ...more] = [...new Set(found)];
  return only === undefined || more.length > 0 ? null : { origin: only };
}

/** What a value is of that is given to a task by its name. */
export interface ItemToChange {
  title: string;
  /** The item whose next version it is. */
  corrects?: string;
  site?: string;
}
/**
 * "Change Award fares: the password is ...": the item of this kind that the task uses, at the place that the words name
 * or at its only one. Without such an item it is a new one of that place. Null: no task is spoken to. `before` holds
 * what was said before the value.
 */
export function itemOf(
  r: Reader,
  tasks: readonly TaskJson[],
  at: { kind: Kind; before: string },
): ItemToChange | null {
  const to = addressedTo(at.before, tasks.map(known));
  const task = tasks.find((t) => t.name === to?.task);
  if (to === null || task === undefined) return null;
  const words = letters(spokenPlainly(at.before.slice(to.start)));
  const named = task.sources.filter((s) =>
    placesOf({ sources: [s] }).some((p) => letters(p).length > 2 && words.includes(letters(p))),
  );
  const places = named.length > 0 ? named : task.sources;
  const items = places
    .flatMap((s) => s.items ?? [])
    .filter(
      (id) =>
        r
          .prepare("SELECT 1 AS n FROM vault_items WHERE id = ? AND kind = ? AND state <> 'removed'")
          .get([id, at.kind]) !== undefined,
    );
  const [item, ...more] = [...new Set(items)];
  const [place, ...others] = places;
  const only = others.length === 0 ? place : undefined;
  return {
    title: only === undefined ? '' : only.origin === undefined ? only.label : hostOf(only.origin),
    ...(only?.origin === undefined ? {} : { site: only.origin }),
    ...(item === undefined || more.length > 0 ? {} : { corrects: item }),
  };
}
