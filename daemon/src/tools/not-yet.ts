import { Registry } from '../registry.ts';
import type { Tool, Unsupported } from './types.ts';

/** Of a refusal for which its tool has no row: part of this build is not there, and there is nothing more to say of it. */
const PLAIN: Unsupported = { kind: 'not_built', what: 'Xinu Bot cannot do this yet.' };

/** The row of that name in the table of the tool. Whoever gave the name has no part in the words. */
export function rowOf({ notYet = {} }: Pick<Tool, 'notYet'>, row: string): Unsupported | undefined {
  return Object.hasOwn(notYet, row) ? notYet[row] : undefined;
}
/** Every `unsupported` has a kind (L87, rule 11), also one that a part below the tool has thrown. */
export function kindOf(tool: Pick<Tool, 'notYet'> | undefined, row: string | undefined): Unsupported {
  return (tool === undefined || row === undefined ? undefined : rowOf(tool, row)) ?? PLAIN;
}

/** A time that is named is a promise, and nobody has made one (rule 14). */
const PROMISE =
  /\b(?:soon|shortly|later|tomorrow|next|upcoming|coming|planned|days?|weeks?|months?|quarters?|years?|january|february|march|april|in may|june|july|august|september|october|november|december|q[1-4]|20\d\d)\b/i;
const MOST_CHARS = 300;

/** Why these are no words for the owner, for whoever wrote them. */
export function wordsFault({ what, nearest }: Unsupported): string | null {
  for (const text of [what, ...(nearest === undefined ? [] : [nearest])]) {
    if (text.trim() === '' || text.length > MOST_CHARS) return 'has no words or too many';
    const promise = PROMISE.exec(text)?.[0];
    if (promise !== undefined) return `promises a time: ${promise}`;
  }
  return null;
}

type Built = NonNullable<Unsupported['build']>;
const builders = new Registry<Built, true>('builder');
/**
 * In `wire`, by the lane whose bots can build such a thing: from then on "not yet" offers it (R-335). The scheduler does it
 * for a job and the skills for a skill. A system has nobody yet: the module of L41a calls `registerBuilder('system')` in
 * its `wire`, and until then a row that would need one says why and what is nearest, and offers nothing.
 */
export const registerBuilder = (what: Built): void => builders.add(what, true);
export const canBuild = (what: Built): boolean => builders.get(what) !== undefined;

const A: Readonly<Record<Built, string>> = { system: 'a system', job: 'a job', skill: 'a skill' };

/**
 * What the model reads: the kind, why, the nearest thing that can be done now and, when `offers`, that it may be built.
 * `said` is what was thrown, for a refusal that knows more of this one call than the table does.
 */
export function wordsFor(u: Unsupported, o: { said?: string; offers: boolean }): string {
  return [
    `unsupported (${u.kind}): ${o.said ?? u.what}`,
    ...(u.nearest === undefined ? [] : [`The nearest thing: ${u.nearest}`]),
    ...(o.offers && u.build !== undefined ? [`Offer once to build ${A[u.build]} that does it.`] : []),
  ].join('\n');
}
