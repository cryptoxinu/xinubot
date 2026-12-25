import type { MessageBlock } from '@xinu/proto';
import { ownWords, sentencesOf } from '../memory/pass/own-words.ts';
import { addressIn } from '../policy/named-sites.ts';
import { announcesText, dictatedIn } from '../tasks/route/dictated.ts';
import type { SqlDriver } from '../store/index.ts';

/*
 * Whose words a value stands in. Somebody else's mail, a quote, "Tom says the password is ..." and a text that the owner
 * dictates for others can hold a value, and it is kept like any other. It never takes the place of the owner's own by
 * itself (R-529, TK-28): they are shown one line, and tap "Use this one" when they mean it.
 */

const SAYS =
  "say|says|said|tells|told|writes|wrote|written|texts|texted|mails|mailed|e-?mailed|sends|sent|gives|gave|claims|claimed|mentions|mentioned|messaged|posted|replied|replies|answered|answers|forwarded|asked|asks|wants|thinks|reckons|whispered|sagt|sagte|schreibt|schrieb|meint|meinte|schickt|schickte|gab|dice|dijo|escribe|escribió|manda|mandó|dit|écrit|envoie|raconte|m'a (?:dit|écrit|envoyé|donné)|hat (?:mir )?(?:\\p{L}+ )?(?:gesagt|geschrieben|geschickt|gegeben)|ha (?:dicho|escrito|mandado)";
