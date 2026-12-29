import { randomUUID } from 'node:crypto';
import type { Clock } from '../ports.ts';
import type { Presence } from './ports.ts';

/** Who is in front of an open app now (rule 35). In memory only: in no table, event or log. */
export class PresenceBook implements Presence {
  readonly #clock: () => Clock;
  readonly #canApprove: (deviceId: string) => boolean;
  /** For each device its open sockets, and since when each one has said `active`. */
  readonly #open = new Map<string, Map<object, number | null>>();
  readonly #away: ((deviceId: string) => void)[] = [];
  /** Only an explicit active frame grants a screen. Device presence can outlive that socket. */
  readonly #front = new Map<string, { socket: object; life: AbortController; id: string }>();

  constructor(o: { clock: () => Clock; canApprove: (deviceId: string) => boolean }) {
    this.#clock = o.clock;
    this.#canApprove = o.canApprove;
  }

  /** Called at once when a device is `active` no more. */
  onAway(fn: (deviceId: string) => void): void {
    this.#away.push(fn);
  }

  opened(deviceId: string, socket: object): void {
    const sockets = this.#open.get(deviceId) ?? new Map<object, number | null>();
    sockets.set(socket, null);
    this.#open.set(deviceId, sockets);
  }

  /** The newest frame counts. Only a new foreground session gets a new screen id. */
  set(deviceId: string, socket: object, active: boolean): string | undefined {
    const sockets = this.#open.get(deviceId);
    if (sockets?.has(socket) !== true) return;
    const was = this.#since(deviceId);
    for (const s of sockets.keys()) sockets.set(s, null);
    if (active) sockets.set(socket, was ?? this.#clock().now());
    else if (was !== null) this.#left(deviceId);
    const previous = this.#front.get(deviceId);
    if (active && previous?.socket === socket) return;
    const id = active ? randomUUID() : undefined;
    if (id !== undefined) this.#front.set(deviceId, { socket, life: new AbortController(), id });
    else this.#front.delete(deviceId);
    previous?.life.abort();
    return id;
  }

  foreground(deviceId: string, socket: object): { id: string; signal: AbortSignal } | undefined {
    const front = this.#front.get(deviceId);
    return front?.socket === socket ? { id: front.id, signal: front.life.signal } : undefined;
  }

  closed(deviceId: string, socket: object): void {
    const sockets = this.#open.get(deviceId);
    if (sockets === undefined) return;
    const since = sockets.get(socket);
    sockets.delete(socket);
    if (sockets.size === 0) this.#open.delete(deviceId);
    // Active until the end of its last socket.
    const other = sockets.keys().next().value;
    if (typeof since === 'number' && other !== undefined) sockets.set(other, since);
    const front = this.#front.get(deviceId);
    if (front?.socket === socket) {
      this.#front.delete(deviceId);
      front.life.abort();
    }
    if (typeof since === 'number' && other === undefined) this.#left(deviceId);
  }

  #left(deviceId: string): void {
    for (const fn of this.#away) fn(deviceId);
  }

  of(deviceId: string): 'active' | 'idle' | 'offline' {
    if (!this.#open.has(deviceId)) return 'offline';
    return this.#since(deviceId) === null ? 'idle' : 'active';
  }

  connected(deviceId: string): boolean {
    return this.#open.has(deviceId);
  }

  #since(deviceId: string): number | null {
    for (const since of this.#open.get(deviceId)?.values() ?? []) if (since !== null) return since;
    return null;
  }

  active(): { deviceId: string; canApprove: boolean; since: number }[] {
    return [...this.#open.keys()].flatMap((deviceId) => {
      const since = this.#since(deviceId);
      return since === null ? [] : [{ deviceId, canApprove: this.#canApprove(deviceId), since }];
    });
  }
}
