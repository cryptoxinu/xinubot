import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import { FIND_TOOL, findFileTool } from '../tools/find-file/index.ts';
import { registerLinks } from '../web/address-record.ts';
import { Finder } from './finder.ts';
import { indexSource } from './index-source.ts';
import { registerFileSource } from './sources.ts';

/** Finds a file of the owner over a list of places (L47, R-180). It has no timer, no watcher and no index of its own. */
export function findModule(): DaemonModule {
  return {
    name: 'find',
    core: false,
    requires: ['toolRegistry', 'spaceContext', 'retriever', 'roster'],
    wire(h) {
      const store = () => h.store;
      const contextOf = (runId: string) => h.port('spaceContext').of(runId);
      const nameOf = (bot: string): string =>
        store().readTx((r) => h.port('roster').find(r, bot)?.file?.name) ?? bot;
      registerFileSource('index', (a) => [
        indexSource({ clock: h.clock, store, retriever: () => h.port('retriever'), contextOf, nameOf }, a),
      ]);
      const finder = new Finder({
        ...{ clock: h.clock, store },
        picks: () => [],
        failed: (source, error) => h.log.error('find.source', error, { source }),
      });
      h.extend('toolRegistry', (r) => r.register(findFileTool({ store, finder: () => finder, contextOf })));
      registerFacts(FIND_TOOL, '*', []);
      // A name can hold an address that a stranger chose. None is opened for it, and none is noted.
      registerLinks(FIND_TOOL, () => [], { opens: false });
    },
  };
}
