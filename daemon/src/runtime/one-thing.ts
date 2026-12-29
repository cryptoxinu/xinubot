const words = (...lists: readonly string[]): ReadonlySet<string> =>
  new Set(lists.flatMap((l) => l.split(/\s+/u)));

/**
 * What can join a second wish to the first. "And" is no such sign: "buy milk and eggs" is one thing, and a second order behind
 * it is found by its own word (`holdsOrder`).
 */
const JOINS = /(?<![\p{L}\p{N}])(?:then|also|plus|but|or|while|so|please)(?![\p{L}\p{N}])/iu;
/**
 * Words with nothing but a space between them: every other sign between two of them may join two wishes, so none has to be
 * listed. The one inside "5:30", "1,200", "Kim's" or "follow-up" joins nothing.
 */
const WORD =
  "[\"'“‘(]?[$€£#@+]?[\\p{L}\\p{N}\\p{M}]+(?:(?:['’&-](?=[\\p{L}\\p{N}])|(?<=\\d)[.,:/-](?=\\d))[\\p{L}\\p{N}\\p{M}]+)*[%€$£]?[\"'”’]?";
const PLAIN = new RegExp(
  `^${WORD}(?:[^\\S\\n\\r]+(?:${WORD}|\\p{Extended_Pictographic}\\ufe0f?))*[.!?]*$`,
  'u',
);
/** Whoever says more in one breath may have said two things, and dictation writes no comma. */
const MOST_WORDS = 12;

/** What somebody can order, in the form of an order. */
const ORDERS = words(
  'add archive arrange ask bring build buy cancel check choose close collect compare compose confirm convert create decline',
  'delete deliver download draft enable disable feed fetch fill find finish fix forget forward get give go hang install invite',
  'join keep learn leave let look lower make measure move mute open pack pause pay pick prepare publish pull push put raise read',
  'reject remember remind remove renew repeat reply reschedule resume run schedule sell send share show sign skip snooze start stop',
  'submit subscribe summarize summarise switch take tell translate turn unlock unmute unsubscribe upload verify wash write',
);
/** The same words name a thing as well: "the phone bill", "a book for Kim". */
const THINGS = words(
  'answer book block call change charge clean clear cook copy dim display email mail e-mail fax file help label light lock log',
  'mark mention message note order phone ping plan play post print record report reserve research review ring save scan search',
  'set sort text track transfer update vacuum visit wake warm watch water',
);
/**
 * Behind one of these stands a thing, or what somebody does and nobody orders: "to send", "can bring", "the order". Not those
 * that can end the first order as well: "switch it on", "call her", "after that".
 */
const BEFORE_A_THING = words(
  'the a an my your his our their its some any no every each to of for from with without about at into',
  "i he she we they who which can could will would shall should must may might do does did don't didn't doesn't not never",
);

/**
 * Whether somewhere behind the first word an order begins. Dictation puts two of them side by side: "call Sam turn off the
 * lights". A word that is also the name of a thing is an order only with something behind it that it can be about.
 */
function holdsOrder(said: string): boolean {
  const all =
    said
      .toLowerCase()
      .replaceAll('’', "'")
      .match(/[\p{L}\p{N}'-]+/gu) ?? [];
  let isThing = BEFORE_A_THING.has(all[0] ?? '');
  for (const [i, word] of all.entries()) {
    const canBe = ORDERS.has(word) || THINGS.has(word);
    const isOrder = canBe && !isThing && i > 0;
    if (isOrder && ORDERS.has(word)) return true;
    // "Buy water bottles": right behind the first order stands what it is about.
    const isObject = i === 1 && (ORDERS.has(all[0] ?? '') || THINGS.has(all[0] ?? ''));
    if (isOrder && !isObject && i < all.length - 1) return true;
    isThing = BEFORE_A_THING.has(word) || /'s$|s'$/u.test(word) || (isThing && canBe);
  }
  return false;
}

/**
 * Whether words that stand in the open place of a sentence, such as the text of a reminder or the name of a list, are surely
 * one thing (R-689). Code that answers before a model takes them as they are, so whatever else they hold would be lost in
 * silence. The whole sentence is surely understood, or it goes to the model, which costs one request. A second order that
 * nobody heard costs more.
 */
export const isOneThing = (words: string): boolean => {
  const said = words.trim();
  return (
    PLAIN.test(said) && !JOINS.test(said) && !holdsOrder(said) && said.split(/\s+/u).length <= MOST_WORDS
  );
};
