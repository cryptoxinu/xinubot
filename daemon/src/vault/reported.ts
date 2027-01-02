import { sentencesOf } from '../memory/pass/own-words.ts';
import { cueOf, isPasswordWord } from './cues.ts';
import { bare, endsClause, tokens, wordSet } from './text.ts';

/*
 * Words with which the owner passes on what somebody else says. No list has them all, so this one is a hint and is not made
 * longer: what the form of a message says goes before it (`theirs.ts`), "my password" goes before it as well, and what it
 * does not know replaces the older value, which is said, with Undo (R-529, point 5).
 */

const SAYS =
  "say|says|said|tells|told|writes|wrote|written|texts|texted|mails|mailed|e-?mailed|sends|sent|gives|gave|claims|claimed|mentions|mentioned|messaged|posted|replied|replies|answered|answers|forwarded|asked|asks|wants|thinks|reckons|whispered|sagt|sagte|schreibt|schrieb|meint|meinte|schickt|schickte|gab|dice|dijo|escribe|escribió|manda|mandó|dit|écrit|envoie|raconte|m'a (?:dit|écrit|envoyé|donné)|hat (?:mir )?(?:\\p{L}+ )?(?:gesagt|geschrieben|geschickt|gegeben)|ha (?:dicho|escrito|mandado)";
const OPENS = '^(?:(?:and|so|ok|okay|hey|hi|look|also|well|now|btw|by the way|fyi|und|also|y|et)[ ,:]+)*';
/** Somebody other than he and the bot says it: "Tom says", "my colleague just told me", "the bank has sent me". */
const SAID_BY = new RegExp(
  `${OPENS}(?!(?:i|i've|i'd|we|we've|you|ich|wir|du|yo|je|nous|tu|please|always|never|don't|just)(?![\\p{L}'])|(?:here|this|that) is the )(?:(?!(?:i|we|you|ich|wir|yo|je|nous)(?![\\p{L}]))[\\p{L}\\p{N}.&'-]+ ){1,5}?(?:${SAYS})(?![\\p{L}])`,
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
  /^(?:(?:and|so|ok|okay|please|now|also|can you|could you|und|bitte|y|et)[ ,]+)*(?:tell|let|remind|inform|text|message|write|e-?mail|sag|sage|schreib|dile|dis à|dis) (?!(?:the|my|our|your) vault|me(?![\p{L}])|us(?![\p{L}])|mir(?![\p{L}])|uns(?![\p{L}])|you|it|this|that|down)(?:\p{L}[\p{L}'-]* ){1,3}?(?:know )?(?:that|the|dass|das|die|que|le|la)(?![\p{L}])/iu;
/** "Look what they wrote me." */
const WHAT_THEY_SAID = new RegExp(
  `(?<![\\p{L}])(?:what|was|lo que|ce que|ce qu') ?(?!(?:i|we|ich|wir|yo|je|nous)(?![\\p{L}]))(?:[\\p{L}'-]+ ){1,4}?(?:${SAYS})(?: \\p{L}+){0,2}\\W*$`,
  'iu',
);
/** What such a sentence announces stands in those after it: "Tom wrote me this.", "The mail says:". */
const GOES_ON =
  /(?:(?<![\p{L}])(?:this|that|these|the following|as follows|folgendes|esto|ceci|it)\W*|:\s*)$/iu;

/** Whose words they are: a name where the words give one. */
export type Said = { by: 'said'; name: string } | { by: 'others' };
export interface Reported {
  start: number;
  end: number;
  whose: Said;
}
/** "Marta says", "Jonas just told me": a name before the verb, and no "It says" or "Somebody wrote". */
const WHO = new RegExp(
  `(?<![\\p{L}])(?!(?:It|He|She|They|This|That|What|Who|Everyone|Somebody|Someone|Nobody|Er|Sie|Es|Wer|Jemand|Il|Elle|On|The|My|Our|Your|His|Her|Their)(?![\\p{L}]))(\\p{Lu}[\\p{L}'’-]+) (?:just |has |already |hat |ha |a )?(?:${SAYS})(?![\\p{L}])`,
  'u',
);
const whoIn = (sentence: string): Said => {
  const name = WHO.exec(sentence)?.[1];
  return name === undefined ? { by: 'others' } : { by: 'said', name };
};

const MINE = wordSet(
  'my our mein meine meinem meinen meiner unser unsere unserem mi mis nuestra nuestro mon ma mes notre nos',
);
/** After "my" these begin another thing, so the password is not said to be his: "my boss says the password". */
const ANOTHER_THING = wordSet(
  'the a an this that his her their your its der die das den dem ein eine la las el los un una le les une du des dass que and und y et',
);
const VERB = new RegExp(`^(?:${SAYS})$`, 'iu');
const MOST_BETWEEN = 5;
/** "My password for ...", "our new Wi-Fi code": the owner says that the value is his own. "My brother's code" is not. */
export function isMine(sentence: string): boolean {
  const list = tokens(sentence);
  return list.some((t, i) => {
    if (!MINE.has(bare(t.text))) return false;
    for (const x of list.slice(i + 1, i + 2 + MOST_BETWEEN)) {
      const w = bare(x.text);
      if (isPasswordWord(w) || cueOf(w) !== undefined) return true;
      if (ANOTHER_THING.has(w) || VERB.test(w) || /['’]s$/u.test(w) || /[,:]$/u.test(x.text) || endsClause(x))
        return false;
    }
    return false;
  });
}

/** The places in the owner's typed words that pass on what somebody else says. A sentence with "my password" is none. */
export function reportedIn(words: string): Reported[] {
  const all = sentencesOf(words);
  const out: Reported[] = [];
  const take = (from: number, to: number, whose: Said): void => {
    for (const s of all.slice(from, to + 1))
      if (!isMine(s.text)) out.push({ start: s.start, end: s.end, whose });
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
    const isTheirs =
      SAID_BY.test(head) ||
      TO_TELL.test(head) ||
      WHAT_THEY_SAID.test(text) ||
      TOLD_HIM.test(text) ||
      WRITTEN_TO_HIM.test(text) ||
      OF_ANOTHER.test(text);
    const whose = whoIn(text);
    if (isTheirs || SAID_AFTER.test(text)) take(i, i, whose);
    if (isTheirs && (GOES_ON.test(text) || WHAT_THEY_SAID.test(text))) take(i, lastOf(i), whose);
    if (THAT_WAS.test(text) && i > 0) take(i - 1, i, whose);
  }
  return out;
}
/** "Tom wrote me this.": the message after it is what they wrote. */
export const announcesReport = (sentence: string): Said | null =>
  (SAID_BY.test(sentence) || TOLD_HIM.test(sentence)) && GOES_ON.test(sentence) ? whoIn(sentence) : null;
