import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { addressIn, siteKey } from '../policy/named-sites.ts';
import { ownMessages } from '../web/address-record.ts';

/**
 * What the owner said last of a site: that a bot goes there, that nobody does, or a "no" that may be about something
 * else. Two questions hang on it (R-531): a site is connected on `names` alone, and a login ends on `forbids` alone.
 */
export type Word = 'names' | 'doubts' | 'forbids';

/** Reviewed phrases, without accents and signs, as one part of a pattern. `*` stands for the rest of a word. */
const any = (text: string): string =>
  `(?:${text
    .trim()
    .split(/\s*[\n,]\s*/)
    .toSorted((a, b) => b.length - a.length)
    .map((p) => p.replaceAll('*', '\\p{L}*'))
    .join('|')})`;
const [FROM, TO] = ['(?<![\\p{L}\\p{N}])', '(?![\\p{L}\\p{N}])'];
const phrases = (text: string): RegExp => new RegExp(`${FROM}${any(text)}${TO}`, 'gu');

/** They hold a "no" and forbid nothing. They are taken out before anything is looked for. */
const HARMLESS = phrases(`
  don t forget, do not forget, never forget, never mind, not only, not just, not yet, not sure, why not, if not, if you can t, if you cannot, if it doesn t, i can t, i cannot, i couldn t, we can t, it can t
  i don t know, i do not know, i don t have, i don t remember, i never remember, don t worry, do not worry, don t hesitate, no problem, no rush, no hurry, no idea, non stop, no show
  stop by, not more than, no more than, not over, not later than, not before, not after, why don t you, why don t we, can t you, couldn t you, won t you
  don t skip, don t ignore, don t avoid, don t miss, don t leave out, don t block, do not skip, do not ignore, do not avoid, do not miss, never skip, never ignore, never avoid
  nicht vergessen, vergiss nicht, nicht nur, noch nicht, nicht sicher, warum nicht, wenn nicht, falls nicht, weiss nicht, weiss ich nicht, kann nicht, ich kann nicht, kein problem, keine eile, keine ahnung
  nicht mehr als, nicht teurer als, nicht spater als, nicht uber, nicht vor, ohne zwischenstopp*, ohne umsteigen, ignoriere nicht, uberspring nicht, uberspringe nicht
  n oublie* pas, ne pas oublier, pas seulement, pas encore, pourquoi pas, je ne sais pas, je ne suis pas sur, je ne peux pas, pas de probleme, pas plus de, pas avant, pas apres, sans escale*, n ignore pas, n evite pas
  no olvid*, no te olvides, no solo, por que no, no estoy segur*, no puedo, no me acuerdo, no hay problema, no hay prisa, no mas de, no antes de, no despues de, sin escala*, no ignores, no evites
`);
/** What follows them is what the owner does not want, at least this time. */
const INSTEAD_OF = phrases(`
  instead of, rather than, anything but, anywhere but, everywhere but, apart from, except*, statt, anstatt, anstelle von, ausser
  au lieu de, plutot que, sauf, en vez de, en lugar de, excepto, salvo, menos
`);
/** Behind them something new begins. */
const TURN = phrases(`
  but, however, instead, aber, sondern, stattdessen, dafur, mais, plutot, en revanche, pero, sino, en cambio
`);
/** They stand between a verb and the site and add nothing. */
const BRIDGE = any(`
  on, onto, in, into, to, at, with, from, by, via, over, of, about, up, the, that, this, my, your, our, site, website, page, web, account, please, ever, again, even, just, any, anymore
  auf, zu, zur, zum, bei, an, aus, von, mit, uber, der, die, das, den, dem, seite, webseite, bitte, mehr, wieder, mal, jemals
  sur, a, au, de, du, chez, avec, le, la, les, compte, svp, en, con, el, los, las, sitio, pagina, cuenta, por favor, nunca, jamas, mas, jamais, plus
`);
const TAIL = `(?:\\s+${BRIDGE})*\\s*$`;
/** A small "no" right before the site. */
const NOT_THIS = new RegExp(
  `${FROM}${any(`
    not, never, don t, dont, no, without, stop, quit, leave, nor, instead, forbid*, banned
    nicht, nie, niemals, kein*, ohne, lass, noch, ne, n, pas, jamais, aucun*, sans, laisse*, arrete*, nunca, jamas, tampoco, ni, sin, deja*
  `)}${TAIL}`,
  'u',
);
/** They refuse something that is to be done, and the site stands in the same breath. */
const REFUSES = `${FROM}${any(`
  don t, dont, do not, never, must not, mustn t, should not, shouldn t, stop, quit, avoid*, skip*, ignore*, forbid*, forget
  nicht, nie, niemals, meide*, vermeid*, ignorier*, uberspring*, vergiss, sperr*, ne, n, jamais, evite*, oublie*, interdi*
  nunca, jamas, evit*, ignora*, olvida*, prohib*, deja de
