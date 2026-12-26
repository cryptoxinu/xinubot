import { DONE_THINGS } from '../route/acts.ts';
import { spokenPlainly } from '../route/spoken.ts';
import {
  CALLS_OFF,
  LETS_GO,
  NEGATED_UNDO,
  OLD_AGAIN,
  REGRETS,
  TAKES_BACK,
  UNDOES,
} from '../route/taking-back.ts';
import { meant } from './words.ts';

/** `yes`: they say it. `ask`: they may mean it. `no`: they speak of something else. */
export type SaysUndo = 'yes' | 'ask' | 'no';
export interface UndoAround {
  /** What the task goes by. */
  names?: readonly string[];
  /** What the last answer changed, each by itself: "no German" is of the rule about German, and of no other. */
  changes?: readonly { kind: 'rule' | 'task' | 'value'; about: string }[];
  /** Nothing was answered since the last change, so "that" is that change. */
  isFresh?: boolean;
}
/** `of`: the changes that the words name, by their places in the list. Empty: they name none, and only point. */
export interface Undone {
  says: SaysUndo;
  of: number[];
}

/** What can stand beside such a word and still be of the last change. */
const OF_THE_CHANGE =
  /(?<![\p{L}])(?:it|its|that|that's|this|these|those|them|the|a|an|my|your|our|last|latest|newest|new|old|older|previous|earlier|former|original|first|second|third|changes?|changed|edits?|updates?|corrections?|ones?|things?|stuff|rules?|tasks?|instructions?|teachings?|lessons?|part|bit|version|way|back|again|please|just|right|now|then|there|here|you|you've|i|i've|i'd|i'm|we|we'd|me|us|made|make|do|did|done|does|doing|be|been|is|are|was|were|will|would|like|want|wanted|need|have|had|has|get|learnt|learned|taught|told|tell|said|say|saying|to|how|what|whatever|use|using|keep|leave|go|undo|everything|all|before|as|so|for|of|about|with|from|in|on|good|completely|entirely|altogether|no|nope|nah|not|oh|ah|ok|okay|sorry|apologies|wait|hold|actually|instead|rather|better|and|but|or|because|since|cause|no longer|any ?more|both|can|could|may|shall|should|let|let's|if|possible|quickly|again|thanks|thank|yes|yeah|hm+|möglich|bitte|das|dass|es|die|der|den|dies|diese|letzte[nrs]?|änderung|regel|aufgabe|wieder|mach|machen|mache|kannst|können|könntest|du|wir|ich|nochmal|doch|nein|hab|habe|gesagt|was|war|so|eso|esto|lo|la|el|último|última|cambio|regla|tarea|por favor|puedes|podemos|que|dije|no|lo que|ça|cela|le|dernier|dernière|changement|règle|tâche|s'il te plaît|peux-tu|peux|tu|on peut|on|ce|c'est|c'était|j'ai|dit|non)(?![\p{L}])/gu;
/** A noun of the change itself: "that rule", "the last change", "the wine thing". */
const CHANGE_NOUN =
  /(?<![\p{L}])(?:changes?|edits?|updates?|corrections?|rules?|tasks?|instructions?|teachings?|lessons?|things?|one|part|bit|version|änderung|regel|aufgabe|cambio|regla|tarea|changement|règle|tâche)(?![\p{L}])/u;
const POINTS = /(?<![\p{L}])(?:it|that|this|das|es|eso|lo|ça|cela)(?![\p{L}])/u;
const IS_NEGATIVE =
  /(?<![\p{L}])(?:no|not|nope|wrong|didn't|did not|don't|do not|shouldn't|leave|without|kein\p{L}*|nicht|nein|sin|sans|pas)(?![\p{L}])/u;
/** "Did you undo that?" wants to know, and "can we undo that?" wants it done. */
const ASKS_FOR_IT =
  /^(?:(?:no|sorry|oh|wait|hm+|ok|okay|and|so|but|actually|hey|please)[ ,]+)*(?:can|could|would|will|may|is it possible|is there a way|any (?:chance|way)|how about|kannst|können|könntest|puedes|podemos|podrías|peux|peut|pourrais|on peut|est-ce (?:que tu peux|possible))(?![\p{L}])/u;
const OWN = /(?<![\p{L}])(?:my|our|mein\p{L}*|unser\p{L}*|mi|nuestr\p{L}|mon|ma|notre)(?![\p{L}])/u;
/** "The old password": the one from before the change. */
const OF_THEN =
  /(?<![\p{L}])(?:old|older|previous|earlier|former|original|new|newest|last|latest)(?![\p{L}])/u;

/** A word for what was taught, so that "that rule" is of one also when other talk lies between. */
const OF_LEARNING =
  /(?<![\p{L}])(?:changes?(?! (?:it|that|this|them|these|those|the|my|back)(?![\p{L}]))|rules?|tasks?|instructions?|teachings?|lessons?|corrections?|learnt|learned|taught|änderung|regel|aufgabe|gelernt|cambio|regla|tarea|changement|règle|tâche)(?![\p{L}])/u;
const OF_RULES = /(?<![\p{L}])(?:rules?|regeln?|reglas?|règles?)(?![\p{L}])/u;
const OF_TASKS = /(?<![\p{L}])(?:tasks?|aufgaben?|tareas?|tâches?)(?![\p{L}])/u;
/** "Forget my last message.", right after it changed something: what it said. */
const LAST_WORDS =
  /(?<![\p{L}])(?:(?:my|the) last (?:message|sentence|words?)|meine letzte nachricht|mi último mensaje|mon dernier message)(?![\p{L}])/u;
/** "Undo that rule.": one, and not all that were changed together. */
const ONE_OF_THEM = /(?<![\p{L}])(?:rule|task|regel|aufgabe|regla|tarea|règle|tâche)(?![\p{L}])/u;
const ALL_OF_THEM =
  /(?<![\p{L}])(?:all|both|every|each|everything|alles?|beide[ns]?|jede[nrs]?|tod[oa]s?|ambas|ambos|cada|tout(?:es)?|tous|deux|chaque)(?![\p{L}])/u;
const ONCE_MORE = /(?<![\p{L}])(?:again|wieder|otra vez|de nuevo|encore|as usual|like always)(?![\p{L}])/u;
const FEW_WORDS = 6;
/** "Get rid of that.", "Disregard it.": a verb, whatever it is, and nothing but the last change to be its object. */
const DOES_THAT = /^(?:\p{L}+ ){1,4}(?:it|that|this|das|es|eso|lo|ça|cela)$/u;
/** "The first one", "the second rule": its place in the answer that said them. */
const IN_ORDER = /(?<![\p{L}])(first|second|third|last) (?:one|rule|task|part|point)(?![\p{L}])/u;
const PLACES: Record<string, number> = { first: 0, second: 1, third: 2, last: -1 };
/** The value itself: "undo the password". */
const OF_VALUES = /(?<![\p{L}])(?:password|passcode|code|number|login|key)(?![\p{L}])/u;

/**
 * Which of the last changes some words name. A word that only one of them has says which one; "the rule" does where only
 * one of them is a rule.
 */
function namedIn(plain: string, changes: NonNullable<UndoAround['changes']>): number[] {
  const said = [...meant(plain)];
  const hits = changes.map((c) => {
    const has = meant(c.about);
    return new Set(said.filter((w) => has.has(w)));
  });
  const alone = said.filter((w) => hits.filter((h) => h.has(w)).length === 1);
  const by = (of: (h: Set<string>) => boolean): number[] => hits.flatMap((h, i) => (of(h) ? [i] : []));
  if (alone.length > 0) return by((h) => alone.some((w) => h.has(w)));
  const all = by((h) => h.size > 0);
  const kind = OF_RULES.test(plain) ? 'rule' : OF_TASKS.test(plain) ? 'task' : null;
  const ofKind = changes.flatMap((c, i) =>
    c.kind === kind && (all.length === 0 || all.includes(i)) ? [i] : [],
  );
  const named = ofKind.length > 0 && ofKind.length < changes.length ? ofKind : all;
  const isOne = all.length === 0 && ofKind.length > 1 && ONE_OF_THEM.test(plain) && !ALL_OF_THEM.test(plain);
  // "That rule", right after two of them, is the last one, and the answer names it (TK-39).
  const place = PLACES[IN_ORDER.exec(plain)?.[1] ?? (isOne ? 'last' : '')];
  const counted = isOne ? ofKind : named.length > 0 ? named : changes.map((_, i) => i);
  const inOrder = place === undefined || counted.length < 2 ? undefined : counted.at(place);
  return inOrder === undefined ? named : [inOrder];
}

type Clause = SaysUndo | 'other';
/**
 * Whether the owner's words ask for a change to be taken back, in whatever words, and for which one. A model says so of
 * "Cancel my trip to Rome." and of "Good night." as well, and a task was lost that way, so the words have the last say,
 * as they do for a removal (R-529). They say no only when they name a thing of the world, or speak of taking nothing back
 * (TK-27). Once something else was answered, "it" and "that" can be anything: then they say it only with a word for what
 * was taught, or for what it is about, and all else is a question (TK-30).
 */
export function saysUndo(words: string, around: UndoAround = {}): Undone {
  const { names = [], changes = [], isFresh = false } = around;
  const said = isFresh ? words.replace(new RegExp(LAST_WORDS, 'giu'), 'that') : words;
  const plain = spokenPlainly(said);
  const of = namedIn(plain, changes);
  const about = changes.map((c) => c.about).join(' ');
  const says = reads(said, { names, about, isFresh, hasValue: changes.some((c) => c.kind === 'value') });
  const isSaid =
    isFresh ||
    of.length > 0 ||
    OF_LEARNING.test(plain) ||
    names.some((n) => n !== '' && plain.includes(n.toLowerCase()));
  if (says === 'yes' && !isSaid) return { says: 'ask', of };
  if (says !== 'no' || !isFresh || /\?\s*$/u.test(words) || NEGATED_UNDO.test(plain)) return { says, of };
  // Nobody has every word for it: few words of what was changed just now, or that only point, are asked about.
  const isShort = plain.split(' ').length <= FEW_WORDS;
  const isRead = [...TAKES_BACK, UNDOES, LETS_GO, CALLS_OFF].some((p) => p.test(plain));
  const mayPoint = of.length > 0 || OF_LEARNING.test(plain) || ONCE_MORE.test(plain) || DOES_THAT.test(plain);
  return isShort && !isRead && mayPoint && !DONE_THINGS.test(plain) ? { says: 'ask', of } : { says, of };
}
function reads(
  words: string,
  around: { names: readonly string[]; about: string; isFresh: boolean; hasValue: boolean },
): SaysUndo {
  const { names, about, isFresh, hasValue } = around;
  const plain = spokenPlainly(words).replace(/\?+$/u, '');
  if (NEGATED_UNDO.test(plain)) return 'no';
  const isQuestion = /\?\s*$/u.test(words);
  if (isQuestion && !ASKS_FOR_IT.test(plain)) return 'no';

  const known = meant(about);
  const withoutNames = (s: string): string =>
    names.reduce((w, n) => (n === '' ? w : w.replaceAll(n.toLowerCase(), ' ')), s);
  /** The words that are of neither the change nor of what surrounds it. */
  const strange = (s: string, isOfAbout = true): string[] =>
    (
      withoutNames(s)
        .replace(OF_THE_CHANGE, ' ')
        .match(/[\p{L}\p{N}]+/gu) ?? []
    ).filter((w) => !(isOfAbout && [...meant(w)].some((x) => known.has(x))));
  /** Of "undo ...": what is to be undone. */
  const of = (object: string): Clause => {
    if (strange(object).length > 0) return namesAThing(object, strange(object)) ? 'no' : 'ask';
    const isNamed = CHANGE_NOUN.test(object) || OF_THEN.test(object) || (hasValue && OF_VALUES.test(object));
    // "Undo my trip" can be of the trip, and "undo the trip task" is not.
    const isOfTheWorld = strange(object, false).length > 0 || (names.length > 0 && OWN.test(object));
    return isNamed || !isOfTheWorld ? 'yes' : 'ask';
  };
  const readClause = (clause: string): Clause => {
    for (const form of TAKES_BACK) {
      const m = form.exec(clause);
      if (m !== null) return of(`${m[1] ?? ''} ${clause.slice(m.index + m[0].length)}`);
    }
    const undoes = UNDOES.exec(clause);
    if (undoes !== null) return of(clause.slice(undoes.index + undoes[0].length));
    if (OLD_AGAIN.test(clause)) return strange(clause).length === 0 ? 'yes' : 'ask';
    const lets = LETS_GO.exec(clause);
    if (lets !== null) {
      const object = clause.slice(lets.index + lets[0].length);
      if (/^ *$/u.test(object)) return 'ask';
      if (strange(object).length > 0) return 'no';
      return POINTS.test(object) || CHANGE_NOUN.test(object) || /(?<![\p{L}])i(?![\p{L}])/u.test(object)
        ? 'yes'
        : 'ask';
    }
    const off = CALLS_OFF.exec(clause);
    if (off !== null) {
      const object = clause.slice(off.index + off[0].length);
      // "Stop answering in German.": all of it is what the rule says.
      if (strange(object).length === 0 && strange(object, false).length > 0) return isFresh ? 'yes' : 'ask';
      if (/[\p{L}\p{N}]/u.test(object.replace(OF_THE_CHANGE, ' '))) return 'no';
      return CHANGE_NOUN.test(object) ? 'yes' : OWN.test(object) ? 'no' : 'ask';
    }
    return 'other';
  };
  const clauses = plain
    .split(/[,;:.!?–—]+(?=\s|$)| - |(?<![\p{L}])(?:because|since|but)(?![\p{L}])/u)
    .map((x) => x.trim())
    .filter((x) => x !== '');
  const read = clauses.map((c) => ({ c, is: readClause(c) }));
  const others = read.filter((x) => x.is === 'other').map((x) => x.c);
  const has = (is: Clause): boolean => read.some((x) => x.is === is);
  if (has('yes')) return has('no') || others.some((c) => DONE_THINGS.test(c)) ? 'ask' : 'yes';
  if (has('no')) return 'no';
  // He is sorry for it, and names what the change was about: "I changed my mind, no German."
  const isSorry = REGRETS.test(plain);
  const isOfIt = [...meant(plain)].some((w) => known.has(w));
  if (isSorry && isOfIt && isFresh && strange(plain.replace(REGRETS, ' ')).length === 0) return 'yes';
  if (has('ask')) return 'ask';
  const isShort = plain.split(' ').length <= 8;
  if (isFresh)
    return isSorry || (IS_NEGATIVE.test(plain) && (isOfIt || (POINTS.test(plain) && isShort))) ? 'ask' : 'no';
  return POINTS.test(plain) && (IS_NEGATIVE.test(plain) || isSorry) && isShort ? 'ask' : 'no';
}
/** "My last order", "the booking": the thing is what the last word of it says, and no "red one". */
const namesAThing = (object: string, strange: readonly string[]): boolean => {
  if (DONE_THINGS.test(object)) return true;
  const phrase =
    /^ *(?:(?:the|my|our|your|his|her|their|a|an|this|that|these|those|all|den|die|das|mein\p{L}*|el|la|mi|le|mon|ma) )+((?:[\p{L}\p{N}'-]+ ?){1,3}?)(?= *(?:$|(?:to|for|from|with|in|on|at|of|please|now|again|today|tomorrow)(?![\p{L}])))/u.exec(
      object,
    )?.[1];
  const head = phrase?.trim().split(' ').at(-1);
  return head !== undefined && strange.includes(head);
};

/** "Save what you just did.", "Do it like that next time.": it points at work, and tells nothing of how it is done. */
const POINTS_AT_WORK =
  /^(?:(?:please|now|and|then|ok|okay|great|perfect|good|yes|that was (?:good|great|perfect)|can you|could you|i want you to)[ ,.]+)*(?:(?:save|keep|store|remember|memori[sz]e|learn|record|note)(?: down)? (?:(?:this|that|it|the steps)|(?:what|how|the way|everything) (?:you|we)(?:'ve| have)?(?: just)? (?:did|done|made|got|found|worked|handled|do|do it))(?: (?:this|that|it|there|here|just now|now))?|(?:do|handle|make|repeat|try) (?:it|that|this|the same)(?: (?:exactly|just))?(?: (?:like (?:that|this|you just did)|this way|that way|the same(?: way)?|again))?)(?:,? (?:as (?:a|your|my) (?:new )?(?:task|routine|procedure)|(?:for )?(?:the )?next time|for later|for the future|in (?:the )?future|every time|each time|from now on|always|again|please|thanks|thank you|for me))*$/u;
export const pointsAtWork = (words: string): boolean =>
  POINTS_AT_WORK.test(spokenPlainly(words).replace(/[.!]+$/u, ''));
/** "Save what you just did", "Save this as a task": of work and of nothing else, so no model has to decide it. */
export const savesWork = (words: string): boolean =>
  pointsAtWork(words) &&
  /(?<!\p{L})(?:(?:what|how|the way|everything) (?:you|we)|the steps|as (?:a|your|my) (?:new )?(?:task|routine|procedure))(?!\p{L})/u.test(
    spokenPlainly(words),
  );
