import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataHere } from '../client.ts';
import { failed } from '../failure.ts';
import type { Output } from '../io.ts';

/** For an owner whom no app lets in. It asks nobody, so it works while Xinu Bot is down. */
export function lockOff(out: Output): void {
  const folder = join(dataHere(), 'run');
  if (!existsSync(folder)) throw failed('Xinu Bot has never run in this account');
  writeFileSync(join(folder, 'lock-off'), '', { mode: 0o600, flush: true });
  out.put(
    { lock: 'off' },
    'The lock of your apps goes off when you open one, or within five minutes. Each of your devices is told.',
  );
}