`)}${TO}`;
/** With these the site may still be looked at: only an order, a cost or a message is refused. */
const OF_DEEDS = any(`
  book*, buy*, order*, pay*, spend*, reserv*, send*, sign up, register*, subscribe*, post*, submit*, purchas*, tell*, ask me, buch*, kauf*, bestell*, bezahl*, zahl*, send*, schick*, abonnier*
  achet*, command*, paie*, paye*, envoi*, envoy*, depens*, compr*, pagu*, pag*, envi*, gast*, pid*
`);
const REFUSES_MORE = new RegExp(`${REFUSES}(?!\\s+(?:\\p{L}+\\s+)?${OF_DEEDS}${TO})`, 'u');
/** Spanish says it with "no" and a form of the verb that nothing else has. */
const NO_ES = `no\\s+(?:me\\s+|te\\s+)?${any(`
  uses, use, utilices, utilice, usar, utilizar, entres, entre, entrar, vayas, vaya, ir, abras, abra, abrir, visites, visite, visitar, busques, busque, buscar, consultes, consulte, mires, mire, mirar, accedas, conectes, vuelvas, vuelva
`)}`;
const NO_ES_MORE = new RegExp(`${FROM}${NO_ES}${TO}`, 'u');

/** Going there or using it, as each language says it behind its "no". */
const GO_EN = any(`
  use, using, go, go near, going, visit, visiting, open, opening, touch, touching, check, checking, browse, browsing, access, log, logging, sign in, signing in, look, looking, search, searching, try, trying, load, enter, consult, query, return, come back, connect
`);
const GO_DE = any(`
  geh*, nutz*, benutz*, verwend*, besuch*, offn*, schau*, such*, logg*, meld*, ruf*, nimm, nehm*, aufruf*, anseh*, anschau*, einlogg*, anmeld*
`);
const GO_FR = any(`
  utilise*, va, vas, allez, aller, ouvr*, visit*, consult*, cherch*, regard*, connect*, passe*, retourn*, te connecte, vous connectez
`);
const NEVER_DE = any(
  `nicht, nie, niemals, nie wieder, nie mehr, nicht mehr, nicht wieder, auf keinen fall, keinesfalls`,
);
/** A plain "no" to going there, up to where the site stands. */
const NO_TO_GOING = [
  `(?:don t|dont|do not|never|must not|mustn t|should not|shouldn t|not to|(?:can|could) you(?: please)? not)(?:\\s+(?:please|ever|again|even|want|you|to|the bot|dare|try))*\\s+${GO_EN}`,
  `${GO_DE}(?:\\s+(?:dich|mich|bitte|da|dort|mir))*\\s+${NEVER_DE}`,
  `(?:(?:n|ne)\\s+)?${GO_FR}\\s+(?:pas|plus|jamais|plus jamais|pas plus|jamais plus)`,
  `ne\\s+(?:pas|plus|jamais|plus jamais)\\s+${GO_FR}`,
  NO_ES,
  `(?:nunca|jamas)\\s+${any('uses, use, utilices, entres, entre, vayas, vaya, abras, abra, visites, visite, busques, mires, vuelvas')}`,
].map((p) => new RegExp(`${FROM}${p}${TAIL}`, 'u'));
/** Right before such a word the "no" is about it, and the site stays: "don't log out of" (T-2). */
const REFUSED = any(`
  don t, dont, do not, never, not, not to, must not, mustn t, should not, shouldn t, won t, nicht, nie, niemals, ne, n, no, nunca, jamas
`);
const NOT_REFUSED = `(?<!${FROM}${REFUSED}\\s+(?:(?:please|ever|again|even|just|you|to|me|te|vous|bitte)\\s+)*)`;
/** What puts the site out: to leave it, to take it off a list, to pass it by. */
export const PUTS_OUT: readonly string[] = [
  `
    skip, ignore, avoid, block, boycott, ban, remove, drop, forget, exclude, disconnect, stay away, stay off, stay out, stay clear, steer clear, keep away, keep off, keep out, keep clear
    hands off, log out, log me out, sign out, sign me out, leave out, no more, get off, stop using, stop going, stop visiting, stop opening, stop checking, stop searching, quit using
  `,
  `ignorier*, meid*, vermeid*, uberspring*, vergiss, sperr*, entfern*, finger weg, hande weg, bleib weg, abmelden`,
  `evite*, ignore*, oublie*, saute*, boycotte*, bloque*, supprime*, retire*, deconnecte*, deconnecte toi, deconnectez vous, deconnecte moi`,
  `
    evita*, evite, ignora*, olvida*, olvidate, omite, salta*, bloquea*, elimina*, quita*, cierra sesion, cierra la sesion, desconecta*, desconectate, alejate, deja de usar, deja de ir, deja de entrar
  `,
];
const PUT_OUT = PUTS_OUT.map((p) => new RegExp(`${FROM}${NOT_REFUSED}${any(p)}${TAIL}`, 'u'));
/** What may follow such a "no". Whatever else follows says when or for what, and then it is no plain one. */
const NOTHING_MORE = new RegExp(
  `^(?:\\s+${any(`
    again, any more, anymore, any longer, please, ever, at all, thanks, thank you, from the list, from my list, from your list, from now on, bitte, mehr, wieder, danke, von der liste, svp, merci, por favor, gracias, nunca, mas, de la lista, de la liste
  `)})*\\s*(?:$|[,:)]|(?:because|since|it|weil|denn|car|parce|porque|and|und|et|y|or|oder|ou|o)${TO})`,
  'u',
);
/** Said behind the site. */
const CLEAR_AFTER = [
  /^\s+(?:is|are)\s+(?:off limits|forbidden|banned|taboo|out|not allowed|blocked)(?![\p{L}\p{N}])/u,
  /^\s+ist\s+(?:ab jetzt\s+)?(?:tabu|verboten|gesperrt)(?![\p{L}\p{N}])/u,
  /^\s+est\s+interdite?(?![\p{L}\p{N}])/u,
  /^\s+esta\s+prohibid[oa](?![\p{L}\p{N}])/u,
  new RegExp(
    `^(?:\\s+(?:bitte|da|auch|einfach))*\\s+${NEVER_DE}(?:\\s+(?:bitte|mehr|wieder))*(?:\\s+${GO_DE}(?:\\s+bitte)?)?\\s*$`,
    'u',
  ),
  /^\s+(?:never again|no more|nunca mas|plus jamais)\s*$/u,
];
/** "Leave it alone": the site stands in the middle. */
const AROUND: readonly (readonly [RegExp, RegExp])[] = [
  [
    new RegExp(`${FROM}${NEVER_DE}${TAIL}`, 'u'),
    new RegExp(`^\\s+(?:zu\\s+)?${GO_DE}(?:\\s+bitte)?\\s*$`, 'u'),
  ],
  [/(?<![\p{L}\p{N}])leave\s*$/u, /^\s+(?:alone|out|be)(?![\p{L}\p{N}])/u],
  [/(?<![\p{L}\p{N}])lasst?\s*$/u, /^\s+(?:in ruhe|weg|aus|sein)(?![\p{L}\p{N}])/u],
  [
    /(?<![\p{L}\p{N}])(?:meld\p{L}*|logg?\p{L}*)(?:\s+(?:dich|mich|uns))?(?:\s+(?:von|bei|aus))?\s*$/u,
    /^\s+(?:ab|aus)(?![\p{L}\p{N}])/u,
  ],
  [/(?<![\p{L}\p{N}])laisse[rz]?\s*$/u, /^\s+(?:tranquille|tomber|de cote)(?![\p{L}\p{N}])/u],
  [/(?<![\p{L}\p{N}])dej(?:a|e|en)(?:\s+a)?\s*$/u, /^\s+(?:en paz|fuera|de lado)(?![\p{L}\p{N}])/u],
];
/**
 * The owner tells of themselves, or of what does not work. That is no order. "Can you" is one, and "on" is a person only
 * in French, before a verb (T-2).
 */
