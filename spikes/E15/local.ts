/**
 * Q5: a small local model as the reader, as a job: it starts, answers each line of `asks.jsonl` and ends.
 *
 * `node local.ts <llama-server> <model.gguf> < asks.jsonl > answers.jsonl`
 *
 * It listens on 127.0.0.1 alone. Time to the first answer and the most memory go to standard error. `THREADS`
 * (default 2, as R-168 says) is handed on.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

const [program, model] = process.argv.slice(2);
if (program === undefined || model === undefined) throw new Error('usage: node local.ts <llama-server> <model>');
const PORT = 47690;
const base = `http://127.0.0.1:${PORT}`;
const began = performance.now();
const child = spawn(
  program,
  ['-m', model, '--host', '127.0.0.1', '--port', String(PORT), '-c', '2048', '-np', '1', '-ngl', '99', '--jinja'].concat(
    ['-t', process.env['THREADS'] ?? '2', '--no-webui', '--reasoning-budget', '0', '--offline'],
  ),
  { stdio: ['ignore', 'ignore', 'ignore'] },
);
process.on('exit', () => child.kill('SIGKILL'));

/** Resident and compressed memory with what the graphics part maps, as macOS counts it. */
function footprint(): number {
  const { stdout } = spawnSync('/usr/bin/footprint', ['-p', String(child.pid)], { encoding: 'utf8' });
  const found = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(stdout);
  return Math.round(Number(found?.[1] ?? 0) * { KB: 0.001, MB: 1, GB: 1024 }[(found?.[2] ?? 'MB') as 'MB']);
}
function resident(): number {
  const { stdout } = spawnSync('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf8' });
  return Math.round(Number(stdout) / 1024);
}

async function ask(how: string, text: string): Promise<{ text: string; why: string | null }> {
  const answer = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [
        { role: 'system', content: how },
        { role: 'user', content: text },
      ],
      temperature: 0,
      max_tokens: 200,
      cache_prompt: true,
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!answer.ok) return { text: '', why: `http ${answer.status}` };
  const body = (await answer.json()) as { choices: { message: { content: string | null }; finish_reason: string }[] };
  const [first] = body.choices;
  return { text: first?.message.content ?? '', why: first?.finish_reason === 'stop' ? null : (first?.finish_reason ?? 'none') };
}

while (!(await fetch(`${base}/health`).then((r) => r.ok, () => false))) {
  if (child.exitCode !== null) throw new Error(`the server ended with ${child.exitCode}`);
  await wait(20);
}
const ready = performance.now() - began;
let [first, most, rss, n] = [0, 0, 0, 0];
for await (const row of createInterface({ input: process.stdin })) {
  const { id, how, text } = JSON.parse(row) as { id: string; how: string; text: string };
  const from = performance.now();
  const answer = await ask(how, text);
  const ms = Math.round(performance.now() - from);
  if (n === 0) first = performance.now() - began;
  if (n++ % 50 === 0) [most, rss] = [Math.max(most, footprint()), Math.max(rss, resident())];
  process.stdout.write(`${JSON.stringify({ id, ...answer, ms })}\n`);
}
process.stderr.write(
  `ready after ${Math.round(ready)} ms, first answer after ${Math.round(first)} ms; footprint ${most} MB, resident ${rss} MB\n`,
);
child.kill('SIGKILL');
