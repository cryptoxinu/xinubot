import type { BotRecipe, Json, JsonObject, MessageBlock } from '@xinu/proto';
import { MAX_NAME, isLine } from '../bot-file.ts';
import { REST, profileOf } from '../import/convert/identity.ts';
import { withoutOdd } from '../import/convert/memory.ts';

/** More of them than this in one message is a whole installation, and the import of a folder is made for that. */
export const MOST_OLD = 12;
const MOST_DEEP = 3;
/** Fewer characters say nothing of who a bot is. */
const LEAST = 40;
/** Under one of these names another program keeps what a bot is told about itself. */
const TOLD = [
  ...['instructions', 'system_prompt', 'systemPrompt', 'system', 'prompt', 'soul', 'persona', 'profile'],
];
const CALLED = ['name', 'title', 'displayName', 'display_name'];
const LISTS = ['bots', 'agents', 'assistants', 'items', 'data', 'profiles'];

/** What an old bot was told, word for word, and what it was called as far as that is known. */
export interface OldText {
  title: string;
  text: string;
}
/** Something that the owner put into the talk and did not type there: a pasted piece, or a file. */
export type Piece = { text: string } | { blob: string; name: string };

/** The pasted pieces and the text files of a message. What the owner typed around them is a wish, and no text of a bot. */
export function piecesOf(blocks: readonly MessageBlock[]): Piece[] {
  return blocks.flatMap((b): Piece[] => {
    if (b.type === 'attachment')
      return /\.(?:md|markdown|txt|json)$/i.test(b.name) ? [{ blob: b.blob, name: b.name }] : [];
    if (b.type !== 'text') return [];
    const isTyped = b.inputKind === 'typed' || b.inputKind === 'spoken';
    if (!isTyped) return b.text.trim().length < LEAST ? [] : [{ text: b.text }];
    const parts = (b.ranges ?? []).map((r) => b.text.slice(r.start, r.end));
    return parts.filter((x) => x.trim().length >= LEAST).map((text) => ({ text }));
  });
}

const textAt = (o: JsonObject, names: readonly string[]): string => {
  const found = names.map((n) => o[n]).find((v) => typeof v === 'string' && v.trim() !== '');
  return typeof found === 'string' ? found : '';
};
/** The bots in a file of another program. Its form is not known here, so only what is plain is taken. */
function inJson(v: Json, deep = 0): OldText[] {
  if (deep > MOST_DEEP || typeof v !== 'object' || v === null) return [];
  if (Array.isArray(v)) return v.flatMap((x) => inJson(x, deep + 1));
  const text = textAt(v, TOLD);
  if (text.trim().length >= LEAST) return [{ title: textAt(v, CALLED), text }];
  return LISTS.flatMap((name) => (v[name] === undefined ? [] : inJson(v[name], deep + 1)));
}
/** The bots of which one piece tells: a text is one, and a file of JSON can hold several. */
export function oldTextsIn(text: string, file = ''): OldText[] {
  const body = text.replace(/^\uFEFF/, '').trim();
  if (/^[[{]/.test(body))
    try {
      const found = inJson(JSON.parse(body) as Json);
      if (found.length > 0 || /\.json$/i.test(file)) return found;
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e; // a text that begins like that
    }
  if (body.length < LEAST) return [];
  return [{ title: titleOf(body) || file.replace(/\.[^.]+$/, ''), text: body }];
}
/** "You are Trip Planner, …", or the first heading. */
function titleOf(text: string): string {
  const said =
    /^(?:#[^\n]*\n+)?\s*You are ((?:\p{Lu}[\p{L}\p{N}.'’-]*)(?: \p{Lu}[\p{L}\p{N}.'’-]*){0,3})[,.:;\n ]/u.exec(
      text,
    );
  const heading = /^#{1,3} +([^\n]+)$/m.exec(text);
  const title = (said?.[1] ?? heading?.[1] ?? '')
    .replace(/[*_`#]+/g, '')
    .replace(/[.,:;]+$/, '')
    .trim();
  return isLine(title, MAX_NAME) ? title : '';
}

export interface Carried {
  slug: string;
  recipe: BotRecipe;
  /** What the owner should know of it. */
  notes: string[];
}
const OPENING = 'Say in two sentences what you do here, and ask what to begin with.';
/**
 * The draft of a bot out of the text of an old one, for the same card and the same signature as every draft. Its words stay
 * as they were: code copies them, and no model puts them better. It brings no right, no tool, no model and no account.
 */
export function carried({ title, text }: OldText, clean: (text: string) => string): Carried {
  const notes: string[] = [];
  const seen = withoutOdd(text);
  if (seen !== text) notes.push('characters that nobody sees were left out');
  const safe = clean(seen);
  if (safe !== seen) notes.push('what looked like a key or a password was left out');
  const {
    profile,
    slug,
    rest,
    notes: more,
  } = profileOf({
    ...{ folder: clean(withoutOdd(title)), identity: [safe], instructions: [] },
  });
  return {
    slug,
    recipe: {
      ...{ schemaVersion: 1, profile, skills: [], automations: [], plugins: [], tools: [] },
      memory: { core: '', notes: rest === '' ? [] : [{ name: REST, text: `${rest}\n` }] },
      gettingStarted: OPENING,
    },
    notes: [...notes, ...more],
  };
}
