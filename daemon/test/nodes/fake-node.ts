import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ChildProcess } from 'node:child_process';
import type { TestContext } from 'node:test';
import type { JsonObject, NodeNamespace, NodeView, NodesAnswer, PolicyPendingAnswer } from '@xinu/proto';
import { sha256Hex, verifySignature } from '@xinu/proto/signing';
import type { Channel, SaidKeys } from '../../src/house/ports.ts';
import { startProgram } from '../../src/house/simulated-host.ts';
import { until } from '../support/model-lab.ts';
import { onEnd } from '../support/on-end.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

type Answer = (params: JsonObject) => JsonObject | Promise<JsonObject>;
/** The hash of a network, as Xinu Host makes one. */
export const markOf = (network: string): string =>
  createHmac('sha256', Buffer.alloc(32, 7)).update(network).digest('base64url');
const HELLO = { protocolVersion: 1, appVersion: '1.0.0', osVersion: '27.0', platform: 'mac' };
export const HOUSE: NodeNamespace = {
  ...{ name: 'house', switchOn: true, permission: 'ok' },
  operations: ['house_mark', 'house_start', 'house_stop', 'house_say'],
};
export const FILES: NodeNamespace = {
  ...{ name: 'files', switchOn: true, permission: 'ok' },
  operations: ['file_folders', 'file_list', 'file_find', 'file_read'],
};

/**
 * Stands for Xinu Host on a further Mac: one line to the daemon, on which it answers what it is asked, and the program that
 * ships, which speaks to the simulated house at `hub`.
 */
