import type { ErrandFieldKind } from '@xinu/proto';
import { at, holds, isWhole, list, plainWords } from '../browser/write-words.ts';
import type { KnownAnswer } from '../trackers/answers.ts';
import { type SourceParts, questionOf, valueOf } from './sources.ts';
import type { KeptField, PlanLine } from './types.ts';

type Words = ReturnType<typeof list>;
interface Detail {
  /** The page's own standard words for it, `autocomplete`. */
  tokens: readonly string[];
  kinds: readonly ErrandFieldKind[];
  /** What the answer with it is called. */
  topics: Words;
  /** What stands on a field that asks for it, in four languages. */
  labels: Words;
}
const detail = (tokens: string, kinds: ErrandFieldKind[], topics: string, labels: string): Detail => ({
  ...{ tokens: tokens.split(' '), kinds, topics: list(topics), labels: list(labels) },
});
/** The details of a person that a page can ask for by a word of the standard, and nothing else (rule 8). */
const DETAILS: readonly Detail[] = [
  detail(
    'name',
    ['text'],
    'name, full name, my name, contact name',
    'name, full name, your name, vollstandiger name, vor und nachname, nom, nom complet, nombre, nombre completo',
  ),
  detail(
    'given-name',
    ['text'],
    'first name, given name, contact first name',
    'first name, given name, vorname, prenom, nombre',
  ),
  detail(
    'family-name',
    ['text'],
    'last name, family name, surname, contact last name',
    'last name, family name, surname, nachname, familienname, nom, nom de famille, apellido, apellidos',
  ),
  detail(
    'email',
    ['email', 'text'],
    'email, e mail, mail, email address, mail address, contact email',
    'email, e mail, mail, email address, e mail address, mail address, e mail adresse, email adresse, mail adresse, adresse e mail, adresse mail, courriel, correo, direccion de correo',
  ),
  detail(
    'tel tel-national',
    ['phone', 'text'],
    'phone, phone number, telephone, mobile, contact phone',
    'phone, telephone, mobile, tel, telefon, telefonnummer, handynummer, mobilnummer, telefono, portable, movil',
  ),
  detail(
    'organization',
    ['text'],
    'company, company name, organization, organisation, organization name, organisation name',
    'company, company name, organization, organisation, organization name, organisation name, firma, firmenname, name der firma, nom de l entreprise, nombre de la empresa, unternehmen, entreprise, societe, empresa, organizacion',
  ),
  detail(
    'url',
    ['url', 'text'],
    'website, web site, homepage, company website, url',
    'website, web site, homepage, url, company website, webseite, internetseite, site web, sitio web, pagina web',
  ),
  detail(
    'street-address address-line1',
    ['text', 'long_text'],
    'address, street, street address, postal address',
    'address, street, strasse, anschrift, adresse, direccion, calle, rue',
  ),
  detail(
    'postal-code',
    ['text', 'number'],
    'postal code, postcode, zip, zip code',
    'postal code, postcode, zip, plz, postleitzahl, code postal, codigo postal',
  ),
  detail(
    'address-level2',
    ['text'],
    'city, town',
    'city, town, stadt, ort, wohnort, ville, ciudad, localidad',
  ),
  detail(
    'country country-name',
    ['text', 'choice'],
    'country',
    'country, land, pays, pais',
  ),
];
const topicOf = (a: KnownAnswer): string[] => plainWords(a.topic.replace(/[._]/g, ' ')) ?? [];

/** The one approved answer that is this detail. Two of them are none: only the owner can say which. */
function answerFor(d: Detail, all: readonly KnownAnswer[]): KnownAnswer | null {
  const mine = all.filter((a) => isWhole(d.topics, topicOf(a)));
  return mine.length === 1 ? (mine[0] ?? null) : null;
}
/** The longest words of this detail that stand in the label. */
function longest(d: Detail, label: readonly string[]): string {
  const found = d.labels.filter((p) => label.some((_, i) => at(p, label, i))).map((p) => p.join(' '));
  return found.reduce((a, b) => (b.split(' ').length > a.split(' ').length ? b : a), found[0] ?? '');
}
/** "Company name" asks for no name of a person: the longest words count, and of two that are as long neither. */
function asksFor(d: Detail, label: readonly string[]): boolean {
  const mine = longest(d, label);
  const size = (s: string): number => s.split(' ').length;
  return (
    mine !== '' &&
    DETAILS.map((x) => longest(x, label)).every((x) => x === '' || x === mine || size(x) < size(mine))
  );
}
/** The label names something else that the owner has an answer for, so the page's own word for the field is not believed. */
function namesAnother(label: readonly string[], mine: KnownAnswer, all: readonly KnownAnswer[]): boolean {
  return all.some((a) => {
    const topic = topicOf(a);
    return a.topic !== mine.topic && topic.length > 0 && holds([topic], label);
  });
}

/** This answer, for this field. */
export const lineFrom = (f: KeptField, a: KnownAnswer): PlanLine => {
  const { recordId: record, rev } = a.ref;
  return {
    field: f.id,
    source:
      a.kind === 'figure'
        ? { kind: 'figure', record, metric: a.metric, unit: a.unit, period: a.period, rev }
        : { kind: 'answer', record, topic: a.topic, variant: a.variant, rev },
  };
};

function byDetail(all: readonly KnownAnswer[], f: KeptField): KnownAnswer | null {
  // `section-a shipping email`: the last word is what it is.
  const token = (f.token ?? '').toLowerCase().split(/\s+/).at(-1) ?? '';
  const d = DETAILS.find((x) => x.tokens.includes(token) && x.kinds.includes(f.kind));
  const words = plainWords(f.label);
  if (d === undefined || words === null || !asksFor(d, words)) return null;
  const mine = answerFor(d, all);
  return mine === null || mine.kind === 'figure' || namesAnother(words, mine, all) ? null : mine;
}

function planned(p: SourceParts, f: KeptField): { line: PlanLine; held: boolean } | null {
  if (f.consent !== undefined) return null;
  const all = p.answers.approved(p.r, p.space);
  const paired = p.answers.paired(p.r, p.space, questionOf(f));
  const a = paired === null ? byDetail(all, f) : all.find((x) => x.ref.recordId === paired.recordId);
  if (a == null) return null;
  const line = lineFrom(f, a);
  const v = valueOf(p, f, line);
  return 'why' in v ? null : { line, held: v.held };
}
/**
 * The one line that a field may get without the owner having seen it there (rule 8): by a question that they have signed
 * this very answer for, or as a detail of theirs that the page asks for by its standard word. Never what is held (rule 9).
 */
export function knownLine(p: SourceParts, f: KeptField): PlanLine | null {
  const x = planned(p, f);
  return x === null || x.held ? null : x.line;
}
/** What a sheet that the owner is to read may propose for a field. */
export const proposedLine = (p: SourceParts, f: KeptField): PlanLine | null => planned(p, f)?.line ?? null;
