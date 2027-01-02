import { systemClock } from '../../clock.ts';
import { type Proc, type System, isMember } from './members.ts';

/** The parts of `node:ffi` that are used here; its types are not in the package yet. */
interface Ffi {
  dlopen(
    path: string,
    functions: Record<string, { arguments: string[]; return: string }>,
  ): { functions: Record<string, (...args: (number | bigint | Uint8Array)[]) => number> };
}

/** Numbers of `<sys/proc_info.h>`, and the places of the fields in its structures. */
const UID_ONLY = 4;
const BSD_INFO = { flavor: 3, bytes: 136 };
const TASK_INFO = { flavor: 4, bytes: 96 };
const ZOMBIE = 5;
/** The long form of a name, which can be empty, and the short one. */
const NAMES = [
  [64, 96],
  [48, 64],
] as const;
/** The filter of the sandbox for the name of a service, and "write nothing into the log". */
const SERVICE_NAME = 0x40000002;
const MOST = 32_768;

const text = (s: string): Buffer => Buffer.from(`${s}\0`);
const nameIn = (info: Buffer): string =>
  NAMES.map(([from, to]) => info.toString('utf8', from, to).split('\0')[0] ?? '').find(Boolean) ?? '';

/**
 * The processes of this Mac, asked of the system itself. `mark` is a name that the sandbox of one job alone lets its
 * processes look up (`profile.ts`). The system answers for any process whether its sandbox allows that. A program
 * without a sandbox is allowed every name, so the answer to a second name, which no profile has, must be no.
 * A child has the sandbox of its parent for good, whatever group, session or parent it gives itself.
 *
 * It needs `--experimental-ffi`, which only the keeper is started with.
 */
export function macSystem(mark: string): System {
  const ffi = process.getBuiltinModule('node:ffi') as unknown as Ffi | undefined;
  if (ffi === undefined) throw new Error('this Node cannot call the system');
  const pid = 'int32';
  const { functions } = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
    // The fourth argument is one of a varying number. An Intel Mac takes it from its place, an Apple one from the
    // ninth; so it stands in both.
    sandbox_check: {
      arguments: [pid, 'pointer', 'int32', 'pointer', 'int64', 'int64', 'int64', 'int64', 'pointer'],
      return: 'int32',
    },
    proc_listpids: { arguments: ['uint32', 'uint32', 'pointer', 'int32'], return: 'int32' },
    proc_pidinfo: { arguments: [pid, 'int32', 'uint64', 'pointer', 'int32'], return: 'int32' },
    mach_timebase_info: { arguments: ['pointer'], return: 'int32' },
  });
  const call = (name: string, ...args: (number | bigint | Uint8Array)[]): number =>
    functions[name]?.(...args) ?? -1;
  const lookUp = text('mach-lookup');
  const names = { own: text(mark), other: text(`${mark}.none`) };
  const uid = process.getuid?.() ?? -1;
  // The system counts processor time in ticks, whose length the Mac says.
  const base = Buffer.alloc(8);
  if (call('mach_timebase_info', base) !== 0) throw new Error('the system does not say how long a tick is');
  const ticksInMs = (1_000_000 * base.readUInt32LE(4)) / base.readUInt32LE(0);

  const now = (of: number): Proc | null => {
    const [info, task] = [Buffer.alloc(BSD_INFO.bytes), Buffer.alloc(TASK_INFO.bytes)];
    if (call('proc_pidinfo', of, BSD_INFO.flavor, 0n, info, info.length) !== info.length) return null;
    // One that has ended and waits to be collected is gone.
    if (info.readUInt32LE(4) === ZOMBIE || info.readUInt32LE(20) !== uid) return null;
    call('proc_pidinfo', of, TASK_INFO.flavor, 0n, task, task.length);
    return {
      ...{ pid: of, ppid: info.readUInt32LE(16), name: nameIn(info) },
      started: `${info.readBigUInt64LE(120)}.${String(info.readBigUInt64LE(128)).padStart(6, '0')}`,
      memory: Number(task.readBigUInt64LE(8)),
      cpu: Number(task.readBigUInt64LE(16) + task.readBigUInt64LE(24)) / ticksInMs,
    };
  };
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  return {
    now,
    ids() {
      const ids = new Int32Array(MOST);
      const bytes = call('proc_listpids', UID_ONLY, uid, new Uint8Array(ids.buffer), ids.byteLength);
      if (bytes <= 0) throw new Error('the system lists no processes');
      return [...ids.subarray(0, bytes / 4)].filter((id) => id > 1);
    },
    belongs: (of) =>
      isMember((which) => {
        const name = names[which];
        return call('sandbox_check', of, lookUp, SERVICE_NAME, name, 0n, 0n, 0n, 0n, name);
      }),
    signal(of, name) {
      try {
        process.kill(of, name);
      } catch {
        // It ended by itself in this moment.
      }
    },
    ms: () => systemClock.now(),
    pause: (ms) => void Atomics.wait(sleeper, 0, 0, ms),
  };
}
