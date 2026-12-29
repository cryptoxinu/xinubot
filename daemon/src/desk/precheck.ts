import type { ErrorCode } from '@xinu/proto';
import { GB, roomFor } from './room.ts';
import { HOST_LEAST_MB, sizeFor } from './size.ts';
import type {
  CheckName,
  MacCheck,
  MacDisk,
  MacOp,
  MacPlace,
  MacPrecheck,
  MacSize,
  ShareKind,
} from './types.ts';

/** What is known of the host, the guest and the owner's word before a guest is made or started. */
export interface MacFacts {
  /** `hosted`: this installation belongs to another person than the Mac (R-224). */
  role: 'operator' | 'hosted';
  /** When the owner confirmed the sentence of Apple's terms (D72). Null: not yet. */
  licenceAt: number | null;
  /** The space that asks, and the one of the guest. Null: there is no guest. */
  space: string;
  guestSpace: string | null;
  isAwake: boolean;
  /** False: this version makes no guest, whatever was signed. */
  isMakingOpen: boolean;
  /** The owner's signed setting `mac:<space>:enabled`. */
  isEnabled: boolean;
  /** The size that is kept ready, as signed. Null: it starts when it is needed. */
  readyMb: number | null;
  hostMemoryMb: number;
  place: MacPlace;
  disk: MacDisk;
  /** As in "27.0". `imageOs`: Apple's newest restore image that this Mac can run. Null: nobody could say. */
  hostOs: string;
  imageOs: string | null;
  guestOs: string | null;
  /** Xinu Host lets that one start here. */
  guestFits: boolean;
  /** Another installation on this host is at work, or needs the room (R-246). */
  hostInUse: boolean;
  /** What the configuration of the guest shares with the host. */
  shares: readonly ShareKind[];
}

/** What had to be asked for: a place among the large parts of the host, and the way to the proxy. */
export interface MacGrants {
  room: { ok: true } | { ok: false; code: ErrorCode; why: string };
  link: boolean;
  /** The home's outer address is known, or was within the last day (R-604). */
  home: boolean;
}

const pass = (name: CheckName): MacCheck => ({ name, ok: true });
const fail = (name: CheckName, code: ErrorCode, have: string, need: string): MacCheck => ({
  ...{ name, ok: false, code, have, need },
});
const table = (checks: MacCheck[]): MacPrecheck => ({ ok: checks.every((c) => c.ok), checks });

/** `wantedMb`: the size to keep ready that was chosen at the Mac for the guest that is made. Null: none. */
type Wanted = number | null;

/** All checks that only look. They come first, so that nothing is asked for in vain. */
export const standingChecks = (op: MacOp, f: MacFacts, wantedMb: Wanted = null): MacPrecheck =>
  table([
    ...(op === 'create' ? [version(f)] : []),
    role(f),
    licence(op, f),
    count(op, f),
    op === 'create' ? chosen(f, wantedMb) : enabled(f),
    memory(f),
    volume(f),
    disk(op, f),
    os(op, f),
    ...(op === 'start' ? [shares(f)] : []),
  ]);

/** The whole table. Each check stands for itself: one that failed hides no other, and there is no override. */
export const precheck = (op: MacOp, f: MacFacts, g: MacGrants, wantedMb: Wanted = null): MacPrecheck =>
  table([
    ...standingChecks(op, f, wantedMb).checks,
    g.room.ok ? pass('room') : fail('room', g.room.code, g.room.why, 'room for one more large part'),
    g.link ? pass('link') : fail('link', 'tool_failed', 'no way to the web', 'the filtering proxy'),
    ...(op === 'start' ? [g.home ? pass('home') : fail('home', 'tool_failed', ...NO_HOME)] : []),
  ]);
/** What is there, and what is needed. */
export const NO_HOME = [
  'nobody has known for a day which address your home has on the internet',
  'that address, to keep it from the bot’s Mac',
] as const;

const version = (f: MacFacts): MacCheck =>
  f.isMakingOpen
    ? pass('version')
    : fail(
        'version',
        'unsupported',
        'switched off in this version of Xinu Bot',
        'a later version, once its last tests are done',
      );

const role = (f: MacFacts): MacCheck =>
  f.role === 'operator'
    ? pass('role')
    : fail(
        'role',
        'unsupported',
        "an installation on another person's Mac",
        "the installation of the Mac's owner",
      );

function licence(op: MacOp, f: MacFacts): MacCheck {
  if (f.licenceAt === null)
    return fail('licence', 'needs_approval', 'not confirmed', "your word on the sentence of Apple's terms");
  if (op === 'start' && f.guestSpace !== null && f.space !== f.guestSpace)
    return fail('licence', 'policy_blocked', 'another space', 'the space this Mac was made for');
  return pass('licence');
}

