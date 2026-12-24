/** The tools that every request holds, in the order in which all bots get them. A change costs every cache once. */
export const TOOL_ORDER = [
  'ask_owner',
  'send_card',
  'draft_message',
  'files',
  'files_write',
  'shell',
  'web_search',
  'web_fetch',
  'browser',
  'sign_in',
  'memory',
  'session_search',
  'task',
  'consult_bot',
  'spawn_task',
  'skill',
  'tool_search',
  'tool_call',
] as const;

export const MAX_PINS = 2;
export const MAX_TOOLS = TOOL_ORDER.length + MAX_PINS;

/** A tool that is not in the list comes after those that are, by name. */
export function inOrder<T extends { name: string }>(tools: readonly T[]): T[] {
  const place = (name: string): number => {
    const i = (TOOL_ORDER as readonly string[]).indexOf(name);
    return i < 0 ? TOOL_ORDER.length : i;
  };
  return [...tools].sort((a, b) => place(a.name) - place(b.name) || (a.name < b.name ? -1 : 1));
}
