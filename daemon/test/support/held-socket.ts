import { EventEmitter } from 'node:events';

/** A socket that says a frame is out only when the test takes it. */
export class HeldSocket extends EventEmitter {
  readonly sent: { text: string; done: () => void }[] = [];
  bufferedAmount = 0;
  closed: number | null = null;

  send(text: string, done: () => void): void {
    this.bufferedAmount += Buffer.byteLength(text);
    this.sent.push({ text, done });
  }

  /** Takes what was handed over until now, and nothing that follows from it. */
  take(): void {
    for (const { text, done } of this.sent.splice(0)) {
      this.bufferedAmount -= Buffer.byteLength(text);
      done();
    }
  }

  close(code: number): void {
    this.closed = code;
  }
}
