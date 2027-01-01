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
import { closest, isOwnWord, matches, names, partsOf } from './words.ts';

/**
 * Whom the owner named for one message (R-736): a model, or an agent of whose models the task picks one. `refused`: the
 * sentence that stands in the place of an answer, as that one cannot be had here and nobody else is asked for it. `of`: the
 * agent that was named, when the model is the one that its order went to before. `isGiven`: the owner gave it an order that
 * was turned down, with a tap on that very model.
 */
export type Named = { ref: ModelRef; of?: Within; isGiven?: true } | { within: Within } | { refused: string };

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
  // A paused sign-in offers nothing, but what it has is meant all the same. Nobody knows it from a list when its company is
  // on none, and then the words would be like any other and go to whoever answers here.
  const paused = facts.all({ isPaused: true });
  const resting = paused.find(isOfAgent);
  const isThere = known.some((k) => matches(name, k.ref.model) === 'whole');
  if (resting !== undefined && !isThere) return { refused: namedWords(resting.vendor.name, REASONS.paused) };
  if (vendor !== undefined) return { refused: namedWords(vendor.name ?? modelName(agent), NOT_THERE) };
  const isLike = (k: KnownKind): boolean => names({ name, by: 'form' }, k.ref.model);
  const [like, asleep] = [known.filter(isLike), paused.filter(isLike)];
  // One that is only like the name does not answer for one that rests and has exactly that name or that version.
  const meant = new Set(closest(name, [...like, ...asleep], (k) => k.ref.model));
  const awake = like.filter((k) => meant.has(k));
  if (awake.length > 0) {
    const fit = ofOneFamily(name, awake);
    return fit === null ? null : theBest(r, { clock, control, space, known, hasPicture }, fit);
  }
  // Whichever of them is meant rests, also when nothing says which.
  const [rests] = (ofOneFamily(name, asleep) ?? []).toSorted(newestFirst);
  const inWords = modelName(name.replaceAll(' ', '-'));
  if (asleep.length > 0) return { refused: namedWords(rests?.name ?? inWords, REASONS.paused) };
  return vendors.some((v) => isListed(v, name)) ? { refused: namedWords(inWords, NOT_THERE) } : null;
}

/**
 * An order that is sent once more goes to the very model that it went to before: one that the same name leads to by now,
 * as that one is gone or a newer one has come, was not asked for it. Of an agent that was named the task does not pick
 * anew either: who it would pick now has not been given these words, and only a tap of the owner gives them to another.
 */
export function asBefore(
  found: Named | null,
  o: {
    name: string;
    before: Pick<ModelRef, 'provider' | 'model'>;
    known: readonly KnownKind[];
    /** What those sign-ins offer that are paused. */
    paused: readonly KnownKind[];
  },
): Named | null {
  const { name, before, known, paused } = o;
  const isIt = ({ provider, model }: ModelRef): boolean =>
    provider === before.provider && model === before.model;
  if (found === null || 'refused' in found) return found;
  if ('within' in found) {
    const { within } = found;
    const isOfIt = ({ ref, vendor }: KnownKind): boolean =>
      within.only === undefined ? vendor.id === within.vendor : ref.profile === within.only.profile;
    const own = known.filter(isOfIt);
    // Of a company each account with that very model is as good. A sign-in that was named is that one alone.
    const same =
      own.find((k) => isIt(k.ref)) ??
      (within.only === undefined ? own.find((k) => k.ref.model === before.model) : undefined);
    if (same !== undefined) return { ref: same.ref, of: within };
    const rests = paused.some((k) => isOfIt(k) && isIt(k.ref));
    // What else went out with this order was for nobody of that agent.
    if (!rests && [...known, ...paused].some((k) => isIt(k.ref))) return found;
    return {
      refused: namedWords(modelName(before.model), rests ? REASONS.paused : 'is not there any more'),
    };
  }
  if (isIt(found.ref)) return found;
  // What else went out with this order was none of its name.
  if (!names({ name, by: 'form' }, before.model)) return found;
  const same = known.find((k) => isIt(k.ref));
  return same === undefined
    ? { refused: namedWords(modelName(before.model), 'is not there any more') }
    : { ref: same.ref };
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
