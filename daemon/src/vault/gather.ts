import { LINK, isPasswordWord } from './cues.ts';
import { edgeOf, isTwofold, shorter } from './edges.ts';
import { spokenDigits } from './forms.ts';
import { type Found, type FoundBy, type Kind, KINDS, isSecretField } from './kinds.ts';
import { MOST_FINDS, limited } from './limit.ts';
import { type Token, bare, endsClause, isPlain, tokens, wordSet } from './text.ts';
import type { Whose } from './theirs.ts';

/** A piece of one block. */
export interface Place {
  block: number;
  start: number;
  end: number;
}
/** One thing that a message gives. It names its values by their places and holds none. */
export interface Gathered {
  kind: Kind;
  by: FoundBy;
  /** A field that stands several times is one value of several lines, as the codes of a list are. */
  fields: (Place & { name: string; secret: boolean })[];
  /** What a stand-in takes the place of, in the order of the message. */
  places: Place[];
  title: string;
  person?: string;
  /** The item that this puts right, or a piece of which it is. */
  corrects?: string;
  /** Nobody can say where it begins or ends: its own field has the shorter reading, and `longer` the other one. */
  isDoubtful?: true;
  /** By what the longer one of two readings is more: signs at its end, or anything else. */
  edge?: 'sign' | 'words';
  /** What could be a value and waits for somebody who reads it. It is no thing, and compared with none. */
  isHeld?: true;
  /** Other people's words gave it, so it replaces nothing by itself (R-529). */
  isTheirs?: boolean;
  /** Whose words those are, for the line that offers it. */
  whose?: Whose;
  /** The name that those words give it themselves. */
  titleSaid?: string;
  /** Where it is used, when that is known by something else than the words of the message. */
  site?: string;
}
interface Piece extends Place {
  field: string;
  kind: Kind;
  by: FoundBy;
  doubt?: NonNullable<Found['doubt']>;
}
/** The longer reading of a value in doubt, beside the shorter one in its own field. It is tried after it. */
export const LONGER = 'longer';

/** The name of what waits for the reader, or was never read. */
const HELD_BACK = 'Held back';
export const heldBack = (places: readonly Place[]): Gathered => ({
  ...{ kind: 'note', by: 'reader', title: HELD_BACK, isHeld: true },
  fields: places.map((p) => ({ ...p, name: 'text', secret: true })),
  places: [...places],
});

/** The fields for pieces of a value that came after it: `more`, `more 2`. Which one goes where, only its owner knows. */
const MORE = /^more(?: \d+)?$/;
export const isMore = (name: string): boolean => MORE.test(name);
export const moreAfter = (names: readonly string[]): string => {
  const n = names.filter(isMore).length;
  return n === 0 ? 'more' : `more ${n + 1}`;
};

/** A value as it is kept: spoken digits as figures, and a card or an account without the gaps of its print. */
export function valueOf(kind: Kind, field: string, said: string): string {
  if (/^(?:number|code|pin|routing)$/.test(field)) {
    const digits = /^[a-z ,-]+$/i.test(said) ? spokenDigits(said) : '';
    if (digits !== '' && digits.length === said.split(/[ ,-]+/).filter((w) => w !== '').length) return digits;
  }
  if (kind === 'card' && field === 'number') return said.replace(/[ -]/g, '');
  if (kind === 'bank' && field === 'number') return said.replace(/\s/g, '').toUpperCase();
  return said;
}

const BRANDS: readonly [RegExp, string][] = [
  [/^4/, 'Visa'],
  [/^(?:5[1-5]|2[2-7])/, 'Mastercard'],
  [/^3[47]/, 'Amex'],
  [/^(?:6011|65|64[4-9])/, 'Discover'],
  [/^35/, 'JCB'],
  [/^3(?:0|6|8)/, 'Diners Club'],
  [/^62/, 'UnionPay'],
];
export const brandOf = (cardNumber: string): string | undefined =>
  BRANDS.find(([form]) => form.test(cardNumber))?.[1];

/** Fields that one thing holds once. A second one begins another thing. */
const isList = (kind: Kind, field: string): boolean => kind === 'recovery' && field === 'codes';

