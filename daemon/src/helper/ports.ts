import type { DateRow } from '@xinu/proto';
import type { Helper, HelperClient } from './client.ts';

/** Every clock that can stop something (R-122). */
export interface Dates {
  /** In `wire` only: a source and how to read it. */
  register(source: string, read: () => DateRow[]): void;
  /** The rows of every source that could be read, and the names of the others: "not known". */
  read(): { rows: DateRow[]; notKnown: string[] };
}

/** In `wire` only, through `Host.extend`: what a lane answers when Xinu Host asks for it. */
export type HostAnswers = Pick<HelperClient, 'handle'>;

declare module '../host.ts' {
  interface PortMap {
    helper: Helper;
    dates: Dates;
    hostAnswers: HostAnswers;
  }
}
