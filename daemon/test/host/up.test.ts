import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HealthComponent } from '@xinu/proto';
import type { BigPieces } from '../../src/engine/types.ts';
import { upModule, upWords } from '../../src/host/up.ts';
import { type FakeStart, fakeModule, fakeStart } from '../support/fake-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

interface Line {
  at: number;
  level: string;
}
interface Lab {
  f: FakeStart;
  path: string;
  /** The host is short of memory from now on. */
  host: { level: 'calm' | 'tight' | 'short' };
  begin(): Promise<void>;
  /** Ended without a word, as by a kill. */
  kill(): void;
  lines(): Line[];
  /** How long each time of more than a minute between two lines was, in seconds. */
  gaps(): number[];
  says(): string;
}

function lab(t: TestContext): Lab {
  const f = fakeStart(t);
  const path = join(f.dir.root, 'logs', 'up.jsonl');
  const host: Lab['host'] = { level: 'calm' };
  let rows: () => HealthComponent[] = () => [];
  const beside = fakeModule('beside', {
    wire(h) {
      h.provide('bigPieces', {
        get level() {
          return host.level;
        },
      } as BigPieces);
      h.provide('healthParts', {
        also: (own) => void (rows = own),
        components: () => rows(),
        dates: () => [],
      });
    },
  });
  const lines = (): Line[] =>
    readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as Line];
        } catch {
          return [];
        }
      });
  return {
    ...{ f, path, host, lines },
    async begin() {
      await f.start([upModule({ dir: f.dir }), beside]);
      await f.clock.advance(0);
    },
    kill() {
      f.clock.forget();
      f.abandon();
    },
    gaps() {
      const at = lines().map((l) => l.at);
      return at.flatMap((n, i) => {
        const since = n - (at[i - 1] ?? n);
        return since > MINUTE ? [since / SECOND] : [];
      });
    },
    says: () => rows().find((r) => r.component === 'up')?.detail ?? '',
  };
}

test('up.record: a line every 30 seconds with the level of the host, and no gap while the daemon runs', async (t) => {
  const x = lab(t);
  await x.begin();
  const began = x.f.clock.now();
  await x.f.clock.advance(MINUTE);
  x.host.level = 'tight';
  await x.f.clock.advance(MINUTE);
  assert.deepEqual(
    x.lines().map((l) => [(l.at - began) / SECOND, l.level]),
    [
      [0, 'calm'],
      [30, 'calm'],
      [60, 'calm'],
      [90, 'tight'],
      [120, 'tight'],
    ],
  );
  assert.deepEqual(x.gaps(), []);
  assert.match(x.says(), /^Xinu Bot has run without a break since \d\d:\d\d\.$/);
  assert.equal(statSync(x.path).mode & 0o777, 0o600);
});

test('up.record: held for 90 seconds, the record shows one gap with its length', async (t) => {
  const x = lab(t);
  await x.begin();
  await x.f.clock.advance(MINUTE);
  await x.f.clock.jump(90 * SECOND);
  await x.f.clock.advance(5 * MINUTE);
  assert.deepEqual(x.gaps(), [90]);
  assert.match(x.says(), /^Xinu Bot was last away at \d\d:\d\d, for 90 seconds\.$/);
});

test('up.record: right after a sleep it is known, before the next line is written', async (t) => {
  const x = lab(t);
  await x.begin();
  await x.f.clock.advance(MINUTE);
  x.f.clock.set(5 * 60 * MINUTE);
  assert.match(x.says(), /^Xinu Bot was last away at \d\d:\d\d, for 5 hours\.$/);
  assert.deepEqual(x.gaps(), []);
});

