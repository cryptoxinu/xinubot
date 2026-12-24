import { setTimeout as wait } from 'node:timers/promises';
import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import type { Output } from '../io.ts';

interface Status {
  runtime: string;
  version: string;
  ready: boolean;
  reason: string | null;
  installing: string | null;
  error: string | null;
}
interface Started {
  runtime: string;
  version: string;
  already: boolean;
  started: boolean;
  ready: boolean;
}

/** How often to poll `status` while an install runs, and for how long before giving up. */
const POLL_MS = 1_000;
const POLL_MAX = 20 * 60; // 20 minutes of one-second polls

/** `xinu runtime status` and `xinu runtime install <runtime>`: the one runtime that is fetched on the owner's order. */
export async function runtime(client: Client, out: Output, action: string, which?: string): Promise<void> {
  if (action === 'status') {
    const s = await client.get<Status>('/runtime/status');
    const say = s.ready
      ? `the ${s.runtime} runtime ${s.version} is installed and loaded`
      : s.installing !== null
        ? `installing the ${s.runtime} runtime ${s.version}: ${s.installing}`
        : (s.reason ?? `the ${s.runtime} runtime is not ready`);
    out.put({ runtime: s }, say);
    return;
  }
  if (action === 'install') {
    if (which !== undefined && which !== 'claude')
      throw failed(`the only runtime to install is "claude", not "${which}"`);
    // The install answers at once; it runs in the background and we follow its progress through `status` (LN-15).
    const begun = await client.post<Started>('/runtime/install');
    if (begun.already) {
      out.put({ installed: begun }, `the ${begun.runtime} runtime ${begun.version} was already installed`);
      return;
    }
    let shown: string | null = null;
    for (let i = 0; i < POLL_MAX; i++) {
      await wait(POLL_MS);
      const s = await client.get<Status>('/runtime/status');
      if (s.ready) {
        out.put({ runtime: s }, `installed the ${s.runtime} runtime ${s.version}`);
        return;
      }
      if (s.error !== null) throw failed(`the ${s.runtime} runtime install failed: ${s.error}`);
      if (s.installing !== null && s.installing !== shown) {
        shown = s.installing;
        out.say(s.installing);
      }
    }
    throw failed(`the ${begun.runtime} runtime install did not finish in time; read \`xinu runtime status\``);
  }
  throw failed('say `xinu runtime status` or `xinu runtime install claude`');
}
