import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Labels, View } from '@xinu/proto';
import * as validators from '@xinu/proto/validators';
import type { DaemonModule, Host } from '../host.ts';
import { registerCardKind } from '../tools/core-tools.ts';
import { codeViews } from './from-code.ts';
import { viewOperations } from './operations.ts';
import { registerOwnSources } from './own-sources.ts';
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
  }
}

/** Screens that bots compose (L90a): what `send_card` gains (R-407), the card and the routes of a view. */
export function viewsModule(): DaemonModule {
  const guide = readFileSync(join(import.meta.dirname, 'guide.md'), 'utf8');
  return {
    name: 'views',
    core: false,
    requires: ['blobs', 'engine', 'labels', 'redactor'],
    wire(h: Host) {
      let rows: ViewRows | null = null;
      const p = {
        ...{ guide, host: () => h },
        rows: () => (rows ??= new ViewRows({ clock: h.clock, blobs: () => h.port('blobs') })),
      };
      h.provide('viewCards', {
        put(t, { bot, space, threadId, runId, labels, view, fallback }) {
          const whole: View = { v: 1, id: p.rows().newId(), rev: 1, ...view };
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
      h.provide('codeViews', codeViews(p));
      registerOwnSources();
      const { view, ...more } = viewOperations(p);
      const card = { kind: 'view', check: validators.validateViewCard, answered: answerView(p) } as const;
      registerCardKind('view', { ...view, card });
      for (const [op, kind] of Object.entries(more)) registerCardKind(op, kind);
    },
  };
}
