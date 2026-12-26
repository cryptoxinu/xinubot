import type { Act, TaskSource } from '../schema/types.ts';
import { COMMA } from './words.ts';

export const ACTS: readonly [RegExp, Act][] = [
  [/(?<!\p{L})(?:book|reserve|buche|buchen|reservar?)(?:ing|s)?(?!\p{L})/iu, 'book'],
  [/(?<!\p{L})(?:buy|purchase|order|pay|kaufen?|bestellen?|comprar?)(?:ing|s)?(?!\p{L})/iu, 'buy'],
  [/(?<!\p{L})(?:send|mail|message|write to|schicken?|senden?|enviar?)(?:ing|s)?(?!\p{L})/iu, 'send'],
  [/(?<!\p{L})(?:submit|absenden)(?:ting|s)?(?!\p{L})/iu, 'submit'],
  [/(?<!\p{L})(?:delete|remove files|löschen?|borrar?)(?:ing|s)?(?!\p{L})/iu, 'delete'],
];
export const SENTENCE = /[;!?\n]|\.(?!\d)/u;

/** One of these words, or groups of words, as a whole. */
const word = (forms: string): string => String.raw`(?:(?<!\p{L})(?:${forms})(?!\p{L}))`;
/** Any number of them, with what may stand between. */
const many = (...forms: string[]): string => String.raw`(?:[\s:"'’–-]|${forms.join('|')})*`;

const ACT = `(?:${ACTS.map(([form]) => form.source).join('|')})`;
const BAN = word(
  String.raw`under no circumstances|in no case|auf keinen fall|never|(?:do not|don['’]?t)(?! (?:have|need) to(?!\p{L}))|must not|mustn['’]t|should not|shouldn['’]t|may not|nothing|no|without|avoid|nie|niemals|nichts|nicht|kein\p{L}*|ohne|nunca`,
);
/** After a verb: "book nothing", "buche im Juli nichts". */
const BAN_AFTER = word(String.raw`nothing|no|nie|niemals|nichts|nicht|kein\p{L}*|nunca`);
/** Words that say that everything is meant, or that say nothing of what is meant. */
const ALL = word(
  String.raw`anything|everything|for anything|(?:to |for )?(?:anyone|anybody)|for (?:me|us)|at all|ever|again|any ?more|please|thanks|thank you|(?:on|in) (?:my|our) (?:behalf|name)|for any reason|at any time|(?:under|in) any (?:circumstances?|case)|no matter what|whatever happens|(?:irgend)?etwas|irgendwas|was|nichts|überhaupt|jemals|mehr|für (?:mich|uns)|(?:an )?(?:irgend)?jemande[mn]|bitte|nada`,
);
/** Words between "never" and the verb. */
const MID = word(
  'even|just|simply|really|actually|want|you|to|try to|be|allowed|start|go|make|place|do|an?|any|something|einfach',
);
/** Words before a ban that make it no narrower. */
const OPENS = word(
  'you|must|should|also|and|then|so|but|aber|i|always|important|note|remember|rule|wichtig|regel|from (?:now|today|here) on|in (?:the )?future|in general|generally|as a rule|ab (?:jetzt|sofort|heute)|generell|bitte|please|auch',
);
const OR = word('or|nor|oder|o');
/** "Send me the list": what goes to the owner is no act that a rule is about. */
const TO_OWNER = String.raw`(?! (?:me|us|mir|uns)(?!\p{L}))`;

/** "Never book or buy anything", "book nothing". What stands before it is looked at by itself. */
const WHOLE_ACT = new RegExp(
  `(?:${BAN}${many(ALL, MID)}(?<act>${ACT})(?:${many()}${OR}${many(ALL, MID)}${ACT})*|(?<first>${ACT})${many(ALL, MID)}${BAN_AFTER})${many(ALL)}$`,
  'iu',
);
/** Whether a ban is on an act at all. "Never forget to book", "never use Hertz when you book" and "never change the order" are none. */
const OF_ACT = new RegExp(
  String.raw`${BAN}(?:\s+(?!${word('when|whenever|if|that|which|who|until|before|after|unless|while|need|forget|fail|hesitate|only|wenn|falls|dass|vergiss|vergessen')})[^\s]+){0,6}?\s+(?<!(?<!\p{L})(?:the|my|your|our|this|that|particular|exact) )(?<act>${ACT})` +
    String.raw`|(?<first>${ACT})(?:${many(ALL, MID)}${BAN_AFTER}|(?:\s+[^\s]+){0,4}?\s+${word(String.raw`nie|niemals|nichts|nicht|kein\p{L}*`)})`,
  'iu',
);
/** "Without booking fees" bans no booking. */
const FEES =
  /(?<!\p{L})(?:booking|order|purchase|payment) (?:fees?|costs?|charges?|codes?|numbers?|links?)(?!\p{L})/giu;

