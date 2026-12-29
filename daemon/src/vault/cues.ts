import { remembered } from '../redact/remembered.ts';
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
  [/^(?:passcodes?|pincode|pin|puk|unlock|[\p{L}-]+-pin|digicode)$/u, CODE],
  [/^(?:cvv2?|cvc2?|cid)$/, cue('card', 'code', 'number')],
  [/^(?:combo|combination|disarm|voicemail|keycode|codes?)$/, CODE],
  [/^(?:c[óo]digos?|codice|codici|clave|kombination|zahlenkombination|geheimzahl|combinazione)$/, CODE],
  // "Türcode", "Zugangscode": German and Dutch write the lock and the code as one word.
  [
    /^(?!(?:post|bar|qr-?|zip-?|fehler|rabatt|gutschein|quell|source-?|uni|de|en|op|byte|geo|vs|x|promo-?|error-?|status|länder|dress-?|korting\p{L}*|aktions)code$)[\p{L}-]{2,}[ck]ode$/u,
    CODE,
  ],
  [
    /^(?:alarm|door|gate|garage|lockbox|locker|mailbox|safe|entry|keypad|padlock|shed|elevator|lift|cellar|barrier|turnstile|intercom|keybox|keysafe|doorbell)$/,
    LOCK,
  ],
  [
    /^(?:\p{L}*(?:tür|tuer|schlo(?:ss|ß)|schließfach)|(?:garten|garagen|hof)?tor|tresor|alarmanlage|aufzug|briefkasten|keller|schlüssel(?:box|safe|kasten|tresor)|zahlenschloss)$/u,
    LOCK,
  ],
  [
    /^(?:puerta|portal|port[óo]n|candado|garaje|fuerte|trastero|ascensor|buzón|alarma|cancela|porte|portail|cadenas|coffre|alarme)$/,
    LOCK,
  ],
  [/^(?:porta|port[ãa]o|cancello|cassaforte|lucchetto|allarme|cadeado|cofre|\p{L}*deur|poort|kluis)$/u, LOCK],
  [/^(?:locks?|opens|unlocks|öffnet|abre|ouvre|apre|opent)$/, VERB],
  [/^(?:ssn|social)$/, IDENTITY],
  [/^(?:passport|pasport|licen[cs]e|steuer-id|traveler|traveller)$/, PASSPORT],
  [/^(?:iban)$/, cue('bank', 'number', 'id')],
  [/^(?:routing|sort)$/, cue('bank', 'routing', 'number')],
  [/^(?:acct|account)$/, cue('bank', 'number', 'number')],
  [/^(?:customer)$/, { ...cue('membership', 'number', 'number'), linked: true }],
  [/^(?:insurance|tax|id)$/, IDENTITY],
  [/^(?:key|keys|token|tokens|secret)$/, cue('key', 'key', 'key')],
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

export const cueOf = remembered((said): Cue | undefined => {
  const word = uninflected(said);
  if (isPasswordWord(word)) return PASSWORD;
  for (const [name, found] of CUES) if (name.test(word)) return found;
  for (const [name, found] of FUZZY)
    if (word.length >= 5 && Math.abs(word.length - name.length) <= 1 && distance(word, name) === 1)
      return found;
  return undefined;
});

