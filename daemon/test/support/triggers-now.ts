import type { ScriptedDevice } from './scripted-client.ts';

/**
 * The parts of a daemon that are not core begin one after another in its first minute, and this one is late in the line. An
 * app that asks it for something makes it begin at once: here for the key of a hook that is not there.
 */
export const beginNow = (phone: ScriptedDevice): Promise<unknown> =>
  phone.change('POST', '/automations/primary/none/hooks/none/key').catch(() => undefined);
