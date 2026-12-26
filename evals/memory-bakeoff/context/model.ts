/**
 * The two ways to ask a model in these tests. On the device: macOS's own model, free, through `apple/write.swift`. Over
 * the network: any chat endpoint of the common form, only with an address, a model, a key in the environment and a cap
 * in dollars; it stops before the call that could pass the cap.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';

export interface Model {
  name: string;
  ask: (how: string, text: string, most: number) => Promise<string>;
  spent: () => number;
  close: () => void;
}
export function onDevice(program: string): Model {
  const child: ChildProcess = spawn('nice', ['-n', '10', program], { stdio: ['pipe', 'pipe', 'inherit'] });
  if (child.stdout === null || child.stdin === null) throw new Error('no pipes');
  const lines: Interface = createInterface({ input: child.stdout });
  const waiting: ((s: string) => void)[] = [];
  lines.on('line', (l) => waiting.shift()?.((JSON.parse(l) as { text: string }).text));
  const input = child.stdin;
  let fail: ((e: Error) => void) | undefined;
  child.once('exit', () => fail?.(new Error('the on-device model ended')));
  return {
    name: 'on-device model of macOS',
    ask: (how, text, most) =>
      new Promise((done, bad) => {
        waiting.push(done);
        fail = bad;
        input.write(`${JSON.stringify({ how, text, most })}\n`);
      }),
    spent: () => 0,
    close: () => input.end(),
  };
}
export interface Paid {
  url: string;
  model: string;
  key: string;
  /** Dollars for a million tokens. */
  input: number;
  output: number;
  cap: number;
}
export function overNetwork(p: Paid, call: typeof fetch = fetch): Model {
  // A comparison with NaN is always false, so a slip in one of these would lift the cap.
  for (const [what, n] of Object.entries({ input: p.input, output: p.output, cap: p.cap }))
    if (!Number.isFinite(n) || n < 0) throw new Error(`${what} has to be a number of dollars, 0 or more`);
  let spent = 0;
  return {
    name: p.model,
    ask: async (how, text, most) => {
      const worst = ((Buffer.byteLength(how + text) / 2.3) * p.input + most * p.output) / 1e6;
      if (spent + worst > p.cap) throw new Error(`the cap of ${p.cap} dollars is reached`);
      const r = await call(`${p.url}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${p.key}` },
        body: JSON.stringify({
          model: p.model,
          max_completion_tokens: most,
          messages: [
            { role: 'system', content: how },
            { role: 'user', content: text },
          ],
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!r.ok) throw new Error(`the model answered ${r.status}`);
      const a = (await r.json()) as {
        choices: { message: { content: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const used =
        ((a.usage?.prompt_tokens ?? NaN) * p.input + (a.usage?.completion_tokens ?? NaN) * p.output) / 1e6;
      spent += Number.isFinite(used) && used >= 0 ? used : worst;
      return a.choices[0]?.message.content ?? '';
    },
    spent: () => spent,
    close: () => undefined,
  };
}
/** Reads `E8_URL`, `E8_MODEL`, `E8_KEY`, `E8_INPUT`, `E8_OUTPUT` and `E8_CAP`; without them the on-device model. */
export function chosen(program: string): Model {
  const e = process.env;
  const [url, model, key, cap] = [e['E8_URL'], e['E8_MODEL'], e['E8_KEY'], e['E8_CAP']];
  if (url === undefined || model === undefined || key === undefined || cap === undefined)
    return onDevice(program);
  return overNetwork({
    url,
    model,
    key,
    cap: Number(cap),
    input: Number(e['E8_INPUT'] ?? 10),
    output: Number(e['E8_OUTPUT'] ?? 50),
  });
}
