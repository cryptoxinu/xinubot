import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import { systemClock } from '../../clock.ts';
import { createLogger } from '../../log.ts';
import { PatternRedactor } from '../../redact/pattern-redactor.ts';
import { inherited } from '../local/dialer.ts';
import { nearProgram } from './program.ts';

/** Whoever starts it leaves the way to `xinud` here, and the one on which it says the routers. */
const CHANNEL_FD = 3;
const HOST_FD = 4;

/**
 * `xinu-near`: speaks to one device at home, for a connector that a bot wrote and the owner signed (R-631). It holds the key
 * of that device alone, and nothing of the house.
 */
function main(): void {
  const { port } = parseArgs({ options: { port: { type: 'string' } } }).values;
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
  const [stream, host] = [inherited(CHANNEL_FD), inherited(HOST_FD)];
  // It keeps nothing, so there is nothing to put in order.
  for (const s of [stream, host]) s.once('close', () => process.exit(0));
  process.once('SIGTERM', () => process.exit(0));
  nearProgram({ stream, host, port: Number(port), faces: networkInterfaces, clock, log });
}

main();
