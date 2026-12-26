import type { Span } from '../schema/types.ts';
import { spokenPlainly } from './spoken.ts';

/*
 * "Yes, take that one.", "Nimm das andere.": the words with which the owner takes a value that is offered to them, in
 * the languages that the daemon knows. The value came from somebody else, so code is sure only where a clause says this
 * and nothing more; whatever else may mean it is asked on a card (R-529).
 */

const word = (forms: string, flags = 'u'): RegExp =>
  new RegExp(`(?<![\\p{L}])(?:${forms})(?![\\p{L}])`, flags);

const TAKES = word(
  "use|using|take|taking|go with|going with|switch(?: over)? to|change(?: it)? to|pick|choose|accept|apply|want|prefer|i'll have|nimm|nehmen?|nehme|verwende[nt]?|benutze?n?|nutze?n?|wechs[el]+e? zu|usa|usar|usemos|toma|coge|elige|utiliza|quiero|prends|prenez|prendre|utilise[rz]?|choisis|mets|gebruik|neem|pak|usa|prendi",
);
/** What it is, whatever language: "the other password". */
const THING =
  'password|passcode|passphrase|pass word|pw|pwd|pin|login|log-in|credentials|code|key|number|value|passwort|kennwort|zugangsdaten|schlüssel|nummer|wert|contraseña|clave|código|número|mot de passe|mdp|clé|numéro|wachtwoord|sleutel';
const NAMES_IT = word(THING);
/** What only a password or a login is called. "Number", "code" and "key" are said of flights and of doors as well. */
const OF_A_LOGIN = word(
  'passwords?|passcode|passphrase|pass word|pw|pwd|login|log-in|credentials|passwort|kennwort|zugangsdaten|contraseña|clave|mot de passe|mdp|wachtwoord',
);
export const namesALogin = (words: string): boolean => OF_A_LOGIN.test(words.toLowerCase());
/** "The other one" can be of an offer alone, also without a verb. */
const OTHER = word(
  "(?:the|that|this) (?:other|new|newer|offered)(?: one)?|the one (?:from|in) (?:the|that|this) (?:e-?mail|mail|message|text|note|letter)|(?:das|den|die|dem) (?:andere[nrs]?|neue[nrs]?)|(?:el|la|lo) (?:otr[oa]|nuev[oa])|(?:l'autre|le nouveau|la nouvelle)|(?:de|het) (?:andere|nieuwe)",
);
const POINTS = word(
  'it|that|this|that one|this one|the one|one|das|dies|dieses|diese[nr]?|es|den|die|ese|esa|eso|este|esta|lo|la|ça|cela|celui-là|celle-là|celui-ci|celle-ci|le|la|dat|die|quello|quella',
);
/** Their own, or the one from before: then nothing is taken. */
const OWN_ONE = word(
  'mine|my own|my|old|older|previous|earlier|former|original|first|current|mein\\p{L}*|alte[nrs]?|vorherige[nrs]?|erste[nrs]?|el mío|la mía|mi|viej[oa]|antigu[oa]|anterior|primer[oa]?|le mien|la mienne|mon|ma|ancienn?e?|premi(?:er|ère)|mijn|oude',
);
const KEEPS = word(
  'keep|keeping|stay|stick|leave|behalte[nt]?|bleib\\p{L}*|lass\\p{L}*|mantén|mantener|deja|dejar|quédate|garde[rz]?|reste[rz]?|laisse[rz]?|houd|laat',
);
/** "Not mine, the other one": the one of their own that such words put away. */
const INSTEAD = word(
  '(?:not|instead of|rather than|replace|over|statt|anstatt|nicht|en vez de|en lugar de|no|au lieu de|à la place de|pas|niet) (?:my (?:own|old)? ?(?:one)?|mine|mein\\p{L}*|(?:el|la) mí[oa]|mi|le mien|la mienne|mon|mijn)(?: (?:old|own))?',
);
const REFUSES =
  /(?<![\p{L}])(?:don't|do not|dont|never|not|no need to|without|nicht|kein\p{L}*|niemals|nunca|jamais|ne|n'|pas|niet|geen)(?![\p{L}])/u;
const NO = word('no|nope|nah|nein|non|nee', 'u');
/** "Never mind", "forget it": what was said before it is taken back. */
const RETRACTS = word(
  'never ?mind|(?:forget|cancel|scratch) (?:it|that|this)|vergiss (?:es|das)|olvídalo|laisse tomber|laat maar',
);
const FILLS = word(
  "yes|yep|yeah|yup|sure|ok|okay|alright|right|fine|great|good|perfect|correct|exactly|please|then|now|just|instead|rather|for|from|with|to|on|in|the|a|an|and|so|i'll|i'd|i|like|we|you|me|let's|let|us|can|could|would|will|should|may|do|go|ahead|thanks|thank|actually|there|here|here on|from now on|always|again|of|is|was|be|both|ja|jep|genau|gut|gerne?|bitte|dann|jetzt|doch|lieber|mal|für|ab jetzt|künftig|von|mit|im|ich|wir|du|kannst|können|könntest|will|möchte|danke|stattdessen|sí|si|vale|claro|bueno|por favor|entonces|ahora|para|de|del|mejor|puedes|oui|ouais|d'accord|bien|s'il te plaît|stp|alors|maintenant|plutôt|pour|du|peux-tu|tu peux|je|veux|merci|graag|nu|voor|maar",
  'gu',
);
/** "Is that one better?" wants to know, and "Can you use that one?" wants it done. */
const ASKS_FOR_IT = word(
  'can you|could you|would you|will you|can we|could we|kannst du|können wir|könntest du|puedes|podrías|podemos|peux-tu|tu peux|pourrais-tu|on peut',
);

