import type {
  Done,
  HouseActAnswer,
  HouseActOutcome,
  HouseActRequest,
  HouseCandidatePatch,
  HouseFindAnswer,
  HouseFindRequest,
  HouseGoneAnswer,
  HouseGroupPatch,
  HouseLookAnswer,
  HouseLookRequest,
  HouseNetworkNo,
  HousePairAnswer,
  HousePairRequest,
  HousePartPatch,
  HouseReadAnswer,
  HouseReadRequest,
  HouseRemoveAnswer,
  HouseRoomPatch,
  HouseSceneAnswer,
  HouseSceneRequest,
  HouseSignedActRequest,
  HouseView,
  JsonObject,
  Operation,
  SignedOperation,
} from '@xinu/proto';
import { XinuError, mustBeInTime } from '../errors.ts';
import { visibleCard } from '../gateway/routes/cards.ts';
import { mountTransient } from '../gateway/mount.ts';
import type { Logger } from '../log.ts';
import type { CallContext, Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { OpAnswer, Store, Tx } from '../store/index.ts';
import { CONFIRM_MS, type Started } from './acts.ts';
import { switchCamera } from './cameras.ts';
import type { Edited } from './edits.ts';
import type { House } from './house.ts';
import type { Ability } from './model.ts';
import { readPart } from './rows.ts';
import type { HouseTalk } from './talk.ts';
import { KEYS_LEFT, PAIRING, STILL_LISTED, WHY_FAILED, type WhyFailed } from './words.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
/**
 * A device takes a few seconds to be added. For a slower one the app asks again how it stands. An app gives a request 20
 * seconds and hears nothing that is said later, so this is said while it still listens, on a slow link too.
 */
const WAIT_MS = 15_000;
/** After the time of an act is over its end is written. */
const ENDS_MS = 200;
/** One signature is one act inside this time (R-477). `xinu-house` has the same rule for itself. */
const SIGNED_MS = 30_000;
/** An app knows the time of the daemon from the pings of its stream, and is a little off. */
const SLIP_MS = 2_000;
const idOf = (q: RouteInput): string => q.params['id'] ?? '';

type PairState = HousePairAnswer['state'];
const isPairState = (s: string): s is PairState =>
  s === 'pairing' || s === 'added' || Object.hasOwn(PAIRING, s);
const pairWords = (state: PairState): string =>
  state === 'pairing' ? 'Adding it.' : state === 'added' ? 'Added.' : PAIRING[state];

/** `failed` with its reason, as it stands with the request. */
const FAILED = 'failed_';
const whyOf = (status: string): WhyFailed | undefined => {
  const why = status.startsWith(FAILED) ? status.slice(FAILED.length) : '';
  return Object.hasOwn(WHY_FAILED, why) ? (why as WhyFailed) : undefined;
};

/** What an act left in the database: what was known at once, and the rows of the log that say the rest. */
interface ActStored {
  outcomes: HouseActOutcome[];
  rows: { id: number; part: string; media?: boolean }[];
}

/** The house for the apps: Rooms draws `GET /house`, and every act names the value that is wanted. */
export function mountHouse(o: {
  house: () => House;
  talk: () => Pick<HouseTalk, 'signed'>;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
}): void {
  const { house, store, clock } = o;
  /** The pairings under way. One that a restart cut off is under way nowhere. */
  const pairing = new Set<string>();

  mount<RouteInput, HouseView>('GET /house', {
    handle(t, _, c) {
      house().refresh(t);
      return ok(house().view(t, c.deviceId));
    },
  });

  /** What came of an act, also of one that was signed. */
  const ends = {
    // Rooms cannot tell from a title or a volume whether Next or a step succeeded. Wait for the speaker's
    // own end (at most six seconds, within Rooms' eight). A lock or blind still reports progress after three.
    async after({ rows }: ActStored): Promise<void> {
      const { acts } = house();
      const wait = CONFIRM_MS + ENDS_MS;
      await Promise.all(rows.map(({ id, media }) => acts.ended(id, media ? undefined : wait)));
    },
    present: (_: Tx, { outcomes, rows }: ActStored): JsonObject => {
      const { acts } = house();
      const ended = rows.flatMap(({ id, part }): HouseActOutcome[] => {
        const end = acts.outcomeOf(id);
        if (end !== null) return [end];
        return acts.isUnderWay(id) ? [acts.onItsWay(id, part)] : [];
      });
      const all = [...outcomes, ...ended];
      // The part went, and what was written of the tap went with it: nobody can say that it was done.
      const answer: HouseActAnswer =
        all.length === 0 && rows.length > 0
          ? { outcomes: [], code: 'house_no_answer' }
          : house().answerOf(all);
      return answer as unknown as JsonObject;
    },
  };
  const storedOf = ({ outcomes, steps }: Started): ActStored => ({
    outcomes,
    rows: steps.flatMap(({ row, target }) =>
      row === null ? [] : [{ id: row, part: target.part, media: target.ability === 'media' }],
    ),
  });

  mount<RouteInput<HouseActRequest>, ActStored>('POST /house/act', {
    handle(t, { body }, c) {
      const { part, group, ability, value, tTap } = body;
      mustBeInTime(body.until, clock.now());
      if ((part === undefined) === (group === undefined))
        throw new XinuError('invalid_argument', 'an act names a part or a group');
      const targets =
        part === undefined ? house().targetsOf(t, group ?? '', ability, value) : [{ part, ability, value }];
      const started = house().start(t, targets, `you:${c.deviceId}`, tTap);
      if (group !== undefined) house().sceneRan(t, group, `you:${c.deviceId}`);
      return ok(storedOf(started));
    },
    ...ends,
  });
  // The gateway has looked at the signature and spends it with this act. Whoever speaks with the thing looks once more.
  mount<RouteInput<HouseSignedActRequest>, ActStored>('POST /house/act/signed', {
    handle(t, { body }, c) {
      const { signed } = c;
      if (signed?.kind !== 'house_act')
        throw new XinuError('approval_mismatch', 'the signature is for another kind of act');
      const now = clock.now();
      mustBeInTime(Math.min(signed.expiresAt, signed.at + SIGNED_MS), now);
      if (signed.at > now + SLIP_MS) throw new XinuError('approval_mismatch', 'this was signed for later');
      const part = readPart(t, signed.part);
      if (part === null) throw new XinuError('not_found', 'no such part in the house');
      if (part.name !== signed.name) throw new XinuError('conflict', 'this thing has another name now');
      const target = {
        ...{ part: signed.part, ability: signed.ability as Ability, value: signed.value },
        authority: body.authority,
      };
      const cause = `you:${c.deviceId}` as const;
      if (body.card === undefined) return ok(storedOf(house().start(t, [target], cause, body.tTap)));
      const card = visibleCard(t, body.card, c.deviceId);
      if (card.state !== 'open') throw new XinuError('conflict', 'the card has its answer');
      return ok(storedOf(o.talk().signed(t, card, target, cause)));
    },
    ...ends,
  });

  mount<RouteInput<HouseReadRequest>, HouseReadAnswer>('POST /house/read', {
    prepare: ({ body }) => house().read(body.part),
    handle: (_t, _q, _c, answer) => ok(answer as HouseReadAnswer),
  });

  mount<RouteInput<HouseFindRequest>, HouseFindAnswer>('POST /house/find', {
    prepare: ({ body }) => house().find(body.home),
    handle: (_t, _q, _c, until) => ok({ until: until as number }),
  });

  mountTransient<RouteInput<HousePairRequest>>('POST /house/pair', {
    async run({ body }, c) {
      const { clientOpId, proof, candidate, home } = body;
      const key = `${c.deviceId} ${clientOpId}`;
      const note = (status: PairState | `${typeof FAILED}${WhyFailed}`): void =>
        store().setOp({ deviceId: c.deviceId, clientOpId, route: 'POST /house/pair' }, { status });
      const work = async (): Promise<HousePairAnswer> => {
        let status: Parameters<typeof note>[0] = 'failed';
        try {
          const given = proof.code === undefined ? {} : { code: proof.code };
          const by = { deviceId: c.deviceId, clientOpId };
          const { why, ...answer } = await house().pair(given, candidate, by, home);
          status = why === undefined ? answer.state : `${FAILED}${why}`;
          return answer;
        } finally {
          pairing.delete(key);
          note(status);
        }
      };
      note('pairing');
      pairing.add(key);
      const added = work();
      let timer = { cancel: (): void => undefined };
      const late = new Promise<HousePairAnswer>((resolve) => {
        timer = clock.setTimer(WAIT_MS, () => resolve({ state: 'pairing', words: pairWords('pairing') }));
      });
      // After that the app asks again with the same id, and nobody is left to hear of a fault.
      added.catch((e: unknown) =>
        o.log().info('house.pair_ended', { error: e instanceof XinuError ? e.code : 'fault' }),
      );
      try {
        return ok(await Promise.race([added, late])) as unknown as OpAnswer;
      } finally {
        timer.cancel();
      }
    },
    // A repeat, after the app had lost its way or its patience, is told how it stands. It adds nothing twice.
    present(op) {
      const isOver = pairing.size === 0 && op.status === 'pairing';
      const why = whyOf(op.status);
      if (why !== undefined) return ok({ state: 'failed', words: WHY_FAILED[why] });
      const state = isPairState(op.status) && !isOver ? op.status : 'failed';
      return ok({ state, words: pairWords(state) });
    },
  });

  mount<RouteInput<Operation>, HouseRemoveAnswer>('DELETE /house/devices/{id}', {
    prepare: (q) => house().leave(idOf(q)),
    handle(t, q, _c, left) {
      const { answered } = left as { answered: boolean };
      const removed = house().forget(t, idOf(q));
      return ok({ removed, answered, ...(answered ? {} : { words: STILL_LISTED }) });
    },
  });

  const patch = <B extends { clientOpId: string }>(
    route:
      | 'PATCH /house/parts/{id}'
      | 'PATCH /house/rooms/{id}'
      | 'PATCH /house/groups/{id}'
      | 'PATCH /house/candidates/{id}',
    fn: (t: Tx, id: string, body: B, c: CallContext) => Edited,
  ): void =>
    mount<RouteInput<B>, Done & Edited>(route, {
      handle(t, q, c) {
        return ok({ ok: true, ...fn(t, idOf(q), q.body, c) });
      },
    });
  patch<HousePartPatch>('PATCH /house/parts/{id}', (t, id, b) => house().edits.patchPart(t, id, b));
  patch<HouseRoomPatch>('PATCH /house/rooms/{id}', (t, id, b) => house().edits.patchRoom(t, id, b));
  patch<HouseGroupPatch>('PATCH /house/groups/{id}', (t, id, b) => house().edits.patchGroup(t, id, b));
  patch<HouseCandidatePatch>('PATCH /house/candidates/{id}', (t, id, b) => {
    house().patchCandidate(t, id, b);
    return {};
  });

  mount<RouteInput<Operation>, Done>('DELETE /house/groups/{id}', {
    handle(t, q) {
      house().edits.removeGroup(t, idOf(q));
      return ok({ ok: true });
    },
  });
  mount<RouteInput<HouseSceneRequest>, HouseSceneAnswer>('POST /house/scenes', {
    handle(t, { body: { name, parts, home } }) {
      const { edits } = house();
      const { group, words } = edits.saveScene(t, name, parts ?? edits.partsToSave(t, home));
      if (group === null) throw new XinuError('conflict', words);
      return ok({ group, words });
    },
  });

  mount<RouteInput<SignedOperation>, Done>('POST /house/parts/{id}/no-heat', {
    handle(t, q, { signed }) {
      const id = idOf(q);
      if (signed?.kind !== 'house_no_heat' || signed.part !== id)
        throw new XinuError('approval_mismatch', 'the signature is for another thing');
      house().edits.doesNotHeat(t, id, signed.name);
      return ok({ ok: true });
    },
  });

  mount<RouteInput<SignedOperation>, Done & Edited>('POST /house/parts/{id}/choice', {
    handle(t, q, { signed }) {
      if (signed?.kind !== 'house_choice' || signed.part !== idOf(q))
        throw new XinuError('approval_mismatch', 'the signature is for another thing');
      return ok({ ok: true, ...house().edits.choose(t, signed, q.body.authority) });
    },
  });

  mount<RouteInput<SignedOperation>, Done>('POST /house/parts/{id}/camera', {
    handle(t, q, { signed, deviceId }) {
      const isOfCamera = signed?.kind === 'house_camera' || signed?.kind === 'house_camera_sound';
      if (!isOfCamera || signed.part !== idOf(q))
        throw new XinuError('approval_mismatch', 'the signature is for another thing');
      switchCamera(t, signed, deviceId, clock.now());
      return ok({ ok: true });
    },
    // A look that goes on ends with the switch, also when no picture comes that would ask.
    after: () => house().looks.again(),
  });
  // No mutations: what a mutation answers is kept, and that the owner looks belongs in no table.
  mount<RouteInput<HouseLookRequest>, HouseLookAnswer>('POST /house/look', {
    handle: (t, { body }, c) => ok(house().looks.start(t, body, c.deviceId)),
  });
  mount<RouteInput, object>('POST /house/look/{id}/open', {
    handle(_t, q, c) {
      house().looks.open(idOf(q), c.deviceId);
      return ok({});
    },
  });
  mount<RouteInput, object>('DELETE /house/look/{id}', {
    handle(_t, q, c) {
      house().looks.close(idOf(q), c.deviceId);
      return ok({});
    },
  });

  mount<RouteInput<SignedOperation>, Done>('POST /house/network', {
    handle(t, _q, { signed }) {
      if (signed?.kind !== 'house_network')
        throw new XinuError('approval_mismatch', 'the signature is for something else');
      house().isHome(t, signed);
      return ok({ ok: true });
    },
  });
  mount<RouteInput<HouseNetworkNo>, Done>('POST /house/network/no', {
    handle(t, { body }) {
      house().isNoHome(t, body.mark, body.forget);
      return ok({ ok: true });
    },
  });

  // His signature is looked at before anything is asked of a device, and spent when it is over.
  mount<RouteInput<SignedOperation>, HouseGoneAnswer>('POST /house/remove', {
    prepare: () => house().removeAll(),
    handle(_t, _q, _c, gone) {
      const { unanswered, hasKeys } = gone as { unanswered: number; hasKeys?: true };
      const said = hasKeys === true ? KEYS_LEFT : unanswered === 0 ? undefined : STILL_LISTED;
      return ok({ unanswered, ...(said === undefined ? {} : { words: said }) });
    },
  });
}
