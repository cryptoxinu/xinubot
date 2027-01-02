import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import { LINK, OTHER_AFTER, SAID_OF_IT, UNIT, cueOf, isPasswordWord, isTopic } from './cues.ts';
import { clauseRun } from './runs.ts';
import { isMeasure } from './locks.ts';
import type { Found, Kind } from './kinds.ts';
import {
  type Token,
  bare,
  endsClause,
  hasDigit,
  isAddress,
  isNumber,
  isOdd,
  isStrong,
  isWrittenAsName,
  span,
  trimmed,
  wordSet,
} from './text.ts';

/*
 * Values that are words: the phrase of a Wi-Fi, the answer to a question of a bank, a list with "those are the
 * passwords" after it. A value of words has no form, so each rule here needs words around it that leave no other reading.
 */

const at = (list: readonly Token[], i: number): string => bare(list[i]?.text ?? '');

/** What begins a remark and no value. */
const REMARK = wordSet(
  'the a an my your our his her their this that these those it its i you he she we they there here what which who where',
  'when why how if not no yes one some any all more less much many der die das ein eine mein dein unser sein el la los las',
  'un una mi tu su le les mon ton son ce il lo gli uno mio tuo o os um uma meu het een mijn',
);
/** What people say in a chat, and never as a password on its own. */
const CHAT = wordSet(
  'ok okay yes yeah yep no nope thanks thank thx cool great good fine perfect nice sure done right correct exactly',
  'hello hi hey bye sorry please maybe later soon wait what why how sounds lol haha wow awesome got it never mind',
  'danke bitte ja nein gut super genau stimmt hallo tschüss morgen heute gracias sí si vale bien claro hola perdón',
  'merci oui non bonjour salut parfait grazie bene ciao perfetto obrigado sim não bom dank goed nee tomorrow today tonight',
);

/** How a state of the Wi-Fi is told: "the wifi is down again", "the wifi was terrible". */
const STATE = wordSet(
  'down up out on off slow fast weak strong bad good great terrible awful broken spotty patchy flaky free back dead gone',
  'fine working acting running so super too included available in at better worse unstable painful excellent faster slower',
  'provided really kind pretty crap rubbish useless unusable horrible amazing solid okay ok full public open secure safe',
  'called named heißt genannt llamado appelé chiamato',
  'wieder da endlich stabil again otra revenu tornato fixed gefixt instabil überall everywhere',
  'langsam schnell weg kaputt schlecht kostenlos lento rápido caído gratis mal lent rapide gratuit panne lento veloce',
);

