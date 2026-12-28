import type { Account } from '../connections/types.ts';
import type { MailMessage, Whole } from '../connectors/mail/types.ts';
import { registerSystemJob } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { TRIED, Tries, type Way, isBlocked } from './tries.ts';
import { type FileLook, KIND_WORDS, lookAt } from './true-kind.ts';
import { type ChatSaid, type Odd, oddIn, oddInChat, triedBy } from './who-writes.ts';

/** Who sent a file, as its service says it. */
export interface FileFrom {
  way: Extract<Way, 'mail' | 'telegram' | 'slack'>;
  account: Pick<Account, 'id' | 'space'>;
  who: string;
  ref: string;
}
/** `refused`: why it is not kept, in a sentence. */
export type LookedFile = FileLook & { refused?: string };

/** What stands between the owner and whoever claims to be them, or somebody whom they know. */
export interface Protection {
  readonly tries: Tries;
  /** What is odd about these mails, by their ids. It is written down, and told to the owner once where it is due. */
  mails(a: Account, all: readonly { w: Whole; m: Pick<MailMessage, 'subject' | 'text'> }[]): Map<string, Odd>;
  /** The same for messages of a chat, by their `ref`. */
  chat(way: 'slack' | 'telegram', a: Account, all: readonly ChatSaid[]): Map<string, Odd>;
  /** A file from outside before it is kept. */
  file(name: string, data: Uint8Array, from: FileFrom): LookedFile;
  isBlocked(r: Pick<Reader, 'prepare'>, way: Way, who: string): boolean;
}
declare module '../host.ts' {
  interface PortMap {
    protection: Protection;
  }
}

/** What aims at people who imitate, and never at the owner: it asks them nothing (R-701, R-702). */
export function protectionModule(): DaemonModule {
  return {
    name: 'protection',
    core: false,
    requires: [],
    wire(h) {
      const tries = new Tries(h.clock);
      onNoticeAction(TRIED, tries.act, { alsoSettled: true });
      registerSystemJob('protection.tidy', 'daily@04:50', () =>
        Promise.try(() => {
          h.store.tx((t) => {
            tries.tidy(t);
          });
        }),
      );
      const noted = (
        a: Account,
        way: 'mail' | 'slack' | 'telegram',
        find: (r: Reader) => (readonly [ref: string, odd: Odd])[],
      ): Map<string, Odd> => {
        const found = h.store.readTx(find);
        if (found.length > 0)
          h.store.tx((t) => {
            for (const [ref, odd] of found) tries.note(t, triedBy(a, odd, ref, way));
          });
        return new Map(found);
      };
      h.provide('protection', {
        tries,
        isBlocked,
        mails: (a, all) =>
          noted(a, 'mail', (r) =>
            all.flatMap(({ w, m }) => {
              const odd = oddIn(r, a, w, m);
              return odd === null ? [] : [[w.id, odd] as const];
            }),
          ),
        chat: (way, a, all) =>
          noted(a, way, (r) =>
            all.flatMap((m) => {
              const odd = oddInChat(r, a, m, way);
              return odd === null ? [] : [[m.ref, odd] as const];
            }),
          ),
        file(name, data, from) {
          const look = lookAt(name, data);
          if (look.kind === 'other' || !(look.isDisguised || look.kind === 'test_virus')) return look;
          const what = KIND_WORDS[look.kind];
          const refused = look.isDisguised
            ? `this is ${what}, though its name says something else, so it was not saved`
            : `this is ${what}, so it was not saved`;
          h.store.tx((t) => {
            tries.note(t, {
              ...{ way: from.way, kind: 'file', who: from.who, ref: from.ref },
              ...{ asked: `sent ${what}`, done: 'not saved and not opened' },
              from: { space: from.account.space, account: from.account.id },
              line: `${from.who} sent a file that is ${what}${look.isDisguised ? ' under the name of something else' : ''}. I did not save or open it.`,
            });
          });
          return { ...look, refused };
        },
      });
    },
  };
}
