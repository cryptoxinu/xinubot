import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { CallSoundAsk, CallSoundTell } from '@xinu/proto';
import { validateCallSoundTell } from '@xinu/proto/validators';
import { PROTOCOL, streamText } from '@xinu/proto/wire';
import { WebSocket } from 'ws';
import { type ScriptedDevice, until } from '../../support/scripted-client.ts';

/** An app of the owner that listens to a call, and speaks in it. */
export class SoundApp {
  readonly told: CallSoundTell[] = [];
  readonly heard: Buffer[] = [];
  closed: number | null = null;
  readonly #ws: WebSocket;
  readonly #beat: NodeJS.Timeout;
  #n = 0;

  constructor(t: TestContext, d: ScriptedDevice, callId: string) {
    const path = `/v1/calls/${callId}/sound`;
    const headers = d.headers('GET', path, '', { epoch: null });
    this.#ws = new WebSocket(`ws://127.0.0.1:${d.port}${path}`, { headers, perMessageDeflate: false });
    this.#beat = setInterval(() => this.says({ kind: 'beat' }), 500);
    t.after(() => this.drop());
    this.#ws.on('error', () => undefined);
    this.#ws.on('close', (code) => (this.closed = code));
    this.#ws.on('message', (data, isBinary) => {
      if (isBinary) return void this.heard.push(data as Buffer);
      const m = JSON.parse((data as Buffer).toString()) as { kind?: string; challenge?: string };
      if (m.kind === undefined && m.challenge !== undefined) {
        const hello = { epoch: d.epoch, after: 0, protocol: PROTOCOL };
        const signature = d.sign.sign(streamText({ challenge: m.challenge, ...hello }));
        return this.#ws.send(JSON.stringify({ ...hello, signature }));
      }
      assert.ok(validateCallSoundTell(m), JSON.stringify(m));
      this.told.push(m);
    });
  }
  says(m: CallSoundAsk): void {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(m));
  }
  /** The owner says this into the app. */
  speaks(words: string | Buffer): void {
    this.#n += 1;
    this.says({
      kind: 'sound',
      n: this.#n,
      data: (typeof words === 'string' ? Buffer.from(words) : words).toString('base64'),
    });
  }
  get isOn(): boolean {
    return this.told.findLast((m) => m.kind === 'owner')?.speaks === true;
  }
  async listens(): Promise<void> {
    await until(() => this.heard.length > 0, 'the app hears the call');
  }
  async takes(): Promise<void> {
    await this.listens();
    this.says({ kind: 'take' });
    await until(() => this.isOn, 'the owner is on the line');
  }
  /** As a lost network, without a word. */
  drop(): void {
    clearInterval(this.#beat);
    this.#ws.terminate();
  }
  /** The app is still connected and says nothing any more, as one that has been put to sleep. */
  sleeps(): void {
    clearInterval(this.#beat);
  }
}
