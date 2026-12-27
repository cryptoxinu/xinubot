import { confirmedAudience } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import type { GateInput, GateOutput } from '../scheduler/registries.ts';
import { PIPELINE, contactsIn, reaches, settleContacts } from './contact.ts';
import { noteContact } from './contact-times.ts';
import { type GateParts, listGate } from './listed.ts';
import { findCollection } from './rows.ts';

export const PARTICIPANT_GATE = 'pipeline.participant';
/** The audience of the owner's people that makes somebody an investor. */
const INVESTOR = 'investor';

/** Who of these people is an investor: a contact of the pipeline, or somebody of whom the owner has said so. */
export function investorsOf(r: Reader, space: string): (handle: string) => boolean {
  const c = findCollection(r, space, PIPELINE);
  const known = c === null ? [] : contactsIn(r, c);
  return (handle) =>
    known.some(({ own }) => reaches(own, handle)) || confirmedAudience(r, space, handle) === INVESTOR;
}

/**
 * The check before the pipeline is filled (rule 16). Code notes when somebody was last heard from, and only a mail or a
 * meeting with an investor that was not read before wakes a run.
 */
export const participantGate = (p: GateParts): ((i: GateInput) => Promise<GateOutput>) =>
  listGate(p, {
    ...{ collection: PIPELINE, extractor: PIPELINE, kinds: ['message', 'calendar'] },
    isFor: 'new mails and for meetings',
    title: 'These came from investors, or were meetings with them:',
    note(t, space, heard, now) {
      for (const x of heard) noteContact(t, { ...x, space, now });
      settleContacts(t, { store: p.records(), now }, space);
    },
    wants(r, space) {
      const isInvestor = investorsOf(r, space);
      return (x) => x.handles.some(isInvestor);
    },
  });
