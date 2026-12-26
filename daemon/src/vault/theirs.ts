import type { MessageBlock } from '@xinu/proto';
import { FORWARDED, ownWords, sentencesOf } from '../memory/pass/own-words.ts';
import { addressIn } from '../policy/named-sites.ts';
import { announcesText, dictatedIn } from '../tasks/route/dictated.ts';
import type { SqlDriver } from '../store/index.ts';
import { cueOf, isPasswordWord } from './cues.ts';
import { type Source, sourceId } from './items.ts';
import { isTalk } from './ordinary.ts';
import { type Said, announcesReport, isMine, reportedIn } from './reported.ts';
import { bare, tokens } from './text.ts';

/*
 * Whose words a value stands in. Somebody else's mail, a quote and a text that the owner dictates can hold a value, and it
 * is kept like any other. It never takes the place of the owner's own by itself (R-529, point 5): they are shown one
 * line that says where it comes from, and tap "Use this one" when they mean it.
 *
 * Only the form of a message is sure: what was pasted, quoted or dictated, a question, quotation marks, and a name before
 * the colon. After these "my password" makes it the owner's, and then come the hints of `reported.ts`. All other words
 * replace the older value, and that is said, with Undo.
 */

export type Whose = Said | { by: 'mail' | 'pasted' | 'quoted' | 'dictated' | 'asked' };

/** What the line says before "another password for point.me": only what code knows of the source. */
export function giving(whose: Whose): string {
  switch (whose.by) {
    case 'mail':
      return 'The mail you forwarded gives';
    case 'pasted':
      return 'The text you pasted gives';
    case 'quoted':
      return 'The words you quoted give';
    case 'dictated':
      return 'The text for somebody else gives';
    case 'asked':
      return 'Your question names';
    case 'said':
      return `The words of ${whose.name} give`;
    case 'others':
      return "Somebody else's words give";
  }
}

export interface Place {
  block: number;
  start: number;
  end: number;
}

const NAME = "\\p{Lu}[\\p{L}'’-]+(?: \\p{Lu}[\\p{L}'’.-]*){0,2}";
const ROLE = '(?: ?\\([^()\\n]{1,40}\\))?';
/** "Tom:", "From Tom:", "Tom (IT):", "[10:42] Tom:" at the beginning of a line or a sentence. */
const SPEAKER = new RegExp(
  `^(?:[-–*•] )?(?:[[(]?\\d[\\d/.:, ]*(?:[ap]m)?[\\])]?[ ,–-]+)?(?:(?:[Ff]rom|[Vv]on|[Dd]e|[Dd]a) )?(${NAME})${ROLE}:\\s`,
  'u',
);
/** "I got a line from my landlord: ...": whoever stands after "from", right before the colon. */
const FROM_SOMEBODY = new RegExp(
  `(?<![\\p{L}])(?:[Ff]rom|[Vv]on|[Dd]e|[Dd]a) (?:(${NAME})|(?:my|our|the|mein\\p{L}*|mi|mon|ma) \\p{L}+(?: \\p{L}+)?)${ROLE}:\\s`,
  'u',
);
/** The first line of a mail that lost its mark. */
const HEADER = /^[ \t]*(?:from|von|de|da|van): *\S/imu;
/** "Update:", "Vault:": what stands before the colon says what it is, and nobody speaks. */
const LABELS =
  /^(?:update|note|correction|reminder|user|username|change|sorry|wait|also|again|remember|important|new|access|account|site|vault|credentials|save|keep|store|fix|edit|here|merke|notiz|korrektur|nota)$/iu;
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const FEWEST_WORDS = 3;

/** Whose words a line says that they are, from what stands before the value in it. */
function speakerOf(lead: string, isLabel: (name: string) => boolean): Said | null {
  const starts = [lead, sentencesOf(`${lead}v`).at(-1)?.text ?? ''];
  for (const text of starts) {
    const m = SPEAKER.exec(text);
    // "Email: ann@example.com, password: ..." is a list of fields, and what somebody says has words.
    const words = text.slice(m?.[0].length).match(/(?<!\S)\p{L}+(?!\S)/gu) ?? [];
    const name = m?.[1];
    if (name !== undefined && words.length >= FEWEST_WORDS && !isLabel(name)) return { by: 'said', name };
  }
  const from = FROM_SOMEBODY.exec(starts[1] ?? '');
  if (from === null || (from[1] !== undefined && isLabel(from[1]))) return null;
  return from[1] === undefined ? { by: 'others' } : { by: 'said', name: from[1] };
}

