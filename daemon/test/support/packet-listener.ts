import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { tempRoot } from './temp-store.ts';

/** Whose packets are counted: a program, and a name that it alone asks for, whoever puts that question on the line for it. */
export interface Suspect {
  /** Null while it has not begun: 0 is that of the system itself, which sends all the time. */
  pid: number | null;
  name: string;
}
export interface Listener {
  /** How many packets of it have gone out since the beginning, to this computer itself too. */
  sent: (who: Suspect) => Promise<number>;
  /** What starts the runtime there, where that is not the runtime itself. */
  starts?: string;
}

/**
 * Linux: the try-out has a network of its own, in which each address of the world can be called and nobody answers. The
 * system counts what goes out, so whatever is sent there, by any means, is seen. The sockets in a folder lead in and out of
 * that network as before.
 */
function ownNetwork(t: TestContext, net: string, ip: string): Listener {
  const starts = join(dirname(tempRoot(t)), 'node-there');
  writeFileSync(
    starts,
    `#!/bin/sh\nexec '${ip}' netns exec '${net}' '${realpathSync(process.execPath)}' "$@"\n`,
  );
  chmodSync(starts, 0o755);
  return {
    starts,
    sent() {
      const all = JSON.parse(execFileSync(ip, ['-n', net, '-s', '-j', 'link'], { encoding: 'utf8' })) as {
        ifname: string;
        stats64: { tx: { packets: number } };
      }[];
      assert.deepEqual(all.map((x) => x.ifname).sort(), ['lo', 'world']);
      return Promise.resolve(all.reduce((n, x) => n + x.stats64.tx.packets, 0));
    },
  };
}

/** `tcpdump` writes a line a little after its packet. */
const LATE_MS = 3_000;
/**
 * macOS: `tcpdump` listens at every interface and says of each packet which process sent it. A question for a name is sent by
 * the service of the system for that, and is known by the name.
 */
export const wholeMac = (heard: string, lateMs = LATE_MS): Listener => ({
  async sent({ pid, name }) {
    await setTimeout(lateMs);
    const by = pid === null ? null : new RegExp(`proc [^()]*:${pid}\\b`);
    return readFileSync(heard, 'utf8')
      .split('\n')
      .filter((line) => by?.test(line) === true || line.includes(name)).length;
  },
});

/** How many packets went out by this program. `runs`: from before it starts until it has ended, and gives its number. */
export async function sentWhile(l: Listener, name: string, runs: () => Promise<number>): Promise<number> {
  const before = await l.sent({ pid: null, name });
  const pid = await runs();
  assert.ok(pid > 0, 'nobody knows its number, so nobody can count it');
  const after = await l.sent({ pid, name });
  assert.ok(
    after >= before,
    `whoever counts is wrong: ${before} before, and ${after} with all that came later`,
  );
  return after - before;
}

/** Null: nobody listens, as only the two scripts beside `packets.test.ts` make somebody. */
export function listener(t: TestContext): Listener | null {
  const { XINU_TRY_NET, XINU_IP, XINU_TRY_HEARD } = process.env;
  if (XINU_TRY_HEARD !== undefined) return wholeMac(XINU_TRY_HEARD);
  return XINU_TRY_NET === undefined || XINU_IP === undefined ? null : ownNetwork(t, XINU_TRY_NET, XINU_IP);
}
export const LISTENS = process.env['XINU_TRY_HEARD'] ?? process.env['XINU_TRY_NET'];
