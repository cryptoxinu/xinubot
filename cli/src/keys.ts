import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type SigningKey, readKey } from '@xinu/proto/keys';
import { failed } from './failure.ts';

/** What a pairing leaves on this computer. */
export interface Pairing {
  key: SigningKey;
  deviceId: string;
  /** The key that every answer must be signed with. */
  daemonPub: string;
  /** Where the daemon is, from the QR code. `xinu` is the one of this Mac, over its socket. */
  host: string;
  epoch: number;
}

/** The one file, in a folder that nobody else can open (rule 27). */
export class KeyFile {
  readonly #folder: string;
  readonly #path: string;

  constructor(folder = defaultFolder()) {
    this.#folder = folder;
    this.#path = join(folder, 'device.json');
  }

  read(): Pairing {
    let text;
    try {
      for (const path of [this.#folder, this.#path]) {
        if ((statSync(path).mode & 0o077) !== 0) throw failed(`others can open ${path}. Pair again`);
      }
      text = readFileSync(this.#path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        throw failed(
          'this command line is not paired. Open "Pair a device" in Xinu Host, then run: xinu pair',
        );
      }
      throw e;
    }
    try {
      const { key, deviceId, daemonPub, host, epoch } = JSON.parse(text) as Record<string, string | number>;
      return {
        key: readKey(String(key)),
        ...{ deviceId: String(deviceId), daemonPub: String(daemonPub), host: String(host) },
        epoch: Number(epoch),
      };
    } catch {
      throw failed(`${this.#path} is damaged. Pair again`);
    }
  }

  write({ key, ...rest }: Pairing): void {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    chmodSync(this.#folder, 0o700);
    const temporary = `${this.#path}.${process.pid}`;
    rmSync(temporary, { force: true });
    const file = openSync(temporary, 'wx', 0o600);
    try {
      writeSync(file, JSON.stringify({ key: key.privateText(), ...rest }));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, this.#path);
  }

  remove(): void {
    rmSync(this.#path, { force: true });
  }
}

function defaultFolder(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'XinuBotCLI');
  return join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), 'xinubot-cli');
}
