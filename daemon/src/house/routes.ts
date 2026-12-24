import type {
  Done,
  HouseActAnswer,
  HouseActOutcome,
  HouseActRequest,
  HouseCandidatePatch,
  HouseFindAnswer,
  HouseGroupPatch,
  HousePairAnswer,
  HousePairRequest,
  HousePart,
  HousePartPatch,
  HouseReadAnswer,
  HouseReadRequest,
  HouseRemoveAnswer,
  HouseRoomPatch,
  HouseView,
  JsonObject,
  Operation,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { mountTransient } from '../gateway/mount.ts';
import type { Logger } from '../log.ts';
import type { CallContext, Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { OpAnswer, Store } from '../store/index.ts';
import type { House } from './house.ts';
import { PAIRING, STILL_LISTED } from './words.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const DONE: Done = { ok: true };
/** A device takes a few seconds to be added. For a slower one the app asks again how it stands. */
const WAIT_MS = 20_000;
const idOf = (q: RouteInput): string => q.params['id'] ?? '';

type PairState = HousePairAnswer['state'];
const isPairState = (s: string): s is PairState =>
  s === 'pairing' || s === 'added' || Object.hasOwn(PAIRING, s);
const pairWords = (state: PairState): string =>
  state === 'pairing' ? 'Adding it.' : state === 'added' ? 'Added.' : PAIRING[state];

/** What an act left in the database: what was known at once, and the rows of the log that say the rest. */
interface ActStored {
  outcomes: HouseActOutcome[];
  rows: number[];
}

/** The house for the apps: Rooms draws `GET /house`, and every act names the value that is wanted. */
export function mountHouse(o: {
  house: () => House;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
}): void {
  const { house, store, clock } = o;
  /** The pairings under way. One that a restart cut off is under way nowhere. */
  const pairing = new Set<string>();

  mount<RouteInput, HouseView>('GET /house', {
    handle(t) {
      house().refresh(t);
      return ok(house().view(t));
    },
  });

  mount<RouteInput<HouseActRequest>, ActStored>('POST /house/act', {
    handle(t, { body }, c) {
      const { part, group, ability, value, tTap } = body;
      if ((part === undefined) === (group === undefined))
        throw new XinuError('invalid_argument', 'an act names a part or a group');
      const targets =
        part === undefined ? house().targetsOf(t, group ?? '', ability, value) : [{ part, ability, value }];
      const { outcomes, rows } = house().start(t, targets, `you:${c.deviceId}`, tTap);
      return ok({ outcomes, rows: rows.map((r) => r.id) });
    },
    // The answer comes when the device has confirmed, or when its time is over (rule 17).
    async after({ rows }) {
      await Promise.all(rows.map((id) => house().acts.ended(id)));
    },
    present: (_, { outcomes, rows }) => {
      const ended = rows.flatMap((id) => house().acts.outcomeOf(id) ?? []);
      const all = [...outcomes, ...ended];
      // The part went, and what was written of the tap went with it: nobody can say that it was done.
      const answer: HouseActAnswer =
        all.length === 0 && rows.length > 0
          ? { outcomes: [], code: 'house_no_answer' }
          : house().answerOf(all);
      return answer as unknown as JsonObject;
    },
  });

  mount<RouteInput<HouseReadRequest>, HouseReadAnswer>('POST /house/read', {
    prepare: ({ body }) => house().read(body.part),
    handle: (_t, _q, _c, part) => ok({ part: part as HousePart }),
  });

  mount<RouteInput<Operation>, HouseFindAnswer>('POST /house/find', {
    prepare: () => house().find(),
    handle: (_t, _q, _c, until) => ok({ until: until as number }),
  });

  mountTransient<RouteInput<HousePairRequest>>('POST /house/pair', {
    async run({ body }, c) {
      const { clientOpId, proof, candidate } = body;
      const key = `${c.deviceId} ${clientOpId}`;
      const note = (status: PairState): void =>
        store().setOp({ deviceId: c.deviceId, clientOpId, route: 'POST /house/pair' }, { status });
      const work = async (): Promise<HousePairAnswer> => {
        let state: PairState = 'failed';
        try {
          const answer = await house().pair(proof.code === undefined ? {} : { code: proof.code }, candidate);
          ({ state } = answer);
          return answer;
        } finally {
          pairing.delete(key);
          note(state);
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
    fn: (t: Parameters<House['patchRoom']>[0], id: string, body: B, c: CallContext) => void,
  ): void =>
    mount<RouteInput<B>, Done>(route, {
      handle(t, q, c) {
        fn(t, idOf(q), q.body, c);
        return ok(DONE);
      },
    });
  patch<HousePartPatch>('PATCH /house/parts/{id}', (t, id, b) => house().patchPart(t, id, b));
  patch<HouseRoomPatch>('PATCH /house/rooms/{id}', (t, id, b) => house().patchRoom(t, id, b));
  patch<HouseGroupPatch>('PATCH /house/groups/{id}', (t, id, b) => house().patchGroup(t, id, b));
  patch<HouseCandidatePatch>('PATCH /house/candidates/{id}', (t, id, b) => house().patchCandidate(t, id, b));
}