/** Words between the name of a secret and its value. */
export const LINK =
  /^(?:is|are|was|to|its|it's|it’s|ist|es|est|è|é|sind|sont|sono|são|zijn|lautet|heißt|heisst|c'est|c’est|=|:|->|-|–|—|now|reads|with|no|nr|number|num|#)$/;
/** "Is still 4471": the value can come after these. */
export const STILL =
  /^(?:still|jetzt|ahora|maintenant|désormais|adesso|agora|nu|nun|inzwischen|actually|again|currently|immer|noch|todavía|aún|toujours|encore|ancora|sempre)$/;
/** "Geht mit 4471 auf": these lead on to a number only. */
export const BY_MEANS_OF = /^(?:mit|con|avec|com|met)$/;
/** "4471 opens the gate". */
export const OPENS = /^(?:opens?|unlocks?|disarms?|disables?|öffnet|abre|ouvre|apre|opent)$/;
/** The word after makes it another thing: a licence plate, a code review. */
export const OTHER_AFTER = wordSet(
  'plate review sale renewal reset manager page field base drop fee price cost charge clock width height size house',
  'menu meal deal company guy man technician bill installer opener appointment service hotline policy policies rule rules requirement requirements generator hint field screen prompt strength length protection managers',
  'photo photos renewals office control hotline line search richtlinie regeln manager-app',
  // "The garage said", "my maiden aunt"
  'said told asked wrote aunt aunts voyage flight speech',
  'deadline form limit distance model brand battery batteries promo promocional postal fiscal fiscale sconto descuento barre barras',
);
/** "Código de error", "code for the discount": a word between the name and its number that makes it another thing. */
export const OTHER_BETWEEN = wordSet(
  'hotline phone service support telefon teléfono téléphone telefono error erreur errore fehler discount descuento réduction sconto promo',
);
/** What has a PIN of its own, once a word says what the PIN is for: "the PIN for my old phone". */
export const HAS_A_PIN = wordSet('phone telefon teléfono téléphone telefono');
/** "The PIN for", "el PIN de": the words up to the "is" say what it is for, however many they are. */
export const PURPOSE =
  /^(?:for|of|on|to|from|in|at|für|von|vom|der|des|zu|zum|zur|am|auf|im|para|de|del|pour|du|des|sur|per|di|della|do|da|voor|van)$/;
/** The year after one of these is one: "from the 1948 games". */
export const BEFORE_A_YEAR = wordSet(
  'from the since in of around aus von seit dem den de del desde los las depuis des dal dei',
);
/** The number after one of these is its own: "in room 4471". */
export const ANOTHER_NUMBER = wordSet(
  'room channel lot desk page row floor pier apartment flat unit line bus train year version model street zimmer kanal',
  'raum habitación sala chambre canal stanza ral pantone rfc iso zeile seite línea página ligne riga pagina regel',
);
/** The word before makes the number a reference: an employee ID, an error code. */
export const OTHER_BEFORE = wordSet(
  'employee meeting order ticket case user tracking booking student transaction reference product model device session',
  'call event invoice area zip post postal error exit status country promo discount coupon voucher dress qr bar source',
  'flight confirmation part po ral pantone',
  // "The boarding pass for LH1834"
  'boarding ski bus season',
);
/** Where a value of words ends: here something else begins. */
const ENDS = wordSet(
  "then please dont don't that's that’s thats expires if which when because routing password code ok okay thanks thx yesterday",
);
/** These end a value only before a word that begins a sentence: "pelican and the pin is …", and not "salt and pepper". */
const JOINS = wordSet('and so for at in on no all now but or since as');
const PRONOUN = wordSet('i we you he she they it');
const BEGINS = wordSet(
  'the my our your his her their this that these those a an it its i we you he she they there if when which case then',
  'work home school everything all now both me us him them pin code password username user login email who whose what',
  'please thanks netflix spotify amazon wifi wi-fi mine always most today tonight tomorrow',
);
const AUXILIARY =
  /^(?:have|has|had|need|will|can|could|changed?|used?|set|should|did|do|does|were|was|are|is|am|got|forgot|told|said|think|hope|might|may|must|would|never|always|just|only|also)$/;
/** Whether a value of words is over before this word. A value is cut in no other place (R-312, step 2). */
export function endsBefore(word: string, next: string, after: string): boolean {
  if (ENDS.has(word)) return true;
  // "Cat in the hat"
  if (/^(?:in|at|on)$/.test(word) && next === 'the') return false;
  if (JOINS.has(word))
    return next === '' || BEGINS.has(next) || cueOf(next) !== undefined || cueOf(after) !== undefined;
  return PRONOUN.has(word) && AUXILIARY.test(next);
}
/** What is said of a password without giving it, beyond the list that the redactor has for English. */
export const SAID_OF_IT = wordSet(
  'long short strict different older newer something anything someone wie quella quello quelle quel quelque',
  'longer shorter stronger weaker better worse case mandatory temporary available blocked locked only always usually',
  'probably maybe also almost being both either saved stored written printed shared getting going supposed impossible',
  'hidden visible unchanged exactly just really pretty very quite kind under near next between above below behind',
  'abgelaufen neu neue alt falsch richtig zu kurz lang sicher unsicher geändert vergessen weg nicht nichts kein noch',
  'immer schon das der die dem den im auf unter hier da gut schlecht schwach stark leer gleich dasselbe jetzt gesperrt',
  'demasiado demasiada bastante assez abbastanza bem muito zu te même',
  'muy es nueva incorrecta corta larga la el los en un una segura caducada vencida misma igual débil mala mal ahora',
  'très trop nouveau expiré faux le les dans sur incorrect même ici perdu oublié changé toujours faible bon pas',
  'molto troppo scaduta sbagliata nuova corta lunga il nella sul stessa qui ancora cambiata debole sicura',
  'verlopen te kort fout nieuw het een op niet muito expirada errada nova fraca o não',
  // What somebody thinks of it, and what a rule says of it.
  'important essential dangerous risky boring annoying tedious pointless useless overrated common everywhere against about',
  'forbidden prohibited allowed illegal compulsory necessary enough private confidential visible public secret',
  'wichtig pflicht verboten erlaubt erforderlich nötig gefährlich nervig langweilig geheim',
  'importante obligatorio obligatoria prohibido prohibida peligroso necesaria necesario secreta aburrido permitido',
  'important obligatoire interdit interdite dangereux dangereuse nécessaire secret ennuyeux autorisé contre',
  'obbligatorio obbligatoria vietato vietata pericoloso necessaria necessario segreta noioso permesso',
  'obrigatório obrigatória proibido proibida perigoso necessária belangrijk verplicht verboden gevaarlijk nodig',
);
/** "Password hygiene is boring": a word right after it that makes it a subject people talk about, and no password. */
const TOPIC = wordSet(
  'management rotation complexity security safety hygiene fatigue reuse sharing theft leak leaks breach breaches entropy',
  'expiration expiry creation recovery storage verification confirmation validation authentication encryption awareness',
  'guessing cracking spraying habit habits tip tips advice resets changes thing things stuff themed theme party event quiz game',
  'sicherheit änderung wechsel länge stärke verwaltung wiederherstellung weitergabe seguridad gestión delen beheer',
);
/** Whether the word after the name of a password makes it a subject. It has to go on after that word. */
export const isTopic = (next: string, then: string): boolean => then !== '' && TOPIC.has(next);
/** What makes the number a size, a sum or a time. */
export const UNIT =
  /^(?:mm|cm|m|km|px|pixels?|kg|g|grams?|dollars?|euros?|eur|usd|gbp|percent|%|minutes?|mins?|hours?|days?|weeks?|people|items?|units?|pieces?|pcs|piezas|pièces|pezzi|stuks|copies|by|x|am|pm|o'clock|years?|months?|seconds?|secs?|lines?|zeilen|líneas|lignes|righe|words?|pages?|bars?|decibels?|db|mb|gb|mbps|kbps|gbps|mah|kwh|kcal|calor(?:ies|ías)|kalorien|mg|ml|l|yen|chf|pesos|watts?|volts?|meters?|metres?|feet|foot|ft|inch|inches|miles|pounds?|litres?|liters?|kilos?|models?|modell|modelo|vintage|grit|uhr|jahre?|minuten|stunden|tage|stück|años?|horas?|minutos|ans|heures?|mètres?|metros?|metri|anni|ore|hoch|breit|lang)$/;
export const BEFORE_A_TIME =
  /^(?:for|at|by|in|around|until|till|since|before|after|um|ab|gegen|bis|seit|las|alle|às|om)$/;