const isWordy = (t: Token | undefined): boolean => t !== undefined && /^["'“„]?[\p{L}\d]/u.test(t.text);
const found = (t: Token, kind: Kind, field: string): Found => ({
  ...{ start: t.start, end: t.end, kind, field },
  by: 'word',
});
/** A value of words from `i`, when what stands there can begin one. */
function phraseAt(list: readonly Token[], i: number, kind: Kind, field: string, fewest = 1): Found[] {
  const first = list[i];
  if (first === undefined || !isWordy(first)) return [];
  const w = bare(first.text);
  const last = clauseRun(list, i);
  if (last - i + 1 < fewest && !isOdd(first.text)) return [];
  if (!isStrong(first.text) && (REMARK.has(w) || ABOUT_A_VALUE.has(w) || SAID_OF_IT.has(w) || /ing$/.test(w)))
    return [];
  return [found(span(list, i, last), kind, field)];
}

const WIFI = /^(?:wi-?fi|wlan|hotspot|gäste-wlan|wifi-netz)$/;
const IS = /^(?:is|ist|es|est|è|é|lautet|heißt|=|:)$/;
/** The place of the first "is" or colon after `i`, in the same clause. */
function linkAfter(list: readonly Token[], i: number, far: number): number | undefined {
  for (let k = i; k < list.length && k - i <= far; k++) {
    if (/[:=]$/.test(list[k]!.text)) return k;
    if (k > i && IS.test(list[k]!.text.toLowerCase())) return k;
    if (endsClause(list[k]!)) return undefined;
  }
  return undefined;
}

const NAME =
  /^(?:name|named|called|ssid|network|netz|netzwerk|nombre|red|nom|réseau|nome|rete|rede|naam|netwerk)$/;
/** "The wifi at the bakery is sourdough forever". One plain word can be what somebody thinks of it, two are a value. */
function wifiPhrase(list: readonly Token[], i: number): Found[] {
  const is = linkAfter(list, i, 7);
  if (
    is === undefined ||
    list.slice(i + 1, is).some((t) => cueOf(bare(t.text)) !== undefined || NAME.test(bare(t.text)))
  )
    return [];
  const after = list.slice(is + 1, is + 4);
  const states = /:$/.test(list[is]!.text) ? after.slice(0, 1) : after;
  // "300 Mbps", "2 bars only", "BlueHeron / trout-lake-77": a speed, and a name with its password after it.
  if (states.some((t) => STATE.has(bare(t.text)))) return [];
  // "At the café: network Guest password …": the name of the network comes first.
  if (NAME.test(bare(after[0]?.text ?? ''))) return [];
  if (after.some((t) => UNIT.test(bare(t.text)) || /^[/|]$/.test(t.text))) return [];
  return phraseAt(list, is + 1, 'wifi', 'password', 2);
}

const WORD =
  /^(?:word|phrase|wort|losung|losungswort|codewort|passwortsatz|palabra|mot|parola|palavra|woord)$/;
const SECRET =
  /^(?:magic|secret|safe|pass|code|geheime|geheimes|secreta|mágica|secret|magique|segreta|d'ordine|d’ordine|magisch\p{L}*)$/u;
const OPENING = /^(?:with|by|using|mit|con|avec|com|met)$/;
/** "The magic word for the clubhouse is thistle", "it opens with the word periwinkle". */
function wordFor(list: readonly Token[], i: number): Found[] {
  const isSecret =
    SECRET.test(at(list, i - 1)) ||
    SECRET.test(at(list, i + 1)) ||
    /^(?:losung|losungswort|codewort)$/.test(at(list, i));
  const next = at(list, i + 1);
  if (OPENING.test(at(list, i - 2)) && !IS.test(next))
    return opensBefore(list, i) ? phraseAt(list, i + 1, 'login', 'password') : [];
  const is = linkAfter(list, i, 9);
  if (is === undefined) return [];
  const about = list.slice(i + 1, is).map((t) => bare(t.text));
  // "The word for cat in German is …"
  const isDoor = about.some(
    (w) => WIFI.test(w) || cueOf(w) !== undefined || PLACE.has(w) || /^(?:in|open|enter|unlock)$/.test(w),
  );
  if (!isSecret && !(/^(?:for|to|für|para|pour|per)$/.test(next) && isDoor)) return [];
  const [kind, field] = about.some((w) => WIFI.test(w))
    ? (['wifi', 'password'] as const)
    : (['login', 'password'] as const);
  return phraseAt(list, is + 1, kind, field);
}
const PLACE = wordSet(
  'login app site account laptop computer ipad iphone phone tablet printer club clubhouse house cabin office mac pc router',
);
const OPENS = /^(?:opens?|unlocks?|starts?|geht|öffnet|entsperrt|abre|desbloquea|ouvre|apre|sblocca|opent)$/;
const opensBefore = (list: readonly Token[], i: number): boolean =>
  list.slice(Math.max(0, i - 8), i).some((t) => OPENS.test(bare(t.text)));

/** Ways to sign in that are no password. */
export const OTHER_WAY = wordSet(
  'google apple facebook microsoft email e-mail mail face fingerprint touch sso username passkey phone sms link qr your my the one two',
);
/** "The wifi is called Harbour and you get in with seagull soup", "you log in to the router with velvet hammer". */
function getInWith(list: readonly Token[], i: number): Found[] {
  if (at(list, i) !== 'in' || !/^(?:gets?|got|logs?|signs?|come)$/.test(at(list, i - 1))) return [];
  let by = i + 1;
  while (by < list.length && by - i < 7 && !OPENING.test(at(list, by)) && !endsClause(list[by]!)) by++;
  if (!OPENING.test(at(list, by)) || OTHER_WAY.has(at(list, by + 1))) return [];
  const before = list.slice(0, by).map((t) => bare(t.text));
  if (!before.some((w) => WIFI.test(w) || PLACE.has(w) || isSite(w) || cueOf(w)?.kind === 'login')) return [];
  const kind = before.some((w) => WIFI.test(w)) ? 'wifi' : 'login';
  return phraseAt(list, by + 1, kind, 'password');
}

const TYPED =
  /^(?:type|enter|tippe?|gib|pon|escribe|teclea|introduce|tapez|tape|entrez|digita|inserisci|scrivi|typ|voer)$/;
/** "Kim's laptop unlocks with midnight pancake", "for the shared Mac, type sleepy walrus", "para el wifi pon mariposas". */
function typedIn(list: readonly Token[], i: number): Found[] {
  const isOpened = OPENS.test(at(list, i)) && OPENING.test(at(list, i + 1));
  if (!isOpened && !TYPED.test(at(list, i))) return [];
  const before = list.slice(Math.max(0, i - 12), i).map((t) => bare(t.text));
  const from = i + (isOpened ? 2 : 1);
  if (!before.some((w) => WIFI.test(w) || PLACE.has(w)) || OTHER_WAY.has(at(list, from))) return [];
  if (hasDigit(list[from]?.text ?? '') && !isOdd(list[from]?.text ?? '')) return [];
  return phraseAt(list, from, before.some((w) => WIFI.test(w)) ? 'wifi' : 'login', 'password');
}

export const CHANGED =
  /^(?:change[ds]?|set|switched|updated?|reset|changing|haben|habe|cambi(?:é|ó|ado|amos|e)|puse|puesto|changé|mis|cambiat[oa]|messo|mudei|mudamos|gewijzigd|veranderd)$/;
export const INTO = /^(?:to|auf|zu|in|a|en|por|par|para|naar)$/;
/** "We changed the wifi password to rhubarb crumble", "das Passwort haben wir auf Schneeflocke geändert". */
function changedTo(list: readonly Token[], i: number): Found[] {
  if (!INTO.test(at(list, i)) || i < 2 || /[,;:.]$/.test(list[i]!.text)) return [];
  let from = i;
  while (from > 0 && i - from < 14 && !endsClause(list[from - 1]!)) from--;
  const before = list.slice(from, i).map((t) => bare(t.text));
  // "Password reset emails land in spam": right after the password, and with a word of its own behind it, it is a noun.
  const isNoun = (k: number): boolean =>
    /^(?:reset|change|update|set)$/.test(before[k]!) &&
    isPasswordWord(before[k - 1] ?? '') &&
    k < before.length - 1 &&
    !WHEN.test(before[k + 1]!);
  const verb = before.findIndex((w, k) => CHANGED.test(w) && !isNoun(k));
  if (verb < 0 || !before.some(isPasswordWord)) return [];
  // "What I changed the password to, now get me to Leeds": the value stands before.
  if (list.slice(from + verb, i).some((t) => /,$/.test(t.text) && INTO.test(bare(t.text)))) return [];
  // "I changed the password in settings": only Italian and German say "in" before the new one.
  if (at(list, i) === 'in' && !/^(?:cambiat[oa]|messo|haben|habe)$/.test(before[verb]!)) return [];
  const kind = before.some((w) => WIFI.test(w)) ? 'wifi' : 'login';
  return phraseAt(list, i + 1, kind, 'password').map((f) => {
    // The verb of a German sentence stands behind the value.
    const last = list.findLastIndex((t) => t.start < f.end);
    const isVerb = /^(?:geändert|gesetzt|gestellt|umgestellt|gewechselt|gewijzigd|veranderd|gezet)$/.test(
      at(list, last),
    );
    return isVerb && last - 1 > i ? { ...f, end: span(list, i + 1, last - 1).end } : f;
  });
}

const WHEN = /^(?:today|yesterday|now|again|just|back|tonight|this|last|for)$/;

/** "Use clementine as the password for the wifi". */
function usedAs(list: readonly Token[], i: number): Found[] {
  if (
    !/^(?:use[ds]?|using|take|picked|chose|nimm|nehmen|usa|usamos|prends|utilise|gebruik)$/.test(at(list, i))
  )
    return [];
  const as = list.findIndex(
    (t, k) => k > i + 1 && k <= i + 6 && /^(?:as|als|como|comme|come)$/.test(bare(t.text)),
  );
  if (as < 0 || !list.slice(as + 1, as + 6).some((t) => isPasswordWord(bare(t.text)))) return [];
  const first = at(list, i + 1);
  if (REMARK.has(first) || CHAT.has(first) || SERVICES.has(first)) return [];
  const kind = list.slice(as).some((t) => WIFI.test(bare(t.text))) ? 'wifi' : 'login';
  return [found(span(list, i + 1, as - 1), kind, 'password')];
}

/** "The wifi is Sunflower, password applecake", "dana@example.com password applecake": the word stands right after. */
function besideName(list: readonly Token[], i: number): Found[] {
  if (!isPasswordWord(at(list, i))) return [];
  const first = at(list, i + 1);
  const isNone =
    LINK.test(first) ||
    CHAT.has(first) ||
    STATE.has(first) ||
    OTHER_AFTER.has(first) ||
    TROUBLE.test(first) ||
    isTopic(first, at(list, i + 2));
  if (isNone || first === '') return [];
  // "The printer wants the password toner low": one word more would be a remark.
  if (GIVES_IT.test(at(list, i - 2)) && !isAddress(list[i - 1]?.text ?? '')) {
    const said = phraseAt(list, i + 1, 'login', 'password', 2);
    if (said.length > 0) return said;
  }
  // "… alarm 9034, wifi password honeycomb": a part of a list that is a name, the word and a value.
  let from = i;
  while (from > 0 && i - from < 4 && !/[,;:.]$/.test(list[from - 1]!.text) && !AND.test(list[from - 1]!.text))
    from--;
  // "Kennwort Router Himbeereis"
  if (
    from === i &&
    (isSite(first) || PLACE.has(first)) &&
    list.length === i + 3 &&
    !TROUBLE.test(at(list, i + 2)) &&
    !OTHER_AFTER.has(at(list, i + 2))
  )
    return phraseAt(list, i + 2, 'login', 'password');
  const isPart =
    from < i &&
    i - from <= 3 &&
    (from === 0 || /[,;:.]$/.test(list[from - 1]!.text) || AND.test(list[from - 1]!.text));
  const name = list.slice(from, i).map((t) => bare(t.text));
  const last = clauseRun(list, i + 1);
  const isAll = last === list.length - 1 || /[,;.]$/.test(list[last]!.text);
  if (isPart && isAll && last - i <= 3 && name.some((w) => WIFI.test(w) || isSite(w) || PLACE.has(w)))
    return phraseAt(list, i + 1, name.some((w) => WIFI.test(w)) ? 'wifi' : 'login', 'password');
  const previous = list[i - 1];
  if (previous === undefined) return [];
  const before = list.slice(Math.max(0, i - 10), i).map((t) => bare(t.text));
  const isAfterName =
    /,$/.test(previous.text) ||
    isAddress(previous.text) ||
    /^(?:user|username|login|benutzer|usuario)$/.test(at(list, i - 2));
  if (
    !isAfterName ||
    !before.some(
      (w) =>
        WIFI.test(w) ||
        isSite(w) ||
        w.includes('@') ||
        PLACE.has(w) ||
        /^(?:user|username|login|benutzer|usuario)$/.test(w),
    )
  )
    return [];
  return clauseRun(list, i + 1) - i <= 4
    ? phraseAt(list, i + 1, before.some((w) => WIFI.test(w)) ? 'wifi' : 'login', 'password')
    : [];
}
const GIVES_IT =
  /^(?:wants?|takes|needs|asks|asked|wanted|will|uses?|used|using|with|enter|types?|tr(?:y|ies)|mit|con|avec|quiere|pide|veut|vuole)$/;
const TROUBLE =
  /^(?:everyone|everybody|someone|somebody|nobody|settings?|einstellungen|vergessen|olvidada|oublié|dimenticata|expired|abgelaufen|problems?|issues?|trouble|help|again|stuff|sharing|probleme|hilfe|problemas?|ayuda|problème|aide|must|has|was|does|did|and|or)$/;

const NEW = /^(?:new|neue[rs]?|nueva|nuevo|nouveau|nouvelle|nuova|nuovo|nova|nieuwe)$/;
/** "The new one for the pharmacy is walnut-tractor": only what is no word of a sentence. */
function newOne(list: readonly Token[], i: number): Found[] {
  if (!NEW.test(at(list, i)) || !/^(?:one|for|für|para|pour|per)$/.test(at(list, i + 1))) return [];
  const is = linkAfter(list, i, 8);
  const value = is === undefined ? undefined : list[is + 1];
  if (value === undefined) return [];
  const inner = trimmed(value);
  const text = list[is! + 1]!.text.replace(/[.,;:!?)"”']+$/, '');
  const isMade = (isOdd(text) && !isWrittenAsName(text)) || /^\p{L}{3,}(?:-\p{L}{3,})+$/u.test(text);
  return isMade && !isNumber(text) ? [found(inner, 'login', 'password')] : [];
}

const SERVICES = wordSet(
  'netflix hbo hulu disney spotify amazon paypal ebay facebook instagram twitter tiktok linkedin google gmail icloud apple',
  'microsoft outlook yahoo dropbox slack zoom github steam roblox uber airbnb booking pinterest reddit audible paramount',
  'peacock dazn zalando etsy costco target walmart ikea wordpress shopify canva notion discord whatsapp telegram',
);
const NO_VALUE =
  /^(?:sign|log|follow|check|set|top|add|pop|wrap|start|warm|make|back|one|two|re|pre|e|non)-/i;
export const isSite = (w: string): boolean => SERVICES.has(w) || /^[\p{L}\d-]+(?:\.[\p{L}\d-]+)+$/u.test(w);
/** "netflix marshmallow-roof", "hbo sam@example.com bluebirdlane": a name and its value with a space between. */
function service(list: readonly Token[]): Found[] {
  const out: Found[] = [];
  for (let from = 0, i = 0; i < list.length; i++) {
    if (i < list.length - 1 && !/[,;]$/.test(list[i]!.text)) continue;
    out.push(...serviceIn(list.slice(from, i + 1)));
    from = i + 1;
  }
  return out;
}
function serviceIn(list: readonly Token[]): Found[] {
  if (list.length < 2 || list.length > 4 || !isSite(at(list, 0))) return [];
  const last = list.at(-1)!;
  const text = trimmed(last).text;
  const hasUser = list.slice(1, -1).some((t) => isAddress(t.text));
  if (!hasUser && list.length > 2) return [];
  const isMade =
    (isOdd(text) && !isWrittenAsName(text)) ||
    (/^\p{L}{3,}(?:-\p{L}{3,})+$/u.test(text) && !NO_VALUE.test(text));
  const isWord = hasUser && /^\p{L}{6,}$/u.test(text) && !CHAT.has(bare(text));
  return (isMade && !isNumber(text)) || isWord ? [found(trimmed(last), 'login', 'password')] : [];
}

/** "login sam@example.com with lazy river canoe". */
function withPhrase(list: readonly Token[], i: number): Found[] {
  if (!isAddress(list[i]!.text)) return [];
  const isListed = list[i]!.text.endsWith(',');
  if (!isListed && !/^(?:with|and|mit|und|con|y|avec|et|e|met)$/.test(at(list, i + 1))) return [];
  const lead = list.slice(Math.max(0, i - 6), i).map((t) => bare(t.text));
  if (!lead.some((w) => isSite(w) || cueOf(w)?.kind === 'login')) return [];
  const from = i + (isListed ? 1 : 2);
  if (
    isPasswordWord(at(list, from)) ||
    CHAT.has(at(list, from)) ||
    /^(?:the|my|das|la|le|il|and)$/.test(at(list, from))
  )
    return [];
  return phraseAt(list, from, 'login', 'password');
}

const ASKED =
  /(?<!\p{L})(?:security (?:question|answer)|secret (?:question|answer)|maiden name|sicherheitsfrage|geheimfrage|mädchenname|pregunta (?:de seguridad|secreta)|respuesta (?:de seguridad|secreta)|question (?:secrète|de sécurité)|réponse secrète|domanda (?:di sicurezza|segreta)|risposta segreta|pergunta de segurança|beveiligingsvraag)(?!\p{L})/iu;
/** The answer that a bank asks for: "security question, first pet: Biscuit". */
function answers(text: string, list: readonly Token[]): Found[] {
  const m = ASKED.exec(text);
  if (m === null) return [];
  const from = list.findIndex((t) => t.end >= m.index + m[0].length);
  if (from < 0) return [];
  let link: number | undefined;
  for (let k = from; k < list.length && k - from <= 14; k++) {
    if (/[.!?]$/.test(list[k]!.text) && k > from) break;
    if (/[:=]$/.test(list[k]!.text) || IS.test(list[k]!.text.toLowerCase())) link = k;
    else if (/^(?:it's|it’s)$/i.test(list[k]!.text)) link = k;
  }
  // "Mother's maiden name Ashworth"
  const [next, end] = [list[from + 1], list.at(-1)!];
  if (link === undefined && next !== undefined && next === end && /^\p{Lu}\p{Ll}{2,}[.!]?$/u.test(next.text))
    return [found(trimmed(next), 'note', 'text')];
  // "Name of first school? Oakfield"
  const asked = list.findLastIndex((t, k) => k >= from && t.text.endsWith('?'));
  if (asked >= 0 && asked < list.length - 1) return phraseAt(list, asked + 1, 'note', 'text');
  if (link === undefined || list.slice(from, link + 6).some((t) => t.text.endsWith('?'))) return [];
  return phraseAt(list, link + 1, 'note', 'text');
}

const POINTS =
  /^(?:those|these|that|that's|that’s|thats|das|dies|esas|esos|esa|ese|estas|estos|ce|c'est|c’est|ça|questi|queste|questa|essas|dat|dit)$/;
const ARE = /^(?:are|is|sind|ist|son|es|sont|est|sono|è|são|zijn)$/;
const BETWEEN =
  /^(?:the|my|our|all|new|old|two|three|four|die|das|meine|mein|neuen|las|los|la|mis|mi|les|le|mes|mon|i|le|as|os|de|wifi|wi-fi|wlan|gate|door|login|bank|security|secret|correct|right)$/;
const AND = /^(?:and|und|y|et|e|en|or|&|\/|\||,|plus)$/;
/** "marmalade77, tigerlily and boat-hook. Those are the passwords." */
function saidAfter(text: string, list: readonly Token[], cue: number): Found[] {
  const word = at(list, cue);
  const isAnswer = /^answers?$/.test(word) && at(list, cue - 1) === 'security';
  const isCode = !isAnswer && /^(?:codes?|pins?|códigos?|codici|passcodes?)$/.test(word);
  if (
    !isAnswer &&
    !isCode &&
    !isPasswordWord(word) &&
    !/^(?:passwords|passwörter|contraseñas|senhas|wachtwoorden)$/.test(word)
  )
    return [];
  let k = cue - 1;
  while (
    k > 0 &&
    cue - k <= 5 &&
    (BETWEEN.test(at(list, k)) || isSite(at(list, k)) || PLACE.has(at(list, k)))
  )
    k--;
  if (!ARE.test(at(list, k)) && !/^(?:that's|that’s|thats|c'est|c’est)$/i.test(at(list, k))) return [];
  if (ARE.test(at(list, k)) && POINTS.test(at(list, k - 1))) k--;
  else if (/^(?:is|ist|es|est|è)$/.test(at(list, k))) return [];
  if (k < 1) return [];
  let from = k;
  while (from > 0 && k - from < 14) {
    const before = list[from - 1]!;
    if (from < k && (endsClause(before) || /\n/.test(text.slice(before.end, list[from]!.start)))) break;
    from--;
  }
  if (from > 0 && k - from >= 14) return [];
  if (isCode) {
    // "Front 4471, back 5582 are the door codes"
    const numbers = list.slice(from, k).filter((t) => isNumber(t.text));
    const isListOfCodes =
      numbers.length > 0 && k - from <= numbers.length * 4 && !isMeasure(list, k - 1, k - 1);
    return isListOfCodes ? numbers.map((t) => found(trimmed(t), 'code', 'code')) : [];
  }
  const items: [number, number][] = [];
  for (let i = from; i < k; i++) {
    if (AND.test(list[i]!.text.toLowerCase())) continue;
    let to = i;
    while (to + 1 < k && !/[,;.!?:]$/.test(list[to]!.text) && !AND.test(list[to + 1]!.text.toLowerCase()))
      to++;
    items.push([i, to]);
    i = to;
  }
  const isValue = ([a, b]: [number, number]): boolean => {
    const words = list.slice(a, b + 1).map((t) => bare(t.text));
    // "First car was a turquoise beetle"
    return (
      words.length <= 3 &&
      words.every((w) => /^[\p{L}\d]/u.test(w) && !REMARK.has(w) && !CHAT.has(w) && !LINK.test(w))
    );
  };
  const last = items.at(-1);
  if (isAnswer && last !== undefined && !isValue(last)) {
    const was = list
      .slice(last[0], last[1] + 1)
      .findLastIndex((t) => /^(?:was|is|a|an|the)$/.test(bare(t.text)));
    return was < 0 ? [] : [found(span(list, last[0] + was + 1, last[1]), 'note', 'text')];
  }
  if (items.length === 0 || !items.every(isValue)) return [];
  const [kind, field]: [Kind, string] = isAnswer
    ? ['note', 'text']
    : list.slice(k, cue).some((t) => WIFI.test(bare(t.text)))
      ? ['wifi', 'password']
      : ['login', 'password'];
  return items.map(([a, b]) => found(span(list, a, b), kind, field));
}

/** "The three digits on the back are 737". */
const ON_THE_BACK =
  /(?<!\p{L})(?:back of (?:the|my) (?:card|visa|mastercard|amex|debit|credit)|(?:digits?|numbers?|code|ziffern?|zahlen?|nummer|cifras|dígitos|números?|chiffres|cifre|cijfers)\s(?:on|at|auf|hinten|en|au|sul|op)\s(?:the\s|der\s|el\s|la\s|de\s)?(?:back|rückseite|reverso|dorso|dos|verso|retro|achterkant))(?!\p{L})[^.!?\n\d]{0,40}?(?<v>\d{3,4})(?![\d-])/giu;

/** Everything of this sort in a text. */
export function phrases(text: string, list: readonly Token[]): Found[] {
  const out = [...service(list), ...answers(text, list)];
  for (const m of text.matchAll(ON_THE_BACK)) {
    const start = m.index + m[0].length - (m.groups?.['v']?.length ?? 0);
    out.push({ start, end: m.index + m[0].length, kind: 'card', field: 'code', by: 'word' });
  }
  for (const [i] of list.entries()) {
    const w = at(list, i);
    if (WIFI.test(w)) out.push(...wifiPhrase(list, i));
    else if (WORD.test(w)) out.push(...wordFor(list, i));
    else if (NEW.test(w)) out.push(...newOne(list, i));
    else if (w.includes('@')) out.push(...withPhrase(list, i));
    else
      out.push(
        ...getInWith(list, i),
        ...besideName(list, i),
        ...typedIn(list, i),
        ...changedTo(list, i),
        ...usedAs(list, i),
      );
    if (i > 0) out.push(...saidAfter(text, list, i));
  }
  return out.filter((f) => hasDigit(text.slice(f.start, f.end)) || f.end - f.start >= 3);
}
export { CHAT, REMARK, STATE };
