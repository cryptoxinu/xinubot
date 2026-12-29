import { parseArgs } from 'node:util';
import { systemClock } from '../../clock.ts';
import { createLogger } from '../../log.ts';
import { PatternRedactor } from '../../redact/pattern-redactor.ts';
import type { MatterDialer } from '../ports.ts';
import { Authorities } from './authority.ts';
import { inherited, loopbackDialer } from './dialer.ts';
import { homeDialer } from './home-dialer.ts';
import { HomeNews, firstPlace, isSamePlace } from './home-news.ts';
import { MatterDriver } from './matter/driver.ts';
import { HouseProgram } from './program.ts';
import { secretsOver } from './secrets.ts';
import { dialedSigns } from './signs.ts';
import { Things } from './things.ts';
import { WaysOut } from './ways-out.ts';

/** Whoever starts it leaves the channel here, and the way to the secrets and to what it says of the network. */
const CHANNEL_FD = 3;
const SECRETS_FD = 4;
/** For the devices to hear that it goes. */
const LAST_MS = 5_000;

/**
 * `xinu-house`: the one program that speaks with the devices of the home. With `--hub` it is the program of a simulated
 * house and knows the loopback interface alone. Else its home is the one that Xinu Host says, and until that is known it
 * starts nothing and opens no socket.
 */
async function main(): Promise<void> {
  // The house asks nobody on the internet, whatever a library may want of it (R-460).
  globalThis.fetch = () => Promise.reject(new Error('the house asks nothing on the internet'));
  const { dir, hub } = parseArgs({ options: { dir: { type: 'string' }, hub: { type: 'string' } } }).values;
  if (dir === undefined) throw new Error('it needs --dir');
  const clock = systemClock;
  const log = createLogger({
    write: (line) => process.stderr.write(line),
    ...{ clock, redactor: new PatternRedactor() },
  });
  process.on('uncaughtException', (e) => {
    log.error('house.crashed', e);
    process.exit(1);
  });
  let program: HouseProgram | null = null;
  const end = (): void => {
    clock.setTimer(LAST_MS, () => process.exit(1));
    void (program?.stop() ?? Promise.resolve()).then(() => process.exit(0));
  };
  const stream = inherited(CHANNEL_FD);
  stream.once('close', end);
  process.once('SIGTERM', end);
  const news = new HomeNews(clock);
  const ways = new WaysOut();
  const authorities = new Authorities(clock);
  const secrets = secretsOver(inherited(SECRETS_FD), ways, news, authorities);

  const real = async (): Promise<MatterDialer> => {
    const place = await firstPlace(news);
    // The sockets stand at the addresses of that place. With others `xinud` starts the program again.
    news.onPlace((now) => {
      if (isSamePlace(now, place)) return;
      log.info('house.place_changed');
      end();
    });
    const broken = (e: unknown): void => {
      log.error('house.socket_failed', e);
      end();
    };
    return homeDialer({ log, clock, place, home: news.home, ways, broken });
  };
  const dialer = hub === undefined ? await real() : loopbackDialer({ log, clock, hub: Number(hub) });
  const things = new Things({ dir, clock });
  program = new HouseProgram({
    ...{ stream, clock, log, authorities, signs: dialedSigns({ dialer, clock, log }) },
    interface: () => dialer.interface(),
    drivers: [new MatterDriver({ dir, dialer, secrets, clock, log, things })],
  });
  void program.start();
}

void main();
