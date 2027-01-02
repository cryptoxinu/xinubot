import type { HealthComponent, PostureCheck } from '@xinu/proto';
import { type HostPower, LOW_PERCENT, percentOf } from './power.ts';
import type { ClockWaits } from './time-said.ts';

const MOST_CLOCK_MS = 30_000;

/** In the order in which "Set up" walks them. */
export const READINESS = [
  'mains',
  'battery',
  'sleep',
  'lid',
  'autorestart',
  'os_updates',
  'clock',
  'login_door',
] as const;
export type ReadinessId = (typeof READINESS)[number];

/** What was read of the Mac. Null for what nobody could read: it is never taken for right or for wrong. */
export interface HostReading {
  power: HostPower;
  /** The idle time after which it sleeps while it is plugged in. 0 for never. */
  sleepAfterMinutes: number | null;
  lidClosed: boolean | null;
  hasDisplay: boolean | null;
  restartsAfterPowerCut: boolean | null;
  installsUpdates: boolean | null;
  /** How far its clock is from the time that others gave. */
  clockOffMs: number | null;
  /** What that waits for while it is null. */
  clockWaits: ClockWaits | null;
  loginDoorOpen: boolean | null;
}

/** What only L85a can say, on the real host. Null until it has. */
export interface Measured {
  /** What keeps this Mac awake with its lid closed: `nothing` more, a `display`, or only an `open_lid`. */
  lidNeeds: 'nothing' | 'display' | 'open_lid' | null;
  /** `none`: no door was found, or the owner wants none. */
  loginDoor: 'wanted' | 'none' | null;
}
export const NOT_MEASURED: Measured = { lidNeeds: null, loginDoor: null };

type Verdict = 'right' | 'wrong' | 'unknown';

export interface ReadinessRow {
  id: ReadinessId;
  state: Verdict;
  /** One sentence for the owner, with the place of the setting where it is wrong. */
  detail: string;
  since: number;
  /** The owner said "leave it". */
  isChosen: boolean;
}

/** What has to outlast the process, so that a restart raises no second notice. */
export type ReadinessState = Readonly<
  Partial<Record<ReadinessId, { state: Verdict; since: number; isNoticed: boolean; isChosen: boolean }>>
>;

/** Xinu Host looks at this setting already, for its own window. */
export function installsUpdates(posture: readonly Pick<PostureCheck, 'check' | 'state'>[]): boolean | null {
  const state = posture.find((p) => p.check === 'automatic_restarts')?.state;
  return state === 'ok' ? false : state === 'fault' ? true : null;
}

type Judged = readonly [Verdict, string];
const UNREAD: Judged = ['unknown', 'This could not be read.'];
const UNMEASURED = 'has not been measured on this Mac yet.';

/** Right when the setting has the value that is wanted, and unknown when it was not read. */
const judge = (isRight: boolean | null, right: string, wrong: string): Judged =>
  isRight === null ? UNREAD : isRight ? ['right', right] : ['wrong', wrong];

function battery({ onMains, battery: level, isUps }: HostPower): Judged {
  if (level === 'none') return ['right', 'This Mac has no battery, so a power cut switches it off at once.'];
  const percent = percentOf(level);
  if (isUps === true) return box(onMains, percent);
  if (onMains === null || percent === null) return UNREAD;
  const words = `The battery is at ${percent} percent.`;
  return judge(onMains || percent >= LOW_PERCENT, words, `${words} Plug this Mac in.`);
}

/** A UPS says how full it is, or only that it is there. */
function box(onMains: boolean | null, percent: number | null): Judged {
  if (percent === null) return ['unknown', 'This Mac has a UPS, and how full it is cannot be read.'];
  if (onMains === null) return UNREAD;
  const words = `This Mac has a UPS, which is at ${percent} percent.`;
  return judge(
    onMains || percent >= LOW_PERCENT,
    words,
    `${words} Get the power back, or shut this Mac down.`,
  );
}

/** What no hold of ours can keep off, said before it matters: macOS does it whatever keeps the Mac awake. */
export const LID_ON_BATTERY =
  'On its battery this Mac falls asleep as soon as its lid is closed, and Xinu Bot cannot stop that.';
export const isLaptop = ({ battery, isUps }: HostPower): boolean =>
  typeof battery === 'number' && isUps !== true;