const POLITELY = '^(?:(?:please|and|now|also|ok|okay|hey|hi|so)[ ,]+)*';
/** "Is my password still ...", also without the mark. */
const ASKS_WHETHER = new RegExp(
  `${POLITELY}(?:is|was|isn't|wasn't|does|did|ist|war|es|era|est|était) (?:the|my|our|this|that|it|das|mein|unser|la|mi|nuestra|le|mon|notre)(?![\\p{L}])`,
  'iu',
);
/** "Can you save my password, it is ...?" asks for it to be done. */
const ASKS_TO_KEEP = new RegExp(
  `${POLITELY}(?:(?:can|could|would|will) you (?:please |also |just |now )*(?:save|keep|store|remember|put|add|update|change|set|replace|note|use|log|sign)|(?:kannst|könntest|puedes|podrías|peux|pourrais)(?![\\p{L}]).*(?:speicher|merk|änder|aktualisier|guard|recuerd|recorda|cambi|enregistr|reten|retien|chang))`,
  'iu',
);
/** "Is this right, my password is ...?": it asks about the value, whatever stands between. */
const ASKS_IF_RIGHT = new RegExp(
  `${POLITELY}(?:is|was) (?:this|that|it) (?:still )?(?:right|correct|true|ok|okay)(?![\\p{L}])`,
  'iu',
);
/** "Did I change my password to ...?", "What is my password, ...?", "Can you check if my password is ...?" */
const ASKS_ABOUT_MINE = new RegExp(
  `${POLITELY}(?:(?:do|did|have|had|should|shall|was|am) (?:i|we)|(?:did|have) you|(?:what|which|why)(?:['’]s| is| was| did)|(?:habe|hatte|soll) ich|(?:haben|hatten|sollen) wir|ai-je|(?:[^\\s,;:]+ ){1,6}(?:if|whether|ob) (?:my|our|mein\\p{L}*|unser\\p{L}*))(?![\\p{L}])`,
  'iu',
);
const COURTESY = new RegExp(POLITELY, 'iu');
const CLAUSE = /[,;:–—](?=\s)/u;
/**
 * The sentence asks about the value. Any question mark after it says so, unless it is "my password": then a request can
 * follow the value or stand before it, and only a sentence that begins like a question about it is one (TK-37).
 */