const TELLS = new RegExp(
  `${FROM}(?:i|we|they|ich|wir|je|nous|yo|cannot|couldn t|kann|konn\\p{L}*|peut|puedo|puede|(?:can|could)(?!\\s+you${TO})|peux(?!\\s+tu${TO})|on(?=\\s+(?:n|ne|nous|peut|doit|${GO_FR})${TO}))${TO}`,
  'u',
);
/** "Don't check this on shop.example": a "no" to one thing there and not to the site. */
const A_THING_THERE = new RegExp(
  `${FROM}(?:this|that|account|page|web)\\s+(?:on|onto|at|in|into|with|from|over|via|by)(?:\\s+the)?\\s*$`,
  'u',
);
const WANTS =
  /(?<![\p{L}\p{N}])i (?:don t|do not|never) want (?:you|the bot|anybody|anyone) to(?![\p{L}\p{N}])/gu;
/** Behind the site they may say no to it. */
const MAY_BE_OUT = phrases(`
  never again, not allowed, not okay, not ok, off limits, forbidden, banned, is out, no more, no longer, alone, not any more, not anymore, not again
  nicht mehr, niemals, nie, verboten, tabu, gesperrt, in ruhe, jamais, interdit, interdite, tranquille, nunca, jamas, prohibido, prohibida, en paz
`);
/** So near behind the site a "no" may be about it. */
const NOT_SOON =
  /^(?!\s*(?:and|und|et|y|e|or|oder|ou|o|that|which|if|with|are|for|die|der|das|mit|qui|que|avec|algo|con)\s)(?:\s*[\p{L}\p{N}]+){0,2}\s*(?<![\p{L}\p{N}])(?:nicht|not|pas|no)(?![\p{L}\p{N}])/u;
