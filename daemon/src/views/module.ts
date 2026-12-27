import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as validators from '@xinu/proto/validators';
import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule, Host } from '../host.ts';
import { registerCardKind } from '../tools/core-tools.ts';
import { codeViews } from './from-code.ts';
import { viewOperations } from './operations.ts';
import { registerOwnSources } from './own-sources.ts';
import { KeptViews } from './keep.ts';
import { mountKept } from './kept-routes.ts';
import { LiveViews } from './live.ts';
import { answerView, mountViews } from './routes.ts';
import { ViewRows } from './store.ts';

/** Screens that bots compose (L90a): what `send_card` gains (R-407), the card and the routes of a view. */
export function viewsModule(): DaemonModule {
  const guide = readFileSync(join(import.meta.dirname, 'guide.md'), 'utf8');
  let live: LiveViews | null = null;
  let undo: (() => void) | null = null;
  return {
    name: 'views',
    core: false,
    requires: ['blobs', 'engine', 'labels', 'redactor'],
    wire(h: Host) {
      const rows = new ViewRows({ clock: h.clock, blobs: () => h.port('blobs') });
      const own = { host: () => h, rows: () => rows };
      const views = new LiveViews(own);
      live = views;
      const p = { ...own, guide, live: () => views };
      const kept = new KeptViews({ clock: h.clock, rows: p.rows });
      mountViews(p);
      mountKept(() => kept);
      registerSystemJob('views.sweep', 'daily@04:35', () =>
        Promise.try(() => kept.sweep((fn) => h.store.tx(fn))),
      );
      h.provide('codeViews', codeViews(p));
      registerOwnSources();
      const { view, ...more } = viewOperations(p);
      const card = {
        kind: 'view',
        check: validators.validateViewCard,
        answered: answerView(() => kept),
      } as const;
      registerCardKind('view', { ...view, card });
      for (const [op, kind] of Object.entries(more)) registerCardKind(op, kind);
    },
    work(h, t) {
      undo?.();
      const off = h.store.onCommit((events) => (t.live() ? live?.saw(events) : undefined));
      undo = off;
      t.signal.addEventListener('abort', off, { once: true });
      return Promise.resolve();
    },
    stop() {
      undo?.();
      return Promise.resolve();
    },
  };
}
