import { withoutMark } from './asked.ts';
import { LINK, cueOf, isPasswordWord } from './cues.ts';
import type { Found } from './kinds.ts';
import { NAMES_A_SERVICE } from './suspect.ts';
import {
  type Token,
  NUMBER_WORDS,
  bare,
  hasDigit,
  isAddress,
  isOdd,
  isPlain,
  tokens,
  wordSet,
} from './text.ts';

/*
 * Where a value begins and ends, sign for sign (L80b, rule 27d). A wrong edge is found out only when somebody cannot sign
 * in, so it is decided by what the rest of the message proves: a sentence that goes on, marks around the value, the same
 * value once more. What stays open leaves the message whole, both readings are kept, and the item is marked.
 */

type Doubt = NonNullable<Found['doubt']>;
/** The same find, of which nothing is open. */
function sure(f: Found): Found {
  const own = { ...f };
  delete own.doubt;
  return own;
}
/** Whether there is a shorter reading beside the whole. */
export const isTwofold = (doubt: Doubt | undefined): boolean =>
  doubt?.first !== undefined || doubt?.skip !== undefined;
/** The shorter reading of a value that is in doubt. */
export const shorter = (value: string, { first, skip = 0 }: Doubt): string => value.slice(skip, first);

/** What the longer reading of the whole has more, for the owner, who says which one is right. */
export const edgeOf = (whole: string, { first, skip }: Doubt): 'sign' | 'words' =>
  skip === undefined && !/[\p{L}\d]/u.test(whole.slice(first)) ? 'sign' : 'words';

