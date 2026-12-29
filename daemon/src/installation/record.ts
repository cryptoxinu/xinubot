import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { HostedSeen } from './index.ts';

/**
 * Asked once, before anything works. An error is no answer: the start ends with it, as a hosted installation that took
 * itself for the operator's own would leave out all that protects its person. A Xinu Host that does not know the
 * question never hosted anybody.
 */
export async function readRecord(helper: Helper): Promise<HostedSeen | null> {
  try {
    return (await helper.call('system.record', {})).record ?? null;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'unsupported') return null;
    throw e;
  }
}
