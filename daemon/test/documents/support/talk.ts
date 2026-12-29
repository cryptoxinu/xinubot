import assert from 'node:assert/strict';
import type { Json, JsonObject } from '@xinu/proto';
import { textOf } from '../../support/loop-lab.ts';
import type { ScriptedDevice } from '../../support/scripted-client.ts';
import type { ScriptedProvider, Turn } from '../../support/scripted-provider/script.ts';
import { typed } from '../../support/temp-store.ts';

export const uses = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
/** A deferred tool, as a model reaches it: it looks for one and calls what it found. */
export const calls = (name: string, args: JsonObject): Turn => {
  const { op, ...rest } = args;
  return uses('tool_call', { op: 'call', name, operation: op as string, args: rest });
};
/** A turn that is written when the model is asked, from what it has seen until then. */
export const then = (make: (all: string) => Turn): Turn => ({
  get events() {
    return make(seen()).events;
  },
});
let seenBy = (): string => '';
/** All that the model was shown so far. */
export const seen = (): string => seenBy().replaceAll('\\', '');
export const watch = (script: ScriptedProvider): void => {
  seenBy = () => script.seen.map(textOf).join('\n');
};
/** The path by which the conversation names the file that came. */
export const pathIn = (all: string): string =>
  /in\/[\w.-]+\.(?:xlsx|csv|pdf)/.exec(all)?.[0] ?? assert.fail(all.slice(-500));

/** The owner sends a message with a file from the phone. Gives its run. */
export const sends = (phone: ScriptedDevice, threadId: string, text: string, name: string, bytes: Buffer) =>
  sendsAll(phone, threadId, text, [[name, bytes]]);
/** The same with several files. */
export async function sendsAll(
  phone: ScriptedDevice,
  threadId: string,
  text: string,
  files: readonly (readonly [name: string, bytes: Buffer])[],
): Promise<string> {
  const blocks: unknown[] = [...typed(text)];
  for (const [name, bytes] of files) {
    const kept = await phone.raw('POST', '/blobs', new Uint8Array(bytes), {
      headers: { 'content-type': 'application/octet-stream' },
    });
    const { sha256: blob } = kept.body as { sha256: string };
    const file = {
      type: 'attachment',
      blob,
      name,
      mediaType: 'application/octet-stream',
      size: bytes.length,
    };
    blocks.push({ ...file, inputKind: 'attached' });
  }
  const { runId } = await phone.change('POST', `/threads/${threadId}/messages`, { blocks: blocks as Json });
  return runId as string;
}