/** What stands for the name of a place while a sentence is read. It is no letter, so a name narrows nothing. */
const SIGN = '□';
/** Behind the sign, one letter of no alphabet for each place: which of them are named. */
const FIRST = 0xe000;
const PLACE = `${SIGN}[\\ue000-\\uefff]*`;
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const AT = /^.*\s(?:at|on|from|in|with|via|through|bei|auf|en|chez|sur)\s+(?=\p{Lu}|\p{N})/u;
type Named = Pick<TaskSource, 'label' | 'origin'>;
/** What a place may be called: "cars at Rondo", "Rondo" and "rondo.example". */
const namesOf = ({ label, origin }: Named): string[] => [
  ...new Set([label, label.replace(AT, ''), ...(origin === undefined ? [] : [new URL(origin).host])]),
];
/** The words with a sign for each place that they name. */
function signed(words: string, sites: readonly Named[], signOf: (sites: number[]) => string): string {
  const by = Map.groupBy(
    sites.flatMap((s, i) => namesOf(s).map((name) => ({ name: name.toLowerCase(), i }))),
    ({ name }) => name,
  );
  return [...by]
    .toSorted(([a], [b]) => b.length - a.length)
    .reduce(
      (w, [name, of]) => w.replaceAll(new RegExp(escaped(name), 'giu'), () => signOf(of.map(({ i }) => i))),
      words,
    );
}
export const nameless = (words: string, sources: readonly Named[]): string =>
  signed(words, sources, () => SIGN);
const signFor = (sites: readonly number[]): string =>
  `${SIGN}${String.fromCodePoint(...sites.map((i) => FIRST + i))}`;
/** The same, with a mark of which place it is. Several in a row are read as one. */
function marked(words: string, sites: readonly Named[]): string {
  const row = new RegExp(
    `${PLACE}(?:(?:\\s*,)?\\s*(?:${word('and|or|nor|und|oder|o|y')}\\s*)?${PLACE})+`,
    'giu',
  );
  return signed(words, sites, signFor).replaceAll(row, (all) => signFor(idsIn(all)));
}
const idsIn = (text: string): number[] =>
  [...text].flatMap((c) => {
    const at = (c.codePointAt(0) ?? 0) - FIRST;
    return at >= 0 && at < 0x1000 ? [at] : [];
  });
const LOOK = word(
  'us(?:e|ing)|look(?:ing)?(?: at)?|go(?:ing)?(?: to)?|visit(?:ing)?|open(?:ing)?|check(?:ing)?|search(?:ing)?|try|take|include|show|the|on|at|to|from|with|nimm|nutze|schau|bei|auf',
);
const SITE = word('site|website|page|seite');
const WHOLE_SITE = new RegExp(`${BAN}${many(ALL, MID, LOOK)}${PLACE}${many(ALL, SITE)}$`, 'iu');
/** The ban comes first, or the part begins with the place: "compare Kestrel without …" bans something else. */
const OF_SITE = new RegExp(`${BAN}.*${PLACE}|^(?:${LOOK} )*${PLACE}.*${BAN}`, 'iu');
const ONLY = word('only|just|solely|exclusively|nothing but|nur|ausschließlich');
const PLACES = `${PLACE}(?:(?:[\\s,]|${word('and|or|und|oder')})*${PLACE})*`;
const ONLY_SITES = new RegExp(
  `^${many(OPENS, ALL)}(?:${ONLY}${many(LOOK)}${PLACES}|${many(LOOK)}${PLACES}${many(SITE)}${ONLY}|${LOOK}${many(LOOK)}${ONLY}${many(LOOK)}${PLACES})${many(ALL, SITE)}$`,
  'iu',
);
export const saysOnly = (words: string): boolean => new RegExp(ONLY, 'iu').test(words);
/** "Only use Kestrel", and nothing that says when, where or for what. */
export const isOnlySites = (words: string, sources: readonly TaskSource[]): boolean =>
  ONLY_SITES.test(tidy(nameless(words, sources)));

