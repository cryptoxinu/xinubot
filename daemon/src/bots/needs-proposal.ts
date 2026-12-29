import type { Json, JsonObject, Origin, ProposalKind } from '@xinu/proto';
import type { HomeKind } from './home-paths.ts';
import { kindOf } from './home-paths.ts';

/** Who wants to change a file of `home/`, and whose words the new text is. */
export interface Wish {
  by: 'owner' | 'bot' | 'disk';
  origin: Origin;
  kind: HomeKind;
  /** Of a bot: whether the file is its own, in the space of its run. */
  own: boolean;
  /** Of a bot: whether it may propose for the other bots of the space too. */
  forOthers: boolean;
  /** Something from outside was read before. */
  tainted: boolean;
  /** Of a bot: it writes down something for itself with `memory.save`, and changes nothing that stands there. */
  saves?: true;
}
export type Way = 'direct' | 'proposal' | 'refused';

/**
 * What a bot may propose to change (rule 15). `soul` and `bot` are read in every space of the bot, so whatever else may
 * hold at once some day, a change of them that was born in one space needs the owner's yes.
 */
const OF_A_BOT: readonly HomeKind[] = ['soul', 'memory', 'note', 'bot'];

/**
 * The one place that says which change of a file holds at once, which one waits for the owner, and which one nobody
 * makes. What gives a bot more rights waits for a signature in every case: `Edits` splits it off. That something from
 * outside was read makes a sheet of a change and never a no (R-709).
 */
export function wayOf(w: Wish): Way {
  if (w.by === 'owner') return 'direct';
  if (w.by === 'disk') return 'proposal';
  if (!OF_A_BOT.includes(w.kind)) return 'refused';
  if (w.saves === true && w.own && w.kind === 'note' && !w.tainted) return 'direct';
  return w.own || w.forOthers ? 'proposal' : 'refused';
}

/** The settings of a bot, in a talk that has read something from outside: a tap is not enough for them. */
export const isSignedFor = (w: Pick<Wish, 'kind' | 'tainted'>): boolean => w.kind === 'bot' && w.tainted;

const SIGNED: readonly ProposalKind[] = ['rule', 'automation', 'bot', 'recipe', 'extension'];
/** Files of a skill that are read and not run. */
const READ_ONLY = /\.(?:md|txt|json|ya?ml|csv)$/i;

/**
 * Whether accepting takes a signature by the approval key: what runs later without another question does, and so does
 * taking away who a bot is, or how the owner writes.
 */
export function needsKey(kind: ProposalKind, change: Json): boolean {
  if (SIGNED.includes(kind)) return true;
  if (kind !== 'skill' && kind !== 'home_edit') return false;
  // Code has found a script in it, a tool that it asks for anew, that it would be used more often, or settings of a bot
  // that may come from outside.
  if (isObject(change) && change['asks'] !== undefined) return true;
  return filesIn(change).some(({ path, isGone }) => {
    const of = kindOf(path);
    if (of === null || of === 'automation' || of === 'system' || (of === 'skill' && isScript(path)))
      return true;
    return isGone && (of === 'soul' || of === 'bot' || (of === 'voice' && path.endsWith('/CARD.md')));
  });
}
/** Whether a file of a skill is one that could be run. */
export const isScript = (path: string): boolean => /\/scripts\//.test(path) || !READ_ONLY.test(path);
const isObject = (v: Json): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
function filesIn(change: Json): { path: string; isGone: boolean }[] {
  const files = isObject(change) ? change['files'] : null;
  // A change that names no file is one of which we know nothing.
  if (!Array.isArray(files)) return [{ path: '', isGone: false }];
  return files.map((f) =>
    typeof f === 'object' && f !== null && !Array.isArray(f) && typeof f['path'] === 'string'
      ? { path: f['path'], isGone: f['text'] === null }
      : { path: '', isGone: false },
  );
}
