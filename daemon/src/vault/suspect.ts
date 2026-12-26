import { reading } from '../redact/remembered.ts';
import { cueOf } from './cues.ts';
import type { Before } from './followup.ts';
import { type Token, NUMBERS_ELSEWHERE, NUMBER_WORDS, bare, isNumber, isOdd, tokens } from './text.ts';
import { mayBeOfAList } from './word-list.ts';

/*
 * What a second reader should see before a provider does (R-312, step 4): a message with a word of the vault, or with
 * something that looks like a value. The rule is wide on purpose. It decides nothing about a value, the reader costs
 * half a second and no money, and whatever is guessed here to be harmless is a value that nobody looks for.
 */

/** Names of secrets that the rules know only in longer forms. */
const MORE =
  /(?<!\p{L})(?:gift ?cards?|voucher|gutschein\p{L}*|geschenkkarte|(?:magic|secret|safe|code) ?word|losungswort|codewort|palabra (?:clave|secreta|mágica)|mot secret|parola|(?:security|secret) (?:questions?|answers?)|sicherheitsfragen?|(?:recovery|seed|backup|twelve|twenty-four) (?:words?|phrase|codes?|key)|words (?:of|for|to) (?:the|my|your) \p{L}*(?:wallet|ledger)|set-?up (?:key|code)|(?:membership|member|loyalty|rewards?|customer|frequent flyer|airline|policy|account|passport|licen[cs]e|insurance|id|serial|card) (?:number|no|nr|id)|(?:mitglieds|kunden|versicherungs|sozialversicherungs|steuer|ausweis|konto|karten)-?(?:nummer|nr)|número de (?:socio|cliente|cuenta|pasaporte|tarjeta|la seguridad social)|dni|pasaporte|personalausweis|reisepass|numéro de|codice fiscale|back of (?:the|my) card|on the back|dial|combination)(?!\p{L})/iu;

/** The words themselves in every form: "passwords", "Passwörter", "contraseñas", "my logins". */
const FORMS =
  /pass(?:word|wort|wört|code|phrase|key)|contrase[ñn]a|mots? de passe|kennw[oö]rt|wachtwoord|parol[ae]|senhas?(?!\p{L})|(?<!\p{L})(?:log-?ins?|pins?|credentials?|zugangsdaten)(?!\p{L})/iu;

/**
 * What people sign in to or unlock, by names that say no word for a secret: "spotify still the old one, …". The two
 * phrases are how a word is given that somebody has to say.
 */
export const NAMES_A_SERVICE =
  /(?<!\p{L})(?:netflix|spotify|hulu|disney|prime|hbo|youtube|steam|xbox|playstation|patreon|canva|reddit|ebay|amazon|icloud|gmail|outlook|quickbooks|dropbox|airbnb|facebook|instagram|tiktok|linkedin|github|paypal|i?pads?|tablet|laptop|router|modem|nas|admin|camera|wi-?fi|wlan|network|hotspot|vpn|printer|suitcase|luggage|padlock|(?:sim|gift|library) card)(?!\p{L})/iu;
