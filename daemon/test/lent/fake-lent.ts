import type { TestContext } from 'node:test';
import type { HelperMethod, HelperParams, JsonObject, NodeNamespace } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { FakeGuest } from '../support/fake-guest.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { type FakeNode, failed, pairs, signs } from '../nodes/fake-node.ts';

export const DESK: NodeNamespace = {
  ...{ name: 'desk', switchOn: true, permission: 'ok' },
  operations: [
    ...['desk_lend', 'desk_end', 'desk_sight', 'desk_programs', 'desk_launch', 'desk_act', 'desk_look'],
    ...['desk_unlook', 'desk_freeze', 'desk_input', 'desk_release'],
  ],
};
export const SHELL: NodeNamespace = {
  ...{ name: 'shell', switchOn: true, permission: 'ok' },
  operations: ['desk_lend', 'desk_end', 'shell_start', 'shell_look', 'shell_stop'],
};
/** What such a Mac calls a step, and what the played window calls it. */
const SAME: Partial<Record<HelperMethod, HelperMethod>> = {
  ...{ 'node.desk_sight': 'vm.sight', 'node.desk_programs': 'vm.programs' },
  ...{ 'node.desk_launch': 'vm.launch', 'node.desk_act': 'vm.act', 'node.desk_look': 'vm.subscribe' },
  ...{ 'node.desk_unlook': 'vm.close', 'node.desk_freeze': 'vm.freeze', 'node.desk_input': 'vm.input' },
  'node.desk_release': 'vm.release_all',
};

/** A further Mac of the owner's that lends its programs and a folder, with one window that a test plays. */
export class LentMac {
  readonly node: FakeNode;
  readonly guest = new FakeGuest();
  /** What it was lent for, one after the other. */
  readonly lends: HelperParams['node.desk_lend'][] = [];
  readonly ended: number[] = [];
  readonly commands: string[] = [];
  /** What a command writes, and how it ends. */
  writes = 'done\n';
  exitCode = 0;
  /** Somebody is at it. It refuses a step by itself, whatever the daemon knows. */
  isHeld = false;

  constructor(node: FakeNode) {
    this.node = node;
    node.namespaces = [DESK, SHELL];
    for (const [m, like] of Object.entries(SAME)) this.#answers(m, (p) => this.#desk(m, like, p));
    this.#answers('node.desk_lend', (p) => {
      this.lends.push(p as never);
      const app = this.guest.programs.find((x) => x.name === p['app'] || x.id === p['app']);
      if (p['app'] !== undefined && app === undefined) throw new XinuError('not_found', 'no such program');
      const lent = { width: 1440, height: 900, ...(app === undefined ? {} : { app: { ...app } }) };
      return { ...lent, ...(typeof p['folder'] === 'string' ? { folder: p['folder'] } : {}) };
    });
    this.#answers('node.desk_end', (p) => {
      this.ended.push(Number(p['lend']));
      return { ok: true };
    });
    this.#answers('node.shell_start', (p) => {
      this.#mustBeLent(p);
      if (typeof p['command'] !== 'string') throw new XinuError('invalid_argument', 'missing command');
      this.commands.push(p['command']);
      return { ok: true };
    });
    this.#answers('node.shell_look', (p) => {
      this.#mustBeLent(p);
      const all = Buffer.from(this.writes);
      const text = all.subarray(Number(p['from'])).toString();
      return { text, next: all.length, bytes: all.length, endedBy: 'itself', exitCode: this.exitCode };
    });
    this.#answers('node.shell_stop', () => ({ ok: true }));
  }

  /** The number of what is lent now. */
  get lend(): number {
    return this.lends.at(-1)?.lend ?? 0;
  }
  /** Somebody touches its mouse, and nothing of the bot goes in any more. */
  async touched(): Promise<void> {
    this.isHeld = true;
    await this.node.says('node.desk_held', { lend: this.lend, held: true });
  }
  async letsGoOn(): Promise<void> {
    this.isHeld = false;
    await this.node.says('node.desk_held', { lend: this.lend, held: false });
  }
  async shows(words: string): Promise<void> {
    for (const look of [...this.guest.looks.keys()]) {
      const { attempt, cursor, ...frame } = this.guest.frame(look, words);
      void attempt;
      await this.node.says('node.desk_frame', {
        lend: this.lend,
        ...frame,
        ...(cursor === undefined ? {} : { cursor: { ...cursor } }),
      });
    }
  }

  #answers(m: string, fn: (p: JsonObject) => JsonObject | Promise<JsonObject>): void {
    this.node.answers.set(m, async (p) => {
      try {
        return { result: await fn(p) };
      } catch (e) {
        return failed(e instanceof XinuError ? e.code : 'tool_failed');
      }
    });
  }
  #mustBeLent({ lend }: JsonObject): void {
    if (lend !== this.lend || this.ended.includes(this.lend)) throw new XinuError('conflict', 'not lent');
  }
  async #desk(m: string, like: HelperMethod, p: JsonObject): Promise<JsonObject> {
    this.#mustBeLent(p);
    if (this.isHeld && (m === 'node.desk_act' || m === 'node.desk_launch'))
      throw new XinuError('stale_control', 'somebody is here');
    const { lend, ...rest } = p;
    void lend;
    return (await this.guest.call(like, { ...rest, attempt: 1 })) as unknown as JsonObject;
  }
}

export const lendKey = (n: FakeNode, what: 'desk' | 'shell'): string => `node:${n.device.id}:ns:${what}`;

/** The Mac is paired and connected, and the owner has signed on the phone what may be lent of it. */
export async function lentMac(
  t: TestContext,
  d: WholeDaemon,
  { may = ['desk', 'shell'], name = 'The laptop' }: { may?: ('desk' | 'shell')[]; name?: string } = {},
): Promise<LentMac> {
  const mac = new LentMac(await pairs(t, d, { name }));
  await mac.node.comes();
  const port = d.host.port('nodes');
  await until('it has said what it can do', () => port.desks.can(mac.node.device.id).desk);
  for (const what of may) await signs(d, lendKey(mac.node, what), { v: 1 });
  return mac;
}
