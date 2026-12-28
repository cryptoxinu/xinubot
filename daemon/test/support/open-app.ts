import { randomBytes, randomUUID } from 'node:crypto';
import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { type SigningKey, newKey } from '@xinu/proto/keys';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { LOCK } from '../../src/unlock/open.ts';
import type { Paired } from './paired.ts';
import type { ScriptedDevice } from './scripted-client.ts';

/** Each file of tests is a process of its own. Whatever takes an open app needs the lock, which ships switched off. */
LOCK.open = true;

export const typed = (text: string): MessageBlock[] => [{ type: 'text', text, inputKind: 'typed' }];

/** The owner has said of a device that came later that it is theirs. */
export function isMine({ g }: Pick<Paired, 'g'>, device: ScriptedDevice): void {
  g.host.store.tx((t) =>
    t.prepare('UPDATE devices SET vouched_at = ? WHERE id = ?').run([g.clock.now(), device.id]),
  );
}

/**
 * An app of the owner that is open: written from the contract alone, not from the code of the daemon. The key of its session
 * is here and nowhere else.
 */
export class OpenApp {
  readonly device: ScriptedDevice;
  readonly key: SigningKey = newKey();
  readonly id = randomBytes(18).toString('base64url');
  readonly #now: () => number;

  constructor(device: ScriptedDevice, now: () => number) {
    this.device = device;
    this.#now = now;
  }

  /** What the owner's face signs: with the approval key, or another one. */
  opened(change: JsonObject = {}, key?: SigningKey): JsonObject {
    const body = { kind: 'unlock' as const, sessionId: this.id, sessionPub: this.key.publicKey, ...change };
    return this.device.own(body, key) as unknown as JsonObject;
  }

  open(more: JsonObject = {}): Promise<JsonObject> {
    return this.device.change('POST', '/lock/unlock', { opened: this.opened(), ...more });
  }
  /** With the PIN alone. */
  openByPin(pin: string): Promise<JsonObject> {
    return this.device.change('POST', '/lock/unlock', {
      session: { id: this.id, pub: this.key.publicKey },
      pin,
    });
  }

  proof(op: string, thread: string, words: unknown, key = this.key): JsonObject {
    const at = this.#now();
    const text = canonicalJson({
      ...{ v: 1, kind: 'order', at, op, session: this.id, thread },
      words: sha256Hex(canonicalJson(words as Json)),
    });
    return { id: this.id, at, signature: key.sign(text) };
  }

  /** An order as the app sends it. `change`: what somebody has altered on the way. */
  say(thread: string, text: string, change: JsonObject = {}): Promise<JsonObject> {
    const op = randomUUID();
    const blocks = typed(text);
    return this.device.call('POST', `/threads/${thread}/messages`, {
      ...{ clientOpId: op, blocks: blocks as unknown as Json, session: this.proof(op, thread, blocks) },
      ...change,
    });
  }

  /** "It was me", over the words as the owner read them. */
  mine(id: string, asks: string): Promise<JsonObject> {
    const op = randomUUID();
    return this.device.call('POST', `/lock/requests/${id}`, {
      ...{ clientOpId: op, isMine: true, session: this.proof(op, id, asks) },
    });
  }

  end(): Promise<JsonObject> {
    return this.device.change('POST', '/lock/end', { sessionId: this.id });
  }
}
