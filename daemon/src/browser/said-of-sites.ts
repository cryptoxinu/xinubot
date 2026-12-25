import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { addressIn, siteKey } from '../policy/named-sites.ts';
import { ownMessages } from '../web/address-record.ts';

/** What the owner said last of a site: that a bot goes there, or that nobody does. */
export type Word = 'names' | 'forbids';

/** Reviewed phrases, without accents and signs. A word that ends in `*` stands for all that begin so. */
const phrases = (text: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${text
      .trim()
      .split(/\s*[\n,]\s*/)
      .toSorted((a, b) => b.length - a.length)
      .map((p) => p.replaceAll('*', '\\p{L}*'))
      .join('|')})(?![\\p{L}\\p{N}])`,
    'gu',
  );
/** They hold a "no" and forbid nothing. They are taken out before anything is looked for. */
const HARMLESS = phrases(`
  don t forget, do not forget, never mind, not only, not just, not yet, not sure, why not, if not, if you can t, if you cannot, if it doesn t, i can t, i cannot, i couldn t, we can t, it can t
  i don t know, i do not know, i don t have, i don t remember, i never remember, don t worry, do not worry, don t hesitate, no problem, no rush, no hurry, no idea
  nicht vergessen, vergiss nicht, nicht nur, noch nicht, nicht sicher, warum nicht, wenn nicht, falls nicht, weiss nicht, weiss ich nicht, kann nicht, ich kann nicht, kein problem, keine eile, keine ahnung
  n oublie* pas, ne pas oublier, pas seulement, pas encore, pourquoi pas, je ne sais pas, je ne suis pas sur, je ne peux pas, pas de probleme
  no olvid*, no te olvides, no solo, por que no, no estoy segur*, no puedo, no me acuerdo, no hay problema
`);
/** What follows them is what the owner does not want. */
const INSTEAD_OF = phrases(`
  instead of, rather than, anything but, anywhere but, everywhere but, apart from, except*, statt, anstatt, anstelle von, ausser
  au lieu de, plutot que, sauf, en vez de, en lugar de, excepto, salvo, menos
`);
/** Behind them something new begins. */
const TURN = phrases(`
  but, however, instead, aber, sondern, stattdessen, dafur, mais, plutot, en revanche, pero, sino, en cambio
`);
/** Before the site in the same part of a sentence. */
const NOT = phrases(`
  not, never, don t, dont, no, no longer, without, avoid*, stop, quit, forbid*, forbidden, banned, block, stay away, stay off, stay out, keep off, keep away, keep out, leave, forget
  nicht, nie, niemals, nimmer, kein*, ohne, meide*, vermeid*, verboten, finger weg, lass, vergiss, sperr*
  ne, n, pas, jamais, aucun*, sans, evite*, interdit*, arrete*, oublie*, non
  nunca, jamas, tampoco, sin, evit*, prohib*, deja, olvida*
`);
/** Behind the site they say no to it. */
const IS_OUT = phrases(`
  never, never again, not allowed, not okay, not ok, off limits, forbidden, banned, is out, no more, no longer, alone, not any more, not anymore, not again
  nicht mehr, niemals, nie, nie wieder, verboten, tabu, gesperrt, in ruhe
  jamais, plus jamais, interdit, interdite, tranquille, nunca, nunca mas, jamas, prohibido, prohibida, en paz
`);
/** "Nutze shop.example bitte nicht": the verb came first. Only so near it is said of the site. */
const NOT_SOON = /^(?:\s*[\p{L}\p{N}]+){0,2}\s*(?<![\p{L}\p{N}])(?:nicht|not|pas|no)(?![\p{L}\p{N}])/u;
/** An answer to a question of the bot, and then what is wanted. */
const ANSWER = /^\s*(?:no|nope|nah|nein|non)\s*,/u;
/** A part of a sentence after a comma that says what to do. */
const DOES = new RegExp(
  `^\\s*(?:${`just only please use try go check open compare look search take visit see log sign bitte nur nimm nutze benutze
    verwende schau such suche geh vergleich vergleiche probier probiere offne melde utilise prends va regarde compare cherche
    essaie ouvre seulement usa utiliza mira busca ve prueba compara abre entra solo`
    .split(/\s+/)
    .join('|')})(?![\\p{L}\\p{N}])`,
  'u',
);
const WHEN = /^\s*(?:if|when|wenn|falls|si|quand|cuando)(?![\p{L}\p{N}])/u;

/** Marks for an address: this site, and any other one. Nobody can type them, for they are taken out before. */
const [HERE, OTHER] = ['\uE000', '\uE001'];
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
    .replaceAll(/[\uE000\uE001]/g, ' ')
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
    .replaceAll(/['’`]/g, ' ')
    .replaceAll(/[ \t]+/g, ' ');
  let last: Word | null = null;
  for (const sentence of plain.split(/[.!?;…\n]+/u))
    for (const part of partsOf(sentence)) last = ofPart(part) ?? last;
  return last;
}

/** The parts of a sentence that each say one thing. */
function partsOf(sentence: string): string[] {
  const said = sentence
    .replace(ANSWER, ' ')
    .replaceAll(HARMLESS, ' ')
    .replaceAll(INSTEAD_OF, '\n no ')
    .replaceAll(TURN, '\n');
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
function ofPart(part: string): Word | null {
  const at = part.lastIndexOf(HERE);
  if (at < 0) return null;
  const has = (list: RegExp, s: string): boolean => s.search(list) >= 0;
  const [after = ''] = part.slice(at + 1).split(OTHER, 1);
  return has(NOT, part.slice(0, at)) || has(IS_OUT, after) || NOT_SOON.test(after) ? 'forbids' : 'names';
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
  // A name stands for the house, whatever the address of its search begins with.
  const words = called === text ? [] : (called.match(/https:\/\/[^\s/]+/g) ?? []);
  const houses = new Set(words.flatMap((w) => URL.parse(w)?.origin ?? []));
  const said = [...houses].filter((h) => isBelow(origin, h)).map((h) => wordIn(called, h));
  return said.includes('forbids') ? 'forbids' : (own ?? said.find((w) => w !== null) ?? null);
}
const isBelow = (origin: string, house: string): boolean => {
  const [a, b] = [URL.parse(origin)?.hostname, URL.parse(house)?.hostname];
  return a !== undefined && b !== undefined && (a === b || a.endsWith(`.${b}`));
};

/**
 * The owner's last word on a site, in one talk or in a whole space. A doubt counts as "no": then nothing is connected,
 * and the owner is asked.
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
