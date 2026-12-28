import type { MessageBlock, Origin } from '@xinu/proto';
import { putNotice } from '../../engine/health.ts';
import { writeOrigin } from '../../engine/origin.ts';
import { onRunEnd } from '../../engine/registry.ts';
import { type Reader, findRun, readAction, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { threadRecord } from '../../gateway/records.ts';
import type { idMaker } from '../../ids.ts';
import type { Clock } from '../../ports.ts';
import type { Tx } from '../../store/index.ts';
import type { LabelStore } from '../../tools/types.ts';
import { goesOnThere } from '../../voices/reply-to.ts';
import type { HomeRepo } from '../home-repo.ts';
import type { BotCreated } from '../new-bot.ts';
import { openingOf } from '../recipe.ts';
import type { Roster } from '../roster.ts';
import { starter } from '../starters.ts';

/** All that a bot may use before the owner has said a word to it (rule 30). */
const TOOLS = ['send_card.text', 'memory.search'];
/** Ten cents. It is one short message. */
const BUDGET_MICRO = 100_000;
const ASKED =
  'You have just been made, and this is your first talk with the owner, who reads it later. Send one message with `send_card.text`: in two or three short sentences, what you do for them and the first thing that you need from them, if there is any. Then end, and write nothing besides. `send_card.text` and `memory.search` are all you have in this talk.';
const PLANNED = 'What the owner has read and signed for this moment:';

export interface OpeningParts {
  home: () => HomeRepo;
  roster: Roster;
  labels: () => Pick<LabelStore, 'add'>;
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
}

/** Such a run belongs to nobody: no other run began it, and its tools were fixed when the bot was made. */
export const isOpening = (run: Pick<Run, 'source' | 'link' | 'linkTools' | 'parentId'>): boolean =>
  run.source === 'bot' && run.link === undefined && run.parentId === undefined && run.linkTools !== undefined;

const hasSpoken = (r: Reader, runId: string): boolean =>
  r.prepare("SELECT 1 FROM cards WHERE run_id = ? AND kind = 'text' LIMIT 1").get([runId]) !== undefined;

/** One message and no second one, also when the first came just before the program was stopped. */
export function requireFirstWords(r: Reader, runId: string): void {
  const run = findRun(r, runId);
  if (run !== null && isOpening(run) && hasSpoken(r, runId))
    throw new XinuError('conflict', 'your first message is there already. End now', { reason: 'said' });
}

/**
 * The first talk of a bot that another bot made, in the transaction that makes it: the bot, its thread and this run are
 * there together or not at all. One that the owner makes in the app is opened by the app.
 */
export function openTalk(t: Tx, o: OpeningParts, e: BotCreated): void {
  if (e.actionId === undefined) return;
  const signed = openingOf(o.home().view(t), e.slug);
  const text = signed ?? (e.starter === undefined ? '' : starter(e.starter.slug).gettingStarted);
  if (text.trim() === '') return;
  const from = readRun(t, readAction(t, e.actionId).runId);
  const [first = from.space] = e.spaces;
  const space = e.spaces.includes(from.space) ? from.space : first;
  const threadId = o.newId('thr');
  const above = t.prepare('SELECT private_to FROM threads WHERE id = ?').get([from.threadId]);
  const none = { spaces: [], private: false, untrusted: false, privateSources: [] };
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, ?, ?, '', 1, ?, '[]', ?, ?)`,
  ).run([
    ...[threadId, e.slug, space, JSON.stringify(none)],
    // What only one device may see stays with it.
    ...[above?.['private_to'] ?? null, o.clock.now()],
  ]);
  goesOnThere(t, threadId, from.threadId, o.clock.now());
  const isOutside = o.home().lastChange(t, `bots/${e.slug}/BOT.yaml`)?.origin === 'untrusted';
  if (isOutside) o.labels().add(t, threadId, { ...none, spaces: [space], untrusted: true }, '');
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([threadId]) ?? {});
  t.append({ type: 'thread.created', threadId, payload: { thread } });

  const runId = o.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, link_tools, created_at)
     VALUES (:id, :id, :thread, :bot, :space, 'bot', 'ask', 0, 'queued', '', 'native', :budget, 0, 0, :tools, :at)`,
  ).run({
    ...{ id: runId, thread: threadId, bot: e.slug, space, budget: BUDGET_MICRO },
    ...{ tools: JSON.stringify(TOOLS), at: o.clock.now() },
  });
  // It is the owner's where the talk that led to the bot was, and nothing from outside is in what it is told.
  writeOrigin(t, runId, from.origin === 'owner' && !isOutside ? 'owner_message' : undefined);
  t.append({ type: 'run.state', threadId, payload: { runId, state: 'queued' } });
  const say = (words: string, origin: Origin): void => {
    const blocks: MessageBlock[] = [{ type: 'text', text: words }];
    t.putMessage({ threadId, runId, role: 'system', source: 'bot', origin, blocks });
  };
  say(ASKED, 'system');
  // The owner signed it and did not write it: where the draft had read something from outside, it is told as such.
  say(`${PLANNED}\n${text.trim()}`, isOutside ? 'untrusted' : 'system');
}

/** In `wire`. A first message that did not come is told, so that the owner does not wait for it. */
export function tellSilence(o: Pick<OpeningParts, 'roster'>): void {
  onRunEnd((t, runId) => {
    const run = findRun(t, runId);
    if (run === null || !isOpening(run) || hasSpoken(t, runId)) return;
    const name = o.roster.find(t, run.bot)?.file?.name ?? run.bot;
    putNotice(t, {
      ...{ code: 'first_message_failed', threadId: run.threadId, runId },
      text: `${name} is there and ready. Its first message did not come, so begin with what you want from it.`,
    });
  });
}
