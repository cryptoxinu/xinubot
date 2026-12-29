import type { CanSend, JsonObject, Labels, SendTarget } from '@xinu/proto';
import type { Tx } from '../../src/store/index.ts';
import { sourceRef } from '../../src/connections/registry.ts';
import { registerRepliedTo, registerSubjectRule } from '../../src/policy/registries.ts';
import type { DaemonModule } from '../../src/host.ts';
import { cutTo } from '../../src/voices/exemplars.ts';
import { type HeldFile, type Sender, bytesOf, filesOf, registerSender } from '../../src/outbound/senders.ts';
import {
  type ThreadSource,
  type Waiting,
  registerPeopleSource,
  registerTargetBuilder,
  registerThreadSource,
} from '../../src/voices/ports.ts';
import { unanswered } from '../../src/voices/unanswered.ts';
import type { Account, Attachment, Excerpt, Recipient, ThreadRef } from '../../src/voices/types.ts';
import { Counting } from '../support/counting.ts';
import { fakeModule } from '../support/fake-start.ts';
import { subjectOfSend } from './fixture-tools.ts';

export interface FixtureMessage {
  id: string;
  /** The address of the sender; null for the owner. */
  from: string | null;
  at: number;
  text: string;
}
export interface FixtureThread {
  conversation: string;
  subject?: string;
  people: string[];
  messages: FixtureMessage[];
}

/** The kinds of account, and the channel of each. Their outside is this object. */
const KINDS = { mail: 'mail', slack: 'slack', apple_messages: 'text' } as const;
type Kind = keyof typeof KINDS;
export const accountId = (kind: Kind, space: string): string =>
  `acc_${`${kind}${space}`
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .padStart(26, '0')}`;

/** Mail, Slack and texts as the later lanes bring them: with threads, people and signature blocks that a test puts there. */
export class FixtureChannel {
  readonly threads = new Map<string, FixtureThread>();
  /** The owner's last messages, by address. */
  readonly own = new Map<string, string[]>();
  readonly people: { handle: string; name: string | null; count: number }[] = [];
  block: string | null = 'Sam Doe\nAcorn Works, Example Street 1';
  /** Where a mail that is answered wants its answers, when that is not who wrote it. */
  answers: string[] = [];
  /** What was asked of it. */
  readonly asked: string[] = [];
  /** Set, and nothing can be read. */
  down = false;
  /** Called while it is being asked something before a send, and waited for. */
  during: ((what: string) => unknown) | null = null;
  /** What was sent, with the key of each. A test can put another service in its place. */
  service: Pick<Counting, 'effect' | 'look'> = new Counting();
  /** Whether the channel can send now. */
  can: CanSend = 'ok';
  /** Whether it says whom a permission would be for, as a connector does that a grant can send by. */
  hasSubjects = false;
  /** The files that went beside the attachments of a target. */
  readonly files: HeldFile[] = [];
  /** The authority that came with each send. */
  readonly given: (string | null)[] = [];

