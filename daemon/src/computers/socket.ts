import { randomBytes, randomUUID } from 'node:crypto';
import type { ComputerAsk, ComputerTell } from '@xinu/proto';
import { validateComputerAsk } from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import type { NodeSocket, SocketHandler } from '../gateway/ports.ts';
import { CLOSE } from '../gateway/stream.ts';
import type { Logger } from '../log.ts';
import type { CallContext, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { Computer } from './computer.ts';
import type { Computers } from './index.ts';
import { SILENT_MS } from './control.ts';
import { VIEWERS } from './stream.ts';
import type { StreamWant, Viewer } from './types.ts';

/** Each end says that it is there (rule 6). */
export const BEAT_MS = 5000;

interface SocketParts {
  computers: () => Computers;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
}

/** `WS /computer/{id}`: a phone or a Mac looks at one computer of a bot, and takes and gives back control. */
export const computerSocket = (p: SocketParts): SocketHandler => ({
  open(s: NodeSocket, c: CallContext) {
    // Neither a command line nor another machine has eyes.
    if (c.kind !== 'phone' && c.kind !== 'mac') return s.close(CLOSE.refused);
    let computer: Computer;
    try {
      computer = p.computers().get(s.params['id'] ?? '');
    } catch {
      s.send(JSON.stringify({ kind: 'closed', reason: 'gone' } satisfies ComputerTell));
      return s.close(CLOSE.refused);
    }
    new Looking(p, s, { computer, deviceId: c.deviceId }).begin();
  },
});

/** One device in front of one computer. Nothing of what goes through here is written or logged (rule 15). */
class Looking {
  readonly #p: SocketParts;
  readonly #s: NodeSocket;
  readonly #c: Computer;
  /** `small` once a small picture was asked for. A socket is one or the other. */
  #viewer: Viewer;
  /** Goes into the proof of a take that goes on, once. */
  #fresh: string | null = randomBytes(16).toString('base64url');
  #want: StreamWant | null = null;
  #heardAt: number;
  #timer: { cancel(): void } | null = null;
  #isOver = false;
  /** What was said last, so that nothing is said twice. */
  readonly #said = new Map<'status' | 'control', string>();
  readonly #undo: () => void;
  readonly #watcher: Parameters<Computer['hub']['watch']>[0];

  constructor(p: SocketParts, s: NodeSocket, o: { computer: Computer; deviceId: string }) {
    this.#p = p;
    this.#s = s;
    this.#c = o.computer;
    this.#heardAt = p.clock.now();
    this.#viewer = { deviceId: o.deviceId, sessionId: randomUUID(), kind: 'view' };
    const viewer = (): Viewer => this.#viewer;
    this.#watcher = {
      get viewer() {
        return viewer();
      },
      refused: (error) => {
        this.#want = null;
        this.#refused('want', error);
      },
      frame: (meta, data) => {
        this.#tell({ kind: 'frame', meta, bytes: data.byteLength });
        this.#bytes(data);
      },
      mode: (mode) => this.#tell({ kind: 'mode', mode }),
    };
    this.#undo = this.#c.listen({ told: () => this.#told() });
    s.onClose(() => this.#end());
    s.onMessage((text) => this.#heard(text));
  }

  begin(): void {
    const { deviceId } = this.#viewer;
    const info = this.#p.store().readTx((r) => this.#c.viewFor(r, deviceId));
    if (info === null) return this.#close('gone');
    this.#tell({ kind: 'hello', info, viewers: this.#c.hub.viewers, fresh: this.#fresh ?? '' });
    this.#told();
    this.#beat();
  }

  #tell(m: ComputerTell): void {
    if (!this.#isOver) this.#s.send(JSON.stringify(m));
  }
  #bytes(data: Uint8Array): void {
    if (!this.#isOver) this.#s.sendBytes(data);
  }
  #news(kind: 'status' | 'control', m: ComputerTell): void {
    const text = JSON.stringify(m);
    if (this.#said.get(kind) === text) return;
    this.#said.set(kind, text);
    this.#tell(m);
  }
  #told(): void {
    if (this.#isOver) return;
    const { deviceId } = this.#viewer;
    if (this.#c.info() === null) return this.#close('gone');
    const { status, control } = this.#p.store().readTx((r) => ({
      status: this.#c.statusFor(r, deviceId),
      control: this.#c.controlFor(r, deviceId, this.#at()),
    }));
    this.#news('status', { kind: 'status', ...status });
    this.#news('control', { kind: 'control', ...control });
  }
  /** The tab that it shows, or would. */
  #at(): string | undefined {
    const { gate, source, id } = this.#c;
    const runId = this.#c.info()?.work?.runId;
    const own = runId === undefined ? undefined : (source.tabOf?.(id, runId) ?? undefined);
    return gate.tabFor(this.#viewer, this.#want?.at) ?? own;
  }

  #beat(): void {
    if (this.#isOver) return;
    if (this.#p.clock.now() - this.#heardAt >= SILENT_MS) return this.#close('silent');
    this.#tell({ kind: 'beat' });
    this.#timer = this.#p.clock.setTimer(BEAT_MS, () => this.#beat());
  }
  #close(reason: 'gone' | 'viewers' | 'silent'): void {
    this.#tell({ kind: 'closed', reason });
    this.#end();
    this.#s.close(1000);
  }
  /** The line is gone. A take waits ten minutes for it, and everything else is over. */
  #end(): void {
    if (this.#isOver) return;
    this.#isOver = true;
    this.#timer?.cancel();
    this.#undo();
    this.#c.hub.leave(this.#watcher);
    this.#c.gate.lose(this.#viewer);
  }

  #heard(text: string): void {
    if (this.#isOver) return;
    this.#heardAt = this.#p.clock.now();
    this.#c.gate.beat(this.#viewer);
    let ask: unknown = null;
    try {
      ask = JSON.parse(text);
    } catch {
      // It is told below, as anything else that is no message.
    }
    if (!validateComputerAsk(ask))
      return this.#refused('message', new XinuError('invalid_argument', 'this is no message of the view'));
    const { kind } = ask;
    void Promise.try(() => this.#do(ask)).catch((e: unknown) => this.#refused(kind, e));
  }
  #refused(what: string, e: unknown): void {
    if (!(e instanceof XinuError)) this.#p.log().error('computers.socket', e, { what });
    const { code, message } =
      e instanceof XinuError ? e : new XinuError('tool_failed', 'something went wrong');
    this.#tell({ kind: 'refused', what, code, message: message.slice(0, 300) });
  }

  async #do(m: ComputerAsk): Promise<void> {
    const { gate, hub } = this.#c;
    const v = this.#viewer;
    switch (m.kind) {
      case 'beat':
        return;
      case 'want':
        return this.#look(m);
      case 'seen':
        return hub.seen(this.#watcher, m.n);
      case 'take':
        return void gate.take(v, m.owner, this.#at());
      case 'solve':
        return void gate.solve(v, m.scope, this.#at());
      case 'resume': {
        const fresh = this.#fresh;
        this.#fresh = null;
        if (fresh === null) throw new XinuError('stale_control', 'ask for a new line first');
        gate.resume(v, { takeId: m.takeId, proof: m.proof, fresh });
        return this.#answer(m.takeId);
      }
      case 'input': {
        const { takeId } = m.batch;
        const answer = await gate.ownerInput(v, m.batch);
        return this.#tell({ kind: 'input_answer', takeId, answer });
      }
      case 'background':
        // Nobody looks, so nothing is captured. The app asks again when it is in front.
        hub.leave(this.#watcher);
        this.#want = null;
        gate.end(v, 'background');
        return;
      case 'hand_back': {
        const { line, see, close } = m;
        const said = await gate.handBack(v, {
          ...(line === undefined ? {} : { line }),
          ...(see === undefined ? {} : { see }),
          ...(close === undefined ? {} : { close }),
        });
        if (!('ok' in said)) return;
        // It is said each time it is asked, so that the sheet comes up again.
        const control = this.#p
          .store()
          .readTx((r) => this.#c.controlFor(r, this.#viewer.deviceId, this.#at()));
        return this.#tell({ kind: 'control', ...control, check: said });
      }
      case 'record_stop':
        gate.recordStop(v);
        return this.#c.tell();
      case 'pause':
        return this.#c.pause();
      case 'resume_run':
        return this.#c.goOn();
      case 'stop':
        return this.#c.stopRun(v.deviceId);
      case 'steps_get':
        return this.#steps();
    }
  }

  #look(m: Extract<ComputerAsk, { kind: 'want' }>): void {
    const { hub } = this.#c;
    const kind = m.small === true ? 'small' : 'view';
    const { maxEdge, fps, kbps, at } = m;
    const isNew = this.#want === null;
    if (isNew && hub.viewers >= VIEWERS) return this.#close('viewers');
    if (isNew) this.#viewer = { ...this.#viewer, kind };
    else if (kind !== this.#viewer.kind)
      throw new XinuError('invalid_argument', 'a small picture has a line of its own');
    const want: StreamWant = { maxEdge, fps, kbps, ...(at === undefined ? {} : { at }) };
    hub.watch(this.#watcher, want);
    this.#want = want;
    // Which other tabs there are depends on the one that is shown.
    this.#told();
  }
  /** After a resume: what was carried out before the line was lost (rule 28). */
  #answer(takeId: string): void {
    this.#tell({ kind: 'input_answer', takeId, answer: this.#c.gate.answered() });
  }
  #steps(): void {
    const { steps, pictures } = this.#c.steps.list();
    this.#tell({ kind: 'steps', steps });
    for (const { n, data } of pictures) {
      this.#tell({ kind: 'step', n, bytes: data.byteLength });
      this.#bytes(data);
    }
  }
}
