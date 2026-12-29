import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  HelperMethod,
  HelperParams,
  HelperResults,
  InputEvent,
  Json,
  VmElement,
  VmFileEntry,
  VmFileWhole,
  VmLook,
  VmProgram,
} from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { Clock } from '../../src/ports.ts';
import type { FixtureMap } from './fake-helper.ts';

const VIEW = [
  ...(['vm.subscribe', 'vm.want', 'vm.keyframe', 'vm.close', 'vm.freeze', 'vm.input'] as const),
  ...(['vm.release_all', 'vm.look_check', 'vm.close_owner_items', 'vm.note'] as const),
  ...(['vm.file_list', 'vm.file_get', 'vm.file_put'] as const),
  ...(['vm.sight', 'vm.programs', 'vm.launch', 'vm.act'] as const),
];
type Method = (typeof VIEW)[number];
const isMethod = (m: HelperMethod): m is Method => (VIEW as readonly string[]).includes(m);

/** A picture of 16 by 16 points that every decoder reads. */
const PICTURE = Buffer.from(
  [
    '/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QA',
    'tRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6',
    'Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJ',
    'ytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQD',
    'BAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElK',
    'U1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX',
    '2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAPDw8PDw8aDw8aJBoaGiQxJCQkJDE+MTExMTE+Sz4+Pj4+PktLS0tLS0tLWlpaWlpa',
    'aWlpaWl2dnZ2dnZ2dnZ2/9sAQwESExMeHB40HBw0e1RFVHt7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7e3t7',
    'e3t7e3t7e3t7/90ABAAB/9oADAMBAAIRAxEAPwCGiiius5z/2Q==',
  ].join(''),
  'base64',
);
/** That picture with these words as its comment, so that a test finds them again. */
export function jpeg(words: string): string {
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, 0]), Buffer.from(words)]);
  comment.writeUInt16BE(comment.length - 2, 2);
  return Buffer.concat([PICTURE.subarray(0, 2), comment, PICTURE.subarray(2)]).toString('base64');
}
export const wholeOf = (data: Uint8Array): VmFileWhole => ({
  bytes: data.byteLength,
  sha256: createHash('sha256').update(data).digest('hex'),
});

/** A thing in a window, as far as a test cares about it. */
export const thing = (role: string, label: string, more: Partial<VmElement> = {}): VmElement => ({
  ...{
    ref: 0,
    role,
    label,
    states: role === 'field' || role === 'text area' ? ['editable'] : [],
    depth: 1,
    x: 100,
    y: 100,
    width: 80,
    height: 20,
  },
  ...more,
});
export const TEXT_EDIT: VmProgram = { id: 'com.apple.TextEdit', name: 'TextEdit', running: true };

/** How long the real client waits for an answer of Xinu Host. */
const CALL_MS = 10_000;
const FILE_MS = 5 * 60_000;

