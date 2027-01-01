import type { MeetingSaid } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import type { LiveMeetings } from '../meetings.ts';

/** The answer of a Mac to `meeting.asked`. The meetings themselves are served by their own part. */
export function mountMeetingAnswers(meetings: LiveMeetings): void {
  mount<RouteInput<MeetingSaid>, object>('POST /meetings/answers', {
    handle(_, { body }, c) {
      meetings.answer(c.deviceId, body);
      return { status: 200, response: {} };
    },
  });
}