const TO_SAY =
  /(?<!\p{L})(?:(?:just|only|to|pickup|they ask|if asked),? say|is under|goes under|the word|(?:sag|sagt|sagen sie) (?:einfach|nur|bloß)|(?:nur|bloß|einfach) [\p{L}"„“ ]{2,30} sagen|(?:que|solo|sólo|basta(?: con)?) (?:decir|di)|(?:faut|suffit de|juste) dire|(?:devi|basta) dire)(?!\p{L})/iu;
/** What people get into, without a word for the secret: "i need to log in to the pharmacy", "geht mit … auf". */
const GETS_IN =
  /(?<!\p{L})(?:(?:log|sign|logging|signing|get|gets|lets?) (?:\p{L}+ )?(?:in|into|on to|onto)|opens? (?:with|to)|unlocks?|locked|accounts?|an(?:zu)?melden|ein(?:zu)?loggen|(?:geht|gehen|geht's) (?:\p{L}+ )?mit|auf mit|gesperrt|konto|iniciar sesión|(?:se )?abren? con|cuenta|bloquead[oa]|(?:me |se )connecter|s['’]ouvre(?:nt)? avec|compte|accedere|si apr(?:e|ono) con|(?:check|prove|verify|sure|know) (?:that )?(?:it['’]?s|its|i['’]?m|im) (?:really )?(?:me|who i say))(?!\p{L})/iu;
/** What is asked to see that it is really the owner. The answer opens their account like a password. */
export const ASKED_TO_PROVE =
  /(?<!\p{L})(?:maiden name|mädchenname|(?:apellido|nombre) de soltera|jeune fille|cognome da nubile|first (?:pet|car|school|street|teacher)|erste[srn]? (?:haustier|auto|schule)|primer[ao]? (?:mascota|coche|colegio))(?!\p{L})/iu;
/**
 * In a long message a value is told in passing, and only what it opens or how it is given says that there is one: "i let
 * him into the share, its still peppermint". In a short one these words are of every day.
 */
const IN_PASSING =
  /(?<!\p{L})(?:doors?|gates?|garage|shed|barn|cellar|attic|cabin|hut|keys?|keypad|lock(?:er|box)?|alarm|intercom|guests?|share[ds]?|(?:the|her|his|my|our) (?:drive|folder|stream(?:ing)?|portal|site)|web ?site|app|let (?:him|her|them|me|us) in|type[ds]?|enter(?:ed)?|press(?:ed)?|changed it to|set (?:it )?to|türe?n?|haustür|tor|gartentor|schuppen|keller|schlüssel|alarmanlage|gäste|freigabe|ordner|tipp(?:t|st|en)|eingeben|puertas?|portal|garaje|llaves?|alarma|invitados|carpeta|teclea[rs]?|portes?|clés?|alarme|invités|dossier|tape[rz]?)(?!\p{L})/iu;
const LONG = 25;
/** "0 4 7", "2, 5, 8, 0", "88 30": figures said one by one or two by two. */
export const ONE_BY_ONE = /(?<![\d.,:/-])(?:\d(?:[ ,.-]{1,2}\d){2,}|\d{2}(?:[ -]\d{2})+)(?![\d:/])/;

export const isInWords = (t: Token | undefined): boolean =>
  t !== undefined &&
  bare(t.text)
    .split('-')
    .every((w) => NUMBER_WORDS.has(w) || NUMBERS_ELSEWHERE.has(w));
/** Mixed signs, a number of three or more digits, or two words of a number side by side. One alone is a count. */
export const isValueLike = (list: readonly Token[], i: number): boolean =>
  isOdd(list[i]!.text) || isNumber(list[i]!.text) || (isInWords(list[i]) && isInWords(list[i + 1]));

/** Words for a secret itself: "password", "code", "PIN". */
export const namesSecret = (text: string): boolean =>
  FORMS.test(text) || MORE.test(text) || tokens(text).some((t) => cueOf(bare(t.text)) !== undefined);
/** Words that name a secret, or what one opens. */
export const isNamed = (text: string): boolean =>
  [NAMES_A_SERVICE, TO_SAY, GETS_IN, ASKED_TO_PROVE].some((r) => r.test(text)) || namesSecret(text);

/** The number of a customer, which is no secret by itself (R-551). */
const OF_A_CUSTOMER =
  /(?<!(?:bank|savings|checking|current) )(?<!\p{L})(?:(?:customer|client|account|subscri(?:ber|ption)|kunden|abo|klant)[- ]?(?:numbers?|nummer|nr|no|id)|n[uú]m[eé]ro (?:(?:de|du|di) |d['’])?(?:cliente?|abonné|abonado|suscriptor))(?!\p{L})/giu;
export const withoutCustomers = (text: string): string => text.replace(OF_A_CUSTOMER, ' ');

/** So long is an answer to the message before it. */
export const MOST_AFTER = 14;
/**
 * A message in which a second reader should look for what the rules missed. `before`: what the owner's message before it
 * leaves open (`earlier`). Then the reader is given that one as well, as the two were read together.
 */
export const suspect = (text: string, before?: Before): boolean => reading(() => isSuspect(text, before));
function isSuspect(text: string, before?: Before): boolean {
  const list = tokens(text.replace(/\[(?:vault|removed): [^\][\n]{0,400}\]/g, (m) => '.'.repeat(m.length)));
  if (before !== undefined && list.length > 0 && list.length <= MOST_AFTER) return true;
  return (
    isNamed(text) ||
    ONE_BY_ONE.test(text) ||
    (list.length >= LONG && IN_PASSING.test(text)) ||
    list.some((_, i) => isValueLike(list, i)) ||
    mayBeOfAList(text).length > 0
  );
}
