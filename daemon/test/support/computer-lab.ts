import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { TestContext } from 'node:test';
import type { ComputerAsk, ComputerTell, DeviceKind, InputEvent, JsonObject, LookCheck } from '@xinu/proto';
import { resumeProof } from '@xinu/proto/signing';
import { validateComputerTell } from '@xinu/proto/validators';
import type { AskBack, Computers } from '../../src/computers/index.ts';
import type { Computer } from '../../src/computers/computer.ts';
import { computersModule } from '../../src/computers/module.ts';
import type { ComputerId } from '../../src/computers/types.ts';
import { epochOf } from '../../src/engine/rows.ts';
import { OwnerSignedBodies } from '../../src/gateway/owner-signed.ts';
import { sockets } from '../../src/gateway/ports.ts';
import type { Host } from '../../src/host.ts';
import type { Tool } from '../../src/tools/types.ts';
import { settle } from './fake-clock.ts';
import { fakeModule } from './fake-start.ts';
import { SCREEN, ScriptedSource } from './scripted-source.ts';
import { type Signer, enrol, newNonce, newSigner } from './signer.ts';
import { type FakeTool, type ToolTest, fakeTool, toolStart, words } from './tool-start.ts';

type Kind = ComputerTell['kind'];
type Tell<K extends Kind> = Extract<ComputerTell, { kind: K }>;
export interface Take {
  scope?: 'full' | 'challenge';
  force?: boolean;
  record?: boolean;
  gen?: number;
  computer?: string;
}

/** A device in front of a computer, as somebody writes it who knows only the messages. */
export class Eye {
  readonly signer: Signer;
  readonly told: ComputerTell[] = [];
  /** The pictures and the pictures of steps, in the order in which they came. */
  readonly bytes: string[] = [];
  closed: number | null = null;
  takeId = '';
  /** Numbers of the batches of this take. */
  seq = 0;
  /** Whether it says at once that it has seen a picture. */
  sees = true;
  readonly #lab: ComputerLab;
  /** Its present line. What one before it still says reaches nobody. */
  #line = 0;
  #secret = Buffer.alloc(0);
  #hear: (text: string) => void = () => undefined;
  #gone: () => void = () => undefined;
  #due: number | null = null;

  constructor(lab: ComputerLab, signer: Signer) {
    this.#lab = lab;
    this.signer = signer;
  }