/** Which finds are one thing: a user name and its password, a card with its date and code, the codes of one list. */
function things(pieces: readonly Piece[], kept: (p: Piece) => string): Gathered[] {
  const out: Gathered[] = [];
  const byValue = new Map<string, Gathered>();
  const lastOf = new Map<Kind, Gathered>();
  for (const p of pieces) {
    const { block, start, end, field: name, kind } = p;
    const place = { block, start, end };
    const isSecret = isSecretField(kind, name);
    const value = isSecret ? kept(p) : '';
    // The same value once more in one message is the same thing, whatever it was taken for.
    const again = isSecret ? byValue.get(value) : undefined;
    if (again !== undefined) {
      again.places.push(place);
      continue;
    }
    const open = lastOf.get(kind);
    const full =
      open?.fields.some((f) => f.name === name || (name === 'user' && f.name === 'password')) ?? true;
    const { doubt } = p;
    const isTwo = isTwofold(doubt);
    const short = {
      start: start + (doubt?.skip ?? 0),
      end: doubt?.first === undefined ? end : start + doubt.first,
    };
    const fields = [{ ...place, ...short, name, secret: isSecret }];
    if (isTwo) fields.push({ ...place, name: LONGER, secret: true });
    let mine = open;
    if (mine !== undefined && (!full || isList(kind, name))) {
      mine.fields.push(...fields);
      mine.places.push(place);
    } else {
      mine = { kind, by: p.by, fields, places: [place], title: '' };
      out.push(mine);
      lastOf.set(kind, mine);
    }
    if (doubt !== undefined) mine.isDoubtful = true;
    if (doubt !== undefined && isTwo) mine.edge = mine.edge === 'words' ? 'words' : edgeOf(value, doubt);
    if (!isSecret) continue;
    byValue.set(value, mine);
    // Once more in its shorter reading, it is the same thing as well.
    if (doubt !== undefined && isTwo) byValue.set(shorter(value, doubt), mine);
  }
  return out;
}

