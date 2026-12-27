import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { InputAnswer, InputBatch, OwnerTakeover } from '@xinu/proto';
import { Control, LOST_MS, REFUSED_BACK, SILENT_MS } from '../../src/computers/control.ts';
import type { ComputerId, ControlState, NarrowScope, Viewer } from '../../src/computers/types.ts';
import { XinuError } from '../../src/errors.ts';
import { randomFrom } from '../support/temp-store.ts';

type By = [deviceId: string, sessionId: string];
type Step = {
  at: number;
  error?: string;
  is: Partial<ControlState>;
  barred: boolean;
  answer?: InputAnswer;
} & (
  | { do: 'take'; by: By; body: OwnerTakeover }
  | { do: 'solve'; by: By; scope: NarrowScope; takeId: string }
  | { do: 'resume'; by: By; takeId: string; proves: boolean }
  | { do: 'back'; by: By; to: 'agent' | 'none' }
  | { do: 'input'; by: By; batch: Pick<InputBatch, 'gen' | 'takeId' | 'seq'>; known?: boolean }
  | { do: 'beat'; by: By }
  | { do: 'lose'; session: string }
  | { do: 'tick'; says: 'lost' | 'ended' | null }
  | { do: 'works'; works: boolean }
  | { do: 'act'; gen: number }
  | { do: 'drop' | 'look' }
);
interface Vectors {
  computer: ComputerId;
  cases: { name: string; from: { gen: number; since: number; barred: boolean }; steps: Step[] }[];
}
const vectors = JSON.parse(
  readFileSync(new URL('../../../proto/vectors/control-v1.json', import.meta.url), 'utf8'),
) as Vectors;
const viewer = ([deviceId, sessionId]: By): Viewer => ({ deviceId, sessionId, kind: 'view' });

function play(c: Control, s: Step): void {
  switch (s.do) {
    case 'take':
      return c.take(viewer(s.by), s.body, s.at);
    case 'solve':
      return c.solve(viewer(s.by), s.scope, s.takeId, s.at);
    case 'resume':
      return c.resume(viewer(s.by), s.takeId, () => s.proves, s.at);
    case 'back':
      return c.handBack(viewer(s.by), s.to, s.at);
    case 'input': {
      const { kind } = c.batch(viewer(s.by), s.batch);
      if (s.known !== undefined) assert.equal(kind, s.known ? 'known' : 'new');
      return;
    }
    case 'beat':
      return c.beat(viewer(s.by), s.at);
    case 'lose':
      return c.lose(s.session, s.at);
    case 'tick':
      return assert.equal(c.tick(s.at), s.says);
    case 'works':
      return void c.works(s.works, s.at);
    case 'act':
      return c.mayAct(s.gen);
    case 'look':
      return c.mayLook();
    case 'drop':
      return c.drop(s.at);
  }
}

test('gate.vectors', async (t) => {
  assert.ok(vectors.cases.length > 15);
  for (const { name, from, steps } of vectors.cases)
    await t.test(name, () => {
      const c = new Control(vectors.computer, from);
      for (const [n, s] of steps.entries()) {
        const where = `step ${n + 1}: ${JSON.stringify(s)}`;
        const before = { state: c.state(), barred: c.barred };
        let code: string | undefined;
        try {
          play(c, s);
        } catch (e) {
          if (!(e instanceof XinuError)) throw e;
          ({ code } = e);
        }
        assert.equal(code, s.error, where);
        const { since, ...state } = c.state();
        assert.deepEqual(state, s.is, where);
        assert.equal(c.barred, s.barred, where);
        if (code !== undefined) assert.deepEqual({ state: c.state(), barred: c.barred }, before, where);
        else if (state.gen !== before.state.gen) assert.equal(since, s.at, where);
        if (s.answer !== undefined) assert.deepEqual(c.answer(), s.answer, where);
      }
    });
});

test('gate.never_by_itself: whatever happens but an act of the owner, the bot does not get in after a whole take', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const random = randomFrom(seed);
    const c = new Control(vectors.computer, { gen: 1, since: 0, barred: false });
    const v = viewer(['dev_a', 's0']);
    const body = {
      ...{ computer: vectors.computer, deviceId: 'dev_a', takeId: 't', gen: 1, resumeHash: 'h' },
      ...{ force: false, scope: 'full' as const, record: false },
    };
    c.take(v, body, 0);
    let now = 0;
    for (let i = 0; i < 40; i++) {
      now += random(2) === 0 ? random(SILENT_MS * 2) : random(LOST_MS * 2);
      const other = viewer([random(2) === 0 ? 'dev_a' : 'dev_b', `s${random(3)}`]);
      const acts = [
        () => c.tick(now),
        () => c.beat(other, now),
        () => c.lose(other.sessionId, now),
        () => c.drop(now),
        () => c.resume(other, 't', () => random(2) === 0, now),
        () => c.solve(other, random(2) === 0 ? 'public' : 'challenge', 'x', now),
        () => c.works(random(2) === 0, now),
      ];
      try {
        acts[random(acts.length)]?.();
      } catch (e) {
        assert.ok(e instanceof XinuError, `seed ${seed}`);
      }
      assert.ok(c.isClosed && c.state().holder !== 'agent', `seed ${seed}, step ${i}`);
      assert.throws(() => c.mayAct(c.state().gen), { code: 'owner_in_control' });
    }
  }
});

test('gate.refused_back: only the last thousand numbers are named', () => {
  const c = new Control(vectors.computer, { gen: 1, since: 0, barred: false });
  const v = viewer(['dev_a', 's']);
  c.solve(v, 'public', 't', 0);
  c.batch(v, { gen: 2, takeId: 't', seq: 900 });
  c.batch(v, { gen: 2, takeId: 't', seq: 1800 });
  const { applied, refused } = c.answer();
  assert.deepEqual([applied, refused[0], refused.length], [1800, 1800 - REFUSED_BACK + 1, REFUSED_BACK - 2]);
});
