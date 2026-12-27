import type { PlaceAnswer } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import type { PhonePlace } from '../place.ts';

/** No mutation: what a mutation answers is kept, and where the owner is belongs in no table. */
export function mountPlace(place: PhonePlace): void {
  mount<RouteInput<PlaceAnswer>, object>('POST /place/answers', {
    handle(_, { body }, c) {
      place.answer(c.deviceId, body);
      return { status: 200, response: {} };
    },
  });
}
