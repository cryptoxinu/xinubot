import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { onCardAnswer } from '../gateway/mount.ts';
import { registerFacts } from '../policy/index.ts';
import { registerBotCard } from '../tools/bot-cards.ts';
import { FIND_TOOL, findFileTool } from '../tools/find-file/index.ts';
import { registerLinks } from '../web/address-record.ts';
import { validateFilesCard } from '@xinu/proto/validators';
import { cloudSources } from './cloud-source.ts';
import { Finder } from './finder.ts';
import { furtherSources } from './further.ts';
import { Hands } from './hand.ts';
import { folderSources } from './folder-source.ts';
import { documentsSaying, indexSource } from './index-source.ts';
import { mailSources } from './mail-source.ts';
import { macSources } from './mac.ts';
import { MacWaits } from './mac-waits.ts';
import { Picks } from './picks.ts';
import { registerFileSource } from './sources.ts';

/** Finds a file of the owner over a list of places (L47, R-180). It has no timer, no watcher and no index of its own. */
export function findModule(): DaemonModule {
  let hands: Hands | null = null;
  let waiting: MacWaits | undefined;
  return {
    name: 'find',
    core: false,
    requires: ['toolRegistry', 'spaceContext', 'roster', 'blobs'],
    wants: ['retriever'],
    wire(h) {
      const store = () => h.store;
      const { clock } = h;
      const contextOf = (runId: string) => h.port('spaceContext').of(runId);
      const nameOf = (bot: string): string =>
        store().readTx((r) => h.port('roster').find(r, bot)?.file?.name) ?? bot;
      const known = { clock, store, retriever: () => h.port('retriever'), contextOf, nameOf };
      registerFileSource('index', (a) => [indexSource(known, a)]);
      const blobs = () => h.port('blobs');
      registerFileSource('host', (a) => {
        // The core tools bring them, and without those there is no folder to look in.
        const files = h.optional('fileParts');
        if (files === null) return [];
        const parts = { clock, blobs, files: () => files, helper: () => h.optional('helper') };
        return folderSources({ ...parts, saying: (q) => documentsSaying(known, a, q) }, a);
      });
      const room = (): void => h.optional('quotas')?.assertRoom('files');
      const isOn = (port: 'mail' | 'cloudFiles', module: string) => async (): Promise<boolean> =>
        h.optional(port) !== null && (await h.need(module)) === 'ready';
      const mail = { mail: () => h.port('mail').connector, isOn: isOn('mail', 'mail') };
      const cloud = { cloud: () => h.port('cloudFiles'), isOn: isOn('cloudFiles', 'cloud-files') };
      registerFileSource('mail', (a) => mailSources({ store, blobs, room, ...mail }, a));
      registerFileSource('cloud', (a) => cloudSources({ store, room, ...cloud }, a));
      registerFileSource('mac', (a) => [...macSources(h, a), ...furtherSources(h, a)]);
      const picks = new Picks({ clock, newId: idMaker(clock) });
      const finder = new Finder({
        ...{ clock, store },
        picks: (a) => store().readTx((r) => picks.past(r, a)),
        failed: (source, error) => h.log.error('find.source', error, { source }),
        refused: (a, account, question, why) =>
          h.optional('refusedSearches')?.refuse(a.runId, account, question, why),
      });
      const macs = new MacWaits(h, picks, finder);
      macs.wire();
      waiting = macs;
      const drafts = () => h.optional('drafts');
      const mine = new Hands({
        ...{ clock, store, picks, drafts, macs },
        askerOf(runId) {
          const { threadId, bot, space, askedBy } = contextOf(runId);
          return { runId, threadId, bot, space, askedBy };
        },
        failed: (what, error) => h.log.error(`find.${what}`, error),
      });
      hands = mine;
      registerBotCard('files', validateFilesCard);
      onCardAnswer('files', mine.answers());
      h.extend('toolRegistry', (r) =>
        r.register(
          findFileTool({
            store,
            finder: () => finder,
            contextOf,
            picks: () => picks,
            hands: () => mine,
            macs,
            drafts,
          }),
        ),
      );
      registerFacts(FIND_TOOL, '*', []);
      // A name can hold an address that a stranger chose. None is opened for it, and none is noted.
      registerLinks(FIND_TOOL, () => [], { opens: false });
    },
    work() {
      // Once, for a tap whose file was on its way when the daemon ended.
      hands?.resume();
      waiting?.schedule();
      return Promise.resolve();
    },
    stop: () => {
      waiting?.stop();
      return hands?.stop() ?? Promise.resolve();
    },
  };
}
