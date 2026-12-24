import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import type { Output } from '../io.ts';

interface Status {
  runtime: string;
  version: string;
  ready: boolean;
  reason: string | null;
}
interface Installed {
  runtime: string;
  version: string;
  already: boolean;
  ready: boolean;
}

/** `xinu runtime status` and `xinu runtime install <runtime>`: the one runtime that is fetched on the owner's order. */
export async function runtime(client: Client, out: Output, action: string, which?: string): Promise<void> {
  if (action === 'status') {
    const s = await client.get<Status>('/runtime/status');
    const say = s.ready
      ? `the ${s.runtime} runtime ${s.version} is installed and loaded`
      : (s.reason ?? `the ${s.runtime} runtime is not ready`);
    out.put({ runtime: s }, say);
    return;
  }
  if (action === 'install') {
    if (which !== undefined && which !== 'claude')
      throw failed(`the only runtime to install is "claude", not "${which}"`);
    const done = await client.post<Installed>('/runtime/install');
    const say = done.already
      ? `the ${done.runtime} runtime ${done.version} was already installed`
      : `installed the ${done.runtime} runtime ${done.version}`;
    out.put({ installed: done }, say);
    return;
  }
  throw failed('say `xinu runtime status` or `xinu runtime install claude`');
}
