import { PREDICATES } from '../predicates.ts';
import { placeIn } from './evidence.ts';

/** Words for people: family, colleagues and what somebody works as. */
const PEOPLE = new Set([
  ...PREDICATES.flatMap((p) => {
    if (p.slug === 'role') return [...p.meant];
    const isOne = ['spouse', 'child', 'parent', 'sibling', 'reports_to', 'works_with', 'doctor'].includes(
      p.slug,
    );
    return isOne ? [p.slug, ...p.words].filter((w) => !/[ _]/.test(w)) : [];
  }),
  ...`cousin friend girlfriend boyfriend fiancé fiancée ex neighbour neighbor uncle aunt auntie nephew niece grandmother
  grandfather grandma grandpa granny gran nan grandson granddaughter grandchild stepmother stepfather stepson
  stepdaughter godmother godfather twin baby toddler boy girl man woman guy lady mate buddy flatmate roommate housemate
  classmate teammate guest visitor client customer volunteer helper intern apprentice coach referee captain goalkeeper
  goalie player planner cook
  schwester schwestern bruder brüder mutter mama vater papa eltern oma opa großmutter großvater tante onkel cousine vetter
  nichte neffe tochter töchter sohn söhne kind kinder enkel enkelin frau mann freund freunde freundin freundinnen
  verlobter verlobte nachbar nachbarn nachbarin kollege kollegen kollegin kolleginnen chef chefin geschwister schwager
  schwägerin schwiegermutter schwiegervater partnerin mitbewohner mitbewohnerin arzt ärztin zahnarzt zahnärztin trainerin
  schiedsrichter babysitterin gast gäste kunde kundin`.split(/\s+/),
]);
const isOfPeople = (w: string): boolean =>
  PEOPLE.has(w.toLowerCase()) || PEOPLE.has(w.toLowerCase().replace(/s$/, ''));

/** Words for what is planned or held, and can be called off. */
const EVENTS =
  /^(?:(?:project|event|party|wedding|concert|dinner|lunch|breakfast|brunch|meeting|trip|tour|flight|match|game|tournament|training|practice|class|course|workshop|seminar|webinar|conference|festival|launch|release|offsite|retreat|marathon|race|show|exhibition|ceremony|gig|rehearsal|lesson|session|appointment|visit|barbecue|bbq|picnic|holiday|campaign|operation|mission|funeral|christening|reunion|sale|auction|evento|proyecto|projet|progetto|fiesta|boda|concierto|mariage|matrimonio|concerto)s?|\p{L}*(?:projekt|konzert|hochzeit|feier|fest|treffen|sitzung|besprechung|konferenz|ausflug|reise|flug|spiel|turnier|training|kurs|seminar|termin|besuch|urlaub|veranstaltung|vorstellung|ausstellung|probe|party|rennen)(?:e?s|en|e)?)$/iu;
/** Somebody who is called after an event: "the wedding planner". */
const AGENT = /^\p{Ll}+(?:er|or|ist|man|woman|person)$/u;

const DETERMINER =
  /^(?:the|an?|der|die|das|el|la|los|las|le|les|il|lo|het|de|my|our|his|her|their|mein\p{L}*|unser\p{L}*|seine?|ihre?)\s+/iu;
const POSSESSOR = /^.*(?:['’]s|s['’])\s+(?=\p{L})/u;
/** "The wedding of my sister", "die Hochzeit meiner Schwester": who it is of does not say what it is. */
const OF_SOMETHING =
  /\s+(?:of|from|with|for|in|at|on|von|vom|mit|für|bei|der|des|meine[rs]|unsere[rs]|seine[rs]|ihre[rs]|del?|du|con|avec)\s.*$/iu;
const AS_A_THING = /(?<!\p{L})(?:the|this|das|dieses)\s+$/iu;

/**
 * Whether the subject of a row is somebody, by its head noun: "my sister" is, and "my sister's wedding" is not. A name
 * alone can be of either. Then it is somebody, for that ends nothing, unless the words have "the" before it.
 */
export function isPerson(subject: string, words: string): boolean {
  const own = subject.trim();
  const noun = own.replace(POSSESSOR, '').replace(DETERMINER, '');
  const names = noun.replace(OF_SOMETHING, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const head = names.at(-1) ?? '';
  if (EVENTS.test(head)) return false;
  const isName = (w: string): boolean => /^\p{Lu}/u.test(w);
  // "My sister Lena", and not "the sister company".
  if (names.some((w, n) => isOfPeople(w) && names.slice(n + 1).every(isName))) return true;
  if (names.some((w) => EVENTS.test(w))) return AGENT.test(head);
  if (noun !== own || !isName(own)) return false;
  return !AS_A_THING.test(words.slice(0, placeIn(words, own)?.start ?? 0));
}
