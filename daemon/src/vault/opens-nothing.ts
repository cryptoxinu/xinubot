import { cueOf, isPasswordWord } from './cues.ts';
import { isInDate, isMoment } from './moment.ts';
import { type Token, bare, hasDigit, tokens, wordSet } from './text.ts';

/*
 * What has a number or a name of its own and opens nothing: a gate at an airport, a colour, a product, a meeting, a car, a
 * network, a place, a year, a speed, a saying. The word for it stands in the same clause, and no word for a secret stands
 * between the two. These lists take from what is found and add nothing (L80b, rule 26a).
 */

interface Place {
  start: number;
  end: number;
}
interface Thing {
  /** The words right before the value, to their end. */
  before?: RegExp;
  /** The words right behind it. */
  after?: RegExp;
  value: RegExp;
  /** What the message has to speak of as well. */
  about?: RegExp;
  /** Only where nothing in the message is a word for a secret or a lock. */
  alone?: true;
}

/** Between the word for a thing and its number: "is", "number", "code". */
const TO = String.raw`(?:[\s:#]+(?:is|was|has|the|a|of|for|number|no|nr|id|code|ist|hat|der|die|das|nummer|es|tiene|la|el|una|un|est|le|son|numéro|número|è|ha|targa)){0,4}[\s:#]*$`;
const NUMBER = /^#?[A-Z\d][A-Z\d /.-]*$/;
const words = (list: string): RegExp => new RegExp(String.raw`(?<![\p{L}\d])(?:${list})${TO}`, 'iu');