function count(op: MacOp, f: MacFacts): MacCheck {
  if (op === 'create')
    return f.guestSpace === null ? pass('count') : fail('count', 'conflict', 'one Mac', 'none yet');
  if (f.guestSpace === null) return fail('count', 'not_found', 'no Mac', 'one, made at the Mac');
  return f.isAwake ? fail('count', 'conflict', 'one awake', 'none awake') : pass('count');
}

const enabled = (f: MacFacts): MacCheck =>
  f.isEnabled ? pass('enabled') : fail('enabled', 'policy_blocked', 'switched off', 'switched on by you');

/** Another space, and another size to keep ready, are each another signature. */
const chosen = (f: MacFacts, wantedMb: Wanted): MacCheck =>
  f.isEnabled && f.readyMb === wantedMb
    ? pass('enabled')
    : fail(
        'enabled',
        'needs_approval',
        'not signed for this choice',
        'your signature for this space and size',
      );

const memory = (f: MacFacts): MacCheck =>
  sizeFor(f.hostMemoryMb) === null
    ? fail(
        'memory',
        'unsupported',
        `${Math.floor(f.hostMemoryMb / 1024)} GB of memory`,
        `${HOST_LEAST_MB / 1024} GB`,
      )
    : pass('memory');

function volume(f: MacFacts): MacCheck {
  if (f.place === 'closed')
    return fail('volume', 'unsupported', 'its volume is not open', 'the volume, opened with its key');
  if (f.place === 'not_made')
    return fail('volume', 'unsupported', 'no volume yet', 'the setup, run again when there is room');
  return pass('volume');
}

const less = (bytes: number): string => `${(Math.floor((bytes / GB) * 10) / 10).toFixed(1)} GB`;
const more = (bytes: number): string => `${(Math.ceil((bytes / GB) * 10) / 10).toFixed(1)} GB`;
const PLACES: Readonly<Record<'volume' | 'start_disk', string>> = {
  volume: 'on its own volume',
  start_disk: 'on the start disk',
};

/** What a guest may have here. One that stands keeps the disk that it was made with, however long new ones are. */
export function sizeOn(f: MacFacts, wantedMb?: number): MacSize | null {
  const size = sizeFor(f.hostMemoryMb, wantedMb);
  return size === null ? null : { ...size, diskBytes: f.disk.length ?? size.diskBytes };
}

function disk(op: MacOp, f: MacFacts): MacCheck {
  const size = sizeOn(f);
  // What a guest of no size needs is not known, and `memory` says why.
  if (size === null) return pass('disk');
  const room = roomFor(op, f.disk, size);
  switch (room.kind) {
    case 'fits':
    case 'drop':
      return pass('disk');
    case 'full':
      return room.where === 'copies'
        ? fail(
            'disk',
            'disk_low',
            `copies of ${more(room.have)}`,
            `at most ${less(room.need)}; make the Mac anew`,
          )
        : fail(
            'disk',
            'disk_low',
            `${less(room.have)} free ${PLACES[room.where]}`,
            `${more(room.need)} free`,
          );
  }
}

/** Below 0: `a` is older. NaN when one of them is no version, and then no comparison holds. */
export function compareOs(a: string, b: string): number {
  const parts = (v: string): number[] => (/^\d+(\.\d+){0,2}$/.test(v) ? v.split('.').map(Number) : [NaN]);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const by = (x[i] ?? 0) - (y[i] ?? 0);
    if (by !== 0) return by;
  }
  return 0;
}

/**
 * Which macOS runs in a guest here Apple's framework knows, and Xinu Host asks it: it also runs one that is newer than this
 * Mac's. Only of a macOS that updated itself inside it says nothing, and Xinu Host compares the versions (L60 rule 4).
 */
function os(op: MacOp, f: MacFacts): MacCheck {
  if (op === 'create')
    return f.imageOs !== null
      ? pass('os')
      : fail('os', 'unsupported', 'no macOS from Apple yet', 'one that this Mac can run as a guest');
  if (f.guestOs === null)
    return fail('os', 'unsupported', 'a macOS nobody could name', 'the one it was made with');
  return f.guestFits
    ? pass('os')
    : fail(
        'os',
        'unsupported',
        `macOS ${f.guestOs} in the guest`,
        `at most macOS ${f.hostOs}, as on this Mac, or the one it was made with`,
      );
}

const shares = (f: MacFacts): MacCheck =>
  f.shares.length === 0
    ? pass('shares')
    : fail('shares', 'policy_blocked', `shared: ${f.shares.join(', ')}`, 'nothing shared with this Mac');