const tidy = (s: string): string =>
  s
    .replace(/\s+/gu, ' ')
    .replace(/[\s.!]+$/u, '')
    .trim();
const PART = new RegExp(
  String.raw`${COMMA}|(?<!\p{L})(?:and|und)(?!\p{L})|(?<!\p{L})(?=(?:but|aber|unless|except|außer)(?!\p{L}))`,
  'iu',
);
/** "In July, never book": a part before a ban that says when, where or for what it holds. */
const LEADS = new RegExp(
  `^${word('in|on|at|near|during|until|till|before|after|while|since|for|with|from|if|when|whenever|im|am|bis|vor|nach|während|seit|wenn|falls|bei|für|mit')}`,
  'iu',
);
/** "Never book, unless it is Kestrel", "never book anything but trains". "But show me the fares" says something else. */
const EXCEPTS = new RegExp(
  `^(?:${word('unless|except|außer|es sei denn|other than|apart from|besides')}` +
    `|${word('but|aber')} (?!${word(String.raw`show|compare|tell|look|list|find|give|always|do|let|keep|check|send|collect|gather|search|pick|prepare|warn|zeig\p{L}*|such\p{L}*|vergleich\p{L}*|sag\p{L}*`)})` +
    `|(?:${word('only|nur|not|nicht|you may|you can')} )*${word('in|on|at|for|during|until|till|before|after|while|since|if|when|im|am|bei|für|bis|während|wenn|falls')})`,
  'iu',
);
/** "When I ask for travel" only says when the task is meant. "When I ask for a hotel in Paris" says more. */
const MEANT = new RegExp(
  `^${word('when|whenever|if|wenn')} ${word('I|we|ich|wir')} ${word('ask|say|want|need|plan|frage|sage|suche|brauche')}` +
    `(?!.*(?:${word('in|on|at|near|during|im|am|bei|nach')}|${word('(?:trips?|flights?|travel|fly|trains?) (?:to|from)')}))`,
  'iu',
);
const OPENING = new RegExp(`^${many(OPENS, ALL)}$`, 'iu');
const NOTHING_MORE = new RegExp(`^${many(ALL)}$`, 'iu');
const isWide = (before: string): boolean => OPENING.test(before) || MEANT.test(before);

/** The parts of a sentence. "Never book, buy or send anything" is one of them. */
function partsOf(sentence: string): string[] {
  const ends = new RegExp(`${ACT}$`, 'iu');
  const goesOn = new RegExp(`^(?:${OR} )?${ACT}${TO_OWNER}`, 'iu');
  return sentence
    .split(PART)
    .map(tidy)
    .filter((p) => /[\p{L}\d□]/u.test(p))
    .reduce<string[]>((all, p) => {
      const last = all.at(-1);
      if (last === undefined || !new RegExp(BAN, 'iu').test(last) || !ends.test(last) || !goesOn.test(p))
        return [...all, p];
      return [...all.slice(0, -1), `${last} or ${p.replace(new RegExp(`^${OR} `, 'iu'), '')}`];
    }, []);
}
/** Whether all of a ban is said in this part, with nothing around it that says when, where or for what it holds. */
function standsAlone(parts: readonly string[], i: number, found: RegExpExecArray): boolean {
  const own = (parts[i] ?? '').slice(0, found.index).trim();
  // "Compare them in Paris without booking" bans every booking.
  if (!/^(?:without|ohne)/iu.test(found[0]) && !isWide(own)) return false;
  const lead = parts[i - 1];
  if (lead !== undefined && LEADS.test(lead) && !isWide(lead)) return false;
  const next = parts.slice(i + 1).find((p) => !NOTHING_MORE.test(p));
  return next === undefined || !EXCEPTS.test(next);
}

/** For a reader of its own: one of the words that refuse. */
export const NO = BAN;
/** Whether some words refuse anything. */
export const saysNo = (words: string): boolean => new RegExp(BAN, 'iu').test(words);

