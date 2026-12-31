import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { MessageBlock } from '@xinu/proto';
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
/** What the owner has said in this run belongs to other work, which is done. Without a run it would be read next. */
export function takeOut(p: PolicyTest, run: Run): void {
  const done = p.newId('run');
  p.tx((x) => {
    x.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       SELECT ?1, ?1, thread_id, bot, space, 'owner', mode, 1, 'succeeded', '', 'native', 0, 0, 0, created_at
       FROM runs WHERE id = ?2`,
    ).run([done, run.id]);
    x.prepare("UPDATE messages SET run_id = ? WHERE run_id = ? AND role = 'owner'").run([done, run.id]);
  });
}
/** What began this run was no word of the owner but a routine. */
export function isRoutine(p: PolicyTest, run: Run): void {
  const began = p.read((r) => r.prepare('SELECT blocks FROM messages WHERE run_id = ?').get([run.id]));
  takeOut(p, run);
  p.tx((x) => {
    x.putMessage({
      ...{ threadId: run.threadId, runId: run.id, role: 'system', source: 'automation', origin: 'system' },
      blocks: JSON.parse(String(began?.['blocks'])) as MessageBlock[],
    });
    x.prepare("UPDATE runs SET source = 'automation', attended = 0, automation = 'daily' WHERE id = ?").run([
      run.id,
    ]);
  });
}
