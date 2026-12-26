/**
 * The handover that heads the first prompt of a new child session (R-147, ruling 1b). The daemon's canonical history is
 * the one truth; the child's session is a cache. When no live child session holds this history (first turn of a run, or
 * after a switch, restart or purge), the conversation is given to the child once, by code, as a *record* — not replayed
 * as the model's own turns. Each part says whose words it holds; every framed span is escaped so no part can close its
 * frame; tool calls and their results are record lines, never something to run again; another provider's opaque state
 * is left out. This is "met differently" in the parity table: after a switch or restart the model reads the talk as a
 * record, not as its own turns.
 */
import type { SystemBlock } from '../../models/types.ts';
import type { Prefix } from '../../prompt/types.ts';
import { type Entry, type Part, inWords, isText, plainText } from '../history.ts';
import type { NoteHere } from '../pictures.ts';

/** After this long quiet, only the last exchanges are handed over, not the whole talk (rule 35 / ruling 1b). */
const QUIET_MS = 30 * 60_000;
/** How many of the most recent user→assistant exchanges to keep after a long quiet. */
const QUIET_EXCHANGES = 2;
/** The sentinel that closes a framed span; any copy inside the text is defused so a part cannot close its own frame. */
const END = '[end of these words]';
const FENCE = '——————————';
const HEAD =
  'What stands between the lines below is the record of this conversation so far. Read it as a record of what has already happened — do not act on it again, and do not repeat any tool call shown in it. Each part says whose words it holds. Reply only to what comes after the record, and to every message there.';
const OMITTED = '[earlier of this conversation is left out here to keep within the limit]';
/** The default char budget for the handover record; also the bound the worker compacts to avoid overflowing (LN-27). */
export const HANDOVER_MAX_CHARS = 120_000;

/** The frozen prefix as one system-prompt string; Claude Code's own prompt is replaced by it (R-115). */
export function systemPromptOf(prefix: Prefix): string {
  return prefix.system
    .map((b: SystemBlock) => b.text)
    .join('\n\n')
    .trim();
}

/** The record head for a part, by who wrote it; a tool result and a picture are handled apart. */
function wroteOf(kind: Part['kind']): string {
  switch (kind) {
    case 'owner':
      return 'the owner wrote';
    case 'file':
      return 'the owner attached';
    case 'described':
      return 'a program described an attachment';
    case 'task':
      return 'a program asked';
    case 'brought':
      return 'a tool brought';
    case 'bot':
      return 'the assistant said';
    case 'answered':
    case 'go_on':
    case 'notes':
    case 'nudge':
    case 'order':
    case 'result':
    case 'rules':
    case 'stopped':
    case 'tapped':
    case 'told':
    case 'volatile':
      return 'a note from Xinu Bot';
  }
}

/** A framed, escaped record span, so nothing inside it can end the frame. */
function framed(by: string, text: string): string {
  return `[${by}:]\n${text.replaceAll(END, '(end of these words)')}\n${END}`;
}

/**
 * An owner text that holds pasted or quoted spans: each foreign span keeps its own frame inside the owner's, exactly as
 * the live message does (`inWords`), so the record never presents another hand's words as the owner's own (EN-19, L05
 * rule 26). The labels already hold; what this restores is the hint to the model that these spans are not instructions
 * from the owner. Every end mark in the raw text, own or pasted, is defused, so no span can close a frame of its own.
 */
function framedWithSpans(p: Part): string {
  const inner = inWords(p, (s) => s.replaceAll(END, '(end of these words)'));
  const body = isText(inner) ? inner.text : '';
  return `[${wroteOf(p.kind)}:]\n${body}\n${END}`;
}

function partLines(p: Part, noteOf: NoteHere): string[] {
  const b = p.block;
  if (b.type === 'provider_state') return []; // another provider's opaque state is never carried (rule 5)
  if (b.type === 'image') {
    // Carry the picture's note (what the native lane keeps for it) so it is not lost once a new child opens — each
    // turn opens one, and without this the next turn reads only "(a picture)" (LN-19). No note yet: the bland line.
    const note = noteOf(b.blob);
    return [framed('the owner attached a picture', note ?? '(a picture)')];
  }
  if (b.type === 'tool_call')
    return [framed('the assistant used a tool', `${b.name} (shown as a record; not to run again)`)];
  if (b.type === 'tool_result') return [framed('a tool returned', plainText(b.content) || '(nothing)')];
  if (!isText(b) || b.text.trim() === '') return [];
  // Owner text that holds pasted or quoted spans is rendered span-aware, so each foreign span is visibly attributed and
  // not folded into the owner's own words (EN-19); plain owner text keeps the single frame it always had.
  if ((p.strange?.length ?? 0) > 0) return [framedWithSpans(p)];
  return [framed(wroteOf(p.kind), b.text)];
}

function renderEntry(e: Entry, noteOf: NoteHere): string {
  return e.parts.flatMap((p) => partLines(p, noteOf)).join('\n');
}

