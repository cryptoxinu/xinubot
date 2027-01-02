import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { ComputerAsk, ComputerTell } from '@xinu/proto';
import { validateComputerTell } from '@xinu/proto/validators';
import { PROTOCOL, streamText } from '@xinu/proto/wire';
import { WebSocket } from 'ws';
import type { Computers } from '../../src/computers/index.ts';
import type { Gate } from '../../src/computers/gate.ts';
import type { DaemonModule } from '../../src/host.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import { until } from './scripted-client.ts';
import { SCREEN, ScriptedSource } from './scripted-source.ts';

/** The socket of a computer, as an app opens it. */
export class Line {
  readonly told: ComputerTell[] = [];
  readonly pictures: string[] = [];
  closed: number | null = null;
  readonly #ws: WebSocket;
  readonly #device: ScriptedDevice;
  readonly #id: string;

  constructor(t: TestContext, d: ScriptedDevice, id: string = SCREEN) {
    this.#device = d;
    this.#id = id;
    const path = `/v1/computer/${id}`;
    const headers = d.headers('GET', path, '', { epoch: null });
    this.#ws = new WebSocket(`ws://127.0.0.1:${d.port}${path}`, { headers, perMessageDeflate: false });
    t.after(() => this.#ws.terminate());
    this.#ws.on('close', (code) => (this.closed = code));
    this.#ws.on('message', (data, isBinary) => {
      if (isBinary) return void this.pictures.push((data as Buffer).toString());
      const m = JSON.parse((data as Buffer).toString()) as { kind?: string; challenge?: string };
      // The first word of every socket. A `challenge` in a word with a kind is the check of a page.
      if (m.kind === undefined && m.challenge !== undefined) {
        const hello = { epoch: d.epoch, after: 0, protocol: PROTOCOL };
        const signature = d.sign.sign(streamText({ challenge: m.challenge, ...hello }));
        return this.#ws.send(JSON.stringify({ ...hello, signature }));
      }
      assert.ok(validateComputerTell(m), JSON.stringify(m));
      this.told.push(m);
      if (m.kind === 'frame') this.say({ kind: 'seen', n: m.meta.n });
    });
  }
  say(m: ComputerAsk): void {
    this.#ws.send(JSON.stringify(m));
  }
  last<K extends ComputerTell['kind']>(kind: K): Extract<ComputerTell, { kind: K }> | undefined {
    return this.told.findLast((m): m is Extract<ComputerTell, { kind: K }> => m.kind === kind);
  }
  holds(holder: string): Promise<void> {
    return until(() => this.last('control')?.control.holder === holder, `the holder is ${holder}`);
  }
  /** The whole computer, signed with the face. */
  take(takeId: string, record = false): void {
    const gen = this.last('control')?.control.gen ?? 0;
    const resumeHash = createHash('sha256').update(randomBytes(32)).digest('hex');
    const body = { computer: this.#id, takeId, gen, force: false, scope: 'full', record, resumeHash };
    this.say({ kind: 'take', owner: this.#device.own({ kind: 'takeover', ...body }) });
  }
}

/** A computer that a test plays, in the place where the browser and a bot's own Mac put theirs. */
export function playedComputer(): {
  source: () => ScriptedSource;
  gate: () => Gate;
  swap: (m: DaemonModule) => DaemonModule;
} {
  const got: { source: ScriptedSource | null; computers: Computers | null } = {
    source: null,
    computers: null,
  };
  return {
    source() {
      assert.ok(got.source);
      return got.source;
    },
    gate() {
      assert.ok(got.computers);
      return got.computers.get(SCREEN).gate;
    },
    swap: (m) =>
      m.name !== 'computers'
        ? m
        : {
            ...m,
            wire(h) {
              m.wire(h);
              const made = new ScriptedSource(h.clock);
              // The space of the talks of a whole daemon, whose model may see no other one.
              made.change({ space: 'personal', name: 'Personal browser' });
              got.source = made;
              h.extend('computers', (c) => {
                got.computers = c;
                c.add(made);
              });
            },
          },
  };
}
