import { domainOf } from '../connectors/shared/handles.ts';
import type { GateInput, GateOutput } from '../scheduler/registries.ts';
import { TRIPS, registrable } from './domains.ts';
import { type GateParts, listGate } from './listed.ts';
import { findCollection } from './rows.ts';

export const BOOKING_GATE = 'booking.candidate';
export const BOOKING = 'booking';

/**
 * The check before the trips are filled (rule 16). Only a mail whose sender is proved wakes a run, and only when they are on
 * the owner's list of those who book, or when a word of a booking stands in the subject and a day in the text.
 */
export const bookingGate = (p: GateParts): ((i: GateInput) => Promise<GateOutput>) =>
  listGate(p, {
    ...{ collection: TRIPS, extractor: BOOKING, kinds: ['message'], isFor: 'new mails' },
    title: 'These mails may be about something that was booked for a journey:',
    wants(r, space) {
      const listed = findCollection(r, space, TRIPS)?.schema.booking_domains ?? [];
      const own = new Set(listed.map((x) => registrable(x)));
      return ({ handles: [from = ''], event }) => {
        const domain = registrable(domainOf(from));
        return event['booking'] === true || (domain !== null && own.has(domain));
      };
    },
  });
