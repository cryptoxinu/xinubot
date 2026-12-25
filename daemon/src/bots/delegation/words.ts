import type { JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { depthOf, isBelow } from '../../engine/links.ts';
import { type Reader, findRun, readRun } from '../../engine/rows.ts';
import type { StoredInput } from '../../engine/run-states.ts';
import type { Run } from '../../engine/types.ts';
import { ownerZone } from '../../engine/zone.ts';
import { primaryOf } from '../../policy/settings.ts';
import { type Part, noted, textPart } from '../../runtime/history.ts';
import { messageParts } from '../../runtime/input.ts';
import type { LinkedInput } from '../../runtime/linked-input.ts';
import { NONE } from '../../tools/labels.ts';
import { aboutAnswer, answerOf, blockOfAnswer, labelsOfRun } from './answer.ts';
import { nameOfBot } from './links.ts';
import type { DelegationParts } from './parts.ts';
import { ANSWER_TOKENS, peerBlock } from './peer-block.ts';
import { type Task, findTask, tasksWhere } from './tasks.ts';

/** With so many tool steps a talk has been kept waiting long enough (rule 41). */
export const LONG_WORK = 6;

/** Every sentence that this part says to a model. What others wrote is never in one of them, but behind it and labelled. */
export class Words implements LinkedInput {
  readonly #p: DelegationParts;
  readonly #isOn: () => boolean;

  constructor(p: DelegationParts, isOn: () => boolean) {
    this.#p = p;
    this.#isOn = isOn;
  }

  opening(r: Reader, run: Run, about: Labels): Part[] {
    if (run.link === 'handoff') return this.#task(r, run);
    if (!isBelow(run) || run.parentId === undefined) return [];
    const parent = readRun(r, run.parentId);
    const by = nameOfBot(this.#p, r, parent.bot);
    const until = clockTime(run.deadlineAt, ownerZone(r));
    const length = `at most ${ANSWER_TOKENS} tokens, which is about ${ANSWER_TOKENS * 0.7} words; what is longer is cut`;
    const lead =
      run.link === 'consult'
        ? `: ${by}, another bot of the owner, asks you what follows and waits for it${until}. You can only read. Answer from what you know in ${run.space}, with the date of what you rely on, and say so when you do not know. Your last message is the answer: ${length}.`
        : `: ${by} has given you this part of what the owner asked for${until}. You may use only: ${(run.linkTools ?? []).map((x) => x.replace(':inside', '')).join(', ')}. Your last message goes back as the result: ${length}. If you cannot finish, say how far you came and what is missing.`;
    const rules = run.link === 'spawn' ? (this.#p.taskBlock()?.(parent.id) ?? null) : null;
    return [
      noted('told', lead, NONE),
      ...(rules === null ? [] : [textPart('rules', rules, about)]),
      ...this.#given(r, run).map((text) => textPart('task', text, about)),
    ];
  }
  /** What was written for it when it began. A word that came later is told as one. */
  #given(r: Reader, run: Run): string[] {
    return r
      .prepare(
        "SELECT blocks FROM messages WHERE run_id = ? AND thread_id = ? AND role = 'peer' ORDER BY id LIMIT 1",
      )
      .all([run.id, run.threadId])
      .flatMap((m) => textsIn(JSON.parse(String(m['blocks'])) as MessageBlock[]));
  }

  #task(r: Reader, run: Run): Part[] {
    const task = tasksWhere(r, 'thread_id = ? AND root_run_id IS NOT NULL', [run.threadId])[0];
    if (task === undefined) return [];
    const by = task.fromBot === undefined ? 'Another bot' : nameOfBot(this.#p, r, task.fromBot);
    const again =
      task.body.attempts === 0
        ? ''
        : ' An earlier try did not come to an end, so look first at what is done.';
    const lead = `: ${by} has handed this task on to you (${task.id}). Do it with what you may do here. Your last message is the report on it, short.${again}`;
    return [noted('told', lead, NONE), ...this.#owners(r, task, by), ...this.#text(task)];
  }
  #text({ body, labels }: Task): Part[] {
    return body.text === '' ? [] : [textPart('task', body.text, labels)];
  }
  /** As the owner wrote it, while it is there: a purge takes it from here too. */
  #owners(r: Reader, { body }: Task, by: string): Part[] {
    const id = body.forwardedMessageId;
    const row =
      id === undefined ? undefined : r.prepare('SELECT blocks FROM messages WHERE id = ?').get([id]);
    if (id === undefined || row === undefined) return [];
    const lead = `: the owner wrote what follows to ${by} (${id}), and it was passed on as it is.`;
    return [noted('told', lead, NONE), ...messageParts(JSON.parse(String(row['blocks'])) as MessageBlock[])];
  }

  news(r: Reader, i: StoredInput): Part[] | null {
    if (i.kind === 'peer') return this.#word(r, i.messageId);
    if (i.kind === 'task') return this.#report(r, i.taskId);
    if (i.kind !== 'child') return null;
    const child = findRun(r, i.runId);
    if (child === null || !isBelow(child)) return null;
    const a = answerOf(r, child.id, this.#p.blob);
    const what =
      child.link === 'consult'
        ? 'The question that you asked'
        : `The work ${JSON.stringify(titleOf(r, child))}`;
    const lead = `: ${lower(what)} is over. ${JSON.stringify(aboutAnswer(r, a))} Tell the owner what matters in it, in your own words. Do not start it again.`;
    return [noted('told', lead, labelsOfRun(r, child)), textPart('brought', blockOfAnswer(a), a.labels)];
  }

  #word(r: Reader, messageId: string): Part[] {
    const row = r.prepare('SELECT thread_id, blocks FROM messages WHERE id = ?').get([messageId]);
    if (row === undefined) return [];
    const marks = r.prepare('SELECT labels FROM threads WHERE id = ?').get([String(row['thread_id'])]);
    const labels = JSON.parse(String(marks?.['labels'])) as Labels;
    const text = textsIn(JSON.parse(String(row['blocks'])) as MessageBlock[]).join('\n');
    return [
      noted('told', ': whoever gave you this work adds the following.', NONE),
      textPart('task', text, labels),
    ];
  }

  #report(r: Reader, taskId: string): Part[] {
    const task = findTask(r, taskId);
    const report = task?.body.report;
    if (task === null || report === undefined) return [];
    const facts: JsonObject = { taskId, state: task.state, bot: task.toBot ?? null, how: report.state };
    const lead = `: the task ${JSON.stringify(task.title)} that you handed on is over. ${JSON.stringify(facts)} Tell the owner what matters in it, in your own words. Do not hand it on again.`;
    const text = report.text === '' ? `(no words: ${report.state})` : report.text;
    const block = peerBlock({ bot: task.toBot ?? '', run: report.runId, labels: task.labels, text });
    return [noted('told', lead, task.labels), textPart('brought', block, task.labels)];
  }

  aside(r: Reader, run: Run, latest: number): Part | null {
    if (!run.attended || depthOf(run) === 1 || run.link !== undefined || run.bot !== primaryOf(r))
      return null;
    const count = r
      .prepare("SELECT count(*) AS n FROM steps WHERE run_id = ? AND kind = 'tool'")
      .get([run.id])?.['n'];
    // With these calls it became long: said once, and the same again when a crash took the request that said it.
    if (Number(count) < LONG_WORK || Number(count) - latest >= LONG_WORK || !this.#isOn()) return null;
    const given = r
      .prepare("SELECT 1 AS n FROM runs WHERE parent_id = ? AND link IN ('spawn', 'handoff') LIMIT 1")
      .get([run.id]);
    if (given !== undefined) return null;
    return noted(
      'told',
      ': this has taken several steps, and the owner cannot go on talking with you meanwhile. Finish now with what you have, or give the rest away with spawn_task or task.handoff, tell the owner in one sentence what you started, and end.',
      NONE,
    );
  }
}

const textsIn = (blocks: readonly MessageBlock[]): string[] =>
  blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
const titleOf = (r: Reader, run: Run): string =>
  String(r.prepare('SELECT title FROM threads WHERE id = ?').get([run.threadId])?.['title'] ?? '');
const lower = (s: string): string => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;
function clockTime(at: number | undefined, timeZone: string): string {
  if (at === undefined) return '';
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(at);
  return `, until ${time} at the latest`;
}