/** `sure`: a clause says this and nothing more. `ask`: they may mean it. */
export interface SaysUse extends Span {
  says: 'sure' | 'ask';
  /** They say "password" or "login", and do not only point at something or name the site, which is of much else too. */
  isNamed: boolean;
  /** Nothing else stands in the message. */
  isAll: boolean;
}
type Clause = Omit<Span, 'messageId'> & { is: 'sure' | 'ask' | 'no' | 'filler' | 'other'; isNamed: boolean };

const gone = (s: string, ...forms: RegExp[]): string =>
  forms.reduce((w, f) => w.replace(new RegExp(f.source, 'gu'), ' '), s);

function readClause(words: string, names: readonly string[]): Pick<Clause, 'is' | 'isNamed'> {
  const plain = spokenPlainly(words);
  const lower = names.map((n) => n.toLowerCase()).filter((n) => n !== '');
  const isNamed = OF_A_LOGIN.test(plain);
  const isOfSite = lower.some((n) => plain.includes(n));
  const isAbout = isOfSite || NAMES_IT.test(plain);
  const as = (is: Clause['is']): Pick<Clause, 'is' | 'isNamed'> => ({ is, isNamed });
  const without = lower.reduce((w, n) => w.replaceAll(n, ' '), plain);
  const strange =
    gone(without, INSTEAD, OTHER, NAMES_IT, TAKES, POINTS, FILLS).match(/[\p{L}\p{N}]+/gu) ?? [];
  const takes = TAKES.test(plain);
  const other = OTHER.test(plain);
  if (KEEPS.test(plain)) return as('no');
  if (INSTEAD.test(plain)) {
    if (strange.length > 0) return as(takes || other ? 'ask' : 'other');
    // "Not mine, the other one.": what they do take stands beside it.
    return as(takes || other ? 'sure' : 'filler');
  }
  if (RETRACTS.test(plain)) return as('no');
  // "Actually, don't.": it refuses, and all else in the clause is a filler.
  if (REFUSES.test(plain) && !/[\p{L}\p{N}]/u.test(gone(without, REFUSES, NO, FILLS))) return as('no');
  if (REFUSES.test(plain) && (takes || other || isAbout || POINTS.test(plain))) return as('no');
  if (OWN_ONE.test(plain)) return as(takes || other || isAbout ? 'no' : 'other');
  if (/\?\s*$/u.test(words) && !ASKS_FOR_IT.test(plain)) return as(takes || other ? 'no' : 'other');
  if (NO.test(plain) && strange.length === 0 && !takes && !other) return as('no');
  if (!takes && !other) return as(strange.length === 0 && !isAbout ? 'filler' : 'other');
  const points = other || NAMES_IT.test(plain) || POINTS.test(without);
  // "Use point.me." can be the answer to anything, so the site alone is no word for its password (TK-38).
  if (!points) return as(isOfSite && strange.length === 0 ? 'ask' : 'other');
  if (strange.length === 0) return as('sure');
  return as(isNamed || other ? 'ask' : 'other');
}

const END =
  /[.!?;,\n]+(?=\s|$)|(?<![\p{L}])(?:and(?: then)?|then|und(?: dann)?|dann|y(?: luego)?|et(?: puis)?|puis|en dan)(?![\p{L}])/gu;
/**
 * Whether the owner takes what is offered to them. `names`: what the thing goes by, such as its site. Null: they speak
 * of something else, or keep their own.
 */
export function saysUse(words: string, names: readonly string[]): Omit<SaysUse, 'messageId'> | null {
  // What stands in quotes is somebody's words, or a text.
  if (/["“”„«»]|^\s*>/mu.test(words)) return null;
  const clauses: Clause[] = [];
  let from = 0;
  const add = (to: number, end: number): void => {
    const text = words.slice(from, to);
    const start = from + (text.length - text.trimStart().length);
    from = end;
    if (/[\p{L}\p{N}]/u.test(text))
      clauses.push({ start, end: start + text.trim().length, ...readClause(text, names) });
  };
  for (const m of words.matchAll(END)) {
    const isMark = /[?]/u.test(m[0]);
    add(isMark ? m.index + m[0].length : m.index, m.index + m[0].length);
  }
  add(words.length, words.length);
  if (clauses.some((c) => c.is === 'no')) return null;
  const at = clauses.findIndex((c) => c.is === 'sure');
  const found = clauses[at] ?? clauses.find((c) => c.is === 'ask');
  if (found === undefined) return null;
  // "Tell her, take that one": what comes before can make other words of it.
  const isLed = clauses.slice(0, Math.max(0, at)).some((c) => c.is === 'other');
  const isAll = clauses.every((c) => c === found || c.is === 'filler' || c.is === 'sure');
  const { start, end, isNamed } = found;
  return { start, end, isNamed, isAll, says: found.is === 'sure' && !isLed ? 'sure' : 'ask' };
}
