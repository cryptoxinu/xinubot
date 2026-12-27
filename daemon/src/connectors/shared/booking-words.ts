import { namesSomeDay } from '../../memory/days-said.ts';

const WORDS = [
  ...['book(?:ing|ed)', 'reserv(?:ation|ed|ierung|a|ación|ação)', 'réservation', 'prenotazione', 'boeking'],
  ...['itinerary', 'e-?tickets?', 'boarding', 'check-?in', 'flights?', 'hotel', 'your (?:stay|trip|rental)'],
  ...[
    'car (?:hire|rental)',
    'rental car',
    'buchung(?:s\\p{L}*)?',
    'reise(?:plan|bestätigung)',
    'flug',
    'mietwagen',
  ],
  ...['vuelo', 'vol', 'voo', 'volo', 'vlucht', 'viaje', 'voyage', 'viagem', 'viaggio'],
];
const IS_BOOKING = new RegExp(`(?<!\\p{L})(?:${WORDS.join('|')})(?!\\p{L})`, 'iu');

/**
 * Whether a mail may be about something that was booked: a word of that in its subject, and a day in its text (L24, rule 16).
 * `hasFile`: the day can stand in a file that came with it, which nobody has opened yet.
 */
export const maybeBooking = (subject: string, text: string, hasFile = false): boolean =>
  IS_BOOKING.test(subject.normalize('NFKC')) && (hasFile || namesSomeDay(text));
