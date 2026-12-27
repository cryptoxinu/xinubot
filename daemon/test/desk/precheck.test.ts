import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode } from '@xinu/proto';
import { type MacFacts, type MacGrants, precheck, standingChecks } from '../../src/desk/precheck.ts';
import { GB } from '../../src/desk/room.ts';
import type { CheckName, MacOp, ShareKind } from '../../src/desk/types.ts';
import { VOLUME, newGuest, readyFacts } from './facts.ts';

const YES: MacGrants = { room: { ok: true }, link: true, home: true };
const emptyVolume = newGuest({ liveHeld: 0, copies: [], volume: { used: 0, free: VOLUME } });
const factsFor = (op: MacOp, o: Partial<MacFacts> = {}): MacFacts =>
  op === 'start' ? readyFacts(o) : readyFacts({ guestSpace: null, guestOs: null, disk: emptyVolume, ...o });

interface Row {
  op: MacOp;
  name: CheckName;
  code: ErrorCode;
  facts?: Partial<MacFacts>;
  grants?: Partial<MacGrants>;
}
const both = (row: Omit<Row, 'op'>): Row[] => [
  { op: 'create', ...row },
  { op: 'start', ...row },
];
/** One thing wrong at a time, and the one check that has to say so. */
const ROWS: Row[] = [
  ...both({ name: 'role', code: 'unsupported', facts: { role: 'hosted' } }),
  ...both({ name: 'licence', code: 'needs_approval', facts: { licenceAt: null } }),
  ...both({ name: 'memory', code: 'unsupported', facts: { hostMemoryMb: 16 * 1024 } }),
  ...both({ name: 'volume', code: 'unsupported', facts: { place: 'closed' } }),
  ...both({ name: 'volume', code: 'unsupported', facts: { place: 'not_made' } }),
  ...both({ name: 'os', code: 'unsupported', facts: { imageOs: null, guestOs: null } }),
  { op: 'start', name: 'os', code: 'unsupported', facts: { guestOs: '28.0', guestFits: false } },
  ...both({
    ...{ name: 'room', code: 'host_busy' },
    grants: { room: { ok: false, code: 'host_busy', why: 'its memory is short' } },
  }),
  ...both({ name: 'link', code: 'tool_failed', grants: { link: false } }),
  { op: 'create', name: 'version', code: 'unsupported', facts: { isMakingOpen: false } },
  { op: 'create', name: 'count', code: 'conflict', facts: { guestSpace: 'work' } },
  // Apple's sentence is signed for every space. This one was never switched on, or with another size.
  { op: 'create', name: 'enabled', code: 'needs_approval', facts: { isEnabled: false } },
  { op: 'create', name: 'enabled', code: 'needs_approval', facts: { readyMb: 4096 } },
  {
    op: 'create',
    name: 'disk',
    code: 'disk_low',
    facts: { disk: { ...emptyVolume, startDiskFree: 172 * GB } },
  },
  { op: 'start', name: 'home', code: 'tool_failed', grants: { home: false } },
  { op: 'start', name: 'licence', code: 'policy_blocked', facts: { space: 'personal' } },
  { op: 'start', name: 'count', code: 'not_found', facts: { guestSpace: null } },
  { op: 'start', name: 'count', code: 'conflict', facts: { isAwake: true } },
  { op: 'start', name: 'enabled', code: 'policy_blocked', facts: { isEnabled: false } },
  { op: 'start', name: 'disk', code: 'disk_low', facts: { disk: newGuest({ startDiskFree: 130 * GB }) } },
  ...(['folder', 'clipboard', 'sound', 'microphone', 'usb', 'other'] satisfies ShareKind[]).map(
    (kind): Row => ({ op: 'start', name: 'shares', code: 'policy_blocked', facts: { shares: [kind] } }),
  ),
];

test('precheck_table: with everything in place both pass, each with its own rows', () => {
  const names = (op: MacOp): string => {
    const found = precheck(op, factsFor(op), YES);
    assert.ok(found.ok, JSON.stringify(found));
    return found.checks.map((c) => c.name).join(' ');
  };
  assert.equal(names('create'), 'version role licence count enabled memory volume disk os room link');
  assert.equal(names('start'), 'role licence count enabled memory volume disk os shares room link home');
});

test('precheck_table: each fault alone refuses, by its own check, with what is there and what is needed', () => {
  for (const row of ROWS) {
    const at = JSON.stringify(row);
    const found = precheck(row.op, factsFor(row.op, row.facts), { ...YES, ...row.grants });
    assert.equal(found.ok, false, at);
    const failed = found.checks.filter((c) => !c.ok);
    assert.deepEqual(
      failed.map((c) => [c.name, c.code]),
      [[row.name, row.code]],
      at,
    );
    assert.ok(
      failed.every((c) => c.have && c.need),
      at,
    );
  }
  const checked = (op: MacOp): Set<string> => new Set(ROWS.filter((r) => r.op === op).map((r) => r.name));
  // No row of the table is without its fault.
  for (const op of ['create', 'start'] as const)
    assert.deepEqual(
      [...checked(op)].sort(),
      precheck(op, factsFor(op), YES)
        .checks.map((c) => c.name)
        .sort(),
    );
});

test('precheck_table: a guest is made only for the size that was signed with it', () => {
  const ok = (readyMb: number | null, wantedMb: number | null): boolean =>
    precheck('create', factsFor('create', { readyMb }), YES, wantedMb).ok;
  assert.ok(ok(null, null) && ok(4096, 4096));
  assert.ok(!ok(null, 4096) && !ok(4096, null) && !ok(4096, 8192));
});

test('precheck_table: two faults are both named, and what only looks is known before anything is asked for', () => {
  const facts = readyFacts({ role: 'hosted', isEnabled: false });
  const looked = standingChecks('start', facts);
  assert.deepEqual(
    looked.checks.filter((c) => !c.ok).map((c) => c.name),
    ['role', 'enabled'],
  );
  assert.ok(looked.checks.every((c) => c.name !== 'room' && c.name !== 'link'));
});

test('precheck_table: Apple decides which macOS runs here, also one that is newer than this Mac', () => {
  const newer = { hostOs: '27.0', imageOs: '27.3.1' };
  assert.ok(standingChecks('create', factsFor('create', newer)).ok);
  assert.ok(standingChecks('start', readyFacts({ ...newer, guestOs: '27.3.1' })).ok);
  // One that updated itself, and that Xinu Host does not let start.
  const over = standingChecks('start', readyFacts({ ...newer, guestOs: '27.4', guestFits: false }));
  assert.deepEqual(
    over.checks.filter((c) => !c.ok),
    [
      {
        ...{ name: 'os', ok: false, code: 'unsupported', have: 'macOS 27.4 in the guest' },
        need: 'at most macOS 27.0, as on this Mac, or the one it was made with',
      },
    ],
  );
});

test('precheck_table: the owner reads sizes that never look like enough when they are not', () => {
  const disk = newGuest({ volume: { used: 27 * GB, free: 88.36 * GB } });
  const found = standingChecks('start', readyFacts({ disk })).checks.find((c) => c.name === 'disk');
  assert.deepEqual([found?.have, found?.need], ['88.3 GB free on its own volume', '88.4 GB free']);
});
