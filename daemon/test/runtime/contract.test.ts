import { type LoopOptions, loopLab } from '../support/loop-lab.ts';
import { type Answer, runtimeContract } from '../support/runtime-contract.ts';
import type { ScriptEvent, Turn } from '../support/scripted-provider/script.ts';

const turnOf = ({ text, silentMs, calls = [], fails }: Answer): Turn => {
  if (fails === true) return { events: [{ error: { code: 'provider_error' } }] };
  const events: ScriptEvent[] = [
    ...(text === undefined ? [] : [{ text }]),
    ...(silentMs === undefined ? [] : [{ stall_ms: silentMs }]),
    ...calls.map((tool_call) => ({ tool_call })),
  ];
  return { events: [...events, { stop: calls.length > 0 ? 'tool_calls' : 'end' }] };
};

runtimeContract('native', async (t, tools) => {
  const x = await loopLab(t, [], { tools } satisfies LoopOptions);
  return {
    x,
    answer(...answers) {
      // What a stop or a crash has cut off is played already.
      x.script.script.turns.length = Math.min(x.script.script.turns.length, x.script.seen.length);
      x.script.add(...answers.map(turnOf));
    },
    seen: () => x.script.seen.map((s) => s.blocks.map((b) => b.text ?? b.body).join('\n')),
  };
});
