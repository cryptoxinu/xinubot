import { type IncomingMessage, request } from 'node:http';
import { createInterface } from 'node:readline';
import type { Bill, ModelClient, ModelEvent, ModelInfo, ModelRef, ModelRequest } from '../models/types.ts';
import { rebuilt } from './asked.ts';

const SHUT = 'no model answers in this try-out';

const answerTo = (path: string, body: string, signal: AbortSignal): Promise<IncomingMessage> =>
  new Promise((resolve, reject) => {
    const req = request({ socketPath: path, method: 'POST', path: '/', signal }, resolve);
    req.on('error', reject);
    req.end(body);
  });

/** The same door on the side of the try-out: every question of its bots goes to the real daemon, which has the keys. */
export class Asker implements ModelClient {
  readonly #path: string;
  readonly #models: () => Promise<ModelInfo[]>;

  constructor(o: { path: string; models: () => Promise<ModelInfo[]> }) {
    this.#path = o.path;
    this.#models = o.models;
  }
  catalogue(): Promise<ModelInfo[]> {
    return this.#models();
  }

  async *stream(req: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    let ended = false;
    let hadOutput = false;
    const bills: { ref: ModelRef; bill: Bill }[] = [];
    try {
      const res = await answerTo(this.#path, JSON.stringify(rebuilt(req)), signal);
      for await (const line of createInterface({ input: res })) {
        const e = JSON.parse(line) as ModelEvent;
        ended ||= e.type === 'stop' || e.type === 'error';
        hadOutput ||= e.type === 'text' || e.type === 'tool_call';
        if (e.type === 'usage') bills.push({ ref: e.ref, bill: e });
        yield e;
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      // The limit stands on the other side. Here it is written down for the pages, and a run that has ended takes none.
      for (const [i, { ref, bill }] of bills.entries())
        await noted(req.attempts, ref, bill, i + 1).catch(() => undefined);
    }
    if (!ended && !signal.aborted)
      yield { type: 'error', code: 'provider_capacity', retryable: false, hadOutput, detail: SHUT };
  }
}

async function noted(
  gate: ModelRequest['attempts'],
  ref: ModelRef,
  { usage, costMicro, estimated }: Bill,
  attempt: number,
): Promise<void> {
  const ticket = await gate.before({
    ref,
    attempt,
    requestBytes: 0,
    worstCaseMicro: costMicro,
    priceVersion: 0,
  });
  await gate.after(ticket, { usage, costMicro, estimated });
}
