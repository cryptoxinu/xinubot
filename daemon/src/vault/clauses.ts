import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import { SAID_OF_IT, UNIT, isPasswordWord } from './cues.ts';
import type { Found, Kind } from './kinds.ts';
import { CHAT, REMARK, STATE, isSite } from './phrases.ts';
import { type Token, bare, endsMark, hasDigit, isOdd, tokens, wordSet } from './text.ts';

/*
 * Values that the whole clause gives away: a password that is a sentence of its own, one that is told as "just the word
 * …" or "all caps …", and a list of services with "those are the passwords" at its end.
 */

const WIFI = /(?<!\p{L})(?:wi-?fi|wlan|hotspot|router)(?!\p{L})/iu;
const kindIn = (text: string): Kind => (WIFI.test(text) ? 'wifi' : 'login');
const found = (start: number, end: number, kind: Kind): Found => ({
  ...{ start, end, kind, field: 'password' },
  by: 'word',
});

/** What people judge a password by. As its only word this is no value, but a list of it for a clause would be too wide. */
const TALK = wordSet(
  'to for than you your i we he she they it who what which where when why if because since until after before with without',
  'by about not same remember forget forgets forgot type types typing write written wrote know knows think thought use uses',
  'used using name birthday word words one ones thing something anything everything nothing number letters characters',
  'case sensitive secure security share shared sharing change changed reset expired form site website app notes note page',
  'login account screen problem problems trouble least worst best only reason key password passwords wifi hint clue',
  'long short longer shorter weak strong easy hard difficult tricky simple obvious enough too very really quite',
  'zu für als du ich wir sie er wer was wo wann wenn weil mit ohne nicht name wort gleiche dieselbe geburtstag',
  'para que quien donde cuando porque con sin nombre palabra misma mismo cumpleaños pour qui que quand avec sans nom mot',
);
/** With these a sentence says where a password is, or when. */
const WHERE =
  /^(?:in|on|at|under|behind|near|next|from|of|like|as|auf|im|unter|hinter|neben|bei|von|en|sobre|debajo|detrás|dans|sur|sous|su|sotto|nel|sul)$/;
const IS = /^(?:is|ist|es|est|è|é|=)$/;
const LEAST_WORDS = 4;
const MOST_WORDS = 9;

/** "Laptop password is old boat new paint": four words and more to the end of the clause, none of them about passwords. */
function sentences(text: string, list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (const [i, t] of list.entries()) {
    if (!isPasswordWord(bare(t.text)) || endsMark(t)) continue;
    // "The password is", "the password for the club is": nothing but a name stands between.
    let is = i + 1;
    while (is < list.length && is - i <= 5 && !IS.test(list[is]!.text.toLowerCase()) && !endsMark(list[is]!))
      is++;
    if (!IS.test(list[is]?.text.toLowerCase() ?? '')) continue;
    let last = is + 1;
    while (last < list.length - 1 && last - is <= MOST_WORDS && !endsMark(list[last]!)) last++;
    const run = list.slice(is + 1, last + 1);
    if (run.length < LEAST_WORDS || run.length > MOST_WORDS) continue;
    const said = run.map((x) => bare(x.text));
    const isPlain = run.every((x) => /^\p{L}+[.,;!]*$/u.test(x.text));
    if (!isPlain || said.some((w) => TALK.has(w)) || run.at(-1)!.text.endsWith('?')) continue;
    if (WHERE.test(said[0]!) || (FIRST.test(said[0]!) && WHERE.test(said[1]!))) continue;
    // "Password is always changed", "is still very slow"
    if (said.slice(1).some((w) => !REMARK.has(w) && !WHERE.test(w) && isJudged(w))) continue;
    const end = run.at(-1)!;
    if (isRemark(text.slice(run[0]!.start, end.end))) continue;
    out.push(found(run[0]!.start, end.end - (/[.,;!]+$/.exec(end.text)?.[0].length ?? 0), kindIn(text)));
  }
  return out;
}
/** "Kept in the red folder", "one of the usual ones", "whatever the kids picked", "way too long", "one word". */
const REMARKS =
  /^(?:(?:one|some|all|part|kept|written|hidden|stuck|\p{L}{2,}ed|notiert|gespeichert|\p{L}*geschrieben|escrit[oa]|guardad[oa]|noté|écrit) (?:in|on|at|under|behind|near|next|of|inside|to|by|as|auf|im|unter|hinter|bei|en|debajo|sur|sous|dans)(?!\p{L})|(?:what|who|which|where|when)ever(?!\p{L})|(?:bei|chez) \p{L}|(?:aus|von|from|de|desde) (?:dem|der|meinem|the|my|la|el|mi) |(?:saved|stored|gespeichert\p{L}*|guardad[oa]|enregistré)(?![\p{L}\d])|(?:way|far|much|so|de la|la de) (?:too|more|less|siempre)(?!\p{L})|(?:one|two|three|a single|ein|una?) (?:words?|wort|palabra)$)/iu;
