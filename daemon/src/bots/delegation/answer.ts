import type { JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { ofTree, spent } from '../../engine/usage.ts';
import { ownerZone } from '../../engine/zone.ts';
import { dayIn } from '../../memory/dates.ts';
import { unionLabels } from '../../store/tx.ts';
import { facts } from '../../tools/files/parts.ts';
import { NONE, ofHealthRun } from '../../tools/labels.ts';
import type { ToolResult } from '../../tools/types.ts';
import { ANSWER_TOKENS, type PeerAnswer, cutAtSentence, peerBlock, peerState } from './peer-block.ts';
import { sourcesOf } from './sources.ts';

/** What marks the thread of a run, with its space: whatever it says can hold any of that. */
export function labelsOfRun(r: Reader, run: Pick<Run, 'threadId' | 'space'> & { id?: string }): Labels {
  const row = r.prepare('SELECT labels FROM threads WHERE id = ?').get([run.threadId]);
  const own = row === undefined ? NONE : (JSON.parse(String(row['labels'])) as Labels);
  return unionLabels(unionLabels(own, run.id === undefined ? NONE : ofHealthRun(r, run.id)), {
    ...NONE,
    spaces: [run.space],
  });
}

/** The last thing that a run has said in its own thread; of one that failed, the sentence in which code says why. */
export function lastWords(r: Reader, run: Pick<Run, 'id' | 'threadId'>): string {
  const row = r
    .prepare(
      `SELECT blocks FROM messages WHERE run_id = ? AND thread_id = ? AND role IN ('bot', 'system')
       ORDER BY role = 'bot' DESC, n DESC LIMIT 1`,
    )
    .get([run.id, run.threadId]);
  if (row === undefined) return '';
  return (JSON.parse(String(row['blocks'])) as MessageBlock[])
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n');
}

/** How a run that has ended answers the one that began it. All but the text comes from the rows (rules 14 and 18). */
export function answerOf(r: Reader, runId: string, blob: (sha256: string) => Buffer | null): PeerAnswer {
  const run = readRun(r, runId);
  const labels = labelsOfRun(r, run);
  return {
    from: { bot: run.bot, runId },
    state: peerState(run.state, run.stateReason),
    ...cutAtSentence(lastWords(r, run), ANSWER_TOKENS),
    ...{ origin: labels.untrusted ? 'untrusted' : 'agent', labels },
    ...{ sources: sourcesOf(r, runId, blob), costMicro: spent(r, ofTree(runId)) },
  };
}

/** What code says of an answer, before the block with its words. */
export const aboutAnswer = (r: Reader, a: PeerAnswer): JsonObject => ({
  ...{ bot: a.from.bot, runId: a.from.runId, state: a.state },
  ...(a.truncated ? { truncated: true } : {}),
  ...(a.sources.length === 0
    ? {}
    : { sources: a.sources.map((s): JsonObject => ({ ref: s.ref, at: dayIn(s.at, ownerZone(r)) })) }),
  costMicro: a.costMicro,
});
export const blockOfAnswer = (a: PeerAnswer): string =>
  peerBlock({
    ...{ bot: a.from.bot, run: a.from.runId, labels: a.labels },
    text: a.text === '' ? `(no words: ${a.state})` : a.text,
  });
export const resultOfAnswer = (r: Reader, a: PeerAnswer, more: JsonObject = {}): ToolResult => ({
  content: facts({ ...aboutAnswer(r, a), ...more }, blockOfAnswer(a)),
  ...{ origin: a.origin, labels: a.labels },
});