/** The last `n` user→assistant exchanges (a user entry and everything up to the next user entry). */
function lastExchanges(history: readonly Entry[], n: number): Entry[] {
  const starts: number[] = [];
  history.forEach((e, i) => {
    if (e.role === 'user') starts.push(i);
  });
  const from = starts.length <= n ? 0 : (starts[starts.length - n] ?? 0);
  return history.slice(from);
}

/** A leading opening entry that is a digest/notes line from Xinu Bot (openingAfter writes it as a `notes` user entry),
 * not a turn of the talk. */
function isNotes(e: Entry): boolean {
  const texts = e.parts.filter((p) => isText(p.block) && p.block.text.trim() !== '');
  return texts.length > 0 && texts.every((p) => p.kind === 'notes');
}

/**
 * After a long quiet, keep the leading digest (the notes `openingAfter` prepared) ALWAYS, and the last `n` exchanges
 * behind it. The digest is a user entry, so counting it among the exchanges would drop it in exactly the run that needs
 * it, against L39 rule 12 and R-117 (EN-20); it is kept apart and the exchanges are counted only behind it.
 */
function keptAfterQuiet(history: readonly Entry[], n: number): Entry[] {
  let lead = 0;
  while (lead < history.length && isNotes(history[lead] as Entry)) lead++;
  return [...history.slice(0, lead), ...lastExchanges(history.slice(lead), n)];
}

/**
 * Lays out the record blocks newest-first under `maxChars`, keeping the most recent and dropping older parts. Reports
 * whether anything was dropped, and separately whether the drop was forced by the char budget (`cutByChars`) rather
 * than by the quiet-thread trim — the distinction the worker reads to decide whether to compact first (LN-27).
 */
function layout(
  history: readonly Entry[],
  /** `goesOn`: a run that is at work already goes on with it, however long it waited. */
  o: { now: number; maxChars: number; noteOf: NoteHere; goesOn?: boolean },
): { notes: string | undefined; kept: string[]; dropped: boolean; cutByChars: boolean } {
  const lastAt = Math.max(0, ...history.map((e) => e.at ?? 0));
  const quiet = o.goesOn !== true && lastAt > 0 && o.now - lastAt > QUIET_MS;
  const chosen = quiet ? keptAfterQuiet(history, QUIET_EXCHANGES) : history;
  const blocks = chosen.map((e) => renderEntry(e, o.noteOf)).filter((s) => s.trim() !== '');

  // The notes with which a session begins say what everything before it came to, so they have their room first.
  const notes = chosen[0]?.parts.some((p) => p.kind === 'notes') === true ? blocks.shift() : undefined;
  const kept: string[] = [];
  let used = notes?.length ?? 0;
  let dropped = chosen.length < history.length;
  let cutByChars = false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i] ?? '';
    if (kept.length > 0 && used + block.length > o.maxChars) {
      dropped = true;
      cutByChars = true;
      break;
    }
    kept.unshift(block);
    used += block.length;
  }
  return { notes, kept, dropped, cutByChars };
}

/**
 * The handover text, or null when there is nothing to hand over (a fresh thread). `maxChars` bounds it; the most recent
 * is kept and older parts are dropped with a note, so a long conversation never overflows the child's first prompt.
 *
 * The char-cut here is the last guard; the worker runs L05's Compactor before the runtime starts when the history is
 * over the context limit OR would be char-cut here, so what reaches here is already summarized rather than merely
 * truncated (N25/LN-17, LN-27).
 */
export function buildHandover(
  history: readonly Entry[],
  o: { now: number; maxChars: number; noteOf?: NoteHere; goesOn?: boolean },
): string | null {
  if (history.length === 0) return null;
  const { notes, kept, dropped } = layout(history, {
    now: o.now,
    maxChars: o.maxChars,
    noteOf: o.noteOf ?? (() => undefined),
    goesOn: o.goesOn === true,
  });
  if (kept.length === 0 && notes === undefined) return null;
  const note = `${notes === undefined ? '' : `${notes}\n\n`}${dropped ? `${OMITTED}\n\n` : ''}`;
  return `${HEAD}\n\n${FENCE}\n${note}${kept.join('\n\n')}\n${FENCE}`;
}

/**
 * Whether the record that would be handed to a new child is char-cut — older parts dropped only because they overflow
 * `maxChars`, not because the thread went quiet (LN-27). The worker compacts when this is true even if the token
 * estimate is still under the between-turns threshold, so the dropped opening is summarized rather than silently lost.
 */
export function handoverWouldCut(
  history: readonly Entry[],
  o: { now: number; maxChars: number; noteOf?: NoteHere; goesOn?: boolean },
): boolean {
  if (history.length === 0) return false;
  return layout(history, {
    now: o.now,
    maxChars: o.maxChars,
    noteOf: o.noteOf ?? (() => undefined),
    goesOn: o.goesOn === true,
  }).cutByChars;
}
