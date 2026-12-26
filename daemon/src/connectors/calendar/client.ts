import type { ApiParts } from '../shared/api-reader.ts';
import { ApiWriter } from '../shared/api-writer.ts';

/** Reads from the service of a calendar, and changes something there once for each action that was allowed. */
export class CalendarClient extends ApiWriter {
  constructor(o: ApiParts) {
    super(o, { service: 'the calendar service', thing: 'event', asker: 'calendar' });
  }
}
