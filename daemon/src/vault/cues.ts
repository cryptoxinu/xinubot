import type { Kind } from './kinds.ts';
import { distance, wordSet } from './text.ts';

/** What the value after a word looks like. */
export type Want = 'word' | 'number' | 'id' | 'key' | 'phrase';
export interface Cue {
  kind: Kind;
  field: string;
  want: Want;
  /** The name of a lock or of what it closes. Much else is said of it than its code. */
  place?: true;
  /** A word that also is a verb: only "is", "with" or a colon leads on to a value. */
  linked?: true;
}

const PASSWORD_WORDS = wordSet(
  'password passwd pass pw pwd passwort kennwort contraseña contrasena senha wachtwoord passe paswd mdp',
);
/** "WLAN-Passwort", "Bankpasswort", "palavra-passe". */
const PASSWORD_OF = /.(?:passwor[dt]|kennwort|wachtwoord|-passe)$/;
/** "password" in six languages and in every slip of fast typing. */
export function isPasswordWord(word: string): boolean {
  const w = word.replace(/0/g, 'o');
  if (PASSWORD_WORDS.has(w) || PASSWORD_OF.test(w)) return true;
  return (
    w.length >= 6 && w.length <= 10 && w.startsWith('p') && w.endsWith('d') && distance(w, 'password') <= 2
  );
}

const cue = (kind: Kind, field: string, want: Want): Cue => ({ kind, field, want });
const PASSWORD = cue('login', 'password', 'word');
const CODE = cue('code', 'code', 'number');
const LOCK: Cue = { ...CODE, place: true };
const VERB: Cue = { ...LOCK, linked: true };
const IDENTITY = cue('identity', 'number', 'number');
const PASSPORT = cue('identity', 'number', 'id');

/** The words that name a secret (R-312, step 2). */
const CUES: readonly [RegExp, Cue][] = [
  [/^(?:passcodes?|pincode|pin|puk|unlock)$/, CODE],
  [/^(?:cvv2?|cvc2?|cid)$/, cue('card', 'code', 'number')],
  [/^(?:combo|combination|disarm|voicemail|keycode|codes?)$/, CODE],
  [
    /^(?:c[óo]digos?|codice|codici|digicode|clave|kombination|zahlenkombination|geheimzahl|combinazione)$/,
    CODE,
  ],
  // "Türcode", "Zugangscode": German and Dutch write the lock and the code as one word.
  [
    /^(?!(?:post|bar|qr-?|zip-?|fehler|rabatt|gutschein|quell|source-?|uni|de|en|op|byte|geo|vs|x|promo-?|error-?|status|länder|dress-?|korting\p{L}*|aktions)code$)[\p{L}-]{2,}[ck]ode$/u,
    CODE,
  ],
  [/^(?:alarm|door|gate|garage|lockbox|locker|mailbox|safe|entry|keypad|padlock|shed)$/, LOCK],
  [/^(?:\p{L}*(?:tür|tuer|schlo(?:ss|ß)|schließfach)|(?:garten|garagen|hof)?tor|tresor|alarmanlage)$/u, LOCK],
  [/^(?:puerta|portal|port[óo]n|candado|garaje|alarma|cancela|porte|portail|cadenas|coffre|alarme)$/, LOCK],
  [/^(?:porta|port[ãa]o|cancello|cassaforte|lucchetto|allarme|cadeado|cofre|\p{L}*deur|poort|kluis)$/u, LOCK],
  [/^(?:locks?|opens|unlocks|öffnet|abre|ouvre|apre|opent)$/, VERB],
  [/^(?:ssn|social)$/, IDENTITY],
  [/^(?:passport|pasport|licen[cs]e|steuer-id|traveler|traveller)$/, PASSPORT],
  [/^(?:iban)$/, cue('bank', 'number', 'id')],
  [/^(?:routing|sort)$/, cue('bank', 'routing', 'number')],
  [/^(?:acct|account)$/, cue('bank', 'number', 'number')],
  [/^(?:customer)$/, cue('membership', 'number', 'number')],
  [/^(?:insurance|tax|id)$/, IDENTITY],
  [/^(?:key|keys|token|tokens|secret)$/, cue('key', 'key', 'key')],
  [/^(?:serial)$/, cue('licence', 'key', 'key')],
  [/^passphrase$/, cue('login', 'password', 'phrase')],
  [/^phrase$/, cue('recovery', 'codes', 'phrase')],
  [/^(?:wifi|wi-fi|wify|wlan|hotspot)$/, cue('wifi', 'password', 'key')],
  [/^(?:login|loggin|log-in|logon)$/, cue('login', 'password', 'key')],
  [/^(?:question|maiden)$/, cue('note', 'text', 'word')],
];
const FUZZY: readonly [string, Cue][] = [
  ['alarm', CODE],
  ['garage', CODE],
  ['passport', PASSPORT],
  ['social', IDENTITY],
];