/** Between two fields of one thing: signs, and the words that only join them. */
const JOINS =
  /^(?:[\s/|:,;=()–—>-]|(?:and|with|plus|the|my|is|are|its?|it's|exp(?:ires|iry|iration)?|valid|good|through|thru|until|till|on|back|of|code|security|digit|cvv2?|cvc2?|cid|pin|4|date|user(?:name)?|login|key|net(?:work)?|nr|no)(?![\p{L}\d]))*$/iu;
const isJoined = (between: string): boolean =>
  between.length <= 60 &&
  JOINS.test(
    between
      .split(/(\s+)/)
      .map((w) => (isPasswordWord(bare(w)) ? '' : w))
      .join(''),
  );

/** Fields that stand side by side go as one piece, with the signs and the small words between them. */
function together(places: readonly Place[], texts: readonly string[], others: readonly Place[]): Place[] {
  const out: Place[] = [];
  for (const p of places) {
    const last = out.at(-1);
    const between = last?.block === p.block ? (texts[p.block]?.slice(last.end, p.start) ?? '') : null;
    const free =
      last !== undefined &&
      !others.some((o) => o.block === p.block && o.start >= last.end && o.start < p.start);
    if (last !== undefined && between !== null && free && isJoined(between)) last.end = p.end;
    else out.push({ ...p });
  }
  return out;
}

/** Words of a sentence that name nothing. */
const SMALL = wordSet(
  "a an the my our your his her their this that these those it its it's is are was be to for of at on in and or with as",
  'by from i we you he she they so ok okay hey hi please remember save store keep new old one other same main now also',
  "here here's heres there just btw fyi before after when if then use used using take put set changed finally got have has",
  "not no yes thanks actually again first last case oh and' me us ist der die das für fürs mein meine le la el un de du",
  'del mon ma mi es est lautet den dem im am zum zur site website account login log-in loggin logon user username sign',
  "type enter press punch dial tap hit open still changed auf um mit geht con abre se com met avec s'ouvre s’ouvre",
  'apre si mia o il lo della dello dell dei gli di tippe gib marca pulsa tapez digita heißt unser unsere nuestra notre nostra',
  'forget want need asks ask opens called number nr num into onto try instead being up ends which arrived mine hers',
);
/** Verbs, adverbs and the like, which name nothing either: "the alarm wants", "currently", "haben wir auf". */
const NO_NAMES = wordSet(
  'needs wants takes asks gets goes comes works uses kids use reset switched moved picked chose made got gave give send sends',
  'really usually currently finally only recently probably actually exactly basically apparently hopefully simply nearly',
  'already soon today tomorrow yesterday tonight never ever often maybe perhaps too very quite pretty more most over',
  'out off down away up star pound hash get getting go going come do does did done will would can could should must may might',
  'who what where why how which there everyone somebody nobody nothing something everything anything all both each any some',
  'email e-mail mail correo courriel posta nummer número numéro numero nombre name one ones thing stuff details info',
  'says say said saying told tells tell reads read quote quoted wrote writes wait hang hold hm hmm uh um uhm er well anyway like ends',
  'sagt sagte schreibt moment warte dice dijo espera dit attends aspetta',
  'melde melden meld geh gehe dich mich nimm logge log entra inicia entre connecte connecte-toi toi accedi neem',
  'nein nope sorry oops doch unlocks unlock disarm spin turn twist mot mio mia',
  'reminder shared guest guests access actual secret word words answer sitter babysitter cleaner downstairs upstairs',
  'haben habe hat hatte wir ich du ihr sie er man neue neuer neues neuen alte alter jetzt noch immer schon wieder ausschalten',
  'einschalten braucht will soll kann muss wurde wird bitte hier dort heute morgen gestern vom beim zu und oder aber nur sehr',
  'cambié cambie cambiado cambiamos puse poner pon para entrar abrir marcar ahora siempre también ya hoy ayer mañana nueva nuevo',
  'vieja viejo que con sin por se lo al y e pero muy más es está son necesita quiere tiene usa',
  'ai avons avez a changé changée mettre entrer ouvrir maintenant toujours aussi nouveau nouvelle ancien pour dans sur je tu',
  'nous vous et ou mais très plus besoin veut utilise',
  'ho hai ha abbiamo cambiato cambiata mettere entrare aprire adesso sempre anche nuova nuovo vecchia vecchio per in nel nella',
  'e ma molto più vuole serve usa do da dos das no na mudei agora sempre novo nova para com e mas muito quer precisa',
  'ik heb hebben wij we jij is zijn nu altijd ook nieuwe nieuw oude voor met en maar heel wil moet gebruikt het van',
);
/** Words that say what sort of secret it is. For a login they are no part of its name. */
const isSort = (w: string): boolean => isPasswordWord(w) || /^(?:passphrase|phrase|passcode|clave)$/.test(w);

const isNameWord = (t: Token): boolean =>
  /^["'“(]?[\p{L}][\p{L}'’&+-]*[)"'”.,;:!?]*$/u.test(t.text) &&
  t.text.length <= 24 &&
  !/^\p{Ll}+\p{Lu}/u.test(t.text);
export const isNoName = (t: Token): boolean => SMALL.has(bare(t.text)) || NO_NAMES.has(bare(t.text));
const shown = (words: readonly Token[]): string =>
  words
    .map((t) => t.text.replace(/^["'“(]+|[)"'”.,;:!?]+$/g, ''))
    .map((w) => w.replace(/['’]s$/, '').replace(/^(?:l|d|dell|all)['’](?=\p{L})/iu, ''))
    .join(' ');

/** The words of one sentence that can name a thing stand no further from it, in characters. */
const NEAR = 600;
interface Around {
  before: Token[];
  after: Token[];
}
/** The words of the same sentence before and after a piece, the nearest first, up to what is taken out. */
function around(text: string, at: Place, taken: readonly Place[]): Around {
  const beside = (t: Token): boolean =>
    !taken.some((p) => p.block === at.block && p.start < t.end && t.start < p.end);
  const [from, to] = [Math.max(0, at.start - NEAR), Math.min(text.length, at.end + NEAR)];
  const read = (a: number, b: number): Token[] =>
    tokens(text.slice(a, b)).map((t) => ({ ...t, start: a + t.start, end: a + t.end }));
  const before: Token[] = [];
  // The first word of a slice can be the end of one.
  const lead = read(from, at.start).slice(from === 0 ? 0 : 1);
  for (const t of lead.toReversed()) {
    if (before.length >= 14 || !beside(t) || endsClause(t)) break;
    if (/\n/.test(text.slice(t.end, before.at(-1)?.start ?? at.start))) break;
    before.push(t);
  }
  const after: Token[] = [];
  for (const t of read(at.end, to)) {
    if (after.length >= 8 || !beside(t)) break;
    if (/[\n.!?;,]/.test(text.slice(after.at(-1)?.start ?? at.end, t.start))) break;
    after.push(t);
    if (endsClause(t) || t.text.endsWith(',')) break;
  }
  return { before, after };
}

const MOST_WORDS = 4;
/** The name nearest before the value: "netflix" in "my netflix password is", "NAS" in "the password for the NAS is". */
function nameBefore(before: readonly Token[], drop: (w: string) => boolean): string {
  let words: Token[] = [];
  for (const t of before) {
    const w = bare(t.text);
    // "The alarm's 9034": right before a value it is no "whose".
    const isOwner = /['’]s$/.test(w) && t !== before[0];
    const small = !isNameWord(t) || isNoName(t) || LINK.test(w) || isOwner;
    const breaks = words.length > 0 && (small || t.text.endsWith(',') || t.text.endsWith(':'));
    // "same email, password": the word before the comma says which user, not which site.
    if (w === 'email' && t.text.endsWith(',')) continue;
    if (breaks || words.length === MOST_WORDS) {
      if (words.some((x) => !drop(bare(x.text)))) break;
      words = [];
    }
    if (!small) words.unshift(t);
  }
  return shown(words.filter((x) => !drop(bare(x.text))));
}
/** "… for the school portal", "… opens the gate", "… is the gate code", right after the value. */
function nameAfter(after: readonly Token[], drop: (w: string) => boolean): string {
  const from = after.findIndex(
    (t, i) =>
      /^(?:for|to|at|für|para|pour|per|opens|unlocks|öffnet|abre|ouvre|apre)$/.test(bare(t.text)) ||
      (/^(?:is|ist|es|est|è)$/.test(bare(t.text)) &&
        /^(?:the|my|our|der|die|das|el|la|le|il)$/.test(bare(after[i + 1]?.text ?? ''))),
  );
  if (from < 0 || from > 3) return '';
  const words: Token[] = [];
  for (const t of after.slice(from + 1)) {
    const small = !isNameWord(t) || isNoName(t);
    if (small && words.length > 0) break;
    if (!small) words.push(t);
    if (words.length === MOST_WORDS || /[,.;:!?]$/.test(t.text)) break;
  }
  return shown(words.filter((x) => !drop(bare(x.text))));
}

const KIN =
  /^(?:wife|husband|partner|mum|mom|mother|dad|father|son|daughter|brother|sister|boss|girlfriend|boyfriend)['’]s$/i;
/** Whose it is, when the sentence says so: "Dana's laptop password", "my wife's card". */
function personIn(before: readonly Token[]): string | undefined {
  const t = before.find((x) => KIN.test(x.text) || /^\p{Lu}\p{Ll}+['’]s$/u.test(x.text));
  if (t === undefined || /^(?:it|that|here|what|there|let|who|driver)['’]s$/i.test(t.text)) return undefined;
  return t.text.replace(/['’]s$/, '');
}

const capital = (s: string): string => s.slice(0, 1).toUpperCase() + s.slice(1);
/** The name of a setting right before its value, as in a file of settings: OPENAI_API_KEY=… */
const SETTING = /(?:^|\s)([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\s*[=:]\s*["']?$/;
const MEMBER_CUE =
  /(?:(?:company|corporate|corp|employee discount|discount|member(?:ship)?|loyalty|rewards?|bonus|customer|frequent[ -]?fl[yi]er)\s?(?:card|code|number|id|no\.?|nr\.?)?)/giu;

function titleOf(g: Gathered, texts: readonly string[], taken: readonly Place[]): string {
  const [first] = g.places;
  if (first === undefined) return '';
  const text = texts[first.block] ?? '';
  const setting = SETTING.exec(text.slice(Math.max(0, first.start - NEAR), first.start))?.[1];
  if (setting !== undefined) return setting.replaceAll('_', ' ').trim();
  const { before, after } = around(text, first, taken);
  const drop = (w: string): boolean => {
    if (g.kind === 'login') return isSort(w.replace(/['’]s$/, ''));
    if (g.kind === 'wifi') return isSort(w) || w === 'key';
    return g.kind === 'bank' && /^(?:routing|sort|code)$/.test(w);
  };
  const name = nameBefore(before, drop) || nameAfter(after, drop);
  // "My visa is", "card number is" say no more than the number does; "company card" does.
  if (g.kind === 'card') return capital(/^\S.* card(?= pin$|$)/i.exec(name)?.[0] ?? '');
  if (g.kind === 'membership') {
    const cue = [...text.slice(Math.max(0, first.start - 60), first.start).matchAll(MEMBER_CUE)].at(-1)?.[0];
    const sort = cue === undefined ? '' : cue.trim().replace(/[.]$/, '').toLowerCase();
    const said = new Set(sort.split(' '));
    const more = name.split(' ').filter((w) => !said.has(w.toLowerCase()));
    if (sort !== '') return capital([...more, sort].join(' ').trim());
  }
  // "Code" and "Card" alone say no more than the kind does.
  return /^(?:codes?|card|key|number|phone|account|login|wi-?fi|wlan|código|codice)$/i.test(name)
    ? ''
    : capital(name);
}

/**
 * Puts the finds of a message together to things, each with the name that the words around it give. What stays without a
 * secret, such as a date without its card, is left where it stands.
 */
export function gather(texts: readonly string[], found: readonly (readonly Found[])[]): Gathered[] {
  const slice = (p: Place): string => texts[p.block]?.slice(p.start, p.end) ?? '';
  const kept = (p: Piece): string => valueOf(p.kind, p.field, slice(p));
  const pieces = found.flatMap((list, block) => list.map((f): Piece => ({ ...f, block })));
  const withRepeats = [...pieces, ...repeats(texts, pieces)].sort((a, b) => a.start - b.start);
  const byBlock = texts.map((_, block) => withRepeats.filter((p) => p.block === block));
  const all = limited(texts, byBlock).found.flatMap((list, block) =>
    list.map((f): Piece => ({ ...f, block })),
  );
  const groups = things(all, kept).filter((g) => {
    if (g.fields.some((f) => f.secret)) return true;
    // A number for a transfer that stands alone is kept as the number it is.
    const [only] = g.fields;
    if (g.kind !== 'bank' || only === undefined) return false;
    Object.assign(only, { name: 'number', secret: true });
    return true;
  });
  const taken = groups.flatMap((g) => g.places);
  /** "Changed from 4471 to 5582": the second code is of the same lock, and says no name of its own. */
  const sameLock = (g: Gathered, i: number, title: string): string => {
    const [last, here, there] = [named[i - 1], groups[i - 1]?.places.at(-1), g.places[0]];
    if (title !== '' || g.kind !== 'code' || last === undefined || groups[i - 1]?.kind !== 'code')
      return title;
    if (here === undefined || there === undefined || here.block !== there.block) return title;
    const between = texts[here.block]?.slice(here.end, there.start) ?? '';
    return between.length <= 40 && !/[.!?\n]/.test(between) ? last.title : title;
  };
  const named: Gathered[] = [];
  for (const [i, g] of groups.entries()) {
    const own = new Set(g.places);
    const places = together(
      g.places,
      texts,
      taken.filter((p) => !own.has(p)),
    );
    const { before } = around(
      texts[places[0]?.block ?? 0] ?? '',
      places[0] ?? { block: 0, start: 0, end: 0 },
      taken,
    );
    const person = personIn(before);
    named.push({
      ...g,
      places,
      title: sameLock(g, i, titleOf({ ...g, places }, texts, taken)),
      ...(person === undefined ? {} : { person }),
    });
  }
  return named;
}

const SHORTEST_REPEAT = 4;
/** A value that was found stands in the message once more where nothing names it: "it is 4471. Again: 4471". */
function repeats(texts: readonly string[], pieces: readonly Piece[]): Piece[] {
  const values = new Map<string, Piece>();
  for (const p of pieces) {
    const value = texts[p.block]?.slice(p.start, p.end) ?? '';
    if (!isSecretField(p.kind, p.field) || value.length < SHORTEST_REPEAT || isPlain(value)) continue;
    if (!values.has(value)) values.set(value, p);
    const { doubt, ...plain } = p;
    const short = doubt !== undefined && isTwofold(doubt) ? shorter(value, doubt) : '';
    if (short.length >= SHORTEST_REPEAT && !isPlain(short) && !values.has(short)) values.set(short, plain);
  }
  return texts.flatMap((text, block) => {
    const taken = pieces.filter((p) => p.block === block);
    const more = [...values].flatMap(([value, p]) =>
      placesOf(text, value).map((at) => ({ ...p, block, ...at })),
    );
    const out: Piece[] = [];
    const all = [...taken.map((p) => ({ p, isNew: false })), ...more.map((p) => ({ p, isNew: true }))];
    // A find goes before a repeat, and a longer repeat before a shorter one.
    all.sort((a, b) => a.p.start - b.p.start || Number(a.isNew) - Number(b.isNew) || b.p.end - a.p.end);
    let end = 0;
    for (const [i, { p, isNew }] of all.entries()) {
      const next = isNew ? all.slice(i + 1, i + 4).find((x) => !x.isNew) : undefined;
      const isFree = p.start >= end && (next === undefined || p.end <= next.p.start);
      if (isNew && !isFree) continue;
      if (isNew) out.push(p);
      end = Math.max(end, p.end);
    }
    return out;
  });
}
/** Where a value stands, as a word of its own. One place more than the limit: from there on all is taken anyway. */
function placesOf(text: string, value: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (
    let at = text.indexOf(value);
    at >= 0 && out.length <= MOST_FINDS;
    at = text.indexOf(value, at + value.length)
  ) {
    const end = at + value.length;
    const isInWord = [text[at - 1], text[end]].some((c) => c !== undefined && /[\p{L}\d]/u.test(c));
    if (!isInWord) out.push({ start: at, end });
  }
  return out;
}

/** What a kind is called when nothing else names the thing. */
export const plainTitle = (kind: Kind): string => KINDS[kind].title;
