import type {
  Json,
  MeetingAnswer,
  MeetingEnd,
  MeetingLines,
  MeetingLinesAnswer,
  MeetingPage,
  MeetingStart,
  MeetingsPage,
  MeetingsQuery,
} from '@xinu/proto';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { linesOf } from './rows.ts';
import type { Done, Meetings } from './service.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The meetings of the owner (W8): begun, written down and ended by their Mac, and read on every device. */
export function mountMeetings(meetings: Meetings): void {
  mount<RouteInput<unknown, MeetingsQuery>, MeetingsPage>('GET /meetings', {
    handle: (t, { query }, c) => ok(meetings.list(t, c.deviceId, query)),
  });
  mount<RouteInput, MeetingPage>('GET /meetings/{id}', {
    handle(t, { params }, c) {
      const meeting = meetings.record(t, params['id'] ?? '', c.deviceId);
      return ok({ meeting, transcript: linesOf(t, meeting.id) });
    },
  });

  // Kept of the answer: ids alone. What the meeting is called is read when somebody asks.
  const changes = {
    after: (r: Done) => meetings.tell(r),
    present: (t: Tx, { id }: Done, c: CallContext): Json =>
      ({ meeting: meetings.record(t, id, c.deviceId) }) satisfies MeetingAnswer as unknown as Json,
  };
  mount<RouteInput<MeetingStart>, Done>('POST /meetings', {
    handle: (t, { body }, c) => ({ status: 201, response: meetings.start(t, body, c.deviceId) }),
    ...changes,
  });
  mount<RouteInput<MeetingEnd>, Done>('POST /meetings/{id}/end', {
    handle: (t, { params, body }, c) =>
      ok(meetings.end(t, params['id'] ?? '', { at: body.endedAt, deviceId: c.deviceId })),
    ...changes,
  });
  mount<RouteInput<MeetingLines>, MeetingLinesAnswer>('POST /meetings/{id}/lines', {
    handle: (t, { params, body }, c) => ok(meetings.heard(t, params['id'] ?? '', body.lines, c.deviceId)),
  });
}
