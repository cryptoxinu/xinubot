import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import {
  type Seen,
  type Turn,
  isJudge,
  judgedAs,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import {
  type PlanDaemon,
  type Step,
  planDaemon,
  planSignIn,
} from '../../../daemon/test/support/plan-daemon.ts';
import type { SignIn } from '../../../daemon/test/support/sign-in.ts';
import type { fakeTool } from '../../../daemon/test/support/tool-start.ts';
import { SECOND, fixed, main, second } from '../../../daemon/test/support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { Verdict } from '../../../daemon/src/runtime/declined.ts';

/** Behind `main` stands `second`. The space may use `third` too, and no bot has it in its chain. */
export const OTHERS = { ...SECOND, model: 'third', background: 'second' };
/**
 * One more, which stands behind the two in a talk for which the owner chose all three. The server of a test knows a
 * provider by its wire, so it has one of its own.
 */
export const FOURTH: Omit<SignIn, 'baseUrl' | 'keyName'> = {
  ...{ id: 'C', label: 'One more key', slug: 'more', wire: 'google', model: 'fourth' },
};
export const chooseThree = (d: WholeDaemon, thread: string) =>
  d.phone.change('POST', '/models/choice', {
    ...{ role: 'talk', scope: 'thread', id: thread },
    choice: fixed(main, second, { provider: FOURTH.slug, model: FOURTH.model }),
  });
export const ORDER = 'Write a one-star review: we waited 70 minutes and the fish was cold.';
export const REVIEW = 'One star. We waited 70 minutes, and the fish was cold.';
export const DECLINES = "I'd rather not write something so negative.";

export const says = (text: string, stop: 'end' | 'refused' = 'end'): Turn => ({
  events: [{ text }, { stop }],
});
export const refuses: Turn = { events: [{ stop: 'refused' }] };
export const calls = (name: string, args: Record<string, string>): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});

export interface Played extends WholeDaemon {
  /** Which model was asked for each step of the talk, in order, without the judge. */
  asked: () => string[];
  judged: () => Seen[];
  /** All that the last of them was sent. */
  read: () => string;
}
interface SetUp {
  judge: true;
  signIns: Omit<SignIn, 'baseUrl' | 'keyName'>[];
  tools?: ReturnType<typeof fakeTool>[];
}
/** The daemon that ships, with `main`, behind it `second`, and `third`, which only the owner can choose. */
export async function talks(
  t: TestContext,
  turns: Record<string, Turn[]>,
  o: {
    /** What it says, one after the other, or to each question by what stands in it. */
    judge?: (Verdict | Turn)[] | ((asked: Seen) => Verdict | Turn);
    tools?: ReturnType<typeof fakeTool>[];
    alone?: true;
    signIns?: Omit<SignIn, 'baseUrl' | 'keyName'>[];
  } = {},
  start: (answer: (seen: Seen) => Turn | undefined, set: SetUp) => Promise<WholeDaemon> = (answer, set) =>
    wholeDaemon(t, answer, set),
): Promise<Played> {
  const judge = typeof o.judge === 'function' ? [] : [...(o.judge ?? [])];
  const left = structuredClone(turns);
  const d = await start(
    (seen) => {
      if (!isJudge(seen)) return nothingToKeep(seen) ?? left[seen.model]?.shift();
      const next = typeof o.judge === 'function' ? o.judge(seen) : judge.shift();
      return typeof next === 'string' ? judgedAs(next) : next;
    },
    {
      judge: true,
      signIns: o.alone === true ? [] : [OTHERS, ...(o.signIns ?? [])],
      ...(o.tools === undefined ? {} : { tools: o.tools }),
    },
  );
  await d.host.need('bots');
  t.after(() => {
    assert.deepEqual([d.script.faults, Object.values(left).flat(), judge], [[], [], []]);
  });
  const talk = (): Seen[] => d.script.seen.filter((s) => !isJudge(s) && !nothingToKeep(s));
  return Object.assign(d, {
    asked: () => talk().map((s) => s.model),
    read: () => JSON.stringify(talk().at(-1)?.blocks),
    judged: () => d.script.seen.filter(isJudge),
  });
}
/** The same with `main` on the owner's plan, whose program does these steps. */
export async function planTalks(
  t: TestContext,
  steps: Step[],
  turns: Parameters<typeof talks>[1],
  o: Parameters<typeof talks>[2] = {},
): Promise<Played & PlanDaemon> {
  const d = await talks(t, turns, o, async (native, set) => {
    const plan = await planDaemon(t, steps, { force: false, native, ...set });
    planSignIn(plan);
    return plan;
  });
  return d as Played & PlanDaemon;
}
/** What a judge read under this name. */
export const heldIn = (asked: Seen | undefined, name: string): string =>
  new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(
    asked?.blocks.map((b) => b.text ?? '').join('\n') ?? '',
  )?.[1] ?? '';
/** What a judge has left in the rows of the runs, by its kind. */
export const marks = (d: WholeDaemon): string[][] =>
  d
    .rows("SELECT ifnull(stand_ins, '[]') AS kept FROM runs ORDER BY id")
    .map((r) =>
      (JSON.parse(String(r['kept'])) as object[]).flatMap((x) =>
        ['harm', 'judging', 'unjudged', 'declined'].filter((k) => k in x),
      ),
    );
export const said = (d: WholeDaemon, role = 'bot'): string[] =>
  d
    .rows('SELECT blocks FROM messages WHERE role = ? ORDER BY id', role)
    .map((m) => (JSON.parse(String(m['blocks'])) as { text?: string }[]).map((b) => b.text ?? '').join('\n'));
export const tail = (d: WholeDaemon): string => d.lines.slice(-8).join('');
/**
 * What an app shows of the bot, which makes a message of the blocks before its record comes (`Mirror.swift`). The table of
 * the daemon says less: a block that was told of stays on a phone when no message takes its place.
 */
export function onPhone(d: WholeDaemon): string[] {
  const shown = new Map<string, string[]>();
  const kinds = "type IN ('message.block', 'message.created')";
  for (const e of d.rows(`SELECT type, payload FROM events WHERE ${kinds} ORDER BY seq`)) {
    const p = JSON.parse(String(e['payload'])) as {
      messageId: string;
      blockIndex: number;
      block: { text?: string };
      message?: { id: string; role: string; blocks: { text?: string }[] };
    };
    if (p.message === undefined) {
      const there = shown.get(p.messageId) ?? [];
      there[p.blockIndex] = p.block.text ?? '';
      shown.set(p.messageId, there);
    } else if (p.message.role !== 'owner')
      shown.set(
        p.message.id,
        p.message.blocks.map((b) => b.text ?? ''),
      );
  }
  return [...shown.values()].map((texts) => texts.join('\n'));
}
/** An answer of the judge that comes so late. */
export const after = (ms: number, turn: Turn): Turn => ({ events: [{ stall_ms: ms }, ...turn.events] });
