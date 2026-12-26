import type {
  EntitiesQuery,
  EntityMergeRequest,
  EntitySplitRequest,
  EntityVoiceRequest,
  JsonObject,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type People, type Person, handleFrom, othersOf } from '../../memory/people.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';

export interface EntityRoutes {
  people: () => People;
  /** Whether there is such a voice for this space. Null while the voices are switched off. */
  hasVoice: (t: Tx, space: string, voice: string) => boolean | null;
}
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const idOf = (q: RouteInput): string => q.params['id'] ?? '';
const shown = (p: Person): JsonObject => ({
  ...{ entityId: p.entityId, kind: 'person', name: p.name, audience: p.audience },
  ...{ audienceConfirmed: p.audienceConfirmed, voicePin: p.voicePin },
  handles: p.handles.map(({ kind, value, accountId }) => ({
    ...{ kind, value },
    ...(accountId === undefined ? {} : { accountId }),
  })),
});

/** The people, organisations and places of a space, and what only the owner may say of them (rules 19 to 22). */
export function mountEntities(o: EntityRoutes): void {
  mount<RouteInput<unknown, EntitiesQuery>, JsonObject>('GET /entities', {
    handle(t, { query: { space, q = '' } }) {
      const found = o.people().find(t, { space }, q);
      const people = q.trim() === '' ? o.people().all(t, { space }) : found;
      const words = q.trim().toLowerCase();
      const others = othersOf(t, space).filter((x) => (x['name'] as string).toLowerCase().includes(words));
      return ok({ people: people.map(shown), others });
    },
  });
  mount<RouteInput<EntityMergeRequest>, JsonObject>('POST /entities/{id}/merge', {
    handle(t, q) {
      if (idOf(q) === q.body.from)
        throw new XinuError('invalid_argument', 'these are the same already', { field: 'from' });
      return ok(shown(o.people().merge(t, idOf(q), q.body.from, 'owner')));
    },
  });
  mount<RouteInput<EntitySplitRequest>, JsonObject>('POST /entities/{id}/split', {
    handle: (t, q) => ok(shown(o.people().split(t, idOf(q), q.body.handles.map(handleFrom)))),
  });
  mount<RouteInput<EntityVoiceRequest>, JsonObject>('POST /entities/{id}/voice', {
    handle(t, q) {
      const { voice } = q.body;
      const space = o.people().spaceOf(t, idOf(q));
      if (voice !== null && o.hasVoice(t, space, voice) !== true)
        throw new XinuError('invalid_argument', 'there is no such voice in this space', { field: 'voice' });
      return ok(shown(o.people().pinVoice(t, idOf(q), voice)));
    },
  });
}