export class FakeNode {
  readonly device: ScriptedDevice;
  /** The network it stands in, by a name that it never says. */
  network: string | null;
  hub = 0;
  #networkKey: Uint8Array = randomBytes(32);
  #keys: SaidKeys | null = null;
  mark(network: string): string {
    return createHmac('sha256', this.#networkKey).update(network).digest('base64url');
  }
  namespaces: NodeNamespace[] = [HOUSE];
  /** What it was asked, in the order it came. The lines of the house are counted alone. */
  readonly asked: string[] = [];
  lines = 0;
  /** What a test wants to be answered in another way. */
  readonly answers = new Map<string, Answer>();
  readonly #dir: string;
  #program: { child: ChildProcess; channel: Channel; run: number } | null = null;
  #next = 1;
  readonly #waiting = new Map<number, (m: JsonObject) => void>();

  constructor(t: TestContext, device: ScriptedDevice, network: string | null) {
    this.device = device;
    this.network = network;
    this.#dir = join(tempRoot(t), 'house');
    // As Xinu Host does before the start: the program makes no folder for itself.
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    onEnd(t, () => this.#stop());
  }

  /** Opens its line and says who it is. Resolves once the daemon has asked what it can do. */
  async comes(): Promise<void> {
    await this.device.connect({ path: '/node', after: 0 });
    this.device.ws?.on(
      'message',
      (data) => void this.#hears(JSON.parse((data as Buffer).toString()) as JsonObject),
    );
    const before = this.#count('node.capabilities');
    const challenge = randomUUID();
    const hello = await this.says('node.hello', { ...HELLO, challenge });
    const { body, signature, hostPub } = (hello['result'] as JsonObject)['approved'] as Record<
      string,
      string
    >;
    if (!body || !signature || !hostPub || !verifySignature(body, signature, hostPub))
      throw new Error('missing host signature');
    const trust = JSON.parse(body) as {
      deviceId: string;
      challenge: string;
      network: string;
      approvals: SaidKeys;
    };
    if (trust.deviceId !== this.device.id || trust.challenge !== challenge) throw new Error('wrong greeting');
    this.#keys = trust.approvals;
    this.#networkKey = Buffer.from(trust.network, 'base64');
    await until('the daemon has asked what it can do', () => this.#count('node.capabilities') > before);
  }
  /** The lid is shut, or the network is gone. Its program ends with its line. */
  async goes(): Promise<void> {
    this.device.drop();
    await this.#stop();
  }
  /** Asks the daemon something. */
  says(method: string, params: JsonObject): Promise<JsonObject> {
    const id = this.#next++;
    const answer = new Promise<JsonObject>((resolve) => this.#waiting.set(id, resolve));
    this.#send({ jsonrpc: '2.0', id, method, params });
    return answer;
  }
  async moves(network: string | null): Promise<void> {
    if (network !== this.network) await this.#stop();
    this.network = network;
    this.#send({ jsonrpc: '2.0', method: 'node.house_moved', params: this.seen() });
  }
  seen = (): JsonObject =>
    this.network === null ? {} : { mark: { mark: this.mark(this.network), link: 'wifi', since: 1 } };
  #count = (method: string): number => this.asked.filter((m) => m === method).length;
  /** The number of the run that is going on. Null: the program does not run. */
  get run(): number | null {
    return this.#program?.run ?? null;
  }

  #send(m: JsonObject): void {
    if (this.device.ws?.readyState === 1) this.device.ws.send(JSON.stringify(m));
  }
  async #hears(m: JsonObject): Promise<void> {
    const { id, method, params } = m as { id?: number; method?: string; params?: JsonObject };
    if (method === undefined) {
      if (id !== undefined) this.#waiting.get(id)?.(m);
      return;
    }
    if (method === 'node.house_say') {
      this.lines += 1;
      const { run, line } = params as { run: number; line: string };
      if (this.#program?.run === run) this.#program.channel.stream.write(`${line}\n`);
      return;
    }
    this.asked.push(method);
    const own = this.answers.get(method);
    const result = await (own ?? this.#answer(method))(params ?? {});
    this.#send({ jsonrpc: '2.0', id: id ?? 0, ...result });
  }
  #answer(method: string): Answer {
    const does: Record<string, Answer> = {
      'node.capabilities': () => ({ result: { namespaces: this.namespaces as unknown as JsonObject[] } }),
      'node.house_mark': () => ({ result: this.seen() }),
      'node.house_start': async ({ run, mark }) => {
        if (this.network === null || this.mark(this.network) !== mark) return failed('conflict');
        await this.#start(Number(run));
        return { result: { ok: true } };
      },
      'node.house_stop': async () => {
        await this.#stop();
        return { result: { ok: true } };
      },
    };
    return does[method] ?? (() => failed('unsupported'));
  }

  async #start(run: number): Promise<void> {
    await this.#stop();
    const { child, channel, approvals } = startProgram({
      ...{ dir: this.#dir, hub: this.hub },
      secrets: {
        secretStore: (name, value) => {
          this.#secrets.set(name, value);
          return Promise.resolve();
        },
        secretRead: (name) => Promise.resolve(this.#secrets.get(name) ?? null),
      },
    });
    approvals(this.#keys);
    this.#program = { child, channel, run };
    createInterface({ input: channel.stream }).on('line', (line) =>
      this.#send({ jsonrpc: '2.0', method: 'node.house_said', params: { run, line } }),
    );
    channel.onEnd(() => {
      if (this.#program?.run === run) this.#program = null;
      this.#send({ jsonrpc: '2.0', method: 'node.house_ended', params: { run } });
    });
  }
  readonly #secrets = new Map<string, Uint8Array>();
  async #stop(): Promise<void> {
    const was = this.#program;
    this.#program = null;
    if (was === null || was.child.exitCode !== null || was.child.signalCode !== null) return;
    const gone = new Promise<void>((resolve) => was.channel.onEnd(resolve));
    was.channel.stream.destroy();
    await gone;
  }
}

/** What a Mac answers that does not do a thing. */
export const failed = (code: string): JsonObject => ({
  error: { code: -32000, message: 'no', data: { code, message: 'no', retryable: false } },
});

/** The Mac shows its code, the phone reads it, and the owner signs once. */
export async function pairs(
  t: TestContext,
  d: WholeDaemon,
  { name = 'The laptop', network = null }: { name?: string; network?: string | null } = {},
): Promise<FakeNode> {
  const mac = d.clients.device('node');
  mac.daemonPub = d.phone.daemonPub;
  await d.phone.enrol(mac.offer({ name }));
  await mac.wait();
  return new FakeNode(t, mac, network);
}

export const nodes = async (d: WholeDaemon): Promise<NodesAnswer> =>
  (await d.phone.call('GET', '/nodes')) as unknown as NodesAnswer;
export const nodeOf = async (d: WholeDaemon, n: FakeNode): Promise<NodeView> => {
  const found = (await nodes(d)).nodes.find((x) => x.id === n.device.id);
  if (found === undefined) throw new Error('that Mac is not on the page');
  return found;
};

/** The owner signs a change of what a Mac may do, on the phone. */
export async function signs(
  d: WholeDaemon,
  key: string,
  value: JsonObject | null,
  beforeConfirm?: () => Promise<void>,
): Promise<string> {
  const items = [{ kind: 'thing_setting', key, value }];
  const asked = await d.phone.change('POST', '/policy/pending', { items });
  const { pendingId, policyVersion, diff, inForce } = asked as unknown as PolicyPendingAnswer;
  // Taking something back needs no signature.
  if (inForce === true) return diff;
  await beforeConfirm?.();
  const body = { kind: 'policy' as const, pendingId, policyVersion, diffDigest: sha256Hex(diff) };
  await d.phone.change('POST', '/policy/confirm', { authority: d.phone.own(body) as unknown as JsonObject });
  return diff;
}
export const houseKey = (n: FakeNode): string => `node:${n.device.id}:ns:house`;
export const signsHouse = (d: WholeDaemon, n: FakeNode, name: string): Promise<string> =>
  signs(d, houseKey(n), { v: 1, name, mark: markOf(n.network ?? '') });
