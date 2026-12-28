import { registerConnection, registerGuide } from '../../connections/registry.ts';
import { findRow, stateOf } from '../../connections/rows.ts';
import { requireFirstWords } from '../../bots/designer/opening.ts';
import { registerSystemJob } from '../../engine/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerFacts } from '../../policy/index.ts';
import { NOTES_KEYS, notesIn } from '../../policy/notes-items.ts';
import { itemsInForce } from '../../policy/signed-items.ts';
import type { Store } from '../../store/index.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerLinks } from '../../web/address-record.ts';
import { AccountWork } from '../shared/account-work.ts';
import { type MaskSecrets, masker } from '../shared/mask.ts';
import { forgetNotes, notesDescriptor } from './descriptor.ts';
import { notesGuide } from './guide.ts';
import { NotesReader } from './reader.ts';
import { APPLE_NOTES, registerNotesSigning } from './signing.ts';
import { NOTES_TOOL, linksIn, notesTool } from './tool.ts';

/**
 * Apple's Notes, read by the Mac app on a Mac where the owner is signed in (R-640). Setup asks for accounts and
 * folders. Only the owner's signature lets a bot search or read notes.
 */
export function notesModule(): DaemonModule {
  return {
    name: 'apple-notes',
    core: false,
    requires: ['policy', 'policyChanges', 'toolRegistry', 'redactor', 'ownerNotes'],
    wants: ['connections'],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const mask: MaskSecrets = (text) => masker(h.port('redactor'))(text);
      const connections = () => h.port('connections');
      const notes = () => h.port('ownerNotes');
      const changes = () => h.port('policyChanges');

      registerGuide(notesGuide);
      const descriptor = notesDescriptor({
        ...{ clock, store, notes, mask, changes },
        failed: (account, reason) => {
          connections().reportFailure(account, reason);
        },
      });
      registerConnection(descriptor);
      registerNotesSigning(clock, descriptor.beforeStage, (id) => {
        goOn(id).catch((e: unknown) => {
          // The row says what is missing, and its button tries it again.
          h.log.error('notes.after_signature', e, { account: id });
        });
      });
      /** The owner has signed, which was the last thing asked of them. What is left of the set-up is done here. */
      async function goOn(id: string): Promise<void> {
        const row = store().readTx((r) => findRow(r, id));
        // One that works goes on with what was signed.
        if (row === null || (row.state === 'ok' && stateOf(row).guide === undefined)) return;
        const by = { deviceId: 'host', clientOpId: '' };
        for (let at = 0; at <= notesGuide.steps.length; at += 1)
          if ((await connections().check(id, by)).status !== 'ready') return;
      }

      const work = new AccountWork({ clock, store, connections });
      const reader = new NotesReader({ clock, store, notes, work });
      const mayMakeCard = (runId: string): void => {
        store().readTx((r) => {
          requireFirstWords(r, runId);
        });
      };
      h.extend('toolRegistry', (r) => r.register(notesTool({ store, reader, mask, changes, mayMakeCard })));
      registerFacts(NOTES_TOOL, '*', []);
      registerLinks(NOTES_TOOL, linksIn, { opens: false });
      registerAccountTool(APPLE_NOTES, NOTES_TOOL);
      registerSystemJob('notes.tidy', 'daily@04:40', () =>
        Promise.resolve(
          store().tx((t) => {
            // A rule known only to Xinu Host has no date. It was already cleared here.
            const left = itemsInForce(t, 'thing_setting')
              .filter((i) => i.since > 0 && i.key.startsWith(NOTES_KEYS))
              .flatMap((i) => notesIn(i.key) ?? []);
            for (const id of left) if (findRow(t, id) === null) forgetNotes(t, { changes }, id);
          }),
        ),
      );
    },
  };
}
