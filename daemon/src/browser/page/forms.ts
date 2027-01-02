import { sha256Hex } from '@xinu/proto/signing';
import type { FormFacts, FormField } from '../types.ts';
import type { RawWhole } from './in-page.ts';

/** A form of a document, by its place there. */
export interface PlaceOf {
  origin: string;
  place: string;
}
/** One form of one document of the page. */
export interface WholeAt extends RawWhole {
  origin: string;
  /** Its document is of another site than the page. */
  isForeign: boolean;
  /** The forms around the frame that it stands in. */
  within: readonly PlaceOf[];
}
export interface Chosen {
  /** Whether a field or a control of this document and this place belongs to what is sent. */
  has: (origin: string, place: string) => boolean;
  parts: WholeAt[];
  doubt?: NonNullable<FormFacts['doubt']>;
}

/**
 * The one form of a page that somebody fills in: the one that asks the most. What stands outside of any form belongs to it,
 * for a script can send it along. A search and a form for a newsletter beside it are other matters, and nothing of them is
 * read or pressed. With two that ask as much nobody can say which one is meant. A form in a frame that stands inside this
 * one is a part of what a person fills in here, though its button does not send it: nobody can say what becomes of it.
 */
export function chosenOf(all: readonly WholeAt[]): Chosen {
  const real = all.filter((w) => !w.isSearch);
  const pool = [real, all].map((x) => x.filter((w) => w.shown > 0)).find((x) => x.length > 0);
  const from = pool ?? all.filter((w) => w.hasButton && w.place !== '');
  const most = Math.max(0, ...from.map((w) => w.shown));
  const first = from.filter((w) => w.shown === most);
  // What has no form of its own is sent with the one that is there.
  const forms = first.some((w) => w.place !== '') ? first.filter((w) => w.place !== '') : first;
  const [one] = forms;
  if (one === undefined) return { has: () => true, parts: [] };
  const isSame = (a: PlaceOf, b: PlaceOf): boolean => a.origin === b.origin && a.place === b.place;
  const isIn = (a: WholeAt, b: WholeAt): boolean =>
    b.place !== '' && a.shown + a.unread > 0 && a.within.some((x) => isSame(x, b));
  const inside = all.filter((w) => w.place !== '' && !isSame(w, one) && (isIn(w, one) || isIn(one, w)));
  const parts = all.filter((w) => w.place === '' || isSame(w, one) || inside.includes(w));
  const isElsewhere = parts.some((w) => w.isForeign && (w === one || w.shown > 0));
  return {
    has: (origin, place) => place === '' || parts.some((w) => isSame(w, { origin, place })),
    parts,
    ...(isElsewhere && forms.length === 1
      ? { doubt: 'other_site' }
      : forms.length > 1 || inside.length > 0
        ? { doubt: 'two_forms' }
        : {}),
  };
}

const unique = (all: readonly string[]): string[] => [...new Set(all)];
const LONGEST = 2000;
export const alongOf = (name: string, value: string): FormFacts['along'][number] => ({
  ...{ name, digest: sha256Hex(value) },
  ...(value.length > LONGEST ? {} : { text: value }),
});
/** What would go out beside the fields that somebody can look at and answer. */
export function besideFields(
  parts: readonly WholeAt[],
  fields: readonly FormField[],
): Pick<FormFacts, 'along' | 'loose'> {
  const known = new Map<string, number>();
  for (const f of fields) known.set(f.key, (known.get(f.key) ?? 0) + 1);
  const rest = parts
    .flatMap((w) => w.carries.map((c) => ({ ...c, key: `${w.origin}/${c.key}` })))
    .filter((c) => {
      const left = known.get(c.key) ?? 0;
      known.set(c.key, left - 1);
      return left < 1;
    });
  return {
    along: rest.filter((c) => c.isKept).map((c) => alongOf(c.name, c.value)),
    loose: unique(rest.filter((c) => !c.isKept && (c.isFilled || c.required)).map((c) => c.name)),
  };
}
