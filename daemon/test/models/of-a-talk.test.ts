import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Budget } from '../../src/engine/types.ts';
import { readTurn } from '../../src/memory/pass/ask.ts';
import type { ModelClient, ModelRef, ModelRequest } from '../../src/models/types.ts';
import { lookedAt } from '../../src/pictures/reader.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { askOnce } from '../../src/tasks/teach/one-call.ts';
import { write } from '../../src/voices/writer.ts';
import { FakeClock } from '../support/fake-clock.ts';

/** An ordinary word that the vault has taken out of one conversation, and that stays where it is in every other. */
const WORD = 'summer';
const SAID = `They know me as ${WORD}.`;
const chain: ModelRef[] = [{ provider: 'fake', model: 'main' }];
const labels = { spaces: ['personal'], private: false, untrusted: false, privateSources: [] };
const policy = { spaces: ['personal'], dataClass: 'personal' as const, private: false, health: false };

function lab() {
  const redactor = new PatternRedactor();
  redactor.withhold({
    threads: ['thr_a'],
    swaps: [{ words: WORD, standIn: '[vault: Know]', item: 'itm_1' }],
  });
  const sent: ModelRequest[] = [];
  const client: ModelClient = {
    catalogue: () => Promise.resolve([]),
    async *stream(req) {
      sent.push(req);
      yield await Promise.resolve({ type: 'text', index: 0, text: '{}', done: true } as const);
    },
  };
  const budget = { quiet: () => ({ ratio: () => null }), ratio: () => null } as unknown as Budget;
  const parts = {
    ...{ clock: new FakeClock(), redactor: () => redactor, client: () => client, budget: () => budget },
    log: () => ({ info: () => undefined, error: () => undefined }),
    allowed: () => (all: ModelRef[]) => all,
    chain: () => Promise.resolve(chain),
  };
  return { parts, sent };
}

type Ask = (p: ReturnType<typeof lab>['parts'], threadId: string, signal: AbortSignal) => Promise<unknown>;
const of = { runId: 'run', bot: 'main', space: 'personal' };
const callers: Record<string, Ask> = {
  'the writer of tasks': (p, threadId, signal) =>
    askOnce(
      p,
      { ...of, threadId },
      { system: 's', body: SAID, output: {}, labels, maxOutputTokens: 9, ms: 1_000 },
      signal,
    ),
  'the reading for memory': (p, threadId, signal) =>
    readTurn(
      p,
      { ...of, threadId, key: 'k', labels, previous: '', words: SAID, today: '2027-01-14', shown: [] },
      signal,
    ),
  'the writer of drafts': (p, threadId, signal) =>
    write(
      p,
      {
        ...{ runId: 'run', threadId, key: 'k', chain, policy, prefix: 'p', request: SAID },
        ...{ withSubject: false, length: 20, kept: '' },
      },
      signal,
    ),
};
for (const [who, ask] of Object.entries(callers))
  test(`requests.of_a_talk: ${who} names the conversation, and sends its words as the vault left them`, async () => {
    for (const [threadId, stands] of [
      ['thr_a', '[vault: Know]'],
      ['thr_b', WORD],
    ] as const) {
      const { parts, sent } = lab();
      await ask(parts, threadId, new AbortController().signal);
      const [req] = sent;
      assert.equal(req?.threadId, threadId, 'what sends it looks once more');
      assert.ok(JSON.stringify(req.messages).includes(`They know me as ${stands}.`), JSON.stringify(req));
    }
  });

test('requests.of_a_talk: a question about a picture goes out as the vault left the conversation', async () => {
  for (const [threadId, stands] of [
    ['thr_a', '[vault: Know]'],
    ['thr_b', WORD],
  ] as const) {
    const { parts, sent } = lab();
    const o = { pictures: ['b1'], question: SAID, chain, policy, threadId, runId: 'run', stepId: 'step' };
    // The double says something and never ends its answer.
    await assert.rejects(
      lookedAt(
        { ...parts, pictures: { sent: () => undefined } },
        { ...o, signal: new AbortController().signal },
      ),
      /the answer had no end/,
    );
    const [req] = sent;
    assert.ok(req !== undefined);
    const out = JSON.stringify(req.messages);
    assert.ok(out.includes(`The question: They know me as ${stands}.`), out);
  }
});

test('requests.of_a_talk: a request without its conversation is none, whoever makes it', () => {
  const rest = { chain, policy } as Omit<ModelRequest, 'threadId'>;
  // @ts-expect-error the compiler names every caller that leaves it out
  const req: ModelRequest = rest;
  assert.equal(req.threadId, undefined);
});

/** The words between the brackets of a call that opens at `from`. */
function argsAt(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')' && --depth === 0) return text.slice(from + 1, i);
  }
  return text.slice(from);
}

test('requests.of_a_talk: all that is cleaned for a provider is cleaned as the words of a conversation', () => {
  // The program of the owner's plan is no `ModelRequest`, and neither is a search, so the compiler does not see them.
  const src = join(import.meta.dirname, '..', '..', 'src');
  const seen = new Set<string>();
  const without: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const text = readFileSync(join(src, file), 'utf8');
    for (const m of text.matchAll(/\bredact(?:Json)?\(/g)) {
      const args = argsAt(text, m.index + m[0].length - 1);
      if (!/'provider'|\bPLACE\b/.test(args)) continue;
      seen.add(file);
      if (!/\bthread\b(?!: null)|\bwhose\b/.test(args)) without.push(file);
    }
  }
  for (const file of ['models/outbound.ts', 'runtime/claude-plan/runtime.ts', 'tools/web/search-tool.ts'])
    assert.ok(seen.has(file), `${file} is looked at`);
  // A bot and a task as a file for another installation are of no conversation. Nor is what the code of a system asks a site.
  assert.deepEqual(without.sort(), ['bots/recipe-export.ts', 'systems/asks.ts', 'tasks/share/out.ts']);
});
