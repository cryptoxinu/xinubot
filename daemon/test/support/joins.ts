import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Run } from '../../src/engine/types.ts';
import type { PolicyTest } from './policy-start.ts';

/** What the owner says comes from their open app. */
export const OPEN = 'session:ses_of_the_phone';

/** The owner writes in a talk where a run is at work or waits, and the engine hands it to that run. */
export function joins(p: PolicyTest, run: Run, words: string, proof: string | null = OPEN): void {
  const { runId } = p.tx((x) => {
    const said = x.acceptOwnerMessage({
      ...{ deviceId: p.phone.deviceId, clientOpId: randomUUID(), threadId: run.threadId },
      ...(proof === null ? {} : { proof }),
      blocks: [{ type: 'text', text: words, inputKind: 'typed' }],
    });
    x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([said.runId, said.messageId]);
    return said;
  });
  assert.equal(runId, run.id, 'it joins what is there');
}
/** What began this run was no word of the owner but a routine. */
export const isRoutine = (p: PolicyTest, run: Run): void =>
  p.tx((x) => {
    x.prepare(
      "UPDATE messages SET role = 'system', source = 'automation', origin = 'system' WHERE run_id = ?",
    ).run([run.id]);
    x.prepare("UPDATE runs SET source = 'automation', attended = 0, automation = 'daily' WHERE id = ?").run([
      run.id,
    ]);
  });