function lid(r: HostReading, needs: Measured['lidNeeds']): Judged {
  if (!isLaptop(r.power)) return judgeLid(r, needs);
  // This is known of every laptop, so it needs no measurement.
  if (r.lidClosed === true && r.power.onMains === false)
    return ['wrong', `${LID_ON_BATTERY} Plug it in, or open the lid.`];
  const [state, words] = judgeLid(r, needs);
  return [state, `${words} ${LID_ON_BATTERY}`];
}
function judgeLid({ lidClosed, hasDisplay }: HostReading, needs: Measured['lidNeeds']): Judged {
  if (needs === null) return ['unknown', `Whether it stays awake with its lid closed ${UNMEASURED}`];
  if (needs === 'nothing') return ['right', 'Plugged in, this Mac stays awake with its lid closed.'];
  if (lidClosed === null) return UNREAD;
  if (!lidClosed) return ['right', 'The lid is open.'];
  if (needs === 'open_lid') return ['wrong', 'This Mac sleeps with its lid closed. Leave the lid open.'];
  return judge(
    hasDisplay,
    'The lid is closed, and a display keeps this Mac awake.',
    'This Mac sleeps with its lid closed and no display. Connect a display, or leave the lid open.',
  );
}

function loginDoor(isOpen: boolean | null, wanted: Measured['loginDoor']): Judged {
  if (wanted === null) return ['unknown', `Whether you can sign in from elsewhere ${UNMEASURED}`];
  if (wanted === 'none') return ['right', 'After a restart someone has to sign in at the Mac.'];
  return judge(
    isOpen,
    'After a restart an administrator can sign in from elsewhere.',
    'Nobody can sign in from elsewhere after a restart. Switch it on in System Settings, under General and Sharing.',
  );
}

/** Nothing is asked for the time alone, so this can last a day. */
const CLOCK_WAITS: Readonly<Record<ClockWaits, string>> = {
  first: 'Not known yet. It is compared with the time that comes with the next answer from the internet.',
  second:
    'Not known yet. One service on the internet gives another time than this Mac, and it counts once a second one says the same.',
  agreement: 'Not known yet. The services on the internet that answered give different times.',
};

const within = (n: number | null, isRight: (n: number) => boolean): boolean | null =>
  n === null || !Number.isFinite(n) ? null : isRight(n);
const not = (is: boolean | null): boolean | null => (is === null ? null : !is);

const JUDGES: Readonly<Record<ReadinessId, (r: HostReading, m: Measured) => Judged>> = {
  mains: (r) =>
    judge(
      r.power.onMains,
      'This Mac is plugged in.',
      r.power.isUps === true
        ? 'This Mac runs on its UPS. The power is out, or the UPS is not plugged in.'
        : 'This Mac runs on its battery. Plug it in.',
    ),
  battery: (r) => battery(r.power),
  sleep: (r) =>
    judge(
      within(r.sleepAfterMinutes, (n) => n === 0),
      'This Mac does not fall asleep by itself while it is plugged in.',
      'This Mac falls asleep by itself while it is plugged in. Switch that off in System Settings, under Battery and Options.',
    ),
  lid: (r, m) => lid(r, m.lidNeeds),
  autorestart: (r) =>
    judge(
      r.restartsAfterPowerCut,
      'This Mac starts again after a power cut.',
      'This Mac stays off after a power cut. An administrator changes that in Terminal with "sudo pmset -a autorestart 1".',
    ),
  os_updates: (r) =>
    judge(
      not(r.installsUpdates),
      'macOS does not restart this Mac for an update.',
      'macOS may restart this Mac for an update, and your bots then wait until somebody signs in there. Switch it off in System Settings, under General and Software Update.',
    ),
  clock: (r) =>
    r.clockOffMs === null && r.clockWaits !== null
      ? ['unknown', CLOCK_WAITS[r.clockWaits]]
      : judge(
          within(r.clockOffMs, (n) => Math.abs(n) <= MOST_CLOCK_MS),
          'The clock of this Mac is right.',
          'The clock of this Mac is wrong. Let it set itself in System Settings, under General and Date & Time.',
        ),
  login_door: (r, m) => loginDoor(r.loginDoorOpen, m.loginDoor),
};

