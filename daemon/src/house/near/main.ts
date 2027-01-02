import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import { systemClock } from '../../clock.ts';
import { createLogger } from '../../log.ts';
import { PatternRedactor } from '../../redact/pattern-redactor.ts';
import { inherited } from '../local/dialer.ts';
import { type Faces, isFrom } from './judge.ts';
import { received } from './received.ts';
import { simulatedOpen } from './send.ts';
import { nearProgram } from './program.ts';

/** Whoever starts it leaves the way to `xinud` here, and the one on which it says the routers. */
const CHANNEL_FD = 3;
const HOST_FD = 4;
/** The home of the simulated house, in which this machine stands at an address of its own. */
const PLAYED: Faces = { simulated: [{ address: '127.0.0.9', cidr: '127.0.0.9/8', internal: false }] };
/** There every connection leaves from here, whatever it goes to. */
const PLAYED_FROM = '127.0.0.1';

/**
 * `xinu-near`: speaks to one device at home, for a connector that a bot wrote and the owner signed (R-631). It holds the key
 * of that device alone, and nothing of the house.
 */
function main(): void {
  const options = { port: { type: 'string' }, simulated: { type: 'boolean' } } as const;
  const { port, simulated } = parseArgs({ options }).values;
  if (port === undefined || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65_535)
    throw new Error('it needs --port');
  const clock = systemClock;
  const log = createLogger({
    write: (line) => process.stderr.write(line),
    ...{ clock, redactor: new PatternRedactor() },
  });
  process.on('uncaughtException', (e) => {
    log.error('near.crashed', e);
    process.exit(1);
  });
  const stream = inherited(CHANNEL_FD);
  const channel = () => {
    SIMULATED: if (simulated === true && process.send === undefined)
      return { host: inherited(HOST_FD), open: simulatedOpen };
    if (process.send === undefined) throw new Error('the host channel is missing');
    return received();
  };
  const { host, open } = channel();
  // It keeps nothing, so there is nothing to put in order.
  for (const s of [stream, host]) s.once('close', () => process.exit(0));
  process.once('SIGTERM', () => process.exit(0));
  let faces: () => Faces = networkInterfaces;
  let from = (address: string, on: string): boolean => isFrom(address, networkInterfaces(), on);
  // The simulated house has its own network table in development builds.
  SIMULATED: if (simulated === true) [faces, from] = [() => PLAYED, (address) => address === PLAYED_FROM];
  nearProgram({ stream, host, open, port: Number(port), faces, isFrom: from, clock, log });
}

main();