/** Calls of one kind that a test answers one by one, in the order in which they came. */
export interface Held {
  /** Those that wait for an answer. */
  readonly waiting: number;
  answer(): void;
  fail(error: XinuError): void;
  /** Answers all, and holds up no more. */
  off(): void;
}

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
  /** The programs of that Mac, and the window in front. A look numbers its things anew. */
  programs: VmProgram[] = [TEXT_EDIT, { id: 'com.apple.Terminal', name: 'Terminal', running: false }];
  front = { app: TEXT_EDIT, window: 'Untitled', things: [] as VmElement[] };
  /** What the program does at a step. Whoever leaves it as it is has a program that does nothing. */
  does: (act: HelperParams['vm.act']['act'], on: VmElement | undefined) => void = () => undefined;
  /** Every step of the bot that went in. */
  readonly steps: string[] = [];
  #looks = 0;
  confirmations = 0;
  preview = jpeg('preview');
  beforeInput: () => void = () => undefined;
  #fields(ref: number | undefined): VmElement[] {
    const control = this.front.things.find((e) => e.ref === ref);
    return this.front.things.filter(
      (e) =>
        e.role !== 'text' || !control || (Math.abs(e.y - control.y) < 200 && Math.abs(e.x - control.x) < 360),
    );
  }
  /** Nobody inside answers. */
  isSilent = false;
  /** No picture can be made of what a capture shows, which Xinu Host says to the next want. */
  isStuck = false;
  /** An Xinu Host that has no view of a guest. */
  isOld = false;
  /** The data folder of the daemon. */
  root = '';
  /** With one, whoever is silent is so for as long as the real client waits. */
  clock: Clock | null = null;
  /** The most that each file might have. */
  readonly most: (number | undefined)[] = [];
  readonly #held = new Map<HelperMethod, PromiseWithResolvers<undefined>[]>();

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
    const held = this.#held.get(m);
    if (held !== undefined) {
      const turn = Promise.withResolvers<undefined>();
      held.push(turn);
      await turn.promise;
    }
    return (await this.#answer(m, p as never)) as unknown as HelperResults[M];
  }

  hold(m: HelperMethod): Held {
    const waiting: PromiseWithResolvers<undefined>[] = [];
    this.#held.set(m, waiting);
    const first = (): PromiseWithResolvers<undefined> => {
      const turn = waiting.shift();
      if (turn === undefined) throw new Error(`no ${m} waits`);
      return turn;
    };
    return {
      get waiting() {
        return waiting.length;
      },
      answer: () => first().resolve(undefined),
      fail: (error) => first().reject(error),
      off: () => {
        this.#held.delete(m);
        for (const turn of waiting.splice(0)) turn.resolve(undefined);
      },
    };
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
    if (this.isSilent) {
      const { clock } = this;
      const ms = m === 'vm.file_get' || m === 'vm.file_put' ? FILE_MS : CALL_MS;
      if (clock !== null) await new Promise<void>((go) => void clock.setTimer(ms, go));
      throw new XinuError('timeout', 'nobody answered in time');
    }
    const ok = { ok: true };
    switch (m) {
      case 'vm.subscribe':
      case 'vm.want': {
        const look: VmLook = p;
        if (this.isStuck && m === 'vm.want') throw new XinuError('timeout', 'no picture could be made');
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
      case 'vm.sight': {
        const { confirm }: HelperParams['vm.sight'] = p;
        if (confirm !== undefined) {
          this.confirmations++;
          const { app, window } = this.front;
          const elements = structuredClone(this.#fields(confirm.ref));
          const content = elements.some(
            (e) => e.role === 'image' && !e.label && Math.min(e.width, e.height) >= 64,
          );
          return {
            number: this.#looks,
            app,
            window,
            elements,
            ...(content ? { regionDigest: wholeOf(Buffer.from(this.preview, 'base64')).sha256 } : {}),
            picture: this.preview,
            cut: false,
          } as unknown as Json;
        }
        this.#looks += 1;
        this.front.things = this.front.things.map((e, i) => ({ ...e, ref: i + 1 }));
        const { app, window, things } = this.front;
        return { number: this.#looks, app, window, elements: things, cut: false } as unknown as Json;
      }
      case 'vm.programs':
        return { programs: this.programs } as unknown as Json;
      case 'vm.launch': {
        const { program }: HelperParams['vm.launch'] = p;
        if (this.isFrozen) throw new XinuError('conflict', 'a step beside the owner');
        const app = this.programs.find((x) => x.id === program);
        if (app === undefined) throw new XinuError('not_found', 'no such program');
        this.steps.push(`open ${app.name}`);
        this.front = { ...this.front, app };
        return ok;
      }
      case 'vm.act': {
        const { target, act }: HelperParams['vm.act'] = p;
        if (this.isFrozen) throw new XinuError('conflict', 'a step beside the owner');
        this.beforeInput();
        if (act.approved) {
          const { app, window, elements, regionDigest } = act.approved;
          const fields = this.#fields(
            target?.ref ?? this.front.things.find((e) => e.states.includes('focused'))?.ref,
          );
          if (
            app?.id !== this.front.app.id ||
            window !== this.front.window ||
            !isDeepStrictEqual(elements, fields) ||
            (regionDigest !== undefined &&
              regionDigest !== wholeOf(Buffer.from(this.preview, 'base64')).sha256)
          )
            throw new XinuError('conflict', 'the approved region changed');
        }
        const on =
          target?.ref === undefined
            ? this.front.things.find((e) => e.states.includes('focused'))
            : this.front.things.find((e) => e.role === target.role && e.label === target.label);
        if (target?.ref !== undefined && on === undefined) throw new XinuError('conflict', 'it is gone');
        const how = act.kind === 'text' ? act.text : act.kind === 'keys' ? act.keys?.join('+') : undefined;
        this.steps.push([act.kind, on?.label, how].filter((x) => x !== undefined).join(' '));
        this.does(act, on);
        const { window } = this.front;
        return { ...(on === undefined ? {} : { element: on }), window } as unknown as Json;
      }
      case 'vm.note':
        return this.notes as unknown as Json;
      case 'vm.file_list': {
        const entries =
          this.says ??
          [...this.folder].map(([name, data]) => ({ name, kind: 'file' as const, bytes: data.byteLength }));
        return { entries } as unknown as Json;
      }
      case 'vm.file_get': {
        const { name, hand, most }: HelperParams['vm.file_get'] = p;
        this.orders.push(`get ${name}`);
        this.most.push(most);
        await this.carrying();
        const data = this.folder.get(name);
        if (data === undefined) throw new XinuError('not_found', 'no such file');
        if (data.byteLength > most) throw new XinuError('unsupported', 'more than it may have');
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
        // The disk of a Mac takes two names for one that differ in capitals alone.
        const isTaken = [...this.folder.keys()].some((n) => n.toLowerCase() === name.toLowerCase());
        if (isTaken) throw new XinuError('conflict', 'this name is taken');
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
