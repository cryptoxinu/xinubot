import type { Effect } from '@xinu/proto';
import { depthOf } from '../../engine/links.ts';
import type { Run } from '../../engine/types.ts';
import { mcpServer, names } from '../../policy/settings.ts';

// What a run that another one began may use. The policy judges it afterwards like any other call: this only takes away.

export interface Refusal {
  reason: 'depth' | 'peer_reads_only' | 'child_tools' | 'first_talk';
  text: string;
}
/** `by_call`: worked out from the arguments, so it may turn out to be any of the three. */
export type KnownEffect = Effect | 'by_call';
export interface KnownOperation {
  tool: string;
  operation: string;
  effect: KnownEffect;
}

/** The tools that do nothing but begin runs. Whoever was begun by another run is not even shown them. */
export const BEGIN_RUNS: ReadonlySet<string> = new Set(['consult_bot', 'spawn_task']);
/** What a child looks things up with when nobody says more: their reading operations alone. */
const RESEARCH: ReadonlySet<string> = new Set([
  ...['web_search', 'web_fetch', 'transcript', 'files', 'memory', 'wiki'],
]);
export const research = (known: readonly KnownOperation[]): string[] =>
  known.flatMap(({ tool, operation, effect }) =>
    RESEARCH.has(tool) && effect === 'read' ? [`${tool}.${operation}`] : [],
  );

/** Whether this call begins a run, or tells one that did not begin with this run anything. */
const beginsRuns = (tool: string, operation: string): boolean =>
  BEGIN_RUNS.has(tool) || (tool === 'task' && operation === 'handoff');
/** Beside whatever writes: what a bot that was only asked something never touches (rule 6). */
const NOT_FOR_A_PEER: ReadonlySet<string> = new Set([
  ...['ask_owner', 'send_card', 'draft_message', 'browser', 'lookup', 'shell', 'computer', 'other_mac'],
  'sign_in',
]);
/** Only finds tools. What it finds is checked when it is called. */
const ALWAYS = 'tool_search';
/** Of an operation whose effect is worked out for each call: it may do everything but act outside. */
const INSIDE = ':inside';

/** Why this run may not make this call, or null. It holds for whichever way the tool was named. */
export function refusedTo(
  run: Pick<Run, 'link' | 'linkTools' | 'parentId'>,
  call: { tool: string; operation: string; effect: Effect },
): Refusal | null {
  const { tool, operation, effect } = call;
  if (depthOf(run) === 1 && beginsRuns(tool, operation))
    return {
      reason: 'depth',
      text: 'this work was given to you by another run, so you cannot give it on; do it yourself or say what is missing (reason depth)',
    };
  if (run.link === 'consult' && (effect !== 'read' || NOT_FOR_A_PEER.has(tool)))
    return {
      reason: 'peer_reads_only',
      text: 'you were only asked a question, so you can only read; answer with what you know (reason peer_reads_only)',
    };
  const mine = run.linkTools ?? [];
  // The first talk of a new bot, which no run began and the owner has not spoken in yet (L27, rule 30).
  if (run.link === undefined && run.linkTools !== undefined)
    return names(mine, tool, operation)
      ? null
      : {
          reason: 'first_talk',
          text: `in your first talk you have ${mine.join(' and ')} alone; say what you need, and end (reason first_talk)`,
        };
  if (run.link !== 'spawn' || tool === ALWAYS) return null;
  if (names(mine, tool, operation)) return null;
  if (effect !== 'external_effect' && mine.includes(`${tool}.${operation}${INSIDE}`)) return null;
  return {
    reason: 'child_tools',
    text: `${tool}.${operation} is not among the tools that you were given; say in your answer what is missing (reason child_tools)`,
  };
}

/**
 * The tools of a child (rule 5): what was asked for, as far as both the bot that asks and the bot that does the work have
 * it. A list of a bot limits only what acts outside; null is any. `missing`: what was named and is not to be had.
 */
export function childTools(o: {
  asked: readonly string[];
  known: readonly KnownOperation[];
  parent: readonly string[] | null;
  bot: readonly string[] | null;
}): { tools: string[]; missing: string[] } {
  const outside = (tool: string, operation: string): boolean =>
    [o.parent, o.bot].every((list) => list === null || names(list, tool, operation));
  const tools = new Set<string>();
  const missing: string[] = [];
  for (const name of new Set(o.asked)) {
    const found = o.known.flatMap(({ tool, operation, effect }) => {
      if (name !== tool && name !== `${tool}.${operation}`) return [];
      if (beginsRuns(tool, operation)) return [];
      if (effect !== 'external_effect' && effect !== 'by_call') return [`${tool}.${operation}`];
      if (outside(tool, operation)) return [`${tool}.${operation}`];
      return effect === 'by_call' ? [`${tool}.${operation}${INSIDE}`] : [];
    });
    // The tools of a server are not known here, so they count as what acts outside.
    if (mcpServer(name) !== null && outside(name, '')) found.push(name);
    if (found.length === 0) missing.push(name);
    for (const f of found) tools.add(f);
  }
  return { tools: [...tools].sort(), missing };
}