const THINGS: readonly Thing[] = [
  {
    before: words('gates?|porte|puerta|cancello|flugsteig|terminal'),
    value: /^[A-Z]?\d{1,3}[A-Z]?$/,
    about:
      /(?<!\p{L})(?:flights?|fly|flies|boarding|airport|plane|terminal|flug\p{L}*|flieg\p{L}*|vuelo|embarque|vol|avion|embarquement|volo|imbarco)(?!\p{L})/iu,
  },
  {
    before: words(
      'ral|pantone|ncs|paint|colou?r|shade|farbe|farbton|lack|pintura|peinture|couleur|colore|vernice',
    ),
    value: NUMBER,
  },
  {
    before: words(
      'product(?: code| id| number)?|sku|article|item|part number|model|produkt(?:code|nummer)|artikel(?:nummer)?|modell|référence(?: produit)?|producto|artículo|modelo|prodotto|articolo|modello',
    ),
    value: NUMBER,
  },
  {
    before: words(
      '(?:meeting|webinar|conference|zoom|teams|call|sitzungs?|besprechungs?|reunión|réunion|riunione)[ -]?(?:id|number|nummer|numéro|número)',
    ),
    value: /^[\d\s-]{6,}$/,
  },
  {
    before: words(
      'plates?|registration|kennzeichen|nummernschild|matrícula|plaque(?: d’immatriculation)?|immatriculation|targa|kenteken',
    ),
    value: /^[A-Z\d]{1,4}(?:[ -]?[A-Z\d]{1,4}){1,3}$/,
  },
  {
    before: words(
      'post ?codes?|zip(?: code)?|postal code|plz|postleitzahl|code postal|código postal|codice postale|cap',
    ),
    value: /^[A-Z\d]{2,5}(?:[ -][A-Z\d]{2,4})?$/,
  },
  {
    before: words('rooms?|suite|seats?|zimmer|platz|sitz|habitación|asiento|chambre|place|stanza|posto'),
    value: /^[A-Z]?\d{1,4}[A-Z]?$/,
    alone: true,
  },
  {
    // "Type in 1987" is none.
    before:
      /(?<!\p{L})(?:(?<!(?:type|punch|key|put|tap|dial|enter|go|get|let)\p{L}*\s+)in|since|from|seit|en|desde|depuis|nel|dal)\s+$/iu,
    value: /^(?:1[89]|20)\d\d$/,
  },
  {
    // "Juniper and then the year 1987": it goes on with the value.
    before:
      /(?<!\p{L})(?<!(?:then|plus|with|followed by|dann|danach|mit|luego|después|más|con|puis|avec|poi)\s+(?:(?:the|das|dem|el|la|il)\s+|l['’])?)(?:year|jahr|año|année|anno)\s+$/iu,
    value: /^(?:1[89]|20)\d\d$/,
  },
  {
    after: /^\s+(?:geboren|born|né|née|nacid[oa]|nat[oa]|gebaut|built)(?!\p{L})/iu,
    value: /^(?:1[89]|20)\d\d$/,
  },
  {
    before:
      /(?<!\p{L})(?:speed|limit|tempo|velocidad|vitesse|velocità|geschwindigkeit)(?!\p{L})[^.,;!?\n]{0,40}$/iu,
    value: /^\d{2,4}$/,
  },
  { after: /^\s*(?:km\/h|kmh|mph|mbit\p{L}*|mbps|gbit\p{L}*)(?!\p{L})/iu, value: /^\d{2,4}$/ },
  {
    // "The insurance number to ring is …"
    before:
      /(?<!\p{L})(?:ring|call|phone|dial|reach|anruf\p{L}*|ruf\p{L}*|telefon\p{L}*|llam\p{L}*|teléfono|appel\p{L}*|téléphon\p{L}*|chiam\p{L}*)(?!\p{L})[^.,;!?\n]{0,50}$/iu,
    // "To unlock the phone use 4829104": a number to ring has its area before it.
    // Figures said one by one are a code.
    value:
      /^(?!\d(?:[ .-]\d)+$)(?:\+|\(|0)(?:[\s()/.-]*\d){8,}$|^(?:1[ .-])?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}$/,
  },
];

/** "The wifi is called Heron Loft 44": what a network is called stands on its box for everybody. */
const NAME_OF_A_NETWORK =
  /(?<!\p{L})(?:wi-?fi|wlan|network|hotspot|netz(?:werk)?|red|réseau|rete|router)(?!\p{L})[^.,;!?\n]{0,30}(?<!\p{L})(?:(?:is |ist |est |è )?(?:called|named|genannt|appelé|llamad[oa]|chiamat[oa])|name is|ssid(?: is)?|heißt|heisst|se llama|s['’]appelle|si chiama)[:\s]+(?:\p{L}[\p{L}\d]*\s+){0,3}$/iu;
/** "As my gran says, …" */
const A_SAYING =
  /(?<!\p{L})(?:as|like|wie|como|comme|come)(?: \p{L}+){0,3} (?:says?|said|used to say|sagt\p{L}*|sagen|dice|decía|dicen|disait|dice(?:va)?)(?: \p{L}+)?[,:]?\s*["“„«]?$|(?<!\p{L})(?:comme dit|como dice|wie sagt|come dice)(?: \p{L}+){1,3}[,:]?\s*["“„«]?$/iu;

const clauseBefore = (text: string, at: number): string =>
  text
    .slice(Math.max(0, at - 120), at)
    .split(/[.!?;]\s|\n/)
    .at(-1) ?? '';
/** A word for something that lets somebody in, or for a lock. */
const namesSecret = (said: string): boolean =>
  tokens(said).some((t) => {
    const word = bare(t.text);
    return cueOf(word) !== undefined && !SAYS_LITTLE.test(word);
  });
const SAYS_LITTLE = /^(?:id|codes?|código|codice|insurance|licen[cs]e|passport|wi-?fi|wlan|hotspot)$/;
/** "Gate code B44", "the code for the wifi" */
const saysCode = (said: string): boolean =>
  /(?<!\p{L})(?:codes?|código|codice|digicode|pin)\s*(?:is|ist|es|est|è|:)?\s*$/iu.test(said);

/** "2210 7731" of "meeting id 884 2210 7731", and "Meeting-ID 884 2210 7731": the number, and all of it. */
function wholeNumber(text: string, p: Place): Place {
  const said = text.slice(p.start, p.end).split(/(?<=\s)(?=\S)/);
  const first = said.findIndex((word) => !/\p{Ll}/u.test(word));
  const start = p.start + said.slice(0, Math.max(0, first)).join('').length;
  const lead =
    /(?<![\p{L}\d-])(?:(?!PIN|PUK|TAN|WPA|KEY)[A-Z\d]{1,4}[ -])+$/u.exec(text.slice(0, start))?.[0].length ??
    0;
  const rest = /^(?:[ -][A-Z\d]{2,4})+(?![\p{L}\d])/u.exec(text.slice(p.end))?.[0].length ?? 0;
  return { start: start - lead, end: p.end + rest };
}
/** "L’alarme du magasin de peinture est 7016": the number is of the lock, and the thing only says where that is. */
const isOfALock = (lead: string, between: string): boolean => {
  const own = lead.split(',').at(-1) ?? '';
  return (
    /\s(?:is|ist|es|est|è)\s*$/iu.test(between) &&
    /\s(?:of|for|at|by|von|vom|des|der|du|de|del|della|di)\s/iu.test(own) &&
    namesSecret(own)
  );
};

/** Whether what stands there has a name or a number of its own that lets nobody in. */
export function opensNothing(text: string, p: Place): boolean {
  if (isThingAt(text, p)) return true;
  const whole = wholeNumber(text, p);
  return (whole.start !== p.start || whole.end !== p.end) && isThingAt(text, whole);
}
function isThingAt(text: string, p: Place): boolean {
  const value = text.slice(p.start, p.end).replace(/[.,;:!?]+$/, '');
  const [lead, rest] = [clauseBefore(text, p.start), text.slice(p.end, p.end + 60)];
  if (NAME_OF_A_NETWORK.test(lead) && !namesSecret(lead)) return true;
  if (!hasDigit(value)) return A_SAYING.test(lead) && !tokens(text).some((t) => isPasswordWord(bare(t.text)));
  return THINGS.some(({ before, after, value: form, about, alone }) => {
    if (!form.test(value) || (about !== undefined && !about.test(text))) return false;
    if (alone === true && (namesSecret(text) || /(?<!\p{L})\p{L}*(?:code|pin)s?(?!\p{L})/iu.test(text)))
      return false;
    if (after !== undefined) return after.test(rest) && !namesSecret(lead) && !saysCode(lead);
    const m = before?.exec(lead);
    if (m === undefined || m === null) return false;
    const between = lead.slice(m.index);
    if (isOfALock(lead.slice(0, m.index), between)) return false;
    const isItsCode = /^(?:product|produkt|post|zip|postal|código postal|code postal|plz|sku)/iu.test(
      between,
    );
    return !namesSecret(between.replace(/^\S+/, '')) && (isItsCode || !saysCode(between));
  });
}

const THE = wordSet(
  'the a an my our das die den der dem ein eine einen mein meine meinen unser el la los las un una mi le les mon ma il lo',
);
/**
 * "…, connect the tablet", "…, valid until March 2027": beside a value that is known these are the rest of the sentence.
 * What the words before it lead on to ("the other one is feed the cat") can be a value.
 */
export function isBeside(text: string, p: Place, known: readonly Place[], list: readonly Token[]): boolean {
  if (!known.some((k) => k.end <= p.start)) return false;
  const value = text.slice(p.start, p.end);
  if (isMoment(value, text) || isInDate(text, p)) return true;
  if (hasDigit(value) || !/[,.;!?]\s*$/.test(text.slice(0, p.start))) return false;
  const own = list.filter((t) => t.start >= p.start && t.end <= p.end + 1).map((t) => bare(t.text));
  return own.length >= 3 && own.slice(1, 3).some((w) => THE.has(w));
}