/** An answer to a question of the bot, and then what is wanted. */
const ANSWER = /^\s*(?:no|nope|nah|nein|non)\s*,/u;
const VERBS =
  `just only please use try go check open compare look search take visit see log sign find show bitte nur nimm nutze benutze
  verwende schau such suche finde geh vergleich vergleiche probier probiere offne melde utilise prends va regarde compare cherche
  trouve essaie ouvre seulement usa utiliza mira busca encuentra ve prueba compara abre entra solo`
    .split(/\s+/)
    .join('|');
/** A part of a sentence after a comma that says what to do. */
const DOES = new RegExp(`^\\s*(?:${VERBS})${TO}`, 'u');
/** The same after an "and". "Don't go and look at it" is one refusal. */
const AND_DOES = new RegExp(
  `(?<!${FROM}(?:don t|do not|never|geh|va|vayas)(?:\\s+(?:go|nicht|pas))?)\\s+(?:and|und|et|y|then|dann|puis|luego)\\s+(?=(?:${VERBS})${TO})`,
  'gu',
);
const WHEN = /^\s*(?:if|when|wenn|falls|si|quand|cuando)(?![\p{L}\p{N}])/u;

/** Marks for an address: this site, and any other one. Nobody can type them, for they are taken out before. */
const [HERE, OTHER] = ['\uE000', '\uE001'];
/** An answer of no right behind this site. */
const OUT = '\uE002';
const BETWEEN = /([\s<>()[\]{}"“”„«»'’`,;|*]+)/u;

/** What the owner said in a message, in the order in which it stands there. An address copied alone is part of it. */
function textOf(b: MessageBlock): string {
  if (b.type !== 'text' || b.inputKind === undefined) return '';
  const isAlone = (s: string): boolean => !/\s/.test(s.trim());
  if (b.inputKind === 'pasted') return isAlone(b.text) ? b.text : '';
  if (b.inputKind !== 'typed' && b.inputKind !== 'spoken') return '';
  let [said, at] = ['', 0];
  for (const { start, end, kind } of (b.ranges ?? []).toSorted((a, z) => a.start - z.start)) {
    said += b.text.slice(at, Math.max(at, start));
    const part = b.text.slice(Math.max(at, start), end);
    said += kind === 'pasted' && isAlone(part) ? part : ' ';
    at = Math.max(at, end);
  }
  return said + b.text.slice(at);
}

/** What a text says of a site, by its last word on it. Null: it does not name the site. */
export function wordIn(text: string, origin: string): Word | null {
  const site = siteKey(origin);
  const marked = text
    .replaceAll(/[\uE000-\uE002]/g, ' ')
    .split(BETWEEN)
    .map((word) => {
      const address = addressIn(word);
      if (address === null) return word;
      const at = URL.parse(address)?.origin;
      const mark = at !== undefined && siteKey(at) === site ? HERE : OTHER;
      return `${mark}${/[.!?:…]+$/u.exec(word)?.[0] ?? ''}`;
    })
    .join('');
  if (!marked.includes(HERE)) return null;
  const plain = marked
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll(/['’`"“”„«»()<>[\]{}*|]/g, ' ')
    .replaceAll(/, ever,/g, ' ever')
    .replaceAll(/(?<=\p{L})-(?=\p{L})/gu, ' ')
    .replaceAll(/[ \t\u00a0\u202f]+/g, ' ')
    .replaceAll(ANSWERED, `${HERE}${OUT}`)
    .replaceAll(OF_A_LIST, '');
  let last: Word | null = null;
  for (const sentence of plain.split(/[.!?;…\n]+/u))
    for (const part of partsOf(sentence)) last = ofPart(part) ?? last;
  return last;
}
/** "shop.example? No." */
const ANSWERED =
  /\uE000\s*[?:\-–—,]+\s*(?:no|nope|nein|non|never|nie|niemals|nunca|jamais|nicht|no thanks|no thank you|nein danke|non merci|no gracias)(?=\s*(?:[.!;\n]|$))/gu;
/** "this one, that one or shop.example": what is said of the first is said of all. */
const OF_A_LIST = /\uE001[\s,/]*(?:(?:and|or|nor|und|oder|noch|et|ou|ni|y|o)\s+)?(?=[\uE000\uE001])/gu;

/** The parts of a sentence that each say one thing. */
function partsOf(sentence: string): string[] {
  const said = sentence
    .replace(ANSWER, ' ')
    .replaceAll(HARMLESS, ' ')
    .replaceAll(INSTEAD_OF, '\n without ')
    .replaceAll(TURN, '\n')
    .replaceAll(AND_DOES, '\n');
  return said.split('\n').flatMap((s) => {
    const parts: string[] = [];
    let now = '';
    for (const clause of s.split(',')) {
      const isNew = DOES.test(clause) && (/[\uE000\uE001]/.test(now) || WHEN.test(now));
      if (isNew) parts.push(now);
      now = isNew || now === '' ? clause : `${now},${clause}`;
    }
    return [...parts, now];
  });
}
/** So much around the site is read for a plain "no", so that the time stays small whatever somebody pastes. */
const NEAR = 160;
function ofPart(part: string): Word | null {
  const at = part.lastIndexOf(HERE);
  if (at < 0) return null;
  const [after = ''] = part.slice(at + 1).split(OTHER, 1);
  if (after.startsWith(OUT)) return 'forbids';
  const all = part.slice(0, at);
  const before = all.slice(all.lastIndexOf(',') + 1).replaceAll(WANTS, 'don t ');
  const [near, next] = [` ${before.slice(-NEAR)}`, after.slice(0, NEAR)];
  const isOut = PUT_OUT.some((p) => p.test(near));
  const isClear = isOut || NO_TO_GOING.some((p) => p.test(near));
  const isPlain =
    (isClear && NOTHING_MORE.test(next) && !A_THING_THERE.test(near)) ||
    // "Ignoriere shop.example nicht": there the "no" behind the site is about the word before it.
    (!isOut && CLEAR_AFTER.some((p) => p.test(next))) ||
    AROUND.some(([b, a]) => b.test(near) && a.test(next));
  if (isPlain && !TELLS.test(before)) return 'forbids';
  const mayBe =
    isPlain ||
    isClear ||
    NOT_THIS.test(near) ||
    REFUSES_MORE.test(before) ||
    NO_ES_MORE.test(before) ||
    next.search(MAY_BE_OUT) >= 0 ||
    NOT_SOON.test(next);
  return mayBe ? 'doubts' : 'names';
}

/** What one message says of a site. `named`: puts its address where the owner calls it by another name. */
export function wordInBlocks(
  blocks: readonly MessageBlock[],
  origin: string,
  named: (text: string, origin: string) => string = (text) => text,
): Word | null {
  const text = blocks.map(textOf).join('\n');
  const own = wordIn(text, origin);
  if (own === 'forbids') return own;
  const called = named(text, origin);
  // A name stands for the house, whatever the address of its search begins with. A sign behind it, as in "skip Kayak.",
  // is no part of it.
  const words = called === text ? [] : (called.match(/https:\/\/[a-z0-9.-]*[a-z0-9]/g) ?? []);
  const houses = new Set(words.flatMap((w) => URL.parse(w)?.origin ?? []));
  const said = [...houses].filter((h) => isBelow(origin, h)).map((h) => wordIn(called, h));
  return said.includes('forbids') ? 'forbids' : (own ?? said.find((w) => w !== null) ?? null);
}
const isBelow = (origin: string, house: string): boolean => {
  const [a, b] = [URL.parse(origin)?.hostname, URL.parse(house)?.hostname];
  return a !== undefined && b !== undefined && (a === b || a.endsWith(`.${b}`));
};

/**
 * The owner's last word on a site, in one talk or in a whole space. On a doubt nothing is connected and nothing ends.
 */
export function lastWordOn(
  r: Reader,
  where: { threadId: string } | { space: string },
  origin: string,
): Word | null {
  for (const blocks of ownMessages(r, where)) {
    const word = wordIn(blocks.map(textOf).join('\n'), origin);
    if (word !== null) return word;
  }
  return null;
}