test('up.record: a stop, a kill in the middle of a line and a daemon that never began each leave the gap as it was', async (t) => {
  const x = lab(t);
  await x.begin();
  await x.f.clock.advance(40 * SECOND);
  await x.f.stop();
  const stopped = x.lines().at(-1)?.at ?? 0;
  x.f.clock.forget();
  await x.f.clock.jump(5 * MINUTE);
  await x.begin();
  assert.deepEqual(x.gaps(), [(x.f.clock.now() - stopped) / SECOND], 'counted from the stop');
  await x.f.clock.advance(MINUTE);
  x.kill();
  appendFileSync(x.path, '{"at":17');
  await x.f.clock.jump(20 * MINUTE);
  const broken = fakeModule('broken', {
    core: true,
    reconcile: () => Promise.reject(new Error('no')),
  });
  await assert.rejects(x.f.start([upModule({ dir: x.f.dir }), broken]));
  await x.f.clock.jump(26 * MINUTE);
  await x.begin();
  assert.equal(x.gaps().length, 2);
  assert.equal(x.gaps()[1], 46 * 60);
  assert.match(x.says(), /^Xinu Bot was last away at \d\d:\d\d, for 46 minutes\.$/);
});

test('up.record: after 14 days a line goes, and so does one of a clock that was ahead', async (t) => {
  const x = lab(t);
  const now = x.f.clock.now();
  mkdirSync(join(x.f.dir.root, 'logs'), { recursive: true, mode: 0o700 });
  const line = (at: number): string => `${JSON.stringify({ at, level: 'calm' })}\n`;
  const old = [-15 * DAY, -14 * DAY - 1, -13 * DAY, 3 * DAY].map((d) => line(now + d));
  writeFileSync(x.path, old.join(''), { mode: 0o600 });
  await x.begin();
  assert.deepEqual(
    x.lines().map((l) => l.at - now),
    [-13 * DAY, 0],
  );
  assert.match(x.says(), /^Xinu Bot was last away on .+, for 13 days\.$/);
  await x.f.clock.advance(2 * DAY + MINUTE);
  assert.ok((x.lines()[0]?.at ?? 0) >= now, 'the file is made shorter while the daemon runs as well');
});

test('up.record: a line that could not be written comes with the next one, and is no gap', async (t) => {
  const x = lab(t);
  await x.begin();
  // A folder in its place takes no line, for anybody.
  renameSync(x.path, `${x.path}.aside`);
  mkdirSync(x.path);
  await x.f.clock.advance(3 * MINUTE);
  rmdirSync(x.path);
  renameSync(`${x.path}.aside`, x.path);
  await x.f.clock.advance(MINUTE);
  assert.deepEqual([x.lines().length, x.gaps()], [9, []]);
  assert.equal(x.f.lines.filter((l) => l.includes('up.record')).length, 1, 'said once');
});

test('up.record: Health of the daemon as it ships names the last time away', async (t) => {
  const x = await wholeDaemon(t, []);
  const row = async (): Promise<HealthComponent | undefined> => {
    const { components } = (await x.phone.call('GET', '/health')) as unknown as {
      components: HealthComponent[];
    };
    return components.find((c) => c.component === 'up');
  };
  assert.match((await row())?.detail ?? '', /without a break since/);
  await x.waited(5 * MINUTE);
  const said = await row();
  assert.deepEqual([said?.title, said?.state], ['Always on', 'ok']);
  assert.match(said?.detail ?? '', /last away .+, for 5 minutes\.$/);
});

test('up.words: a length is said in the unit that fits', () => {
  const now = Date.UTC(2026, 11, 26, 12);
  const words = (ms: number): string =>
    upWords({ since: 0, away: { from: now - 3 * DAY, until: now - 3 * DAY + ms } }, now, 'UTC');
  assert.equal(words(61 * SECOND), 'Xinu Bot was last away on 23 December at 12:00, for 61 seconds.');
  assert.match(words(2 * MINUTE), /for 2 minutes\.$/);
  assert.match(words(5 * 60 * MINUTE), /for 5 hours\.$/);
  assert.match(words(2 * DAY), /for 2 days\.$/);
  assert.equal(
    upWords({ since: now - DAY, away: null }, now, 'UTC'),
    'Xinu Bot has run without a break since 25 December at 12:00.',
  );
});
