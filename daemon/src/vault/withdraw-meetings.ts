import { type OfSpace, rewrite } from './withdraw-entry.ts';

/* Meetings without a value that is noticed late (R-545). A line keeps its number, so the notes still name the right place. */

export const OF_MEETINGS = {
  meetings: {
    columns: ['title', 'notes'],
    from: 'meetings x JOIN threads th ON th.id = x.thread_id',
    ...{ space: 'x.space', at: "ifnull(json_extract(x.notes, '$.at'), x.created_at)" },
    change: ({ t }, x, swaps) => void rewrite(t, 'meetings', x, ['title', 'notes'], swaps),
  },
  meeting_lines: {
    columns: ['text'],
    from: `meeting_lines x JOIN meetings m ON m.id = x.meeting_id JOIN threads th ON th.id = m.thread_id`,
    ...{ space: 'm.space', at: 'x.created_at' },
    change: ({ t }, x, swaps) => void rewrite(t, 'meeting_lines', x, ['text'], swaps),
  },
} as const satisfies Record<string, OfSpace>;