/**
 * One look, at each start and each hour (L85b, rules 8 and 9). A row that is wrong is in `notices` once, until it was
 * right again. A look that could not read a row neither ends that nor begins it anew.
 */
export function readinessStep(
  before: ReadinessState,
  reading: HostReading,
  measured: Measured,
  now: number,
): { state: ReadinessState; rows: ReadinessRow[]; notices: ReadinessRow[] } {
  const looks = READINESS.map((id) => {
    const [state, detail] = JUDGES[id](reading, measured);
    const last = before[id];
    const since = last?.state === state ? last.since : now;
    // The choice was about the fault that the owner saw. Once that is gone, the next one is a new one.
    const isChosen = state !== 'right' && last?.isChosen === true;
    const wasNoticed = state !== 'right' && last?.isNoticed === true;
    // A battery that runs low has its notice from `powerStep`, at the same mark.
    const isNews = state === 'wrong' && !wasNoticed && !isChosen && id !== 'battery';
    const row: ReadinessRow = { id, state, detail, since, isChosen };
    return { row, isNews, kept: { state, since, isChosen, isNoticed: wasNoticed || isNews } };
  });
  return {
    state: Object.fromEntries(looks.map(({ row, kept }) => [row.id, kept])),
    rows: looks.map(({ row }) => row),
    notices: looks.filter(({ isNews }) => isNews).map(({ row }) => row),
  };
}

/** "Leave it", for a row that is wrong. Of any other there is nothing to leave. */
export function leaveIt(before: ReadinessState, id: ReadinessId): ReadinessState {
  const row = before[id];
  return row?.state === 'wrong' ? { ...before, [id]: { ...row, isChosen: true } } : before;
}

const isOpen = (r: ReadinessRow): boolean => r.state === 'wrong' && !r.isChosen;
const isUnknown = (r: ReadinessRow): boolean => r.state === 'unknown';

/** The row `host` of "Set up" (rule 10). What is unknown cannot be walked, and keeps it from being done. */
export function setUpHost(rows: readonly ReadinessRow[]): {
  next: ReadinessId | null;
  unknown: ReadinessId[];
  isDone: boolean;
} {
  const next = rows.find(isOpen)?.id ?? null;
  const unknown = rows.filter(isUnknown).map((r) => r.id);
  return { next, unknown, isDone: rows.length > 0 && next === null && unknown.length === 0 };
}

export const TITLES: Readonly<Record<ReadinessId, string>> = {
  mains: 'Power',
  battery: 'Battery',
  sleep: 'Sleep',
  lid: 'Lid',
  autorestart: 'After a power cut',
  os_updates: 'macOS updates',
  clock: 'Clock',
  login_door: 'Signing in from elsewhere',
};
const HEALTH = { right: 'ok', wrong: 'degraded', unknown: 'unknown' } as const;

const wordsOf = (r: ReadinessRow): string => (r.isChosen ? `You chose to leave this. ${r.detail}` : r.detail);

/** What the owner chose is no fault, and its sentence says that it was chosen. */
export const readinessHealth = (rows: readonly ReadinessRow[]): HealthComponent[] =>
  rows.map((r) => ({
    component: `host.${r.id}`,
    title: TITLES[r.id],
    state: r.state === 'wrong' && r.isChosen ? 'ok' : HEALTH[r.state],
    detail: wordsOf(r),
  }));

/** The answer to "Is the Mac ready to be left alone?", by code (rule 21). */
export function readyWords(rows: readonly ReadinessRow[]): string {
  const say = (some: readonly ReadinessRow[]): string[] => some.map((r) => `${TITLES[r.id]}: ${wordsOf(r)}`);
  const open = rows.filter(isOpen);
  const unknown = rows.filter(isUnknown);
  // Also with a yes: a Mac that waits for somebody after a restart is ready only as long as nothing restarts it.
  const rest = rows.filter((r) => !isOpen(r) && !isUnknown(r) && (r.isChosen || r.id === 'login_door'));
  const first =
    open.length > 0
      ? 'Not yet.'
      : unknown.length > 0 || rows.length === 0
        ? 'I cannot say for sure, because not everything is known.'
        : 'Yes.';
  return [first, ...say(open), ...say(unknown), ...say(rest)].join('\n');
}
