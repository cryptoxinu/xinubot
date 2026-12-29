import type { Operation, OwnerPlaceView, PlaceAnswer, SignedOperation } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { PlacePermission } from '../place-permission.ts';
import type { PhonePlace } from '../place.ts';

export function mountPlace(place: PhonePlace, permission: PlacePermission): void {
  /** No mutation: what a mutation answers is kept, and where the owner is belongs in no table. */
  mount<RouteInput<PlaceAnswer>, object>('POST /place/answers', {
    handle(t, { body }, c) {
      place.answer(t, c.deviceId, body);
      return { status: 200, response: {} };
    },
  });
  mount<RouteInput, OwnerPlaceView>('GET /owner-place', {
    handle: (t) => ({ status: 200, response: permission.view(t) }),
  });
  mount<RouteInput<SignedOperation>, OwnerPlaceView>('PUT /owner-place', {
    handle(t, _q, { signed, deviceId, kind }) {
      if (signed?.kind !== 'owner_place')
        throw new XinuError('approval_mismatch', 'the signature is for something else');
      if (kind !== 'phone')
        throw new XinuError('policy_blocked', 'only the phone itself allows that it says where it is');
      permission.allow(t, deviceId);
      return { status: 200, response: permission.view(t) };
    },
  });
  mount<RouteInput<Operation>, OwnerPlaceView>('DELETE /owner-place', {
    handle(t, _q, { deviceId }) {
      permission.takeBack(t, deviceId);
      place.drop();
      return { status: 200, response: permission.view(t) };
    },
  });
}
