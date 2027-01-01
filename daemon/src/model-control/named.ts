import type { Reader } from '../engine/rows.ts';
import type { KnownKind, ModelFacts } from '../models/facts.ts';
import { byVersion } from '../models/families.ts';
import { modelName } from '../models/names.ts';
import type { ModelControl, ModelRef } from '../models/types.ts';
import type { Vendor } from '../models/vendor-list.ts';
import type { Clock } from '../ports.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { shownName } from './automatic-words.ts';
import { LASTING, REASONS, sameModel, signInNames, speaksFor } from './labels.ts';
import { SEES_NOT, namedWords } from './only.ts';
import { optionsFor } from './options.ts';
import type { Within } from './types.ts';
import { closest, isOwnWord, names, partsOf } from './words.ts';

/**
 * Whom the owner named for one message (R-736): a model, or an agent of whose models the task picks one. `refused`: the
 * sentence that stands in the place of an answer, as that one cannot be had here and nobody else is asked for it.
 */
export type Named = { ref: ModelRef } | { within: Within } | { refused: string };

/** What people call a company and its plan beside its own words. */
const ALSO_CALLED: Readonly<Record<string, readonly string[]>> = { openai: ['chatgpt'] };
/** Words of these lists that are said of anything else too, so they name nothing that is not there. */
const SAID_OF_ANYTHING: ReadonlySet<string> = new Set([
  ...['google', 'carbon', 'neon', 'helium', 'hydrogen', 'flash', 'pro'],
]);
/** What a company goes by: its own names, its program, and the word that its models begin with. */
const wordsOf = (v: Vendor): string[] =>
  [
    ...[v.id, v.name, ...(v.plans ?? []), ...(ALSO_CALLED[v.id ?? ''] ?? [])],
    ...v.models.map((m) => m.id.split('-')[0]),
  ].flatMap((w) => (w === undefined || SAID_OF_ANYTHING.has(w.toLowerCase()) ? [] : [w.toLowerCase()]));

const isListed = (v: Vendor, name: string): boolean => {
  const said = partsOf(name).filter((p) => !SAID_OF_ANYTHING.has(p));
  return (
    (v.families ?? []).some((f) => said.includes(f.word)) ||
    (said.some((p) => /[a-z]{3}/.test(p)) && v.models.some((m) => names({ name, by: 'form' }, m.id)))
  );
};
const NOT_THERE = 'is not connected';

/** Null: no model and no agent is meant, or nothing says which. Then the words are words like any other. */
export function whoIsNamed(
  r: Reader,
  o: { clock: Clock; control: ModelControl; facts: ModelFacts; space: string; hasPicture: boolean },
  name: string,
): Named | null {
  const { clock, control, facts, space, hasPicture } = o;
  const agent = name.replace(/ (?:agent|plan)$/, '');
  const known = facts.all();
  const [labelled] = [...signInNames(r)].filter(([, label]) => label.toLowerCase() === agent);
  const seeing = hasPicture ? { seesPictures: true as const } : {};
  if (labelled !== undefined) return { within: { only: { profile: labelled[0] }, ...seeing } };
  const vendors = facts.vendors();
  const vendor = vendors.find((v) => wordsOf(v).includes(agent));
  const isOfAgent = (k: KnownKind): boolean =>
    k.vendor.id === (vendor?.id ?? (isOwnWord(agent) ? agent : null));
  const kind = known.find(isOfAgent);
  if (kind !== undefined) return { within: { vendor: kind.vendor.id, ...seeing } };
  const isLike = (k: KnownKind): boolean => names({ name, by: 'form' }, k.ref.model);
  const like = known.filter(isLike);
  if (vendor === undefined && like.length > 0) {
    const fit = ofOneFamily(name, like);
    return fit === null ? null : theBest(r, { clock, control, space, known, hasPicture }, fit);
  }
  // A paused sign-in offers nothing, but what it has is meant all the same. Nobody knows it from a list when its company is
  // on none, and then the words would be like any other and go to whoever answers here.
  const paused = facts.all({ isPaused: true });
  const resting = paused.find(isOfAgent);
  if (resting !== undefined) return { refused: namedWords(resting.vendor.name, REASONS.paused) };
  if (vendor !== undefined) return { refused: namedWords(vendor.name ?? modelName(agent), NOT_THERE) };
  const [asleep] = (ofOneFamily(name, paused.filter(isLike)) ?? []).toSorted(newestFirst);
  if (asleep !== undefined) return { refused: namedWords(asleep.name, REASONS.paused) };
  return vendors.some((v) => isListed(v, name))
    ? { refused: namedWords(modelName(name.replaceAll(' ', '-')), NOT_THERE) }
    : null;
}

const newestFirst = (a: KnownKind, b: KnownKind): number => byVersion(a.ref.model, b.ref.model);
/** Those that fit the name best. Null: they are of several families, so nothing says which is meant. */
function ofOneFamily(name: string, like: KnownKind[]): KnownKind[] | null {
  const fit = closest(name, like, (k) => k.ref.model);
  return new Set(fit.map((k) => `${k.vendor.id}/${k.family ?? k.ref.model}`)).size === 1 ? fit : null;
}

/** Of those of one family the newest that this space may use, through a sign-in that nothing stands against. */
function theBest(
  r: Reader,
  o: {
    clock: Clock;
    control: ModelControl;
    space: string;
    known: readonly KnownKind[];
    /** What is asked comes with a picture. */
    hasPicture: boolean;
  },
  fit: readonly KnownKind[],
): Named | null {
  const mayBeUsed = optionsFor(r, o, 'talk', contextPolicy(NONE, o.space));
  const newest = fit.toSorted(newestFirst);
  const found = newest.flatMap((k) => mayBeUsed.find((x) => speaksFor(x.ref, k.ref)) ?? []);
  const first =
    found.find((x) => sameModel(x.ref, found[0]?.ref ?? x.ref) && x.not === undefined) ?? found[0];
  const [meant] = newest;
  if (meant === undefined) return null;
  if (first === undefined)
    return { refused: namedWords(shownName(o.known, meant.ref), 'may not be used in this space') };
  // What lasts is theirs to set right. A limit passes, and who answers meanwhile is their choice too: nobody stands in.
  if (first.not !== undefined && LASTING.includes(first.not.why))
    return { refused: namedWords(shownName(o.known, first.ref), REASONS[first.not.why]) };
  return o.hasPicture && !first.seesPictures
    ? { refused: namedWords(shownName(o.known, first.ref), SEES_NOT) }
    : { ref: first.ref };
}
