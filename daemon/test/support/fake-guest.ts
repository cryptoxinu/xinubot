import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  HelperMethod,
  HelperParams,
  HelperResults,
  InputEvent,
  Json,
  VmFileEntry,
  VmFileWhole,
  VmLook,
} from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { FixtureMap } from './fake-helper.ts';

const VIEW = [
  ...(['vm.subscribe', 'vm.want', 'vm.keyframe', 'vm.close', 'vm.freeze', 'vm.input'] as const),
  ...(['vm.release_all', 'vm.look_check', 'vm.close_owner_items', 'vm.note'] as const),
  ...(['vm.file_list', 'vm.file_get', 'vm.file_put'] as const),
];
type Method = (typeof VIEW)[number];
const isMethod = (m: HelperMethod): m is Method => (VIEW as readonly string[]).includes(m);

/** Bytes that begin like a JPEG and hold these words, so that a test finds them again. */
export const jpeg = (words: string): string =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(words)]).toString('base64');
export const wholeOf = (data: Uint8Array): VmFileWhole => ({
  bytes: data.byteLength,
  sha256: createHash('sha256').update(data).digest('hex'),
});

/** What `xinu-vm` and the helper inside a guest do for the view and for its one folder. A test plays the person and the apps. */
export class FakeGuest implements Helper {
  /** The captures that run, by their number. */
  readonly looks = new Map<number, VmLook>();
  /** Every call that changes something, in order, such as `freeze 3`. */
  readonly orders: string[] = [];
  readonly got: InputEvent[] = [];
  readonly down = new Set<string>();
  isFrozen = false;
  /** Whether a field for a secret has the focus, and whether an app of the owner's runs. Undefined: nobody inside can say. */
  secure: boolean | undefined = false;
  ownerApps: boolean | undefined = false;
  app: string | undefined = 'TextEdit';
  notes: HelperResults['vm.note'] = { before: [], after: [] };
  /** What lies in `~/Xinu`. */
  readonly folder = new Map<string, Uint8Array>();
  /** What the guest says lies there, in place of that. */
  says: VmFileEntry[] | null = null;
  /** Lays something else down than the file, and may say something else of it. */
  lays: ((path: string, data: Uint8Array) => VmFileWhole | undefined) | null = null;
  /** Is awaited in the middle of a file. */
  carrying: () => Promise<void> = () => Promise.resolve();
  /** Nobody inside answers. */
  isSilent = false;
  /** An Xinu Host that has no view of a guest. */
  isOld = false;
  /** The data folder of the daemon. */
  root = '';

  get openLooks(): number {
    return this.looks.size;
  }
  /** For the lines of a whole daemon. */
  get fixtures(): FixtureMap {
    return Object.fromEntries(
      VIEW.map((m) => [
        m,
        async (p: Json) => {
          try {
            return await this.#answer(m, p as never);
          } catch (e) {
            if (e instanceof XinuError) return { error: e.code };
            throw e;
          }
        },
      ]),
    );
  }

  async call<M extends HelperMethod>(m: M, p: HelperParams[M]): Promise<HelperResults[M]> {
    if (!isMethod(m)) throw new XinuError('unsupported', `${m} is not played`);
    return (await this.#answer(m, p as never)) as unknown as HelperResults[M];
  }

  /** The picture that a capture sends now. */
  frame(look: number, words: string): HelperParams['daemon.mac_frame'] {
    const { attempt = 0 } = this.looks.get(look) ?? {};
    return {
      ...{ attempt, look, data: jpeg(words) },
      ...(this.app === undefined ? {} : { app: this.app }),
      ...(this.secure === undefined ? {} : { secure: this.secure }),
    };
  }
  /** Another process of the guest, or one that begins anew: nothing of the view is known there. */
  restarted(): void {
    this.looks.clear();
    this.down.clear();
    this.isFrozen = false;
  }

  async #answer(m: Method, p: never): Promise<Json> {
    if (this.isOld) throw new XinuError('unsupported', 'not in this build');
    if (this.isSilent) throw new XinuError('timeout', 'nobody answered in time');
    const ok = { ok: true };
    switch (m) {
      case 'vm.subscribe':
      case 'vm.want': {
        const look: VmLook = p;
        this.orders.push(`${m.slice(3)} ${look.look}`);
        this.looks.set(look.look, look);
        return ok;
      }
      case 'vm.keyframe':
        return ok;
      case 'vm.close': {
        const { look }: HelperParams['vm.close'] = p;
        this.orders.push(`close ${look}`);
        this.looks.delete(look);
        return ok;
      }
      case 'vm.freeze': {
        const { frozen, gen }: HelperParams['vm.freeze'] = p;
        this.isFrozen = frozen;
        this.orders.push(`${frozen ? 'freeze' : 'thaw'} ${gen}`);
        return ok;
      }
      case 'vm.input': {
        const { event }: HelperParams['vm.input'] = p;
        if (!this.isFrozen) throw new XinuError('conflict', 'an input beside the bot');
        this.got.push(event);
        if (event.kind === 'key' && event.down) this.down.add(event.code);
        if (event.kind === 'key' && !event.down) this.down.delete(event.code);
        return ok;
      }
      case 'vm.release_all':
        this.down.clear();
        return ok;
      case 'vm.look_check':
        return {
          ...(this.secure === undefined ? {} : { secure: this.secure }),
          ...(this.ownerApps === undefined ? {} : { ownerApps: this.ownerApps }),
        };
      case 'vm.close_owner_items':
        this.orders.push('close_owner_items');
        this.ownerApps = false;
        return ok;
      case 'vm.note':
        return this.notes as unknown as Json;
      case 'vm.file_list': {
        const entries =
          this.says ??
          [...this.folder].map(([name, data]) => ({ name, kind: 'file' as const, bytes: data.byteLength }));
        return { entries } as unknown as Json;
      }
      case 'vm.file_get': {
        const { name, hand }: HelperParams['vm.file_get'] = p;
        this.orders.push(`get ${name}`);
        await this.carrying();
        const data = this.folder.get(name);
        if (data === undefined) throw new XinuError('not_found', 'no such file');
        const path = this.#hand(hand);
        const said = this.lays?.(path, data);
        if (this.lays === null) writeFileSync(path, data, { mode: 0o600 });
        return (said ?? wholeOf(data)) as unknown as Json;
      }
      case 'vm.file_put': {
        const { name, hand, bytes, sha256 }: HelperParams['vm.file_put'] = p;
        this.orders.push(`put ${name}`);
        await this.carrying();
        const data = readFileSync(this.#hand(hand));
        const whole = wholeOf(data);
        if (whole.bytes !== bytes || whole.sha256 !== sha256) throw new XinuError('tool_failed', 'not whole');
        this.folder.set(name, data);
        return ok;
      }
    }
  }
  #hand(hand: string): string {
    const folder = join(this.root, 'run', 'mac-files');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return join(folder, hand);
  }
}
