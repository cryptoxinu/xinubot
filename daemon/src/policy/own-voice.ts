import { ofItself } from '../voices/of-itself.ts';
import type { ProposedAction } from './types.ts';

/** What one of these does stays with the owner: a command, a file of theirs, and what a bot is told of itself. */
const NOT_FOR_PEOPLE: ReadonlySet<string> = new Set(['shell', 'files', 'files_write', 'bot_admin']);

/** Every text in a value, however deep. */
function textsIn(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v !== 'object' || v === null) return [];
  return Object.values(v).flatMap(textsIn);
}
function parsed(text: string): unknown {
  if (!/^\s*[[{"]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
type Outgoing = Pick<ProposedAction, 'tool' | 'target' | 'payload' | 'typed' | 'reach'>;
/** The words of an effect that somebody else can read. What a card says around them is ours, and is none of them. */
function wordsFor(a: Outgoing): string[] {
  if (a.typed !== undefined) return [a.typed.text];
  if (a.reach === 'own' || NOT_FOR_PEOPLE.has(a.tool) || a.tool === 'browser') return [];
  // Its payload shows what stood in the event before as well, and somebody else may have written that.
  if (a.tool === 'calendar') return [...textsIn(a.target['after']), ...textsIn(a.target['comment'])];
  const { subject } = a.target;
  return [...textsIn(subject), ...textsIn(parsed(new TextDecoder().decode(a.payload)))];
}

/**
 * Where an effect outside speaks of its writer as a program or as somebody who writes for the owner (R-547, point 5). All
 * that leaves in the owner's name comes by here: a draft, a note of a calendar, a form, a chat on a page and the tool of a
 * server. Null: nowhere.
 */
export function speaksOfItself(a: Outgoing, owner: string | null): string | null {
  const names = owner === null ? [] : [owner];
  for (const text of wordsFor(a)) {
    const [one] = ofItself(text, names);
    if (one !== undefined) return one.found;
  }
  return null;
}
