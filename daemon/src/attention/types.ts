/** How loudly a notice arrives, in the words of the phone's system. */
export type PushLevel = 'passive' | 'active' | 'time_sensitive';

/** Something that could speak, with ids and no text (R-437). */
export interface AttentionItem {
  id: string;
  bot: string | null;
  space: string | null;
  /** The kind of the card, `answer`, `result` of work that nobody asked for just now, or `device`. */
  kind: string;
  /** Of a notice: its code. */
  class?: string;
  /** `card:<id>`, `run:<id>` or `device:<id>:<what>`. */
  subject: string;
  /** Whether the owner waits for it: what they began cannot go on, or is done. */
  asked: boolean;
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
export type PushGate = (item: AttentionItem, wanted: PushLevel, now: number) => GateAnswer;

/** The one place that decides whether anything speaks. */
export interface Attention {
  offer(item: AttentionItem): AttentionDecision;
  /** In `wire`, through `Host.extend`, once: L19a puts its quiet hours and its cap in the place of the default. */
  install(gate: PushGate): void;
}

declare module '../host.ts' {
  interface PortMap {
    attention: Attention;
  }
}
