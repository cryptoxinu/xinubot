import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { registerJob } from '../registries.ts';

export const DISK_ROOM = 'disk_room';
const GB = 1_000_000_000;
/** It is told again only after so much more than the limit was free. */
const BACK = 1.1;

export interface Room {
  free: number;
  total: number;
}
/** The disk that holds the data of the bots. */
export type Disk = () => Promise<Room>;

export const leastOf = (p: JsonObject): number => p['leastGb'] as number;
const gb = (bytes: number): string => `${Math.floor(bytes / GB)} GB`;

export const roomNow = (r: Room): string => `Your Mac has ${gb(r.free)} free of ${gb(r.total)}`;
const HELP = 'Ask here what takes the most room. Nothing is deleted without your yes.';

/** Looks at one number each hour, and tells it once when it falls below what the owner said. No model, and no file is read. */
export function registerDiskRoom(disk: Disk): void {
  registerJob(
    DISK_ROOM,
    async (i, params) => {
      const now = await disk();
      const least = leastOf(params) * GB;
      const wasTold = (i.state as { told?: true } | null)?.told === true;
      if (now.free >= least)
        return { result: 'nothing', state: wasTold && now.free < least * BACK ? { told: true } : {} };
      if (wasTold) return { result: 'nothing', state: { told: true } };
      return { result: 'report', text: `${roomNow(now)}. ${HELP}`, state: { told: true } };
    },
    {
      check(p) {
        const least = p['leastGb'];
        if (typeof least !== 'number' || !Number.isInteger(least) || least < 1 || least > 10_000)
          throw new XinuError('invalid_argument', 'say how many GB must stay free', {
            field: 'job.params.leastGb',
          });
      },
      effectOf: () => 'free',
      describe: (p) => [{ text: `Tells you when less than ${leastOf(p)} GB are free on your Mac` }],
    },
  );
}
