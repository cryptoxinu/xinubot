import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Labels, View } from '@xinu/proto';
import * as validators from '@xinu/proto/validators';
import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule, Host } from '../host.ts';
import { registerCardKind } from '../tools/core-tools.ts';
import { codeViews } from './from-code.ts';
import { viewOperations } from './operations.ts';
import { registerOwnSources } from './own-sources.ts';
import { registerStateSources } from './state-sources.ts';
import { KeptViews } from './keep.ts';
import { mountKept } from './kept-routes.ts';
import { LiveViews } from './live.ts';
import { answerView, mountViews } from './routes.ts';
import type { Tx } from '../store/index.ts';
import { ViewRows, cardOf } from './store.ts';

/** A view that code composes. A bot reads it and cannot change it. */
export interface CodeView {
  bot: string;
  space: string;
  threadId: string;
  runId: string;
  /** Of all that stands in it. */
  labels: Labels;
  view: Omit<View, 'v' | 'id' | 'rev'>;
  /** The whole of it in words, where a bot is to know more than its title and its lead. */
  fallback?: string;
}
export interface ViewCards {
  /** Shows it in the talk, and gives the id of its card. Its texts are clean already. */
  put(t: Tx, v: CodeView): string;
}

declare module '../host.ts' {
  interface PortMap {
    viewCards: ViewCards;
    /** For a part whose views come and go with a thing of its own, as the pages of a system (L41). */
    keptViews: Pick<KeptViews, 'keep' | 'remove' | 'restore'>;
  }
}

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
      h.provide('viewCards', {
        put(t, { bot, space, threadId, runId, labels, view, fallback }) {
          // Its own id last: a view that was drawn before brings one along, and two of them would be the same.
          const whole: View = { ...view, v: 1, id: p.rows().newId(), rev: 1 };
          const card = cardOf(whole, false);
          const cardId = t.putCard({
            ...{ kind: 'view', threadId, runId, labels, createdBy: 'engine', body: card.body },
            fallback: fallback ?? card.fallback,
          });
          const row = { bot, space, threadId, cardId, whole, untrusted: labels.untrusted };
          p.rows().add(t, row, { by: 'code', labels });
          return cardId;
        },
      });
      mountViews(p);
      mountKept(() => kept);
      h.provide('keptViews', kept);
      registerSystemJob('views.sweep', 'daily@04:35', () =>
        Promise.try(() => kept.sweep((fn) => h.store.tx(fn))),
      );
      h.provide('codeViews', codeViews(p));
      registerOwnSources();
      registerStateSources(h);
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
