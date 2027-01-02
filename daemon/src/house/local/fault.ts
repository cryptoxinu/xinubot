import type { HouseFault } from '@xinu/proto/house';

type Why = NonNullable<HouseFault['why']>;
const CODES: Readonly<Record<Why, HouseFault['code']>> = {
  wrong_code: 'invalid_argument',
  no_room: 'conflict',
  full: 'conflict',
  no_answer: 'house_no_answer',
  not_known: 'not_found',
  not_allowed: 'house_refused',
  outside: 'house_refused',
  not_permitted: 'permission_missing',
  still_listed: 'tool_failed',
};

/** Why something at the house did not happen. It carries one of these words and nothing that a device said. */
export class HouseError extends Error {
  readonly fault: HouseFault;
  constructor(why: Why) {
    super(why);
    this.fault = { code: CODES[why], why };
  }
}

/** Stop waiting without cancelling the underlying work. */
export function aborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(new HouseError('no_answer'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