  /** Opens a line, in place of the one before. */
  line(id: string = SCREEN, kind: DeviceKind = 'phone'): this {
    this.told.length = 0;
    this.bytes.length = 0;
    this.closed = null;
    this.#due = null;
    const line = (this.#line += 1);
    const isOn = (): boolean => this.#line === line;
    sockets.get('/computer/{id}')?.open(
      {
        params: { id },
        waiting: () => 0,
        send: (text) => void (isOn() && this.#hears(JSON.parse(text))),
        sendBytes: (data) => {
          if (!isOn()) return;
          assert.equal(this.#due, data.byteLength, 'bytes come right behind the message that tells of them');
          this.#due = null;
          this.bytes.push(Buffer.from(data).toString());
        },
        onMessage: (fn) => void (this.#hear = fn),
        onClose: (fn) => void (this.#gone = fn),
        close: (code) => {
          if (!isOn()) return;
          this.closed = code;
          this.#gone();
        },
      },
      { deviceId: this.signer.deviceId, kind, epoch: 1 },
    );
    return this;
  }
  #hears(m: unknown): void {
    assert.ok(validateComputerTell(m), JSON.stringify([m, validateComputerTell.faults]));
    assert.equal(this.#due, null, 'nothing comes between a message and its bytes');
    this.told.push(m);
    if (m.kind === 'frame' || m.kind === 'step') this.#due = m.bytes;
    if (m.kind === 'frame' && this.sees) queueMicrotask(() => this.say({ kind: 'seen', n: m.meta.n }));
  }

  say(m: ComputerAsk | JsonObject | string): void {
    if (this.closed === null) this.#hear(typeof m === 'string' ? m : JSON.stringify(m));
  }
  /** Says it, and lets everything end that needs no time. */
  async ask(m: ComputerAsk | JsonObject): Promise<void> {
    this.say(m);
    await settle();
  }
  /** The network is gone, without a word. */
  async drop(): Promise<void> {
    this.closed = 1006;
    this.#gone();
    await settle();
  }

  all<K extends Kind>(kind: K): Tell<K>[] {
    return this.told.filter((m): m is Tell<K> => m.kind === kind);
  }
  last<K extends Kind>(kind: K): Tell<K> {
    const m = this.all(kind).at(-1);
    assert.ok(m, `it was never told: ${kind}`);
    return m;
  }
  get holder(): string {
    return this.last('control').control.holder;
  }
  get gen(): number {
    return this.last('control').control.gen;
  }
  /** Why the last message was refused, and forgets it. */
  refusal(): string | null {
    const at = this.told.findLastIndex((m) => m.kind === 'refused');
    if (at < 0) return null;
    const [m] = this.told.splice(at, 1) as [Tell<'refused'>];
    return m.code;
  }

  look(o: Partial<Extract<ComputerAsk, { kind: 'want' }>> = {}): Promise<void> {
    return this.ask({ kind: 'want', maxEdge: 1280, fps: 10, kbps: 20_000, ...o });
  }
  /** What the owner signs with their face. */
  signed(o: Take = {}): Extract<ComputerAsk, { kind: 'take' }> {
    this.#secret = randomBytes(32);
    this.takeId = `take-${newNonce()}`;
    this.seq = 0;
    const { clock, x } = this.#lab;
    const owner = this.signer.sign({
      ...{ v: 1, kind: 'takeover', expiresAt: clock.now() + 60_000, epoch: x.store.readTx(epochOf) },
      ...{ deviceId: this.signer.deviceId, nonce: newNonce(), computer: SCREEN, takeId: this.takeId },
      gen: this.#lab.gen,
      resumeHash: createHash('sha256').update(this.#secret).digest('hex'),
      ...{ force: false, scope: 'full', record: false },
      ...o,
    });
    return { kind: 'take', owner };
  }
  take(o: Take = {}): Promise<void> {
    return this.ask(this.signed(o));
  }
  async solve(scope: 'challenge' | 'public' = 'challenge'): Promise<void> {
    await this.ask({ kind: 'solve', scope });
    this.takeId = this.last('control').control.takeId ?? '';
    this.seq = 0;
  }
  /** Goes on after a lost line, with the secret of its take. `gen`: the number that it knows. */
  resumes(o: { secret?: Buffer; gen?: number; fresh?: string } = {}): Promise<void> {
    const key = createHash('sha256')
      .update(o.secret ?? this.#secret)
      .digest();
    const { takeId } = this;
    const fresh = o.fresh ?? this.last('hello').fresh;
    const proof = resumeProof(key, { computer: SCREEN, takeId, gen: o.gen ?? this.gen, fresh });
    return this.ask({ kind: 'resume', takeId, proof });
  }
  input(...events: InputEvent[]): Promise<void> {
    return this.batch({ seq: (this.seq += 1), events });
  }
  batch(o: { seq: number; events: InputEvent[]; gen?: number; takeId?: string }): Promise<void> {
    const { gen = this.gen, takeId = this.takeId, seq, events } = o;
    return this.ask({ kind: 'input', batch: { gen, takeId, seq, frame: 0, events } });
  }
  async back(o: { line?: string; see?: boolean; close?: boolean } = {}): Promise<LookCheck | null> {
    const before = this.told.length;
    await this.ask({ kind: 'hand_back', ...o });
    const said = this.told.slice(before).findLast((m) => m.kind === 'control' && m.check !== undefined);
    return said?.kind === 'control' ? (said.check ?? null) : null;
  }
}

export const press = (x: number, y: number): InputEvent[] => [
  { kind: 'pointer', phase: 'down', x, y },
  { kind: 'pointer', phase: 'up', x, y },
];
export const typed = (text: string): InputEvent => ({ kind: 'text', text });

/** The files below this folder that hold the text, as bytes. */
export function filesWith(root: string, text: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .filter((f) => readFileSync(f).includes(text))
    .map((f) => relative(root, f));
}

export interface ComputerLab {
  x: ToolTest;
  clock: ToolTest['clock'];
  source: ScriptedSource;
  /** A tool of the bot's that looks at the computer and presses in it, through its gate as any source does. */
  screen: FakeTool;
  /** The questions whether it goes back. */
  asked: AskBack[];
  readonly computers: Computers;
  readonly computer: Computer;
  /** The number of the present control. */
  readonly gen: number;
  /** Another device of the owner's, in front of the computer. */
  device(o?: { kind?: DeviceKind; at?: ComputerId }): Eye;
  /** What of the daemon's holds this text: a file, the log, or an event. */
  finds(text: string): string[];
}

const namesOf = (t: Tool): string[] => Object.keys(t.operations).map((op) => `${t.name}.${op}`);

/** The gate, the pictures and the socket on the real engine, executor and signature check, with a scripted computer. */
export async function computerLab(
  t: TestContext,
  o: { tools?: Tool[]; wire?: (h: Host) => void } = {},
): Promise<ComputerLab> {
  const got: { computers: Computers | null; source: ScriptedSource | null } = {
    computers: null,
    source: null,
  };
  const asked: AskBack[] = [];
  const the = (): Computers => {
    assert.ok(got.computers);
    return got.computers;
  };
  const gate = () => the().get(SCREEN).gate;
  let seen = 0;
  const source = (): ScriptedSource => {
    assert.ok(got.source);
    return got.source;
  };
  const screen = fakeTool('screen', {
    look: {
      does: async () => {
        const { gen, value } = await gate().agentObserve(async () => {
          await settle();
          return source().at().origin;
        });
        seen = gen;
        return words(value, { origin: 'untrusted' });
      },
    },
    press: {
      effect: 'internal_write',
      does: async ({ text }) => {
        await gate().agentAct(seen, () => {
          source().acted(`press ${text as string}`);
          return Promise.resolve();
        });
        return words('pressed');
      },
    },
  });
  const wire = (h: Host): void => {
    h.provide('ownerSigned', new OwnerSignedBodies({ clock: h.clock, hostApproval: () => null }));
    h.provide('notify', {
      askBack: (a) => void asked.push({ ...a, computer: a.computer as ComputerId }),
      cardAgain: () => Promise.resolve([]),
    });
    o.wire?.(h);
  };
  const sourced = fakeModule('scripted-source', {
    wire(h) {
      // What was on the screen outlives the daemon; who looks at it does not.
      if (got.source === null) got.source = new ScriptedSource(h.clock);
      const before = got.source;
      const fresh = new ScriptedSource(h.clock);
      fresh.tabs = before.tabs;
      fresh.front = before.front;
      fresh.infos.clear();
      for (const [id, info] of before.infos) fresh.infos.set(id, info);
      fresh.got.push(...before.got);
      got.source = fresh;
      h.extend('computers', (c) => {
        got.computers = c;
        c.add(fresh);
      });
    },
  });
  const x = await toolStart(t, [screen, ...(o.tools ?? [])], {
    more: { wire, more: [computersModule(), sourced] },
  });
  x.policy.allow('screen.look', 'screen.press', ...(o.tools ?? []).flatMap(namesOf));
  // The timers of a process that is gone ring for nobody; here both have one clock.
  const crash = x.crash.bind(x);
  x.crash = () => {
    for (const id of source().infos.keys()) the().get(id).gate.stop();
    return crash();
  };
  let n = 10;
  const lab: ComputerLab = {
    ...{ x, clock: x.clock, screen, asked },
    get source() {
      return source();
    },
    get computers() {
      return the();
    },
    get computer() {
      return the().get(SCREEN);
    },
    get gen() {
      return gate().state().gen;
    },
    device({ kind = 'phone', at = SCREEN } = {}) {
      const signer = newSigner(`dev_${String((n += 1)).padStart(26, '0')}`);
      x.tx((tx) => enrol(tx, signer, { at: x.clock.now(), kind }));
      return new Eye(lab, signer).line(at, kind);
    },
    finds(text) {
      const rows = x.store
        .readEvents({ after: 0, limit: 100_000 })
        .filter((e) => JSON.stringify(e.payload).includes(text))
        .map((e) => `event ${e.type}`);
      const lines = x.f.lines.filter((l) => l.includes(text)).map(() => 'a line of the log');
      return [...rows, ...lines, ...filesWith(x.dir.root, text)];
    },
  };
  return lab;
}
