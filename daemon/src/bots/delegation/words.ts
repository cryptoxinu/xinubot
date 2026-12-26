import type { AttachmentBlock, JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { depthOf, isBelow } from '../../engine/links.ts';
import { type Reader, findRun, isActive, readRun, runsWhere } from '../../engine/rows.ts';
import type { StoredInput } from '../../engine/run-states.ts';
import type { Run } from '../../engine/types.ts';
import { ownerZone } from '../../engine/zone.ts';
import { primaryOf } from '../../policy/settings.ts';
import { type Part, noted, textPart } from '../../runtime/history.ts';
import { messageParts } from '../../runtime/input.ts';
import type { LinkedInput } from '../../runtime/linked-input.ts';
import { GUEST_WORDS, calledBy, isGuest } from '../../store/guests.ts';
import { NONE } from '../../tools/labels.ts';
import { aboutAnswer, answerOf, blockOfAnswer, labelsOfRun } from './answer.ts';
import { type Lent, filesLent } from './guest-files.ts';
import { nameOfBot } from './links.ts';
import type { DelegationParts } from './parts.ts';
import { ANSWER_TOKENS, peerBlock } from './peer-block.ts';
import { askedOf, talkShownTo, talkOf } from './shown.ts';
import { type Task, findTask, forwardedTo, tasksWhere, writtenIn } from './tasks.ts';

/** With so many tool steps a talk has been kept waiting long enough (rule 41). */
export const LONG_WORK = 6;

const LENGTH = `at most ${ANSWER_TOKENS} tokens, which is about ${ANSWER_TOKENS * 0.7} words; what is longer is cut`;

const NOT_GIVEN =
  ': the owner sent a file with this message that is not given to you, as something in it is not for you or nobody could look whether that is so. Tell them that you do not have it, and do not guess what is in it.';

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
    if (isGuest(run)) return this.#asGuest(r, run);
    if (!isBelow(run) || run.parentId === undefined) return [];
    const parent = readRun(r, run.parentId);
    const by = nameOfBot(this.#p, r, parent.bot);
    const until = clockTime(run.deadlineAt, ownerZone(r));
    const lead =
      run.link === 'consult'
        ? `: ${by}, another bot of the owner, asks you what follows and waits for it${until}. You can only read. Answer from what you know in ${run.space}, with the date of what you rely on, and say so when you do not know. Your last message is the answer: ${LENGTH}.`
        : `: ${by} has given you this part of what the owner asked for${until}. You may use only: ${(run.linkTools ?? []).map((x) => x.replace(':inside', '')).join(', ')}. Your last message goes back as the result: ${LENGTH}. If you cannot finish, say how far you came and what is missing.`;
    const rules = run.link === 'spawn' ? (this.#p.taskBlock()?.(parent.id) ?? null) : null;
    return [
      noted('told', lead, NONE),
      ...(rules === null ? [] : [textPart('rules', rules, about)]),
      ...this.#given(r, run).map((text) => textPart('task', text, about)),
    ];
  }
  /** For a bot that the owner has called into a talk of another one (W44). */
  #asGuest(r: Reader, run: Run): Part[] {
    const talk = talkOf(r, run);
    const asked = askedOf(r, calledBy(run));
    if (talk === null || asked === null) return [];
    const host = nameOfBot(this.#p, r, talk.bot);
    const { lines, labels, isLess } = talkShownTo(this.#p, r, run, talk);
    const isOwn = run.bot === talk.bot;
    const until = clockTime(run.deadlineAt, ownerZone(r));
    const beside = `: the owner asks you something beside the work that you are doing in your talk with them. That work goes on in another run of yours, which does not read this question. Their message stands at the end. Answer it and nothing else: your last message stands in that talk, ${LENGTH}. You are here for this one message${until}. You can only read, so do nothing and promise nothing, and do not take up the work. What changes the work or is to be done, the owner tells you in the talk without asking beside it: say so.`;
    const lead = isOwn
      ? beside
      : `: the owner has called you by your name into their talk with ${host}, another bot of theirs. Their message stands at the end. Answer the owner yourself: your last message stands in that talk under your name, ${LENGTH}. You are there for this one message and do not stay${until}. You can only read, so do nothing and promise nothing. What is to be done, or what you know and ${host} may not, belongs in a talk of the owner with you alone: say so, and not what it is.`;
    const less = `${lines.length === 0 ? 'What was said there before is not shown to you' : 'Something that was said there is left out'}, as it is not for you or is gone. Say so if you need it.`;
    const text = lines.join('\n\n');
    return [
      noted('told', lead, NONE),
      ...(isLess ? [noted('told', `: ${lower(less)}`, NONE)] : []),
      ...(lines.length === 0
        ? []
        : [
            noted(
              'told',
              ': what was said last in that talk follows, so that you know what it is about.',
              NONE,
            ),
            textPart('brought', peerBlock({ bot: talk.bot, run: talk.id, labels, text }), labels),
          ]),
      ...(isOwn ? [noted('told', workOf(r, talk), NONE)] : []),
      noted('told', ': the message of the owner to you follows.', NONE),
      ...this.#withFiles(asked, this.#lent(r, run)),
    ];
  }
  /** The message as it is, with a word in the place of each file that the guest does not get. */
  #withFiles(asked: readonly MessageBlock[], lent: readonly Lent[]): Part[] {
    const kept = new Set(lent.flatMap((l) => (l.why === null ? [] : [l.file.blob])));
    return asked.flatMap((b) =>
      b.type === 'attachment' && kept.has(b.blob) ? [noted('told', NOT_GIVEN, NONE)] : messageParts([b]),
    );
  }
  #lent(r: Reader, run: Run): Lent[] {
    const talk = isGuest(run) ? talkOf(r, run) : null;
    return talk === null ? [] : filesLent(this.#p, r, { messageId: calledBy(run), bot: run.bot, talk });
  }
  files(r: Reader, runId: string): AttachmentBlock[] {
    const run = findRun(r, runId);
    return run === null ? [] : this.#lent(r, run).flatMap((l) => (l.why === null ? [l.file] : []));
  }

  called(r: Reader, runId: string): Part | null {
    const guests = runsWhere(r, "parent_id = ? AND link = 'consult'", [runId]).filter(isGuest);
    if (guests.length === 0) return null;
    const how = guests.map((g) => {
      const name = nameOfBot(this.#p, r, g.bot);
      const has = r
        .prepare(
          `SELECT 1 AS n FROM messages m JOIN runs r ON r.id = m.run_id WHERE r.id = ? AND ${GUEST_WORDS}`,
        )
        .get([g.id]);
      if (isActive(g.state)) return `${name} is still at it`;
      return has === undefined
        ? `${name} gave no answer`
        : `${name} has answered here, and the owner has read it`;
    });
    return noted(
      'answered',
      `: with the message above the owner has called somebody else into this talk. It was not for you: ${how.join('; ')}. Do nothing about it unless the owner asks.\n`,
      NONE,
    );
  }

  guest(r: Reader, runId: string, blocks: readonly MessageBlock[]): Part[] {
    const run = findRun(r, runId);
    const text = textsIn(blocks).join('\n');
    if (run === null || text === '') return [];
    const labels = labelsOfRun(r, run);
    const talk = talkOf(r, run);
    const name = nameOfBot(this.#p, r, run.bot);
    const isOwn = run.bot === talk?.bot;
    const lead = isOwn
      ? ': you answered that in a run of its own, with the following. It is done.'
      : `: ${name}, another bot that the owner had called into this talk, said the following to them. They are not your words.`;
    const asked = run.rootId === run.id ? askedOf(r, calledBy(run)) : null;
    const beside = isOwn ? '' : `, and called ${name} for it`;
    return [
      ...(asked === null
        ? []
        : [
            noted('told', `: beside your work the owner asked what follows${beside}.`, NONE),
            ...messageParts(asked),
          ]),
      noted('told', lead, NONE),
      textPart('brought', peerBlock({ bot: run.bot, run: run.id, labels, text }), labels),
    ];
  }

  /** What was written for it when it began. A word that came later is told as one. */
  #given(r: Reader, run: Run): string[] {
    return r
      .prepare(
        "SELECT blocks FROM messages WHERE run_id = ? AND thread_id = ? AND role = 'peer' ORDER BY n LIMIT 1",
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
  /** All that stood on the card, when the owner was asked about it. */
  #text(task: Task): Part[] {
    const text = writtenIn(task);
    return text === '' ? [] : [textPart('task', text, task.labels)];
  }
  /** As the owner wrote it, while it is there and theirs. */
  #owners(r: Reader, task: Task, by: string): Part[] {
    const message = forwardedTo(r, task);
    if (message === null) return [];
    const lead = `: the owner wrote what follows to ${by} (${message.id}), and it was passed on as it is.`;
    return [noted('told', lead, NONE), ...messageParts(message.blocks)];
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

/** How far the work is beside which something is asked: the names of its tools, and nothing of what they had. */
function workOf(r: Reader, job: Run): string {
  const used = r
    .prepare(
      `SELECT tool, count(*) AS n FROM steps WHERE run_id = ? AND kind = 'tool' AND tool IS NOT NULL
       GROUP BY tool ORDER BY min(rowid)`,
    )
    .all([job.id])
    .map((s) => `${String(s['tool'])} (${Number(s['n'])})`);
  const state =
    job.state === 'needs_owner'
      ? 'it waits for the owner now'
      : isActive(job.state)
        ? 'it is going on'
        : 'it has ended by now';
  return `: of that work: ${state}. ${used.length === 0 ? 'It has used no tool yet' : `Its tools so far: ${used.join(', ')}`}. Nobody knows here what they brought.`;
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
