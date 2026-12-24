import { closeSync, existsSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { type SigningKey, keyIdOf, newKey, readKey } from '@xinu/proto/keys';
import type { IdentityKey, PairingHost } from '../gateway/ports.ts';
import type { DaemonModule, Host } from '../host.ts';
import { type AuditSink, type EngineControl, type PauseSwitch, STUB } from '../ports.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Tx } from '../store/index.ts';

// What stands in for parts of later lanes while a development build runs without them. A release build refuses to
// start with one of these, and its bundle holds none. The lane that brings the real part deletes its stand-in here.

/** The daemon's key in a 0600 file of the data folder. The real one is in the Keychain (L08). */
class FileIdentity implements IdentityKey {
  readonly #path: string;
  #key: SigningKey | null = null;

  constructor(dir: DataDir) {
    this.#path = join(dir.root, 'development-identity.key');
  }

  #load(): SigningKey {
    if (this.#key !== null) return this.#key;
    if (existsSync(this.#path)) this.#key = readKey(readFileSync(this.#path, 'utf8'));
    else {
      this.#key = newKey();
      const file = openSync(this.#path, 'wx', 0o600);
      writeSync(file, this.#key.privateText());
      closeSync(file);
    }
    return this.#key;
  }

  publicKey(): string {
    return this.#load().publicKey;
  }

  sign(data: Uint8Array): Uint8Array {
    return Buffer.from(this.#load().sign(data), 'base64url');
  }
}

/** The run engine is L03. This one runs nothing; it only ends what the owner cancels. */
class NoEngine implements EngineControl {
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  notify(): void {}
  steer(): void {}
  stopsRun(): null {
    return null;
  }

  cancel(runId: string): void {
    this.#h().store.tx((t) => {
      const row = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId]);
      if (row === undefined) return;
      t.prepare("UPDATE runs SET state = 'cancelled' WHERE id = ?").run([runId]);
      const payload = { runId, state: 'cancelled' } as const;
      t.append({ type: 'run.state', threadId: String(row['thread_id']), payload });
    });
  }
}

/** The switch without anything that it could stop. */
class NoPauseSwitch implements PauseSwitch {
  begin(): void {}
  after(): Promise<void> {
    return Promise.resolve();
  }

  write(t: Tx, on: boolean, by: string): void {
    const value = on ? '1' : '0';
    const { changes } = t
      .prepare("UPDATE meta SET value = ? WHERE key = 'paused' AND value <> ?")
      .run([value, value]);
    if (changes > 0) t.append({ type: on ? 'system.paused' : 'system.resumed', payload: { by } });
  }
}

/** The audit log is L06. */
class NoAudit implements AuditSink {
  append(): void {}
}

/** Xinu Host is L08. This one answers yes to every pairing at once, so it must never be in a release. */
class SelfConfirmingHost implements PairingHost {
  readonly #h: () => Host;

  constructor(host: () => Host) {
    this.#h = host;
  }

  async confirm(p: Parameters<PairingHost['confirm']>[0]): Promise<boolean> {
    const { approvePub } = JSON.parse(p.request.body) as { approvePub?: string };
    const keyId = approvePub === undefined ? [] : [keyIdOf(approvePub)];
    return (
      (await this.#h()
        .port('pairing')
        .hostSaidYes(p.pairingId, ...keyId)) === 'active'
    );
  }

  cancel(): Promise<void> {
    return Promise.resolve();
  }

  enrol(): Promise<boolean> {
    return Promise.resolve(true);
  }

  forget(): Promise<void> {
    return Promise.resolve();
  }

  retire(): Promise<void> {
    return Promise.resolve();
  }
}

/** Marks what a release build refuses. Not a field of the classes, which the bundler would then keep. */
const marked = <T extends object>(v: T): T => Object.assign(v, { [STUB]: true });

export function standIns(o: { dir: DataDir }): DaemonModule {
  return {
    name: 'development-stand-ins',
    core: true,
    requires: [],
    wire(host) {
      const h = (): Host => host;
      host.provide('identity', marked(new FileIdentity(o.dir)));
      host.provide('engine', marked(new NoEngine(h)));
      host.provide('pauseSwitch', marked(new NoPauseSwitch()));
      host.provide('audit', marked(new NoAudit()));
      host.provide('pairingHost', marked(new SelfConfirmingHost(h)));
    },
  };
}

/**
 * The local console: the line `pair` on the input opens a pairing and prints the text of its QR code. No route can do
 * the same.
 */
export function devConsole(
  host: Host,
  input: NodeJS.ReadableStream,
  say: (line: string) => void,
): () => void {
  let rest = '';
  const read = (chunk: Buffer): void => {
    const lines = `${rest}${chunk.toString()}`.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) if (line.trim() === 'pair') say(host.port('pairing').begin().qr);
  };
  input.on('data', read);
  return () => {
    input.off('data', read);
    input.pause();
  };
}
