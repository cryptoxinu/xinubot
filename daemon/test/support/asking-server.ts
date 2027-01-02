import type { TestContext } from 'node:test';
import { createInterface } from 'node:readline';
import { registerSubjectRule } from '../../src/policy/registries.ts';
import { playedComputer } from './computer-line.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { factsOf, fakeTool } from './tool-start.ts';
import { BACKGROUND, wholeDaemon } from './whole-daemon.ts';

/**
 * The daemon with every module that ships, for the tests of the apps that sign: its model answers each message of the
 * owner with a call of a tool that the policy asks about. It has one computer, whose page is painted again and again. As in
 * `mac-server.ts`, a line `pair` gives a new QR code.
 */
const undo: (() => unknown)[] = [];
const t = { after: (fn: () => unknown) => void undo.push(fn) } as unknown as TestContext;

// From a card the owner can allow an app for longer, and a site only in Settings.
const board = { kind: 'app', bundleId: 'example.board', nodeId: 'host' } as const;
const post = fakeTool(
  'post',
  { send: { effect: 'external_effect' } },
  {
    facts: () =>
      Promise.resolve(
        factsOf({
          ...{ target: { app: board.bundleId }, subject: board },
          payload: new TextEncoder().encode('See you at noon'),
        }),
      ),
  },
);
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const asks: Turn = {
  events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }],
};
/** Memory is told that there is nothing to keep of what it reads; the messages themselves it keeps all the same. */
const answers = (seen: Seen): Turn => {
  if (seen.model === BACKGROUND) return says(JSON.stringify({ items: [] }));
  return seen.blocks.at(-1)?.type === 'tool_result' ? says('It is sent.') : asks;
};
const computer = playedComputer();
const d = await wholeDaemon(t, answers, {
  ...{ tools: [post], swap: computer.swap, background: true },
  rules: () => registerSubjectRule('post', 'send', null, () => [board]),
});

setInterval(() => computer.source().paint(), 100).unref();

const end = async (): Promise<never> => {
  for (const fn of undo.reverse()) await fn();
  process.exit(0);
};
process.once('SIGTERM', () => void end());
for await (const line of createInterface(process.stdin)) {
  if (line === 'pair') console.log(d.host.port('pairing').begin().qr);
}
await end();
