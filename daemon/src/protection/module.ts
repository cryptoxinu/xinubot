import type { Account } from '../connections/types.ts';
import type { MailMessage, Proof, Whole } from '../connectors/mail/types.ts';
import { registerSystemJob } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { outsideName } from '../policy/outside-name.ts';
import { Tries, type Way } from './tries.ts';
import { type FileLook, KIND_WORDS, lookAt } from './true-kind.ts';
import {
  type ChatSaid,
  type Odd,
  isSomebodys,
  oddIn,
  oddInChat,
  shortName,
  shown,
  triedBy,
} from './who-writes.ts';

/** Who sent a file, as its service says it. */
export interface FileFrom {
  way: Way;
  account: Pick<Account, 'id' | 'space'>;
  /** The name that they chose. */
  who: string;
  /** The address or number that the service gives, by which they can be blocked. */
  address: string | undefined;
  /** Of a mail: whether that address is theirs. A chat vouches for its numbers. */
  proof?: Proof;
  /** The owner has sent it themself. */
  isOwn?: true;
  ref: string;
}
/** `is`: what it is, in a few words, unless it is an ordinary file. */
export type LookedFile = FileLook & { is?: string };

/**
 * What tells the owner of whoever claims to be them, or somebody whom they know. It marks and tells, and holds nothing
 * back. A fault in it leaves everything as it is without it.
 */
export interface Protection {
  readonly tries: Tries;
  /** What is odd about these mails, by their ids. It is written down, and told to the owner once where it is due. */
  mails(a: Account, all: readonly { w: Whole; m: Pick<MailMessage, 'subject' | 'text'> }[]): Map<string, Odd>;
  /** The same for messages of a chat, by their `ref`. */
  chat(way: 'slack' | 'telegram', a: Account, all: readonly ChatSaid[]): Map<string, Odd>;
  /** What a file from outside is. One under a false name is told to the owner. Nothing here opens it. */
  file(name: string, data: Uint8Array, from: FileFrom): LookedFile | undefined;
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
    requires: ['ownerAttempts', 'correspondents'],
    wire(h) {
      const tries = new Tries({
        clock: h.clock,
        attempts: () => h.port('ownerAttempts'),
        people: () => h.port('correspondents'),
      });
      const orElse = <T>(what: string, other: T, fn: () => T): T => {
        try {
          return fn();
        } catch (e) {
          h.log.error('protection.fault', e, { what });
          return other;
        }
      };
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
      ): Map<string, Odd> =>
        orElse(way, new Map<string, Odd>(), () => {
          const found = h.store.readTx(find);
          const tried = found.filter(([, odd]) => odd.isKnown !== true);
          if (tried.length > 0)
            h.store.tx((t) => {
              for (const [ref, odd] of tried) tries.note(t, triedBy(a, odd, ref, way));
            });
          return new Map(found);
        });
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
        file: (name, data, from) =>
          orElse('file', undefined, () => {
            const look = lookAt(name, data);
            if (look.kind === 'other') return look;
            const what = `${look.isInside === true ? 'an archive with ' : ''}${KIND_WORDS[look.kind]}${look.isInside === true ? ' in it' : ''}`;
            const is = look.isDisguised ? `${what}, though its name says something else` : what;
            if ((look.isDisguised || look.kind === 'test_virus') && from.isOwn !== true)
              h.store.tx((t) => {
                const { way, address } = from;
                const who = shortName(from.who);
                const at = way === 'mail' ? shown(address ?? '') : outsideName(address ?? '');
                const named = address === undefined || address === from.who ? who : `${who} (${at})`;
                // Without a proof the address of somebody known can stand there by the will of another.
                const isForged = isSomebodys(t, from.account.space, address, from.proof);
                tries.note(t, {
                  ...{ way, kind: 'harmful', who, address, ref: from.ref },
                  ...(isForged ? { isForged } : {}),
                  ...{ account: from.account, asked: `It sent ${what}`, done: 'It was not opened.' },
                  line: `${isForged ? `Somebody who writes as ${named}` : named} sent a file that is ${what}${look.isDisguised ? ' under the name of something else' : ''}. I did not open it.`,
                });
              });
            return { ...look, is };
          }),
      });
    },
  };
}
