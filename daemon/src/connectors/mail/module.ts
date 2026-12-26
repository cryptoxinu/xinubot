import { registerAccountTool } from '../../web/accounts.ts';
import type { Reader } from '../../engine/rows.ts';
import { registerConnection, registerGuide, registerSuite } from '../../connections/registry.ts';
import { googleGuide } from '../../connections/guides/google.ts';
import { microsoftGuide } from '../../connections/guides/microsoft.ts';
import { googleSuite } from '../../connections/suites/google.ts';
import { microsoftSuite } from '../../connections/suites/microsoft.ts';
import type { DaemonModule } from '../../host.ts';
import { registerFacts } from '../../policy/index.ts';
import type { Store } from '../../store/index.ts';
import {
  registerPeopleSource,
  registerSampleSource,
  registerTargetBuilder,
  registerThreadSource,
} from '../../voices/ports.ts';
import { MAIL_TOOL, mailTool } from '../../tools/mail/index.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import { isKnown } from '../shared/handles.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { checkDigest } from '../shared/message-source.ts';
import { grantLimit, sendFacts } from '../shared/send-guard.ts';
import { MailClient } from './client.ts';
import { mailDescriptors } from './descriptors.ts';
import { GMAIL, Gmail } from './gmail.ts';
import { GRAPH, Graph } from './graph.ts';
import { MailConnector } from './index.ts';
import { linksIn } from './links.ts';
import { type MailWatcher, Poller } from './poller.ts';
import { mailSamples, mailTargets, mailThreads, peopleWrittenTo } from './voices.ts';

/**
 * What this part gives to others. Two places are open for L20b and closed until then: nobody calls `watch`, so no mailbox
 * is asked for news, and there is no way to send, here or anywhere below.
 */
export interface MailPort {
  connector: MailConnector;
  /** For the writer of drafts (L13a): reading a thread, making the target of a mail, and whom the owner writes to. */
  threads: ReturnType<typeof mailThreads>;
  targets: ReturnType<typeof mailTargets>;
  people: ReturnType<typeof peopleWrittenTo>;
  /** The owner's own mails, for the voices, when the owner asks for it. */
  samples: ReturnType<typeof mailSamples>;
  /** In `wire`, through `Host.extend`: who wants to hear of new mail (L20b). */
  watch(w: MailWatcher): void;
  sendFacts: typeof sendFacts;
  grantLimit: typeof grantLimit;
  checkDigest: typeof checkDigest;
}
declare module '../../host.ts' {
  interface PortMap {
    mail: MailPort;
  }
}

/** The owner's mail at Google and Microsoft 365: read, searched and drafted from, and never changed. */
export function mailModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}): DaemonModule {
  let poller: Poller | null = null;
  return {
    name: 'mail',
    core: false,
    requires: [
      ...(['connections', 'policy', 'toolRegistry', 'guardedDialer', 'redactor'] as const),
      ...(['refusedSearches', 'quotas'] as const),
    ],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const backends = {
        gmail: new Gmail(new MailClient({ http, clock, provider: GMAIL })),
        graph: new Graph(new MailClient({ http, clock, provider: GRAPH }), clock),
      };
      const connector = new MailConnector({
        ...{ clock, store, backends, mask },
        connections: () => h.port('connections'),
      });
      const knows = (r: Reader, space: string, handle: string): boolean => isKnown(r, space, handle);
      const made = new Poller({ clock, store, mail: connector, log: () => h.log, knows });
      poller = made;

      // The lane with the first part of a suite registers it (R-146).
      registerSuite(googleSuite(() => h.port('connections').ask));
      registerSuite(microsoftSuite());
      registerGuide(googleGuide);
      registerGuide(microsoftGuide);
      for (const d of mailDescriptors({ clock, store, mail: connector, poller: made, backends, mask }))
        registerConnection(d);

      const tool = mailTool({
        ...{ store, mail: connector },
        refused: () => h.port('refusedSearches'),
        room: () => h.port('quotas').assertRoom('files'),
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(MAIL_TOOL, '*', []);
      // An address in a mail is one that a stranger chose, so no page is opened by itself to show it.
      registerLinks(MAIL_TOOL, linksIn, { opens: false });
      registerAccountTool('mail', MAIL_TOOL);

      const parts = { mail: connector, store, clock, mask };
      const [threads, targets] = [mailThreads(parts), mailTargets(parts)];
      const [people, samples] = [peopleWrittenTo(parts), mailSamples(parts)];
      registerThreadSource('mail', threads);
      registerTargetBuilder('mail', targets);
      registerPeopleSource('mail', people);
      registerSampleSource('mail', samples);
      h.provide('mail', {
        ...{ connector, sendFacts, grantLimit, checkDigest, threads, targets, people, samples },
        watch: (w) => made.watch(w),
      });
    },
    work() {
      poller?.start();
      return Promise.resolve();
    },
    async stop() {
      await poller?.stop();
    },
  };
}