/** "Do it in exactly this order" orders nothing. */
const SEQUENCE =
  /(?<!\p{L})in (?:(?:exactly|precisely|strictly|this|that|the|exact|same|right|given|following) ){0,4}order(?!\p{L})/giu;
/** The acts that some words name, in the order of the list. */
export const actsNamed = (words: string): Act[] => {
  const said = words.replace(FEES, ' ').replace(SEQUENCE, ' ');
  return ACTS.filter(([form]) => new RegExp(form.source + TO_OWNER, 'iu').test(said)).map(([, act]) => act);
};
export const inOrder = (acts: readonly Act[]): Act[] =>
  ACTS.map(([, act]) => act).filter((act) => acts.includes(act));

export interface ActBan {
  acts: Act[];
  /** Code has read that everything is meant. Any other ban asks first. */
  isWhole: boolean;
}
/** "Or pay", after the first act of a ban. */
const NEXT_ACT = new RegExp(`${OR}${many(ALL, MID)}(?<act>${ACT})${TO_OWNER}`, 'giu');
const STARTS = new RegExp(`^(?<act>${ACT})${TO_OWNER}`, 'iu');
/** "Delete anything or submit anything", behind a ban that means everything. */
const WHOLE_LIST = new RegExp(`^${ACT}${many(ALL)}(?:${OR}${many(ALL, MID)}${ACT}${many(ALL)})*$`, 'iu');
const actOf = (said: string | undefined): Act[] => {
  const act = ACTS.find(([form]) => form.test(said ?? ''))?.[1];
  return act === undefined ? [] : [act];
};
/** The bans on acts in the words of a rule, each with all that it names. */
export function actBansIn(words: string): ActBan[] {
  return words
    .replace(FEES, ' ')
    .split(SENTENCE)
    .flatMap((sentence) => {
      const parts = partsOf(sentence);
      let last: ActBan | null = null;
      return parts.flatMap((part, i): ActBan[] => {
        const nexts = [...part.matchAll(NEXT_ACT)].flatMap((m) => actOf(m.groups?.['act']));
        const whole = WHOLE_ACT.exec(part);
        const found = whole ?? OF_ACT.exec(part);
        if (found !== null) {
          const first = actOf(found.groups?.['act'] ?? found.groups?.['first']);
          last =
            whole === null
              ? { acts: inOrder([...first, ...nexts]), isWhole: false }
              : { acts: actsNamed(whole[0]), isWhole: standsAlone(parts, i, whole) };
          return [last];
        }
        // "Never book hotels, buy wine or send mails": a list ends with an "or".
        const goesOn = last !== null && nexts.length > 0 ? STARTS.exec(part) : null;
        const isWhole = last?.isWhole === true && WHOLE_LIST.test(part);
        last =
          goesOn === null ? null : { acts: inOrder([...actOf(goesOn.groups?.['act']), ...nexts]), isWhole };
        return last === null ? [] : [last];
      });
    });
}
/** The acts that some words forbid for good, and those that they forbid now and then. */
export function bannedActs(words: string): { never: Act[]; narrow: Act[] } {
  const bans = actBansIn(words);
  const never = inOrder(bans.flatMap((b) => (b.isWhole ? b.acts : [])));
  return { never, narrow: inOrder(bans.flatMap((b) => b.acts)).filter((act) => !never.includes(act)) };
}

/** The bans on places of the task, each with its place in the list. What bans an act there bans no place. */
export function siteBansIn(words: string, sites: readonly Named[]): { site: number; isWhole: boolean }[] {
  const bans = marked(words, sites)
    .split(SENTENCE)
    .flatMap((sentence) => {
      const parts = partsOf(sentence);
      return parts.flatMap((part, i) => {
        const found = OF_SITE.exec(part);
        if (found === null || WHOLE_ACT.test(part) || OF_ACT.test(part)) return [];
        const whole = WHOLE_SITE.exec(part);
        const isWhole = whole !== null && standsAlone(parts, i, whole);
        const after = idsIn(part.slice(new RegExp(BAN, 'iu').exec(part)?.index ?? 0));
        return (after.length > 0 ? after : idsIn(part)).map((site) => ({ site, isWhole }));
      });
    });
  return sites.flatMap((_, site) => {
    const of = bans.filter((b) => b.site === site);
    return of.length === 0 ? [] : [{ site, isWhole: of.some((b) => b.isWhole) }];
  });
}