/** "The alarm's", "l'alarme". */
const uninflected = (word: string): string => word.replace(/^[ld]['’]/, '').replace(/['’]s$/, '');

export function cueOf(said: string): Cue | undefined {
  const word = uninflected(said);
  if (isPasswordWord(word)) return PASSWORD;
  for (const [name, found] of CUES) if (name.test(word)) return found;
  for (const [name, found] of FUZZY)
    if (word.length >= 5 && Math.abs(word.length - name.length) <= 1 && distance(word, name) === 1)
      return found;
  return undefined;
}

/** Words between the name of a secret and its value. */
export const LINK =
  /^(?:is|are|was|to|its|it's|it’s|ist|es|est|è|é|sind|sont|sono|são|zijn|lautet|heißt|heisst|c'est|c’est|=|:|->|-|–|—|now|reads|with|no|nr|number|num|#)$/;
/** "Is still 4471": the value can come after these. */
export const STILL = /^(?:still|currently|immer|noch|todavía|aún|toujours|encore|ancora|sempre)$/;
/** "Geht mit 4471 auf": these lead on to a number only. */
export const BY_MEANS_OF = /^(?:mit|con|avec|com|met)$/;
/** "4471 opens the gate". */
export const OPENS = /^(?:opens?|unlocks?|disarms?|disables?|öffnet|abre|ouvre|apre|opent)$/;
/** The word after makes it another thing: a licence plate, a code review. */
export const OTHER_AFTER = wordSet(
  'plate review sale renewal reset manager page field base drop fee price cost charge clock width height size house',
  'deadline form limit distance model brand battery batteries promo promocional postal fiscal fiscale sconto descuento barre barras',
);
/** "Código de error", "code for the discount": a word between the name and its number that makes it another thing. */
export const OTHER_BETWEEN = wordSet('error erreur errore fehler discount descuento réduction sconto promo');
/** The number after one of these is its own: "in room 4471". */
export const ANOTHER_NUMBER = wordSet(
  'room channel lot desk page row floor pier apartment flat unit line bus train year version model street zimmer kanal',
  'raum habitación sala chambre canal stanza',
);
/** The word before makes the number a reference: an employee ID, an error code. */
export const OTHER_BEFORE = wordSet(
  'employee meeting order ticket case user tracking booking student transaction reference product model device session',
  'call event invoice area zip post postal error exit status country promo discount coupon voucher dress qr bar source',
  'flight confirmation part po',
);
/** Where the value ends when it was spoken. */
export const ENDS = wordSet(
  "all no and then please don't dont for that's thats yesterday expires security in if so she he they we i never now which",
  'when routing password code ok okay thanks thx',
);
/** What is said of a password without giving it, beyond the list that the redactor has for English. */
export const SAID_OF_IT = wordSet(
  'long short strict different older newer something anything someone wie quella quello quelle quel quelque',
  'longer shorter stronger weaker better worse case mandatory temporary available blocked locked only always usually',
  'probably maybe also almost being both either saved stored written printed shared getting going supposed impossible',
  'hidden visible unchanged exactly just really pretty very quite kind under near next between above below behind',
  'abgelaufen neu neue alt falsch richtig zu kurz lang sicher unsicher geändert vergessen weg nicht nichts kein noch',
  'immer schon das der die dem den im auf unter hier da gut schlecht schwach stark leer gleich dasselbe jetzt gesperrt',
  'muy es nueva incorrecta corta larga la el los en un una segura caducada vencida misma igual débil mala mal ahora',
  'très trop nouveau expiré faux le les dans sur incorrect même ici perdu oublié changé toujours faible bon pas',
  'molto troppo scaduta sbagliata nuova corta lunga il nella sul stessa qui ancora cambiata debole sicura',
  'verlopen te kort fout nieuw het een op niet muito expirada errada nova fraca o não',
);
/** What makes the number a size, a sum or a time. */
export const UNIT =
  /^(?:mm|cm|m|km|kg|g|grams?|dollars?|euros?|eur|usd|gbp|percent|%|minutes?|mins?|hours?|days?|weeks?|people|items?|units?|by|x|am|pm|o'clock|years?|months?|seconds?|secs?|lines?|zeilen|líneas|lignes|righe|words?|pages?|bars?|decibels?|db|mb|gb|mbps|kbps|gbps|mah|kwh|mg|ml|l|yen|chf|pesos|watts?|volts?|meters?|metres?|feet|foot|ft|inch|inches|miles|pounds?|litres?|liters?|kilos?|models?|modell|modelo|vintage|grit|uhr|jahre?|minuten|stunden|tage|stück|años?|horas?|minutos|ans|heures?|mètres?|metros?|metri|anni|ore|hoch|breit|lang)$/;
export const BEFORE_A_TIME =
  /^(?:for|at|by|in|around|until|till|since|before|after|um|ab|gegen|bis|seit|las|alle|às|om)$/;