  /** A conversation, and the ref that a read of it would have given. */
  thread(kind: Kind, space: string, t: FixtureThread): ThreadRef {
    this.threads.set(t.conversation, t);
    return this.#refOf(kind, accountId(kind, space), t, t.messages.at(-1)?.id ?? '');
  }
  #refOf(kind: Kind, account: string, t: FixtureThread, last: string): ThreadRef {
    const at = { account };
    const channel = KINDS[kind];
    if (channel === 'mail') return { channel, ...at, threadId: t.conversation, messageId: last };
    return channel === 'slack'
      ? { channel, ...at, conversation: t.conversation }
      : { channel, ...at, chat: t.conversation };
  }
  #of(ref: ThreadRef): FixtureThread {
    const found = this.threads.get(ref['threadId'] ?? ref['conversation'] ?? ref['chat'] ?? '');
    if (this.down || found === undefined) throw new Error('the fixture cannot be read');
    return found;
  }
  /** Who is in a chat by now, as a real channel says it in the target. */
  members = 'm';
  /** From whom a mail goes by now. Null: as the draft says. */
  from: string | null = null;

  excerpt(ref: ThreadRef, maxTokens: number): Promise<Excerpt> {
    return this.#asks('excerpt').then(() => {
      const t = this.#of(ref);
      const newest = t.messages.at(-1);
      if (newest === undefined) throw new Error('an empty thread');
      const labels: Labels = {
        ...{ spaces: [], private: true, untrusted: t.messages.some((m) => m.from !== null) },
        privateSources: [sourceRef(ref.account, t.conversation)],
      };
      const lines = t.messages.map((m) => `${m.from ?? 'you'}: ${m.text}`).join('\n');
      return {
        ...{ text: cutTo(lines, maxTokens), origin: 'untrusted', labels, conversation: t.conversation },
        ...(t.subject === undefined ? {} : { subject: t.subject }),
        ...(t.people.length === 0 ? {} : { people: t.people }),
        newest: { id: newest.id, own: newest.from === null, at: newest.at, text: newest.text },
        newestIncomingId: t.messages.findLast((m) => m.from !== null)?.id ?? null,
        unanswered: unanswered(t.messages, (m) => m.from === null).map(({ id, text, from }) => ({
          ...{ id, text },
          ...(from === null ? {} : { from: [from] }),
        })),
      };
    });
  }
  ownLast(_: Account, to: string[]): Promise<string[]> {
    this.asked.push('ownLast');
    return Promise.resolve(to.length === 1 ? (this.own.get(to[0] ?? '') ?? []).slice(0, 2) : []);
  }
  /** What waits for the owner in every conversation with these people, or in the one that is named as the recipient. */
  waiting(kind: Kind, account: Account, to: string[]): Promise<Waiting[]> {
    return this.#asks('waiting').then(() => {
      if (this.down) throw new Error('the fixture cannot be read');
      const theirs = [...this.threads.values()].filter(
        (t) => to.includes(t.conversation) || t.people.some((p) => to.includes(p)),
      );
      return theirs.flatMap((t) =>
        unanswered(t.messages, (m) => m.from === null).map((m) => ({
          text: m.text,
          thread: this.#refOf(kind, account.id, t, m.id),
          ...(m.from === null ? {} : { from: m.from }),
        })),
      );
    });
  }
  /** What it has registered to read by, for a test of a channel that can do less. */
  readonly sources = new Map<string, ThreadSource>();
  build(
    kind: Kind,
    account: Account,
    to: Recipient[],
    subject: string | undefined,
    thread: ThreadRef | undefined,
    given: Attachment[] = [],
  ): Promise<SendTarget> {
    this.asked.push('build');
    const attachments = given.map((a) => ({ name: a.name, sha256: a.sha256, size: a.size ?? 0 }));
    const of = (k: Recipient['kind']): string[] => to.filter((r) => r.kind === k).map((r) => r.handle);
    const base = { account: account.id, attachments };
    if (KINDS[kind] === 'mail')
      return Promise.resolve({
        ...{ channel: 'mail', ...base, to: of('to'), cc: of('cc'), bcc: of('bcc'), subject: subject ?? '' },
        ...(thread === undefined
          ? {}
          : { replyTo: { threadId: thread['threadId'] ?? '', messageId: thread['messageId'] ?? '' } }),
      } as SendTarget);
    if (KINDS[kind] === 'slack')
      return Promise.resolve({
        ...{
          channel: 'slack',
          ...base,
          conversation: thread?.['conversation'] ?? `dm:${of('to').join('+')}`,
        },
        audienceDigest: 'a',
      } as SendTarget);
    return Promise.resolve({
      ...{ channel: 'text', ...base, chat: thread?.['chat'] ?? of('to').join('+'), participants: of('to') },
      membersDigest: this.members,
    } as SendTarget);
  }

  /** Registers it, as a connector does in `wire`. `kinds`: those that no real connector of this daemon brings. */
  module(kinds = Object.keys(KINDS) as Kind[]): DaemonModule {
    return fakeModule('fixture-channel', {
      wire: () => {
        for (const kind of kinds) {
          const source: ThreadSource = {
            excerpt: (ref, most) => this.excerpt(ref, most),
            ownLast: (account, to) => this.ownLast(account, to),
            waiting: (account, to) => this.waiting(kind, account, to),
          };
          this.sources.set(kind, source);
          registerThreadSource(kind, source);
          registerTargetBuilder(kind, {
            channel: KINDS[kind],
            build: (account, to, subject, thread, files) =>
              this.build(kind, account, to, subject, thread, files),
            ...(kind === 'mail'
              ? {
                  signature: async () => (await this.#asks('signature'), this.block),
                  answersTo: () => Promise.resolve(this.answers),
                }
              : {}),
            fits: (h) =>
              kind === 'mail' ? h.includes('@') : kind === 'slack' ? h.startsWith('U') : h.startsWith('+'),
          });
          registerSender(kind, this.#sender());
          registerSubjectRule('draft_message', 'send', kind, (target) =>
            this.hasSubjects ? subjectOfSend(target) : [],
          );
          registerRepliedTo(kind, (target) => this.#writers(target as unknown as JsonObject));
        }
        if (!kinds.includes('mail')) return;
        registerPeopleSource('mail', {
          top: (_, __, limit) => {
            this.asked.push('top');
            return Promise.resolve(this.people.slice(0, limit));
          },
        });
      },
    });
  }
  async #asks(what: string): Promise<void> {
    this.asked.push(what);
    await this.during?.(what);
  }
  /** The made-up service keeps the key of each message, and by that alone it says what became of one (R-131). */
  #sender(): Sender {
    return {
      send: (a, key, authority, signal) => {
        this.given.push(authority?.kind ?? null);
        this.files.push(...filesOf(a));
        return this.service.effect(key, new TextDecoder().decode(bytesOf(a)), a.createdAt, signal);
      },
      readBack: async (a) => {
        this.asked.push('readBack');
        const found = await this.service.look(a.id);
        return found === 'applied' ? { level: 'read_back', ref: { key: a.id }, at: a.createdAt } : null;
      },
      canSend: async () => {
        await this.#asks('canSend');
        return this.can;
      },
      liveTarget: async (target) => {
        await this.#asks('liveTarget');
        if (target.channel === 'mail' && this.from !== null)
          return { ...target, from: { address: this.from } };
        return target.channel === 'text' ? { ...target, membersDigest: this.members } : target;
      },
    };
  }
  async #writers(target: JsonObject): Promise<string[]> {
    await this.#asks('writers');
    const { replyTo, conversation, chat } = target as Record<'conversation' | 'chat', string | undefined> & {
      replyTo?: { threadId: string };
    };
    const t = this.threads.get(replyTo?.threadId ?? conversation ?? chat ?? '');
    return [...new Set(t?.messages.flatMap((m) => m.from ?? []))];
  }

  /** The accounts of a space, as somebody would have connected them. */
  static connect(tx: Tx, space: string, label: string, kinds = Object.keys(KINDS) as Kind[]): void {
    for (const kind of kinds)
      tx.prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, ?, ?, ?, 'ok', 0, 1, 1, 1, '{}', 0)`,
      ).run([accountId(kind, space), space, kind, kind === 'mail' ? label : `${kind} of ${label}`]);
  }
}
