import type { NotesAnswer } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import type { MacNotes } from '../notes.ts';

/** No mutation: what a mutation answers is kept, and what stands in a note belongs in no table. */
export function mountNotes(notes: MacNotes): void {
  mount<RouteInput<NotesAnswer>, object>('POST /notes/answers', {
    handle(_, { body }, c) {
      notes.answer(c.deviceId, body);
      return { status: 200, response: {} };
    },
  });
}