/** "password_hash", "login_id": the name of a field in a program. */
export const isColumn = (value: string): boolean =>
  /^[a-z]+(?:_[a-z]+)*_(?:hash|digest|salt|id|at|min|max|count|len|length|type|field|column|name|reset|policy)$/i.test(
    value,
  );
/** "Hers", "somewhere (I think)", "unterwegs", "ours is gone": whose it is, where it is, and that it is gone. */
const NOWHERE_TO_READ =
  /^(?:(?:mine|yours|his|hers|ours|theirs|meins|deins|seins|ihres|unseres|(?:el|la) (?:mía|suya|nuestra|nuestro)|(?:le|la) (?:mien|sien|nôtre)|(?:il|la) (?:mio|suo|sua|nostro|nostra))(?:$|\s(?:is|ist|es|est|è)\s+(?:gone|lost|missing|weg|verschwunden|verloren|perdid[oa]|perdu|spari\p{L}+|pers[oa])$)|(?:somewhere|nowhere|irgendwo|nirgendwo|nirgends|unterwegs|(?:en )?(?:algún|ningún) (?:sitio|lugar|lado)|quelque part|nulle part|da qualche parte)(?!\p{L}))/iu;
/** What somebody says of a password in the place where it could stand. */
export const isRemark = (value: string): boolean =>
  NOWHERE_TO_READ.test(value) ||
  REMARKS.test(value) ||
  isColumn(value) ||
  tokens(value).every((t) => NAMES_THEM.has(bare(t.text)));
const FIRST =
  /^(?:always|never|still|now|just|only|also|immer|nie|noch|siempre|nunca|toujours|jamais|sempre|mai)$/;
const isJudged = (w: string): boolean =>
  ABOUT_A_VALUE.has(w) || (SAID_OF_IT.has(w) && !SMALL.test(w)) || STATE.has(w);
/** Words of a list for one-word answers that any sentence holds. */
const SMALL = /^\p{L}{1,3}$|^(?:some|more|under|between|next|only|noch|unter|dans|nella|sulla|even)$/u;

