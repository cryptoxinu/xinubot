import type { CardRecord, RunStateChanged } from '@xinu/proto';
import type { AttentionItem, PushGate, PushLevel } from '../../src/attention/types.ts';
import type { Host } from '../../src/host.ts';
import type { EventRow } from '../../src/store/index.ts';

const NEEDS = new Set(['approval', 'question', 'draft', 'challenge', 'sign_in', 'reminder']);
const WORTH = new Set(['held_summary', 'away_report', 'budget_reached']);
const levelOf = (i: AttentionItem, isOurs: boolean): PushLevel | null =>
  NEEDS.has(i.kind) || (i.kind === 'notice' && i.class === 'audit_broken')
    ? 'time_sensitive'
    : i.kind === 'result' || isOurs || (i.kind === 'notice' && WORTH.has(i.class ?? ''))
      ? 'active'
      : null;

/** Stands for the pushes of L09b: asks the gate about every open card and every run that is over, and keeps what goes out. */
export class FakePushes {
  readonly sent: { kind: string; subject: string }[] = [];
  readonly held: string[] = [];
  #gate: PushGate | null = null;
  #host: Host | null = null;

  wire(h: Host): void {
    this.#gate = null;
    h.provide('attention', {
      offer: () => ({ channel: 'card' }),
      install: (gate) => void (this.#gate = gate),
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
      const item = { id: card.id, kind: card.kind, subject: `card:${card.id}` };
      const what = card.kind === 'notice' ? { class: card.body.code } : {};
      this.#offer(h, { ...item, ...what }, card.runId === undefined && card.kind !== 'notice');
    }
    if (e.type !== 'run.state') return;
    const { runId, state } = p as RunStateChanged;
    const source = h.store.readTx((r) => r.prepare('SELECT source FROM runs WHERE id = ?').get([runId]));
    if (state === 'succeeded' && source?.['source'] === 'automation')
      this.#offer(h, { id: runId, kind: 'result', subject: `run:${runId}` }, false);
  }
  #offer(h: Host, i: Pick<AttentionItem, 'id' | 'kind' | 'subject' | 'class'>, isOurs: boolean): void {
    const item = { ...{ bot: 'primary', space: 'personal', asked: false }, ...i };
    const wanted = levelOf(item, isOurs);
    if (wanted === null || this.#gate === null) return;
    const said = this.#gate(item, wanted, h.clock.now());
    if (said.as === 'send') this.sent.push({ kind: i.class ?? i.kind, subject: i.subject });
    if (said.as === 'hold') this.held.push(i.subject);
  }
}
