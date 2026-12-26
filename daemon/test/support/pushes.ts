import type { CardRecord, RunStateChanged } from '@xinu/proto';
import { levelOf } from '../../src/gateway/push/gate.ts';
import type { AttentionItem, Lowers, PushGate, PushLevel } from '../../src/gateway/push/types.ts';
import { itemOfCard } from '../../src/gateway/push/words.ts';
import type { Host } from '../../src/host.ts';
import type { EventRow } from '../../src/store/index.ts';

/** The sender of pushes without a phone and without Apple: asks the gate about every open card and every run that is over, and keeps what goes out. */
export class FakePushes {
  readonly sent: { kind: string; subject: string }[] = [];
  readonly held: string[] = [];
  #gate: PushGate | null = null;
  #lowers: Lowers | null = null;
  #host: Host | null = null;

  wire(h: Host): void {
    this.#gate = null;
    this.#lowers = null;
    h.provide('attention', {
      offer: () => ({ channel: 'card' }),
      install: (gate) => void (this.#gate = gate),
      lower: (by) => void (this.#lowers = by),
    });
  }
  /** Of each daemon that is started, once. */
  follow(h: Host | null): void {
    if (h === null || h === this.#host) return;
    this.#host = h;
    h.store.onCommit((events) => events.forEach((e) => this.#saw(h, e)));
  }
  kinds(): string[] {
    return this.sent.map((s) => s.kind);
  }
  ask(item: Partial<AttentionItem> & { kind: string }, wanted: PushLevel, now: number) {
    const id = item.id ?? `x_${item.kind}`;
    return this.#gate?.(
      { ...{ id, bot: 'primary', space: 'personal', subject: `card:${id}`, asked: false }, ...item },
      wanted,
      now,
    );
  }

  #saw(h: Host, e: EventRow): void {
    const p = e.payload as unknown;
    if (e.type === 'card.created') {
      const { card } = p as { card: CardRecord };
      const item = h.store.readTx((r) => itemOfCard(r, card));
      this.#offer(h, item, item.class ?? card.kind);
    }
    if (e.type !== 'run.state') return;
    const { runId, state } = p as RunStateChanged;
    const source = h.store.readTx((r) => r.prepare('SELECT source FROM runs WHERE id = ?').get([runId]));
    if (state !== 'succeeded' || source?.['source'] !== 'automation') return;
    const run = { id: runId, kind: 'result', subject: `run:${runId}` };
    this.#offer(h, { ...{ bot: 'primary', space: 'personal', asked: false }, ...run }, run.kind);
  }
  #offer(h: Host, item: AttentionItem, kind: string): void {
    const wanted = levelOf(item);
    if (wanted === null || this.#gate === null) return;
    const asked = wanted === 'time_sensitive' ? 'urgent' : 'notify';
    if (this.#lowers?.(item, asked, h.clock.now()) === true) return;
    const said = this.#gate(item, wanted, h.clock.now());
    if (said.as === 'send') this.sent.push({ kind, subject: item.subject });
    if (said.as === 'hold') this.held.push(item.subject);
  }
}