/** Fields whose value somebody made up, so any sign can be a part of it. */
const MADE_UP = /^(?:password|text|key)$/;
const OPENING = /["'“”„«»‘’`]/;
/** No value has more signs of its own around what was found. */
const MOST_SIGNS = 40;

const lineOf = (text: string, at: number): string =>
  text.slice(Math.max(0, text.lastIndexOf('\n', at - 1) + 1), at);
/** A bracket that was opened before the value closes behind it, and is none of its signs. */
const isInBrackets = (text: string, start: number, close: string): boolean => {
  const open = { ')': '(', ']': '[', '}': '{', '>': '<' }[close] ?? '(';
  const line = lineOf(text, start);
  return line.split(open).length > line.split(close).length;
};

/** "“Maple7!”", when the marks were taken along with it. */
function outOfMarks(text: string, f: Found): Found {
  const [, inner, close] =
    /^["'“”„«»‘’`]([^"'“”„«»‘’`]*[\p{L}\d][^"'“”„«»‘’`]*)(["'“”»«’‘`]?)[.,;:!?]*$/u.exec(
      text.slice(f.start, f.end),
    ) ?? [];
  if (inner === undefined || (close === '' && !/["'“”»«’‘`]/.test(text[f.end] ?? ''))) return f;
  return { ...sure(f), start: f.start + 1, end: f.start + 1 + inner.length };
}
/** Marks around the value say where it ends. Null: there are none. */
function inMarks(text: string, f: Found): Found | null {
  const open = text[f.start - 1] ?? '';
  if (!OPENING.test(open) || /[\p{L}\d]/u.test(text[f.start - 2] ?? '')) return null;
  const rest = /^([^\s\p{L}\d"'“”„«»‘’`]*)(["'“”»«’‘`])(?![\p{L}\d])/u.exec(
    text.slice(f.end, f.end + MOST_SIGNS),
  );
  if (rest === null) return null;
  const own = sure(f);
  const signs = rest[1] ?? '';
  // "The password is “Maple7.”": in print the full stop goes inside the marks.
  return /^[.,]$/.test(signs)
    ? { ...own, end: f.end + 1, doubt: { first: f.end - f.start } }
    : { ...own, end: f.end + signs.length };
}

/** "**Maple7**", "~~Maple7~~": the type it is set in. */
const isSetIn = (text: string, f: Found): boolean => {
  const lead = /(?<![^\s"'“„«(:=])(?:\*{1,3}|~~|__?)$/.exec(
    text.slice(Math.max(0, f.start - 5), f.start),
  )?.[0];
  return lead !== undefined && text.startsWith(lead, f.end);
};

/** "#Maple7", "$Maple7": signs right before it, of the same word. */
function withLead(text: string, f: Found): Found {
  const lead = /(?:^|[\s"'“„«(:=])([#*!$@%&+~^?]+)$/.exec(
    text.slice(Math.max(0, f.start - 12), f.start),
  )?.[1];
  if (lead === undefined) return f;
  if (/^\d[\d\s-]*$/.test(text.slice(f.start, f.end)) && !/^[#*]+$/.test(lead)) return f;
  return moved(f, f.start - lead.length, f.end);
}
/** The same find with other ends. The place where its shorter reading ends stays where it is. */
function moved(f: Found, start: number, end: number): Found {
  if (f.doubt?.first === undefined && f.doubt?.skip === undefined) return { ...f, start, end };
  const by = f.start - start;
  const { first, skip } = f.doubt;
  return {
    ...f,
    ...{ start, end },
    doubt: {
      ...(first === undefined ? {} : { first: first + by }),
      ...(skip === undefined ? {} : { skip: skip + by }),
    },
  };
}

/** How far the word goes on in which the find ends: "Maple-66" of "Maple-66)", "Maple" of "Maple;Fern6". */
function wordEnd(text: string, f: Found, limit: number): number {
  const glued = /^\S*/.exec(text.slice(f.end, Math.min(limit, f.end + MOST_SIGNS)))?.[0] ?? '';
  const value = text.slice(f.start, f.end);
  if (!MADE_UP.test(f.field)) {
    // A keypad has two signs, and some codes a letter behind the figures.
    const more = /^\d[\d\s-]*$/.test(value)
      ? /^(?:[A-Z]{1,2}(?![\p{L}\d]))?[#*]*/u.exec(glued)
      : /^[#*$%&+=~^!)\]}]+(?=[\s.,;:?]|$)/.exec(glued);
    return f.end + (more?.[0].replace(/!+$/, '').length ?? 0);
  }
  const stop = glued.search(/["“”„«»`|/]|['’‘]|^[:=]/);
  const own = stop < 0 ? glued : glued.slice(0, stop);
  // "maple7,hulu:fern9": a list without blanks.
  const list = /[,;](?=[^,;]*[:=])/.exec(own);
  return f.end + (list === null ? own.length : list.index);
}

/** A person who writes a capital at the start or a stop at the end of another sentence ends this one with a stop as well. */
const endsSentences = (text: string, f: Found): boolean =>
  /^[^\p{L}]*\p{Lu}/u.test(text.slice(0, f.start)) || /[.!?…](?:\s|$)/.test(text.slice(0, f.start));
const beginsSmall = (text: string): boolean => /^[^\p{L}]*\p{Ll}/u.test(text);
/** Something new begins behind it: a capital, a figure, the marks of a Spanish question, another line. */
const isNewSentence = (rest: string): boolean => /^(?:\s*\n\s*\S|\s+["'“„«(]?[\p{Lu}\d¿¡])/u.test(rest);
const goesOnSmall = (rest: string): boolean => /^[ \t]+["'“„«(]?\p{Ll}/u.test(rest);

/** Goes back from the end of the word over the signs that are of the sentence. */
function withEnd(text: string, f: Found, to: number): Found {
  let end = to;
  const open = (first: number): Found => decided(text, f, first, end);
  // Nobody ends a word of every day with a comma or a stop to make it a password.
  const isWords = tokens(text.slice(f.start, f.end)).every((t) => isPlain(t.text));
  while (end - f.start > 2) {
    const [last, rest] = [text[end - 1] ?? '', text.slice(end)];
    const before = /[.…]+$/.exec(text.slice(f.start, end))?.[0].length ?? 0;
    if (/[:;]-?[)(]$/.test(text.slice(f.start, end))) return open(end - (text[end - 2] === '-' ? 3 : 2));
    if (/[,;:]/.test(last)) {
      if (rest.trim() === '' && !isWords) return open(end - 1);
      end--;
    } else if (before > 1) {
      if (rest.trim() === '' && !isWords) return open(end - before);
      end -= before;
    } else if (before === 1) {
      const isStop =
        isWords ||
        isNewSentence(rest) ||
        (goesOnSmall(rest) && beginsSmall(text)) ||
        (rest.trim() === '' && endsSentences(text, f)) ||
        /^["'“”»)\]]/.test(rest);
      if (!isStop) return open(end - 1);
      end--;
    } else if (/[)\]}>]/.test(last)) {
      if (!isInBrackets(text, f.start, last) || /[([{<]/.test(text.slice(f.start, end - 1))) break;
      end--;
    } else if (last === '?') {
      const asked = withoutMark(text, { ...f, end });
      if (asked.end < end) {
        end = asked.end;
        break;
      }
      if (goesOnSmall(rest) || /^[.,;:]/.test(rest)) break;
      return open(end - 1);
    } else if (last === '!') {
      // "Maple7! and the user": a sentence does not end there. "Maple7!." neither.
      if (goesOnSmall(rest) || /^[.,;:?]/.test(rest)) break;
      return open(end - (/!+$/.exec(text.slice(f.start, end))?.[0].length ?? 1));
    } else break;
  }
  return { ...f, end };
}

/** The value once more in the same message can say which of two readings it is. */
function decided(text: string, f: Found, first: number, end: number): Found {
  if (first - f.start < 2) return { ...f, end };
  const [short, signs] = [text.slice(f.start, first), text.slice(first, end)];
  let [plain, signed] = [0, 0];
  for (let at = text.indexOf(short); at >= 0; at = text.indexOf(short, at + short.length)) {
    const isItself = at === f.start;
    const isInWord = /[\p{L}\d]/u.test(text[at - 1] ?? '');
    if (isItself || isInWord) continue;
    const next = text.slice(at + short.length);
    if (next.startsWith(signs)) signed++;
    else if (/^(?:[\s.,;:!?)"'”]|$)/.test(next)) plain++;
  }
  if (plain > 0) return { ...f, end: first };
  if (signed > 0 && !/^[.,;:…]+$/.test(signs)) return { ...f, end };
  return {
    ...f,
    end,
    doubt: f.doubt?.first === undefined ? { ...f.doubt, first: first - f.start } : f.doubt,
  };
}

/** Letters with figures or signs between them, or a capital inside: made up, and no word of a sentence. */
const isMade = (t: Token): boolean => isOdd(t.text) && !isAddress(t.text) && /\p{L}/u.test(t.text);
const IS =
  /^(?:is|are|was|ist|sind|war|es|son|est|sont|è|é|sono|são|lautet|heißt|to|auf|zu|a|en|in|=|:|->|-)$/u;
/** Words with which a sentence goes on and that begin no second part of a password that somebody made up. */
const GOES_ON = wordSet(
  'this that the my our your his her their in on at for from by with as if when while because since until till again now and but or so just',
  'today tomorrow yesterday last next every everywhere for to is was which who please thanks before after it i we you they he she',
  'im in an am auf für von vom bei beim mit wie als falls wenn weil seit bis und aber oder nur jetzt heute gestern morgen ab laut das der',
  'die ich wir er sie es du ist war bitte danke letzte nächste zum zur nach dann',
  'en el la los las de del para por con como si cuando porque desde hasta y pero o ahora hoy ayer mañana es era ya otra gracias',
  'dans sur le les des du au aux pour par avec comme quand parce depuis jusqu’au jusqu’à et mais ou maintenant hier demain ce c’est merci',
  'nel nella sul sulla il lo di da per come se quando perché dal fino e ma adesso ora oggi ieri domani grazie',
);
/** What such a thing is called, when the name was taken along with it. */
const LABEL = wordSet(
  'recovery seed backup wallet words word phrase wörter wiederherstellungswörter wiederherstellungsphrase palabras palabra frase mots mot parole',
  'code codes key pin de di of recuperación récupération recupero semilla my the mis las meine die mes les are is sind son sont sono',
);
const NAMES_WORDS =
  /^(?:words?|phrase|\p{L}*wörter|wiederherstellungsphrase|palabras?|frase|mots?|parole|recuperación|récupération|recupero|semilla)$/u;

interface Cut {
  from: number;
  to: number;
  /** Only the owner knows whether the rest belongs to it. */
  isOpen: boolean;
}
/** Which of several words the value is, when one of them was made up and the others are words of the sentence. */
function oneOf(list: readonly Token[]): Cut | null {
  const made = list.flatMap((t, i) => (isMade(t) ? [i] : []));
  const [at] = made;
  if (at === undefined || made.length > 1) return null;
  const others = list.filter((_, i) => i !== at);
  if (
    !others.every((t) => isPlain(t.text) || LINK.test(t.text)) ||
    others.some((t) => NUMBER_WORDS.has(bare(t.text)))
  )
    return null;
  const [lead, next] = [list[at - 1], list[at + 1]];
  const isLed =
    lead === undefined || IS.test(bare(lead.text)) || IS.test(lead.text) || /[:=]$/.test(lead.text);
  const isLast = next === undefined || GOES_ON.has(bare(next.text)) || /[.,;:]$/.test(list[at]!.text);
  return { from: at, to: at, isOpen: !(isLed && isLast) };
}
/** "A saying: …", "ein Spruch: …": what kind of words it is, and then the words. */
const saysWhat = (list: readonly Token[]): boolean =>
  (list.length === 2 || list.length === 3) &&
  /^(?:an?|the|eine?|der|die|das|una?|une|el|la|le|il)$/.test(bare(list[0]?.text ?? '')) &&
  list.every((t) => isPlain(t.text.replace(/:$/, '')));
/** Behind "the password of the cabin is", when all of that was taken with the value. */
function behindName(list: readonly Token[], f: Found): number {
  if (f.field === 'codes') {
    const name = list.findIndex((t) => NAMES_WORDS.test(bare(t.text)));
    if (name < 0 || !list.slice(0, name).every((t) => LABEL.has(bare(t.text)))) return 0;
    let from = name + 1;
    while (LABEL.has(bare(list[from]?.text ?? '')) || /^\W+$/.test(list[from]?.text ?? '')) from++;
    return from < list.length ? from : 0;
  }
  const colon = list.findLastIndex((t, i) => i < list.length - 1 && /\p{L}:$/u.test(t.text));
  const name = list.findLastIndex((t, i) => i < list.length - 1 && isPasswordWord(bare(t.text)));
  // "Netz ReiherLoft, Schlüssel schilfTeich45"
  if (
    name < 0 &&
    f.by === 'reader' &&
    /^(?:key|schlüssel|clave|clé|chiave)$/.test(bare(list.at(-2)?.text ?? ''))
  )
    return isMade(list.at(-1)!) ? list.length - 1 : 0;
  if (name < 0)
    return colon >= 0 &&
      (saysWhat(list.slice(0, colon + 1)) ||
        list.slice(0, colon + 1).some((t) => cueOf(bare(t.text)) !== undefined))
      ? colon + 1
      : 0;
  const is = list.findIndex((t, i) => i > name && i <= name + 6 && i < list.length - 1 && isLink(t));
  return Math.max(is >= 0 ? is : name, colon) + 1;
}
const isLink = (t: Token): boolean =>
  /^(?:is|are|was|ist|war|es|est|è|é|lautet|=|:|->)$/.test(t.text.toLowerCase());

/** Cuts the words of the sentence off that were taken with a value. */
function withoutWords(text: string, f: Found): Found {
  if (!/^(?:password|text|key|codes)$/.test(f.field) || f.by === 'form' || f.by === 'owner') return f;
  const all = tokens(text.slice(f.start, f.end)).map((t) => ({
    ...t,
    start: t.start + f.start,
    end: t.end + f.start,
  }));
  if (all.length < 2) return f;
  const from = behindName(all, f);
  const list = all.slice(from);
  const [head] = list;
  if (head === undefined) return f;
  const own = from === 0 ? f : without(f, head.start, f.end);
  if (list.length < 2 || f.field === 'codes') return own;
  const cut = oneOf(list);
  if (cut === null) return own;
  const [a, b] = [list[cut.from]!, list[cut.to]!];
  if (!cut.isOpen) return without(own, a.start, b.end);
  return {
    ...own,
    doubt: {
      ...(a.start > own.start ? { skip: a.start - own.start } : {}),
      ...(b.end < own.end ? { first: b.end - own.start } : {}),
    },
  };
}
/** Only this part of it. No doubt stays: the words that it was about are gone. */
function without(f: Found, start: number, end: number): Found {
  const own = sure(f);
  return { ...own, start, end };
}

export const SIGNS_IN =
  /(?<!\p{L})(?:log(?:ging|ged)?[ -]?(?:in|into|on)|sign(?:ing|ed)?[ -]?in(?:to)?|user(?:name)?|account|admin|anmeld\p{L}*|melde?|einlogg\p{L}*|zugang\p{L}*|konto|\p{L}*konto|benutzer\p{L}*|entra[r]?|inicia\p{L}*|sesión|cuenta|usuario|connexion|connecte\p{L}*|compte|identifiant|accedi|accesso|utente|entrare)(?!\p{L})/iu;
/** Between a user name and its password. */
const JOINS =
  /^\s*(?:[/|,:–—-]|(?:and|then|with|using|pass|pw|password|und|dann|mit|passwort|y|luego|con|contraseña|et|avec|puis|e|poi)(?!\p{L}))[\s/|,:]*(?:(?:the |das |la |le )?(?:pass|pw|password|passwort|contraseña|mot de passe)[\s:]*)?$/iu;
/** A name that somebody has at a site: one word, and not made like a password. */
const isUserName = (s: string): boolean =>
  isAddress(s) ||
  (/^[\p{L}\d][\p{L}\d._@+-]{1,63}$/u.test(s) && !/\p{Ll}\p{Lu}/u.test(s) && !/^\d+$/.test(s));
const isPasswordLike = (s: string): boolean =>
  s.length >= 6 && !isAddress(s) && !isPlain(s) && /[\p{Lu}\d!#$%^&*_+=?~]/u.test(s) && !/^\d+$/.test(s);

/** "fernsells and mapleGalore51", "admin:Maple7Fern": two fields. */
function parted(text: string, f: Found): Found[] {
  if (!/^(?:password|text)$/.test(f.field) || f.by === 'form' || f.by === 'owner') return [f];
  const value = text.slice(f.start, f.end);
  // "ebay fern_laden Kiefer52Zapfen": the place, the name there, and the password.
  const [, place = '', user = '', pass = ''] = /^(\S+)\s+(\S+)\s+(\S+)$/u.exec(value) ?? [];
  if (NAMES_A_SERVICE.test(place) && /[_.\d@-]/.test(user) && isUserName(user) && isPasswordLike(pass)) {
    const [from, to] = [f.start + value.indexOf(user, place.length), f.end - pass.length];
    const both = { ...sure(f), kind: 'login' as const };
    return [
      { ...both, start: from, end: from + user.length, field: 'user' },
      { ...both, start: to, field: 'password' },
    ];
  }
  const around = `${text.slice(0, f.start)} ${text.slice(f.end)}`;
  const isLogin = SIGNS_IN.test(around) || NAMES_A_SERVICE.test(around);
  const [, name = '', join = '', secret = ''] =
    /^(\S{2,64}?)(\s+\S+\s+|\s*[/|,:]\s*)(\S+)$/u.exec(value) ?? [];
  if (name === '' || !JOINS.test(join) || /^\/\//.test(secret)) return [f];
  if (!isUserName(name) || !isPasswordLike(secret) || cueOf(bare(name)) !== undefined) return [f];
  const at = f.end - secret.length;
  const isOneWord = !/\s/.test(value);
  // "The password is maple:Fern66"
  const lead = tokens(lineOf(text, f.start)).slice(-3);
  if (isOneWord && lead.some((t) => isPasswordWord(bare(t.text))))
    return [{ ...f, doubt: { skip: at - f.start } }];
  if (!isOneWord && !isLogin && !/[/|]/.test(join)) return [f];
  if (isOneWord && !/:/.test(join)) return [f];
  const own = sure(f);
  const kind = f.kind === 'note' ? 'login' : f.kind;
  return [
    { ...own, end: f.start + name.length, kind, field: kind === 'wifi' ? 'network' : 'user' },
    { ...own, start: at, kind, field: 'password' },
  ];
}
/** Two finds side by side: the first one is the name of the second. */
function asUser(text: string, f: Found, next: Found | undefined): Found {
  if (next === undefined || !/^(?:reader|pair)$/.test(f.by) || !/^(?:password|text)$/.test(f.field)) return f;
  if (!/^(?:password|text)$/.test(next.field) || !JOINS.test(text.slice(f.end, next.start))) return f;
  const [name, secret] = [text.slice(f.start, f.end), text.slice(next.start, next.end)];
  if (!isUserName(name) || !isPasswordLike(secret) || /[\p{Lu}!#$%^&*+=?~]/u.test(name)) return f;
  if (hasDigit(name) && !/\p{Lu}/u.test(secret)) return f;
  const own = sure(f);
  return { ...own, kind: 'login', field: 'user' };
}

const endsWithCue = (lead: string): boolean => {
  const last = tokens(lead).at(-1);
  if (last === undefined) return true;
  const word = bare(last.text);
  return (
    /[:=]$/.test(last.text) ||
    LINK.test(word) ||
    LINK.test(last.text) ||
    cueOf(word) !== undefined ||
    TAKES.test(word)
  );
};
export const TAKES =
  /^(?:takes|wants|needs|with|use|enter|type|press|mit|nimmt|will|braucht|con|pide|lleva|avec|prend|demande)$/;
/** "P 2250", "50317716 K", "b two six": the letter of a code that stands apart. */
function withLetter(text: string, f: Found): Found {
  if (f.kind !== 'code' || f.field !== 'code') return f;
  const value = text.slice(f.start, f.end);
  const isSpoken = NUMBER_WORDS.has(bare(tokens(value)[0]?.text ?? ''));
  let out = f;
  const lead = (isSpoken ? /(^|[\s(:])([A-Za-z]) $/ : /(^|[\s(:])([A-Z]) $/).exec(text.slice(0, f.start));
  if (lead !== null && (hasDigit(value[0] ?? '') || isSpoken)) {
    const letter = lead[2] ?? '';
    const isLed = endsWithCue(text.slice(0, f.start - 2));
    const isWord = /^[aAIyeo]$/.test(letter);
    if (isLed && !isWord) out = moved(out, f.start - 2, out.end);
    else if (isLed || !isWord) out = { ...without(out, f.start - 2, out.end), doubt: { skip: 2 } };
  }
  const behind = /^ ([A-Z])(?=([\s.,;!?)]|$)([\s\S]{0,2}))/.exec(text.slice(f.end));
  if (behind !== null && /\d$/.test(value)) {
    const isAtEnd = !/\s/.test(behind[2] ?? '') || behind[3]?.trim() === '';
    if (isAtEnd) out = moved(out, out.start, f.end + 2);
    else if (!/[AI]/.test(behind[1] ?? ''))
      out = { ...without(out, out.start, f.end + 2), doubt: { ...out.doubt, first: f.end - out.start } };
  }
  return out;
}

/** One find with its edges put right. `limit`: where the next one begins. */
function edged(text: string, given: Found, limit: number): Found[] {
  if (given.by === 'owner' || (given.by === 'form' && given.kind !== 'code')) return [given];
  const isSecret = MADE_UP.test(given.field) || given.field === 'codes' || given.field === 'code';
  if (!isSecret) return [given];
  const own = outOfMarks(text, given);
  const marked = isSetIn(text, own) ? own : inMarks(text, own);
  if (marked !== null) return [marked];
  return parted(text, withoutWords(text, given)).map((f) => {
    if (f.field === 'code') return withLetter(text, withLead(text, bounded(f, wordEnd(text, f, limit))));
    if (!MADE_UP.test(f.field)) return f;
    // A doubt about the last sign is worked out anew each time.
    const led = withLead(text, f);
    return withEnd(text, onlyWords(text, led), wordEnd(text, led, limit));
  });
}
const bounded = (f: Found, end: number): Found => (end === f.end ? f : { ...f, end });
function onlyWords(text: string, f: Found): Found {
  const { first, ...rest } = f.doubt ?? {};
  if (first === undefined || /[\p{L}\d]/u.test(text.slice(f.start + first, f.end))) return f;
  const own = sure(f);
  return Object.keys(rest).length === 0 ? own : { ...own, doubt: rest };
}

/** The finds of a text, in their order, each with its edges decided or marked. */
export function atEdges(text: string, found: readonly Found[]): Found[] {
  const list = [...found].sort((a, b) => a.start - b.start);
  const out: Found[] = [];
  for (const [i, f] of list.entries()) {
    const [last, limit] = [out.at(-1)?.end ?? 0, list[i + 1]?.start ?? text.length];
    const own = edged(text, f, limit);
    out.push(...(own.every((e) => e.start >= last && e.end <= Math.max(limit, f.end)) ? own : [f]));
  }
  return out.map((f, i) => asUser(text, f, out[i + 1]));
}

/** The reader names less than code took by a word beside it: both are kept, as each has read another sentence. */
export function alsoRead(text: string, f: Found, more: readonly Found[]): Found {
  if (!/^(?:word|pair)$/.test(f.by) || !MADE_UP.test(f.field) || isTwofold(f.doubt)) return f;
  const inside = more.filter((r) => r.start < f.end && f.start < r.end);
  const [r] = inside;
  if (r === undefined || inside.length > 1 || r.start < f.start || r.end > f.end) return f;
  const says = (part: string): boolean => /[\p{L}\d]/u.test(part);
  const [lead, rest] = [says(text.slice(f.start, r.start)), says(text.slice(r.end, f.end))];
  if (!lead && !rest) return f;
  return {
    ...f,
    doubt: {
      ...(lead ? { skip: r.start - f.start } : {}),
      ...(rest ? { first: r.end - f.start } : {}),
    },
  };
}
