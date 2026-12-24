import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as validators from '@xinu/proto/validators';
import { onCardAnswer } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { registerBotCard } from '../tools/bot-cards.ts';
import { type SendOperation, viewOperations } from './operations.ts';
import { answerView, mountViews } from './routes.ts';
import { ViewRows } from './store.ts';

/**
 * Screens that bots compose (L90a). `operations` is what `send_card` gains (R-407): with L07 in the same build, `wire`
 * hands each of the four to its `registerCardKind`.
 */
export function viewsModule(): DaemonModule & { operations(): Record<string, SendOperation> } {
  let host: Host | null = null;
  let rows: ViewRows | null = null;
  const h = (): Host => {
    if (host === null) throw new Error('the views are not wired yet');
    return host;
  };
  const p = {
    host: h,
    rows: () => (rows ??= new ViewRows({ clock: h().clock, blobs: () => h().port('blobs') })),
    guide: readFileSync(join(import.meta.dirname, 'guide.md'), 'utf8'),
  };
  return {
    name: 'views',
    core: false,
    requires: ['blobs', 'engine', 'labels', 'redactor'],
    wire(wired) {
      host = wired;
      rows = null;
      mountViews(p);
      registerBotCard('view', validators.validateViewCard);
      onCardAnswer('view', answerView(p));
    },
    operations: () => viewOperations(p),
  };
}