function isAsked(text: string, p: Place, o: { isOwn: boolean; calls: RegExp | null }): boolean {
  const s = sentencesOf(text).find((x) => x.start <= p.start && p.start < x.end);
  if (s === undefined) return false;
  const lead = o.calls?.exec(s.text)?.[0].length ?? 0;
  const said = s.text.slice(lead);
  if (ASKS_TO_KEEP.test(said) || ASKS_TO_KEEP.test(s.text)) return false;
  const hasMark = text.slice(p.end, s.end).includes('?');
  if (!o.isOwn) return hasMark || ASKS_WHETHER.test(said);
  if (ASKS_IF_RIGHT.test(said)) return true;
  const from = lead + (COURTESY.exec(said)?.[0].length ?? 0);
  const [first = '', ...more] = text.slice(s.start + from, p.start).split(CLAUSE);
  if (ASKS_WHETHER.test(said)) return isMine(first);
  // "Did you get my new password, it is ...?" gives it: words of their own stand before the value.
  return hasMark && ASKS_ABOUT_MINE.test(said) && !more.some((x) => /\p{L}/u.test(x));
}
/** "Atlas, ..." and "Hey Atlas ...": a bot is called before it is told or asked something. */
function callsOf(names: readonly string[]): RegExp | null {
  const known = names.filter((n) => n.trim() !== '').map((n) => n.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&'));
  return known.length === 0
    ? null
    : new RegExp(
        `^(?:(?:hey|hi|hello|ok|okay|so|and|now|please)[ ,]+)*(?:${known.join('|')})(?:[ ,:!–—-]+)`,
        'iu',
      );
}

const IN_QUOTES = /"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»|(?<![\p{L}\p{N}])‘[^’]*’(?![\p{L}\p{N}])/gu;
/** In quotation marks with more than the value: they quote what is said. Around a value alone they only show it. */
function isQuoted(text: string, p: Place, all: readonly Place[]): boolean {
  const [from, to] = paragraphAt(text, p);
  return [...text.slice(from, to).matchAll(IN_QUOTES)].some((m) => {
    const [start, end] = [from + m.index + 1, from + m.index + m[0].length - 1];
    if (p.start < start || p.start >= end) return false;
    const more = [...text.slice(start, end)].filter(
      (_, i) => !all.some((x) => x.block === p.block && x.start <= start + i && start + i < x.end),
    );
    return /\p{L}/u.test(more.join(''));
  });
}
function paragraphAt(text: string, p: Place): [number, number] {
  const before = [...text.slice(0, p.start).matchAll(/\n[ \t]*\n/gu)].at(-1);
  const after = /\n[ \t]*\n/u.exec(text.slice(p.end));
  return [
    before === undefined ? 0 : before.index + before[0].length,
    after === null ? text.length : p.end + after.index,
  ];
}
const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;

/** Where words that the owner did not type come from. */
function sourceOf(b: MessageBlock | undefined, p: Place): Whose {
  if (b?.type !== 'text') return { by: 'others' };
  const line = lineStart(b.text, p.start);
  if (/^[ \t]*>/u.test(b.text.slice(line))) return { by: 'quoted' };
  const mail = FORWARDED.exec(b.text);
  if ((mail !== null && mail.index <= p.start) || HEADER.test(b.text.slice(0, line))) return { by: 'mail' };
  const range = (b.ranges ?? []).find((r) => r.start < p.end && p.start < r.end);
  return { by: (range?.kind ?? b.inputKind) === 'pasted' ? 'pasted' : 'quoted' };
}

/** What the message before this one said of it. */
export type Announced = Whose | null;
export interface Told {
  /** The words of each block that are the owner's own, with spaces for all else, so a place in them is that place. */
  own: string[];
  /**
   * Whose words give a thing. Null: the owner's own, also where its value was copied alone into them, as out of a list of
   * passwords. `labels`: what the thing is called.
   */
  whose: (
    places: readonly Place[],
    o: {
      labels: readonly string[];
      /** The message before this one announced a value of the owner's own: "my password for point.me is". */
      isAwaited?: boolean;
    },
  ) => Whose | null;
}
/** Reads whose words are whose. `names`: of the bots and the tasks, which speak to nobody. */
export function told(blocks: readonly MessageBlock[], announced: Announced, names: readonly string[]): Told {
  const texts = blocks.map((b) => (b.type === 'text' ? b.text : ''));
  const typed = blocks.map((b) => (b.type === 'text' ? ownWords([b]) : ''));
  const starts = typed.map((_, i) => typed.slice(0, i).reduce((n, x) => n + x.length + 1, 0));
  const joined = typed.join('\n');
  const dictated = dictatedIn(joined).filter((d) => d.isSure);
  const reported = reportedIn(joined);
  const isMineAt = (at: number): boolean =>
    isMine(sentencesOf(joined).find((s) => s.start <= at && at < s.end)?.text ?? '');

  let rest = joined;
  for (const { start, end } of [...dictated, ...reported])
    rest = rest.slice(0, start) + rest.slice(start, end).replace(/[^\n]/gu, ' ') + rest.slice(end);
  const own = typed.map((x, i) => rest.slice(starts[i], (starts[i] ?? 0) + x.length));

  const calls = names.map(letters);
  const called = callsOf(names);
  const hosts = texts
    .flatMap((x) => x.split(/\s+/u))
    .flatMap(
      (w) =>
        addressIn(w)
          ?.toLowerCase()
          .replace(/^\w+:\/\//u, '') ?? [],
    );
  const isLabel = (labels: readonly string[]) => {
    // Where a site is named, the name of the thing can be taken from whoever speaks: "Tom: the password for point.me".
    const known = [...(hosts.length > 0 ? [] : labels.map(letters)), ...calls];
    return (name: string): boolean => {
      const words = name.split(' ');
      return (
        known.includes(letters(name)) ||
        words.every(isTalk) ||
        // "PS:", "FYI:"
        /^\p{Lu}{2,4}$/u.test(name) ||
        words.some(
          (w) =>
            LABELS.test(w) ||
            isPasswordWord(bare(w)) ||
            cueOf(bare(w)) !== undefined ||
            calls.includes(letters(w)),
        ) ||
        hosts.some((h) =>
          h.split('.').some((part) => [name, ...words].some((w) => letters(w) === letters(part))),
        )
      );
    };
  };
  /** The value alone stands in what they typed, and was copied into it. */
  const isCopied = (p: Place, isAwaited: boolean): boolean => {
    const [text, mine] = [texts[p.block] ?? '', typed[p.block] ?? ''];
    const line = lineStart(text, p.start);
    const isStrange = [...text.slice(line, p.start)].some(
      (c, i) => /[\p{L}\p{N}>]/u.test(c) && mine[line + i] === ' ',
    );
    const before = typed.slice(0, p.block).join('\n') + mine.slice(0, p.start);
    return !isStrange && (isAwaited || /\p{L}/u.test(before.split(/\n[ \t]*\n/u).at(-1) ?? ''));
  };
  const whoseAt = (
    p: Place,
    all: readonly Place[],
    { labels, isAwaited = false }: { labels: readonly string[]; isAwaited?: boolean },
  ): Whose | null => {
    const text = texts[p.block] ?? '';
    const at = (starts[p.block] ?? 0) + p.start;
    const isIn = (x: { start: number; end: number }): boolean => x.start <= at && at < x.end;
    if (!/\S/u.test(typed[p.block]?.slice(p.start, p.end) ?? '') && !isCopied(p, isAwaited))
      return sourceOf(blocks[p.block], p);
    if (dictated.some(isIn) || announced?.by === 'dictated') return { by: 'dictated' };
    const line = lineStart(text, p.start);
    if (HEADER.test(text.slice(0, line))) return { by: 'mail' };
    const speaker = speakerOf(text.slice(line, p.start), isLabel(labels));
    if (speaker !== null) return speaker;
    if (isAsked(text, p, { isOwn: isMineAt(at), calls: called })) return { by: 'asked' };
    if (isQuoted(text, p, all)) return { by: 'quoted' };
    if (isMineAt(at)) return null;
    return announced ?? reported.find(isIn)?.whose ?? null;
  };
  return {
    own: announced === null ? own : own.map((x) => (isMine(x) ? x : x.replace(/[^\n]/gu, ' '))),
    whose(places, o) {
      for (const p of places) {
        const found = whoseAt(p, places, o);
        if (found !== null) return found;
      }
      return null;
    },
  };
}

const NEXT_MS = 60 * 60_000;
/** "Put my next message in the vault.": what comes is a thing of his own. */
const isForTheVault = (sentence: string): boolean =>
  tokens(sentence).some((t) => {
    const w = bare(t.text);
    return /^(?:vault|tresor|remember|merk\p{L}*)$/u.test(w) || isPasswordWord(w) || cueOf(w) !== undefined;
  });
/**
 * The owner's message before this one said that a text for somebody else comes, or what somebody else writes. `source`: this
 * one is stored already, and what was said after it announces nothing.
 */
export function announcedIn(
  r: Pick<SqlDriver, 'prepare'>,
  thread: string,
  now: number,
  source?: Source,
): Announced {
  const isMessage = source !== undefined && 'messageId' in source;
  const said =
    source === undefined
      ? undefined
      : r
          .prepare(`SELECT created_at FROM ${isMessage ? 'messages' : 'cards'} WHERE id = ?`)
          .get([sourceId(source)]);
  const at = said === undefined ? now : Number(said['created_at']);
  const last = r
    .prepare(
      `SELECT blocks FROM messages m WHERE thread_id = ?1 AND source = 'owner' AND created_at > ?2
         AND iif(?4 IS NULL, created_at <= ?3, n < (SELECT n FROM messages WHERE id = ?4))
         AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = m.device_id AND d.is_owners = 0)
       ORDER BY n DESC LIMIT 1`,
    )
    .get([thread, at - NEXT_MS, at, isMessage ? source.messageId : null]);
  if (last === undefined) return null;
  const blocks = JSON.parse(String(last['blocks'])) as MessageBlock[];
  const words = blocks.map((b) => ownWords([b])).join('\n');
  // Where it may be such a text only, it is the owner's own: that is said when it replaces something, with Undo.
  if (announcesText(words) === 'sure' && !isForTheVault(words)) return { by: 'dictated' };
  return announcesReport(sentencesOf(words).at(-1)?.text ?? '');
}
