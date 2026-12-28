import type { Account } from '../connections/types.ts';
import type { MailMessage, Whole } from '../connectors/mail/types.ts';
import { registerSystemJob } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { Tries, type Way } from './tries.ts';
import { type FileLook, KIND_WORDS, lookAt } from './true-kind.ts';
import { type ChatSaid, type Odd, oddIn, oddInChat, triedBy } from './who-writes.ts';

/** Who sent a file, as its service says it. */
export interface FileFrom {
  way: Way;
  account: Pick<Account, 'id' | 'space'>;
  who: string;
  /** The address or number alone, by which they can be blocked. */
  address: string | undefined;
  ref: string;
}
/** The argument by which a tool asks for such a file once more. */
export const ANYWAY = 'saveAnyway';
/** `is`: what it is, in a few words, unless it is an ordinary file. `refused`: why it is not kept, in a sentence. */
export type LookedFile = FileLook & { is?: string; refused?: string };

/** What stands between the owner and whoever claims to be them, or somebody whom they know. */
export interface Protection {
  readonly tries: Tries;
  /** What is odd about these mails, by their ids. It is written down, and told to the owner once where it is due. */
  mails(a: Account, all: readonly { w: Whole; m: Pick<MailMessage, 'subject' | 'text'> }[]): Map<string, Odd>;
  /** The same for messages of a chat, by their `ref`. */
  chat(way: 'slack' | 'telegram', a: Account, all: readonly ChatSaid[]): Map<string, Odd>;
  /** A file from outside before it is kept. `isAnyway`: the owner wants this one, so it is kept and told what it is. */
  file(name: string, data: Uint8Array, from: FileFrom, isAnyway?: boolean): LookedFile;
  isBlocked(r: Reader, way: Way, who: string): boolean;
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
    requires: ['ownerAttempts'],
    wire(h) {
      const tries = new Tries({ clock: h.clock, attempts: () => h.port('ownerAttempts') });
      onNoticeAction('who_tried', tries.act, { alsoSettled: true });
      registerSystemJob('protection.tidy', 'daily@04:50', () =>
        Promise.try(() => {
          h.store.tx((t) => {
            tries.tidy(t);
          });
        }),
      );
      const noted = (
        a: Account,
        way: Way,
        find: (r: Reader) => (readonly [ref: string, odd: Odd])[],
      ): Map<string, Odd> => {
        const found = h.store.readTx(find);
        const tried = found.filter(([, odd]) => odd.isKnown !== true);
        if (tried.length > 0)
          h.store.tx((t) => {
            for (const [ref, odd] of tried) tries.note(t, triedBy(a, odd, ref, way));
          });
        return new Map(found);
      };
      h.provide('protection', {
        tries,
        isBlocked: (r, way, who) => tries.isBlocked(r, way, who),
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
        file(name, data, from, isAnyway = false) {
          const look = lookAt(name, data);
          if (look.kind === 'other') return look;
          const what = KIND_WORDS[look.kind];
          const is = look.isDisguised ? `${what}, though its name says something else` : what;
          if (isAnyway || !(look.isDisguised || look.kind === 'test_virus')) return { ...look, is };
          h.store.tx((t) => {
            tries.note(t, {
              ...{ way: from.way, kind: 'harmful', who: from.who, address: from.address, ref: from.ref },
              ...{
                account: from.account,
                asked: `It sent ${what}`,
                done: 'It was not saved and not opened.',
              },
              line: `${from.who} sent a file that is ${what}${look.isDisguised ? ' under the name of something else' : ''}. I did not save or open it. Tell me if you want it.`,
            });
          });
          const refused = `this is ${is}, so it was not saved. If the owner wants this file, ask for it again with ${ANYWAY}`;
          return { ...look, is, refused };
        },
      });
    },
  };
}
