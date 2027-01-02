import type {
  EntitiesAnswer,
  EntitiesQuery,
  EntityMergeRequest,
  EntityPart,
  EntityParts,
  EntityPartsQuery,
  EntityPerson,
  EntitySeen,
  EntitySplitRequest,
  EntityVoiceRequest,
  Json,
} from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { namesOf } from '../../memory/people-names.ts';
import { type People, type Person, type PersonPart, handleFrom, othersOf } from '../../memory/people.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';

export interface EntityRoutes {
  people: () => People;
  /** Whether there is such a voice for this space. Null while the voices are switched off. */
  hasVoice: (t: Tx, space: string, voice: string) => boolean | null;
}
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const idOf = (q: RouteInput): string => q.params['id'] ?? '';
const fieldsOf = (p: PersonPart): Omit<EntityPart, 'entityId'> => ({
  ...{ name: p.name, audience: p.audience, audienceConfirmed: p.audienceConfirmed, voicePin: p.voicePin },
  handles: p.handles.map(({ kind, value, accountId, old, source }) => ({
    ...{ kind, value },
    ...(accountId === undefined ? {} : { accountId }),
    ...(source === undefined ? {} : { from: source }),
    ...(old === undefined ? {} : { old }),
  })),
});
/** `state`: what the owner sees of them, to be named when they say something of it. */
const shown = (r: Reader, people: People, all: readonly Person[], into?: string): EntityPerson[] => {
  const seen = people.shown(r, all);
  const ids = all.map((p) => p.entityId);
  const names = namesOf(r, ids, into);
  return all.map((p) => {
    const { state = '', handles = p.handles, bare = [] } = seen.get(p.entityId) ?? {};
    return {
      kind: 'person',
      ...{ entityId: p.entityId, state },
      ...fieldsOf({ ...p, handles: [...handles] }),
      ...names(p.entityId),
      ...(bare.length === 0 ? {} : { withoutAddress: [...bare] }),
    };
  });
};
const partFrom = (p: PersonPart): EntityPart => ({
  ...(p.entityId === null ? {} : { entityId: p.entityId }),
  ...(p.formerName === undefined ? {} : { formerName: p.formerName }),
  ...fieldsOf(p),
  ...(p.isUnsure === true ? { isUnsure: true } : {}),
});

/**
 * The owner decides on the records that they have seen. When one of them is another one by now, nothing happens and the
 * answer has those that there are. An app of before CHANGES 1320 names none, and is served as it was.
 */
function asSeen(t: Tx, people: People, ids: readonly string[], seen?: readonly EntitySeen[]): void {
  if (seen === undefined) return;
  const [first = ''] = ids;
  const space = people.spaceOf(t, first);
  // Nobody is told that there is somebody of that id in the other space.
  const now = ids.flatMap((id) => people.get(t, { space }, id) ?? []);
  const states = people.states(t, now);
  const isAsSeen = ids.every((id) => {
    const state = seen.find((s) => s.entityId === id)?.state;
    return state !== undefined && states.get(id) === state;
  });
  if (isAsSeen) return;
  const each = [...new Map(now.map((p) => [p.entityId, p])).values()];
  throw new XinuError('conflict', 'these people have changed since they were shown', {
    people: shown(t, people, each) as unknown as Json,
  });
}

function handlesIn(text: string): string[] {
  const fault = new XinuError('invalid_argument', 'the addresses are a list of texts', { field: 'handles' });
  let all: Json;
  try {
    all = JSON.parse(text) as Json;
  } catch {
    throw fault;
  }
  if (!Array.isArray(all) || !all.every((h) => typeof h === 'string')) throw fault;
  return all;
}

/** The people, organisations and places of a space, and what only the owner may say of them (rules 19 to 22). */
export function mountEntities(o: EntityRoutes): void {
  const one = (t: Tx, p: Person): EntityPerson => {
    const [now] = shown(t, o.people(), [p]);
    if (now === undefined) throw new XinuError('not_found', 'there is no such person');
    return now;
  };
  mount<RouteInput<unknown, EntitiesQuery>, EntitiesAnswer>('GET /entities', {
    handle(t, { query: { space, q = '', into } }) {
      const found = o.people().find(t, { space }, q);
      const people = q.trim() === '' ? o.people().all(t, { space }) : found;
      const words = q.trim().toLowerCase();
      const others = othersOf(t, space).filter((x) => x.name.toLowerCase().includes(words));
      // Whoever is not of this space is as nobody.
      const first = into === undefined ? null : o.people().get(t, { space }, into);
      return ok({ people: shown(t, o.people(), people, first?.entityId), others });
    },
  });
  mount<RouteInput<EntityMergeRequest>, EntityPerson>('POST /entities/{id}/merge', {
    handle(t, q) {
      if (idOf(q) === q.body.from)
        throw new XinuError('invalid_argument', 'these are the same already', { field: 'from' });
      const { from, seen, name } = q.body;
      asSeen(t, o.people(), [idOf(q), from], seen);
      // An app of before CHANGES 1320 cannot say it, and is served as it was.
      if (seen !== undefined && name === undefined && o.people().haveTwoNames(t, idOf(q), from))
        throw new XinuError('invalid_argument', 'say which of the two names stands', { field: 'name' });
      return ok(one(t, o.people().merge(t, idOf(q), from, 'owner', name)));
    },
  });
  mount<RouteInput<unknown, EntityPartsQuery>, EntityParts>('GET /entities/{id}/parts', {
    handle(t, q) {
      const { picked, rest } = o.people().parts(t, idOf(q), handlesIn(q.query.handles).map(handleFrom));
      return ok({ picked: partFrom(picked), rest: partFrom(rest) });
    },
  });
  mount<RouteInput<EntitySplitRequest>, EntityPerson>('POST /entities/{id}/split', {
    handle(t, q) {
      const { seen, handles, useFormerName } = q.body;
      if (useFormerName !== undefined && seen === undefined)
        throw new XinuError('invalid_argument', 'say which record was shown', { field: 'seen' });
      asSeen(t, o.people(), [idOf(q)], seen);
      return ok(one(t, o.people().split(t, idOf(q), handles.map(handleFrom), useFormerName)));
    },
  });
  mount<RouteInput<EntityVoiceRequest>, EntityPerson>('POST /entities/{id}/voice', {
    handle(t, q) {
      const { voice } = q.body;
      const space = o.people().spaceOf(t, idOf(q));
      asSeen(t, o.people(), [idOf(q)], q.body.seen);
      if (voice !== null && o.hasVoice(t, space, voice) !== true)
        throw new XinuError('invalid_argument', 'there is no such voice in this space', { field: 'voice' });
      return ok(one(t, o.people().pinVoice(t, idOf(q), voice)));
    },
  });
}
