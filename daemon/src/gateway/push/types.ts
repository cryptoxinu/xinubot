import type { PushBody } from '@xinu/proto';
import type { Tx } from '../../store/index.ts';

/** How loudly a notice arrives, in the words of the phone's system. */
export type PushLevel = 'passive' | 'active' | 'time_sensitive';

/** What a notice says, and what a tap on it opens. It goes out sealed for one device. */
export type PushMessage = Omit<PushBody, 'badge' | 'ids' | 'held'>;

export interface PushOptions {
  level: PushLevel;
  /** The end of the card. After it the notice is of no use, and Apple drops it. */
  expiresAt: number;
  /** The notice on the device that this one takes the place of. */
  replaces?: string;
}

export interface PushSender {
  /** Resolves when Apple took it, or when it is of no use any more. It never throws for a device that is gone. */
  send(deviceId: string, m: PushMessage, o: PushOptions): Promise<void>;
}

/** Something that could speak, with ids and no text (R-437). */
export interface AttentionItem {
  id: string;
  bot: string | null;
  space: string | null;
  /** The kind of the card, `answer`, `result` of work that nobody asked for just now, `hand_back` or `device`. */
  kind: string;
  /** Of a notice: its code. Of a question of code whose notice can be answered: its kind. */
  class?: string;
  /** `card:<id>`, `run:<id>`, `computer:<id>:<gen>` or `device:<id>:<what>`. */
  subject: string;
  /** Whether the owner waits for it: what they began cannot go on, or is done. */
  asked: boolean;
  /** Of a notice: the owner has stopped the work that it tells of. */
  isStopped?: true;
  /** Of something that was noticed: it is worth a notification by its kind and its day (R-438). */
  isWorthIt?: true;
}
export type AttentionChannel = 'row' | 'card' | 'notify' | 'urgent';
export interface AttentionDecision {
  channel: AttentionChannel;
  /** Not before this time. */
  at?: number;
  reason?: string;
}

/** The first form of the decision (CHANGES 318): at which level it goes out, that it waits, or that it stays a card. */
export type GateAnswer = { as: 'send'; level: PushLevel } | { as: 'hold'; until?: number } | { as: 'card' };
/** Whether it stays without a sound, whatever the gate would say. It has no way to make anything louder. */
export type Lowers = (item: AttentionItem, asked: AttentionChannel, now: number) => boolean;
export type PushGate = (item: AttentionItem, wanted: PushLevel, now: number) => GateAnswer;

/** The one place that decides whether anything speaks. */
export interface Attention {
  offer(item: AttentionItem): AttentionDecision;
  /** In `wire`, through `Host.extend`, once: the quiet hours and the cap (L19a). Without it only what nothing holds back goes out. */
  install(gate: PushGate): void;
  /** In `wire`, through `Host.extend`, once: what the owner has said is asked before the gate (L91a). */
  lower(by: Lowers): void;
}

declare module '../../host.ts' {
  interface PortMap {
    push: PushSender;
    attention: Attention;
    /**
     * `look`: a phone gave its address, so it is time to see whether there is a push key. `rang`: these reminders stand on that
     * device, which rang for them by itself, so nothing has to make up for them.
     */
    pushStatus: {
      trouble(): string | null;
      look(): void;
      rang(t: Tx, deviceId: string, firingIds: readonly string[]): void;
    };
  }
}