const OPENS = '^(?:(?:and|so|ok|okay|hey|hi|look|also|well|now|btw|by the way|fyi|und|also|y|et)[ ,:]+)*';
/** Somebody other than he and the bot says it: "Tom says", "my colleague just told me", "the bank has sent me". */
const SAID_BY = new RegExp(
  `${OPENS}(?!(?:i|i've|i'd|we|we've|you|ich|wir|du|yo|je|nous|tu|please|always|never|don't|just)(?![\\p{L}'])|(?:here|this|that) is the )(?:[\\p{L}\\p{N}.&'-]+ ){1,5}?(?:${SAYS})(?![\\p{L}])`,
  'iu',
);
const TOLD_HIM =
  /(?<![\p{L}])(?:i was (?:told|sent|given)|i (?:got|have|received|copied) (?:it|this|that|these|them|a (?:mail|message|text|letter|note)|an e-?mail) (?:from|off|out of)|according to|as per|laut|según|selon|d'après|(?:it|the \p{L}+|this (?:mail|message|letter|note|text)) (?:says|said|reads|goes|sagt)|says here|quote|zitat)(?![\p{L}])/iu;
/** "..., says Tom." and, in the sentence after it, "That's what Ida wrote me." */
const SAID_AFTER = new RegExp(
  `(?:[,–—-] ?(?:so )?(?:(?:${SAYS})(?: \\p{L}[\\p{L}'-]+){1,3}|(?!(?:i|we|you)(?![\\p{L}]))\\p{L}[\\p{L}'-]+ (?:${SAYS})(?: me| us)?))[.!]*$`,
  'iu',
);
const THAT_WAS =
  /^(?:(?:so |at least )?(?:says|said|wrote|writes) (?!i(?![\p{L}])|we(?![\p{L}]))\p{L}|(?:that's|that is|that was|this is|this was|it's|it is) (?:what|from|how|the (?:mail|message|text|note) (?:from|of)) (?!i(?![\p{L}'])|we(?![\p{L}'])))/iu;
/** "Your new password is ...": written to him, since he does not say "your" of his own to a bot. */
const WRITTEN_TO_HIM =
  /(?<![\p{L}])(?:dear (?:customer|user|member|sir|madam|all)|(?:your|ihr|euer|tu|su|votre) (?:\p{L}+ ){0,2}(?:password|passcode|passwort|kennwort|pin|login|contraseña|clave|mot de passe))(?![\p{L}])/iu;
/** "His password for ...". */
const OF_ANOTHER =
  /(?<![\p{L}])(?:his|her|their|seine?|deren) (?:[\p{L}.]+ ){0,2}(?:password|passcode|login|code|pin|key|passwort|account)(?![\p{L}])/iu;
/** "Tell Jonas that the password is ...": it is for somebody else to know. */
const TO_TELL =
  /^(?:(?:and|so|ok|okay|please|now|also|can you|could you|und|bitte|y|et)[ ,]+)*(?:tell|let|remind|inform|text|message|write|e-?mail|sag|sage|schreib|dile|dis à|dis) (?!me(?![\p{L}])|us(?![\p{L}])|mir(?![\p{L}])|uns(?![\p{L}])|you|it|this|that|down)(?:\p{L}[\p{L}'-]* ){1,3}?(?:know )?(?:that|the|dass|das|die|que|le|la)(?![\p{L}])/iu;
/** "Look what they wrote me." */
const WHAT_THEY_SAID = new RegExp(
  `(?<![\\p{L}])(?:what|was|lo que|ce que|ce qu') ?(?!(?:i|we|ich|wir|yo|je|nous)(?![\\p{L}]))(?:[\\p{L}'-]+ ){1,4}?(?:${SAYS})(?: \\p{L}+){0,2}\\W*$`,
  'iu',
);
/** What such a sentence announces stands in those after it: "Tom wrote me this.", "The mail says:". */
const GOES_ON =
  /(?:(?<![\p{L}])(?:this|that|these|the following|as follows|folgendes|esto|ceci|it)\W*|:\s*)$/iu;
/** "Tom: the password is ...", and not "Netflix: ..." or "Update: ...", which are his own labels. */
const SPEAKER = /^(\p{Lu}\p{Ll}+): \S/u;
const LABELS =
  /^(?:update|note|correction|reminder|password|passwort|login|logins|user|username|code|change|sorry|wait|also|again|remember|important|new|access|account|site|vault|credentials|save|keep|store|fix|edit|here|wifi|wlan|merke|notiz|korrektur|nota)$/iu;

const blank = (text: string, start: number, end: number): string =>
  text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);

/** The owner's words with spaces where they pass on what somebody else says, or give a text for somebody else. */
function withoutReported(words: string): string {
  const all = sentencesOf(words);
  let out = words;
  const take = (from: number, to: number): void => {
    const [first, last] = [all[from], all[to]];
    if (first !== undefined && last !== undefined) out = blank(out, first.start, last.end);
  };
  /** The last sentence before an empty line. */
  const lastOf = (i: number): number => {
    let last = i;
    while (last + 1 < all.length && !/\n[ \t]*\n/u.test(words.slice(all[last]?.end, all[last + 1]?.start)))
      last += 1;
    return last === i && last + 1 < all.length ? i + 1 : last;
  };
  for (const [i, { text }] of all.entries()) {
    const head = text.slice(0, 160);
    const speaker = SPEAKER.exec(text)?.[1];
    const isSpeaker =
      speaker !== undefined &&
      !LABELS.test(speaker) &&
      !words.split(/\s+/u).some((w) => addressIn(w)?.toLowerCase().includes(speaker.toLowerCase()) === true);
    const isTheirs =
      SAID_BY.test(head) ||
      TO_TELL.test(head) ||
      WHAT_THEY_SAID.test(text) ||
      TOLD_HIM.test(text) ||
      WRITTEN_TO_HIM.test(text) ||
      OF_ANOTHER.test(text);
    if (isTheirs || isSpeaker || SAID_AFTER.test(text)) take(i, i);
    if (isTheirs && (GOES_ON.test(text) || WHAT_THEY_SAID.test(text))) take(i, lastOf(i));
    if (THAT_WAS.test(text) && i > 0) take(i - 1, i);
  }
  for (const d of dictatedIn(words)) out = blank(out, d.start, d.end);
  return out;
}

/** The words of each block that are the owner's own, with spaces for all else, so a place in them is that place. */
export function ownTexts(blocks: readonly MessageBlock[]): string[] {
  const own = blocks.map((b) => ownWords([b]));
  const parts = withoutReported(own.join('\n'));
  let from = 0;
  return own.map((text) => {
    const part = parts.slice(from, from + text.length);
    from += text.length + 1;
    return part;
  });
}

/**
 * Whether a value is one that the owner gives: it stands in their own words, or it was copied alone into them, as out of
 * a list of passwords. `texts`: the blocks as they are.
 */
export function isTheirOwn(
  { block, start, end }: { block: number; start: number; end: number },
  texts: readonly string[],
  own: readonly string[],
  /** The owner's message before this one announced a value of their own: "my password for point.me is". */
  isAwaited = false,
): boolean {
  if (/\S/u.test(own[block]?.slice(start, end) ?? '')) return true;
  // What is no word of theirs around it, on its line.
  const text = texts[block] ?? '';
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const strange = [...text.slice(lineStart, start)].filter(
    (c, i) => /[\p{L}\p{N}>]/u.test(c) && own[block]?.[lineStart + i] === ' ',
  );
  const before = own.slice(0, block).join('\n') + (own[block]?.slice(0, start) ?? '');
  return strange.length === 0 && (isAwaited || /[\p{L}]/u.test(before.split(/\n[ \t]*\n/u).at(-1) ?? ''));
}

const NEXT_MS = 60 * 60_000;
/** The owner's message before this one said that a text for somebody else comes, or what somebody else writes. */
export function isAnnounced(r: Pick<SqlDriver, 'prepare'>, thread: string, now: number): boolean {
  const last = r
    .prepare(
      "SELECT blocks FROM messages WHERE thread_id = ? AND source = 'owner' AND created_at > ? ORDER BY id DESC LIMIT 1",
    )
    .get([thread, now - NEXT_MS]);
  if (last === undefined) return false;
  const blocks = JSON.parse(String(last['blocks'])) as MessageBlock[];
  const words = blocks.map((b) => ownWords([b])).join('\n');
  const end = sentencesOf(words).at(-1)?.text ?? '';
  const isReported = (SAID_BY.test(end) || TOLD_HIM.test(end)) && GOES_ON.test(end);
  return isReported || announcesText(words) !== null;
}
