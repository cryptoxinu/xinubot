import type { CallSoundAsk, CallSoundTell } from '@xinu/proto';
import { validateCallSoundAsk } from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import type { NodeSocket, SocketHandler } from '../gateway/ports.ts';
import { Visibility } from '../gateway/private.ts';
import { CLOSE } from '../gateway/stream.ts';
import type { CallContext } from '../ports.ts';
import type { LineSound } from './line.ts';
import type { CallParts } from './parts.ts';
import { findTalk } from './talk/lines.ts';
import type { Talk } from './talk/talk.ts';

const BEAT_MS = 1000;
/** After so long without a word from the app nobody is there any more. While somebody speaks through it that is soon. */
const SILENT_MS = 3000;
/** So much may wait for a slow connection: two seconds. What comes later is left out, as old sound is of no use. */
const MOST_WAITING = 64 * 1024;

export interface SoundParts {
  p: CallParts;
  talk: (callId: string) => Talk | null;
}

/** `WS /calls/{id}/sound`: the owner listens to a call in an app, and takes it over there. Nothing of it is kept. */
export const callSocket = (o: SoundParts): SocketHandler => ({
  open(s: NodeSocket, c: CallContext) {
    if (c.kind !== 'phone' && c.kind !== 'mac') return s.close(CLOSE.refused);
    const callId = s.params['id'] ?? '';
    const mayHear = o.p.store().readTx((r) => {
      const row = findTalk(r, callId);
      return row !== null && row.endedAt === null && new Visibility(r, c.deviceId).thread(row.threadId)
        ? row.callId
        : null;
    });
    const talk = mayHear === null ? null : o.talk(callId);
    if (talk === null) {
      s.send(JSON.stringify({ kind: 'closed', reason: 'gone' } satisfies CallSoundTell));
      return s.close(CLOSE.refused);
    }
    new Listening(o.p, s, talk).begin();
  },
});

/** One app at one call. */
class Listening {
  readonly #p: CallParts;
  readonly #s: NodeSocket;
  readonly #talk: Talk;
  readonly #stop = new AbortController();
  #sound: LineSound | null = null;
  #speaks = false;
  #isTaking = false;
  /** The last piece of what the owner said, so that none is heard twice. */
  #n = 0;
  #heardAt: number;
  #timer: { cancel(): void } | null = null;

  constructor(p: CallParts, s: NodeSocket, talk: Talk) {
    this.#p = p;
    this.#s = s;
    this.#talk = talk;
    this.#heardAt = p.clock.now();
    s.onClose(() => this.#end('gone'));
    s.onMessage((text) => this.#heard(text));
  }

  begin(): void {
    this.#tell({ kind: 'hello', speaks: false });
    this.#beat();
    void this.#listen().catch((e: unknown) => {
      if (this.#stop.signal.aborted) return;
      this.#p.log().info('calls.sound', { why: e instanceof Error ? e.name : 'failed' });
      this.#close('gone');
    });
  }
  async #listen(): Promise<void> {
    const { signal } = this.#stop;
    const sound = await this.#talk.sound();
    this.#sound = sound;
    if (signal.aborted) return sound.close();
    for (;;) {
      const piece = await sound.next(signal);
      if (signal.aborted) return;
      if (piece === null) return this.#close('over');
      if (this.#s.waiting() > MOST_WAITING) continue;
      this.#tell({ kind: 'sound', bytes: piece.byteLength });
      this.#s.sendBytes(piece);
    }
  }

  #tell(m: CallSoundTell): void {
    if (!this.#stop.signal.aborted) this.#s.send(JSON.stringify(m));
  }
  #beat(): void {
    if (this.#stop.signal.aborted) return;
    if (this.#p.clock.now() - this.#heardAt >= SILENT_MS) return this.#close('silent');
    this.#tell({ kind: 'beat' });
    this.#timer = this.#p.clock.setTimer(BEAT_MS, () => this.#beat());
  }
  #close(reason: 'over' | 'gone' | 'silent'): void {
    this.#tell({ kind: 'closed', reason });
    this.#end('gone');
    this.#s.close(1000);
  }
  /** The bot goes on in the place of an owner who is not there any more. */
  #end(how: 'gone'): void {
    if (this.#stop.signal.aborted) return;
    this.#stop.abort();
    this.#timer?.cancel();
    const sound = this.#sound;
    if (sound === null) return;
    if (this.#speaks) this.#talk.leftApp(sound, how);
    this.#speaks = false;
    sound.close();
  }

  #heard(text: string): void {
    if (this.#stop.signal.aborted) return;
    this.#heardAt = this.#p.clock.now();
    let ask: unknown = null;
    try {
      ask = JSON.parse(text);
    } catch {
      // It is told below, as anything else that is no message.
    }
    if (!validateCallSoundAsk(ask)) return this.#refused('this is no message of a call');
    void this.#do(ask).catch((e: unknown) => {
      if (!(e instanceof XinuError)) this.#p.log().error('calls.sound', e);
      this.#refused('you could not be put on the line. Xinu Bot goes on');
    });
  }
  #refused(message: string): void {
    this.#tell({ kind: 'refused', message });
  }
  async #do(m: CallSoundAsk): Promise<void> {
    const sound = this.#sound;
    switch (m.kind) {
      case 'take': {
        if (this.#speaks || this.#isTaking) return this.#tell({ kind: 'owner', speaks: this.#speaks });
        if (sound === null) return this.#refused('the sound is not there yet. Try again in a moment');
        this.#isTaking = true;
        try {
          await this.#talk.takeInApp(sound, () => this.#lost());
        } finally {
          this.#isTaking = false;
        }
        if (this.#stop.signal.aborted) return this.#talk.leftApp(sound, 'gone');
        this.#speaks = true;
        return this.#tell({ kind: 'owner', speaks: true });
      }
      case 'give':
        if (this.#speaks && sound !== null) this.#talk.leftApp(sound, 'gives');
        return this.#lost();
      case 'sound':
        if (!this.#speaks || sound === null || m.n <= this.#n) return;
        this.#n = m.n;
        return sound.said(Buffer.from(m.data, 'base64'));
      case 'beat':
        return;
    }
  }
  /** Somebody else speaks now: the bot, or another app. */
  #lost(): void {
    if (!this.#speaks && !this.#isTaking) return;
    this.#speaks = false;
    this.#tell({ kind: 'owner', speaks: false });
  }
}
