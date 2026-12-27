import { linesOf } from './extract.ts';
import type { SourceItem } from './items.ts';
import { folded } from './values.ts';

// Whether a mail says that something does not take place any more. The word alone says nothing: nearly every booking has a
// line on what a cancellation would cost. Whoever finds none asks the owner, so in doubt it is no.

/** It has happened: `Your flight was cancelled`, `Status: storniert`. */
const STATE =
  /(?<!\p{L})(?:cancell?ed|called off|storniert|abgesagt|annulliert|annul[eé]e?s?|cancelad[oa]s?|anulad[oa]s?|annullat[oaie]|geannuleerd)(?!\p{L})/u;
/** A heading or a line that is about nothing else. */
const NOTICE =
  /^(?:subject: |betreff: )?(?:[\p{L}\p{N} ]{0,60}: ?)?(?:(?:your |ihre |su |votre |la tua |a sua |uw )?(?:(?:booking|flight|reservation|hotel|train|trip) )?(?:cancellation (?:confirm\p{L}*|notice)|confirmation of (?:your )?cancellation|cancellation of (?:your|flight|booking|reservation)|(?:buchungs)?(?:stornierungs|storno|annullierungs)bestätigung|bestätigung (?:der|ihrer) stornierung|stornierung (?:ihrer|ihres)|confirmaci[oó]n de (?:la |su )?(?:cancelaci[oó]n|anulaci[oó]n)|confirmation (?:de (?:l’|l')|d’|d')annulation|annulation de votre|conferma (?:di |della )?cancellazione|conferma (?:dell’|dell')annullamento|confirmaç[aã]o (?:de|do) cancelamento|annuleringsbevestiging|bevestiging (?:van )?(?:uw |de )?annulering))/u;
/** What could be, what is not, and what holds for everybody. */
const NOT_SO = new RegExp(
  [
    String.raw`(?<!\p{L})(?:if|unless|until|when|whenever|once|can|cannot|may|might|could|must|should|would|not|never|any|any\s?time`,
    'policy|policies|terms|conditions|rules?|insurance',
    'wenn|falls|sofern|soweit|kann|können|könnte|darf|dürfen|muss|müssen|nicht|kein(?:e|er|en|em)?|bedingungen',
    'si|puede|pueden|podr[aá]n?|pol[ií]tica|condiciones|peut|peuvent|pourra|pas|conditions|può|possono|non|condizioni',
    'pode|podem|poder[aá]|não|condiç[oõ]es|als (?:u|je|de)|kan|kunnen|niet|voorwaarden)' +
      String.raw`(?!\p{L})|can[’']t|n[’']t(?!\p{L})|(?<!\p{L})no (?:se )?(?:cancel|anul|puede)`,
    // `Cancelled bookings are paid back in ten days.`
    String.raw`(?<!\p{L})(?:cancell?ed|stornierte|canceladas?|annul[eé]es|annullate) (?:bookings|flights|tickets|reservations|orders|stays|reservas|vuelos)`,
  ].join('|'),
  'u',
);
/** The line in which a ticket names its state. */
const STATUS =
  /^(?:(?:booking|reservation|flight|ticket|trip) )?(?:status|buchungsstatus|estado|statut|stato|situação)(?!\p{L})/u;
/** So many lines are the title of a file. */
const TITLE_LINES = 3;

const says = (sentence: string): boolean =>
  (STATE.test(sentence) || NOTICE.test(sentence)) && !NOT_SO.test(sentence);

/** Each sentence by itself. A line that goes on in small letters belongs to the one before it. */
function sentencesOf(text: string): string[] {
  const lines: string[] = [];
  for (const line of linesOf(text).map((x) => x.trim())) {
    const before = lines.at(-1) ?? '';
    if (before !== '' && /^\p{Ll}/u.test(line) && !/[.!?:;]$/.test(before))
      lines[lines.length - 1] = `${before} ${line}`;
    else lines.push(line);
  }
  // `Bis zum 5. Mai` goes on after its day.
  return lines.flatMap((x) => folded(x).split(/(?<=[.!?;])(?<!(?<!\d)\d{1,2}\.)\s+/)).filter((x) => x !== '');
}

/** By the mail's own subject or words, or by the title or the status of a file that came with it. */
export function saysCancelled({
  own,
  text,
  files = [],
}: Pick<SourceItem, 'own' | 'text' | 'files'>): boolean {
  if (sentencesOf(own ?? text).some(says)) return true;
  return files.some((file) => {
    const lines = linesOf(file)
      .map(folded)
      .filter((x) => x !== '');
    return lines.some((line, i) => {
      if (i < TITLE_LINES) return says(line);
      const name = STATUS.exec(line)?.[0];
      if (name === undefined) return false;
      // A table puts the state itself on the next line.
      const state = line.slice(name.length);
      return says(/\p{L}/u.test(state) ? state : (lines[i + 1] ?? ''));
    });
  });
}