const THE_WORD =
  /(?<!\p{L})(?:the|das|la|le|il|a|het) (?:word|wort|palabra|mot|parola|palavra|woord):? ["“„']?(?<v>[\p{L}\d-]{3,})["”']?(?=\s*(?:[.,;!\n]|$|(?:in|all|with|mit|con|avec)\s))/giu;
const LARGE =
  /(?<!\p{L})(?:(?:all |in |in all |en |tout en |tutto |in )?(?:caps|capitals|capital letters|upper ?case|großbuchstaben|mayúsculas|majuscules|maiuscole?|maiúsculas|hoofdletters)|(?:alles )?groß ?geschrieben)[:,]? ["“„']?(?<v>\p{Lu}[\p{Lu}\d-]{2,}(?: \p{Lu}[\p{Lu}\d-]{2,}){0,5})["”']?(?=\s*(?:[.,;!\n]|$))/giu;
/** "The password is just the word lantern", "wifi password: all caps, WALNUT". */
function told(text: string): Found[] {
  const out: Found[] = [];
  for (const form of [THE_WORD, LARGE])
    for (const m of text.matchAll(form)) {
      const v = m.groups?.['v'] ?? '';
      // The search takes any case for its own words. The value has to be large.
      if (form === LARGE && v !== v.toUpperCase()) continue;
      const w = v.toLowerCase();
      if (REMARK.has(w) || CHAT.has(w) || ABOUT_A_VALUE.has(w) || TALK.has(w)) continue;
      const lead =
        text
          .slice(Math.max(0, m.index - 80), m.index)
          .split(/[.!?\n]\s*/)
          .at(-1) ?? '';
      // "It's just the word pepper, the wifi password"
      const after = /^[^.!?\n]*/.exec(text.slice(m.index + m[0].length))?.[0] ?? '';
      if (!tokens(`${lead} ${after}`).some((t) => isPasswordWord(bare(t.text)))) continue;
      const start = m.index + m[0].lastIndexOf(v);
      out.push(found(start, start + v.length, kindIn(`${lead} ${after}`)));
    }
  return out;
}

/** "Those are the passwords", "passwords for both", "(passwords)": the end of a list, and nothing else. */
const NAMES_THEM = wordSet(
  'those these they are is that my the our all both of them for passwords password logins i mean here das sind die passwörter',
  'meine alle beide für son las contraseñas mis estas esas ce sont les mots de passe mes sono le delle password as senhas',
  'zijn de wachtwoorden',
);
const IS_PLURAL =
  /(?<!\p{L})(?:passwords|passwörter|contraseñas|mots de passe|senhas|wachtwoorden|password|logins)(?!\p{L})/iu;
/** "Netflix juniper, hulu tangerine, those are the passwords": two services at least, each with its value. */
function services(text: string): Found[] {
  if (!IS_PLURAL.test(text)) return [];
  const out: Found[] = [];
  for (const line of text.matchAll(/[^\n]+/g)) {
    const parts = [...line[0].matchAll(/(?:[^,;/&().!\s]|[.!](?=\S)|\s(?!(?:and|und|y|et|e|en)\s))+/giu)].map(
      (m) => ({
        ...{ text: m[0], at: line.index + m.index },
      }),
    );
    const end = parts.at(-1);
    if (end === undefined || line[0].trimEnd().endsWith('?')) continue;
    const words = tokens(end.text).map((t) => bare(t.text));
    if (!IS_PLURAL.test(end.text) || !words.every((w) => w === '' || NAMES_THEM.has(w))) continue;
    const items = parts.slice(0, -1).flatMap((p) => itemIn(p.text, p.at));
    if (items.length >= 2) out.push(...items);
  }
  return out;
}
/** "For netflix juniper", "Spotify: teapot", "amazon is harvest". */
function itemIn(part: string, at: number): Found[] {
  let list = tokens(part);
  while (/^(?:and|und|y|et|e|en|for|für|para|pour|per|my|the)$/.test(bare(list[0]?.text ?? '')))
    list = list.slice(1);
  if (list[0] === undefined || !isSite(bare(list[0].text))) return [];
  list = list.slice(1);
  while (/^(?:is|ist|es|est|è|é|:|=|-|–|->)$/i.test(list[0]?.text ?? '')) list = list.slice(1);
  const [first, last] = [list[0], list.at(-1)];
  if (first === undefined || last === undefined || list.length > 3) return [];
  const isValue = list.every((t) => {
    const w = bare(t.text);
    if (isOdd(t.text) || hasDigit(t.text)) return true;
    return (
      /^\p{L}{3,}$/u.test(w) && ![REMARK, CHAT, STATE, ABOUT_A_VALUE, SAID_OF_IT, TALK].some((s) => s.has(w))
    );
  });
  return isValue ? [found(at + first.start, at + last.end, 'login')] : [];
}

/** Everything of this sort. `exact`: these say where the value begins, so they are right where another rule took more. */
export const clauses = (text: string, list: readonly Token[]): { more: Found[]; exact: Found[] } => ({
  more: sentences(text, list),
  exact: [...told(text), ...services(text), ...lettered(text), ...onTheBack(text)],
});

const LOG_IN =
  /(?<!\p{L})(?:sign(?:ing)? in|log(?:ging)? in|anmelden|einloggen|iniciar sesión|me connecter|accedere)(?!\p{L})/iu;
/** "Use M-30412 to sign in". That it is good only once is not said, so it is kept. */
const lettered = (text: string): Found[] =>
  [...text.matchAll(/(?<![\w-])[A-Z]{1,3}-\d{4,8}(?![\w-])/g)]
    .filter((m) => LOG_IN.test(sentenceAt(text, m.index)))
    .map((m) => ({ start: m.index, end: m.index + m[0].length, kind: 'code', field: 'code', by: 'word' }));
const ON_THE_BACK =
  /^\W*(?:(?:and|then|plus|the|it['’]?s|und|y|et) )*(?<v>\d{3,4}) (?:is |ist |es )?(?:(?:on|from) the back|at the back of it|auf der rückseite|hinten drauf|por detrás)(?: of (?:it|the card))?\W*$/iu;
/** "And 737 on the back", after the number of a card was sent: the whole message says nothing else. */
function onTheBack(text: string): Found[] {
  const v = ON_THE_BACK.exec(text)?.groups?.['v'];
  if (v === undefined) return [];
  const start = text.indexOf(v);
  return [{ start, end: start + v.length, kind: 'card', field: 'code', by: 'word' }];
}
function sentenceAt(text: string, i: number): string {
  const lead = text.slice(Math.max(0, i - 80), i).split(/[.!?\n]/);
  return `${lead.at(-1) ?? ''}${/^[^.!?\n]{0,80}/.exec(text.slice(i))?.[0] ?? ''}`;
}

const DESCRIBED =
  /,?\s+(?:(?:in )?all (?:caps|capitals|lower ?case|upper ?case|small letters)|in (?:caps|capitals|lower ?case|upper ?case)|with an? (?:capital|big|small) \p{L}|mit großem \p{L}|con mayúscula(?: al principio)?|todo junto|(?:all )?(?:as )?one word|alles zusammen|no spaces?)$/iu;
const A_QUESTION =
  /^(?:what|how|where|when|why|who|which|was|wie|wo|wann|warum|wer|qué|cómo|dónde|cuándo|comment|où|quand|pourquoi|que|cosa|come|dove|quando|perché)\s+\p{L}/iu;
const ON_A_SCREEN =
  /(?<!\p{L})(?:field|box|input|label|button|column|font|feld|spalte|campo|champ)(?!\p{L})/iu;
/** "Ich habe mein Passwort vergessen, was mache ich jetzt", "make the password field 40 pixels high": something else follows. */
export function isOtherTalk(text: string, f: Found): boolean {
  if (f.field !== 'password') return false;
  const value = text.slice(f.start, f.end);
  const lead = text.slice(Math.max(0, f.start - 60), f.start);
  // "What" can be left out of what was taken.
  const [, asked = ''] = /,\s*(\p{L}+\s+)?$/u.exec(lead) ?? [];
  if (/,\s*(?:\p{L}+\s+)?$/u.test(lead) && A_QUESTION.test(asked + value)) return true;
  const [, unit = ''] = /^\d+(?:[.,]\d+)?\s?(\p{L}+)(?:\s\p{L}+)?$/u.exec(value) ?? [];
  return UNIT.test(unit.toLowerCase()) && ON_A_SCREEN.test(lead);
}

const PASSED_ON =
  /(?<!\p{L})(?:send|text|give|tell|forward|share|mail|e-?mail|pass|message|schick\p{L}*|gib|sag|mand\p{L}*|envía\p{L}*|dale|dile|pás\p{L}*|envoie|donne|manda|invia)(?!\p{L})/iu;
const TO_WHOM =
  /\s+(?:(?:to|an|a|à) (?:\p{Lu}\p{L}+|(?:the|my|our|mein\p{L}*|unser\p{L}*|d(?:en|ie|as)|mi|mis|la|el|los|mon|ma) \p{L}+))$/u;
/** "THISTLE in all caps", "send the password thistle to Kim": what is said of it is none of the value. */
export function undescribed(text: string, f: Found): Found {
  if (f.field !== 'password') return f;
  const value = text.slice(f.start, f.end);
  const said =
    DESCRIBED.exec(value) ??
    (PASSED_ON.test(text.slice(Math.max(0, f.start - 80), f.start)) ? TO_WHOM.exec(value) : null);
  return said === null || said.index === 0 ? f : { ...f, end: f.start + said.index };
}
/** "… thistle to Kim": a name behind a value that is sent, where "to" could also lead to a new password. */
export const isToWhom = (text: string, f: Found, all: readonly Found[]): boolean =>
  f.field === 'password' &&
  all.some(
    (o) =>
      o.end < f.start &&
      TO_WHOM.test(text.slice(o.end, f.end)) &&
      /^\s+\p{L}{1,2}\s+$/u.test(text.slice(o.end, f.start)) &&
      PASSED_ON.test(text.slice(Math.max(0, o.start - 80), o.start)),
  );
