import type { DaemonModule } from '../../src/host.ts';
import { voicesModule as shipped } from '../../src/voices/module.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import { serviceAt } from './counting-service.ts';

/** In the place of the mail that ships, which would register the same kind of account a second time. */
export const mailModule = (): DaemonModule => ({
  ...{ name: 'mail', core: false, requires: [] },
  ...{ wire: () => undefined, work: () => Promise.resolve(), stop: () => Promise.resolve() },
});
/** The same of the Slack that ships. */
export const slackModule = (): DaemonModule => ({ ...mailModule(), name: 'slack' });
/** The same of the texts that ship. */
export const appleMessagesModule = (): DaemonModule => ({ ...mailModule(), name: 'apple-messages' });

/** The module of the voices with made-up mail, Slack and texts beside it, as later lanes bring them. */
export function withChannels(m: DaemonModule, channel = new FixtureChannel()): DaemonModule {
  const channels = channel.module();
  return { ...m, wire: (h) => void (channels.wire(h), m.wire(h)) };
}

/** In the place of `src/voices/module.ts`, by `channels-in-daemon.ts`, as `mailModule` is: what it sends goes to a service that outlives it. */
export function voicesModule(): DaemonModule {
  const channel = new FixtureChannel();
  channel.service = serviceAt(process.env['XINU_TEST_SERVICE'] ?? '', 'sends');
  return withChannels(shipped(), channel);
}
