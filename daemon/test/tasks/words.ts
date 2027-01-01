import type { MessageBlock } from '@xinu/proto';
import type { Span } from '../../src/tasks/schema/types.ts';
import { draftOf } from '../../src/tasks/teach/draft.ts';
import { type Made, type Places, type Proposal, madeOf } from '../../src/tasks/teach/proposal.ts';
import { type Said, saidIn } from '../../src/tasks/teach/said.ts';

export const TASK_ID = `tsk-${'0'.repeat(26)}`;
export const NO_PLACES: Places = { siteOf: () => null };
export const typed = (text: string, id = 'msg_1'): Said =>
  saidIn(id, [{ type: 'text', text, inputKind: 'typed' }]);
export const blocks = (...b: unknown[]): MessageBlock[] => b as MessageBlock[];

/** What the owner said for the example of the drawn screens (S26). */
export const TRAVEL =
  'Whenever I ask for travel, look for award seats at Larkwing, fares on Farefinch, and cars at Rondo, Kestrel and ' +
  'Wayline. Compare them. Never book anything.';
/** What a careful writer answers to it. */
export const TRAVEL_WRITTEN: Proposal = {
  ...{ title: 'Trip search', when: 'Whenever I ask for travel', exact: false },
  inputs: [
    { name: 'place', type: 'place', required: true },
    { name: 'dates', type: 'days', required: true },
  ],
  sources: [
    { label: 'award seats at Larkwing', name: 'Larkwing' },
    { label: 'fares on Farefinch', name: 'Farefinch' },
    { label: 'cars at Rondo', name: 'Rondo' },
    { label: 'Kestrel' },
    { label: 'Wayline' },
  ],
  steps: [{ words: 'Compare them' }],
  rules: [{ words: 'Never book anything.' }],
  result: { form: 'comparison', fields: [] },
};
/** `whole`: where the statement stands. What nothing was made of there is kept as it was said. */
export const made = (
  said: readonly Said[],
  p: Proposal | null = null,
  places = NO_PLACES,
  whole?: readonly Span[],
): Made =>
  madeOf(p ?? draftOf(said, []), said, {
    ...{ id: TASK_ID, places, at: 0, taken: new Set<string>(), madeBy: 'owner' },
    ...(whole === undefined ? {} : { whole }),
  });
