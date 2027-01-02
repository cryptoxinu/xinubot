import type { Labels, MessageBlock } from '@xinu/proto';
import { OLD_SOURCE } from '../../connections/registry.ts';
import { runsOfOrder } from '../../engine/again.ts';
import { type Reader, atReset } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { FOR_ONE_ELSE } from '../../engine/unheard.ts';
import { THEIR_MESSAGE, openTo } from '../../memory/pass/own-messages.ts';
import { isAcknowledgement } from '../../memory/pass/own-words.ts';
import type { Day } from '../../memory/dates.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { BlobStore } from '../../store/index.ts';
import { BROWSER_TOOL } from '../../tools/browser/browser-tool.ts';
import { HEALTH_RUN } from '../../tools/labels.ts';
import type { StoredCall } from '../../tools/stored.ts';
import { FETCH_TOOL } from '../../tools/web/fetch-tool.ts';
import { citedIn } from '../../web/results.ts';
import { valueIn } from '../inputs/values.ts';
import { taskRunsOf } from '../pick/runs.ts';
import { isAt } from '../rules/places.ts';
import { LIMITS } from '../schema/check.ts';
import type { TaskInput, TaskJson, TaskSource } from '../schema/types.ts';
import { actsNamed } from './bans.ts';
import { short } from './asks.ts';
import { idFor } from './names.ts';
import { type Doubted, type Made, type Proposal, madeOf, titleFrom } from './proposal.ts';
import { type Said, saidBy, saidIn } from './said.ts';
import { taughtOf } from './taught.ts';
import { meant, shared } from './words.ts';

// A task out of what a run did (R-371, points 8 and 9): the owner's words, and from the record of the run the sites that
// it read. Of what a page, a mail or a file said nothing comes here but the name of the host that answered.

/** What the record of a run says of it. */
export interface Did {
  /** The run that read the order; others may have gone on with it. */
  runId: string;
  /** The owner's own messages that asked for it. */
  said: Said[];
  /** The sites whose pages were read, in the order in which they were read first. */
  places: string[];
  /** The connected accounts that were read. */
  accounts: string[];
  /** The task that it worked on already. */
  task: string | null;
}
type Blobs = Pick<BlobStore, 'readNow'>;

/** Tools that are no work by themselves. */
const NO_WORK: ReadonlySet<string> = new Set(['skill', 'ask_owner', 'tool_search']);
const MOST_STEPS = 1_000;
const parsed = <T>(bytes: Uint8Array): T => JSON.parse(new TextDecoder().decode(bytes)) as T;

/** What a run of the owner did that ended well. Null for any other, and for one that was only a talk. */
export function didIn(r: Reader, blobs: Blobs, threadId: string, runId: string): Did | null {
  const run = r
    .prepare(
      `SELECT root_id FROM runs WHERE id = ? AND thread_id = ? AND source = 'owner' AND parent_id IS NULL
         AND automation IS NULL AND state = 'succeeded'`,
    )
    .get([runId, threadId]);
  if (run === undefined) return null;
  const root = String(run['root_id']);
  const messageIds = r
    .prepare(`SELECT id FROM messages WHERE role = 'owner' AND run_id IN ${runsOfOrder('?1')} ORDER BY n`)
    .all([root])
    .map((m) => String(m['id']));
  let said: Said[];
  try {
    said = saidBy(r, { threadId }, messageIds);
  } catch (e) {
    // It was asked by somebody else, or from a device in question: that teaches nothing.
    if (e instanceof XinuError && e.code === 'policy_blocked') return null;
    throw e;
  }
  const steps = r
    .prepare(
      `SELECT s.tool, s.result_blob, s.labels FROM steps s JOIN runs x ON x.id = s.run_id
       WHERE x.root_id = ? AND s.kind = 'tool' AND s.status = 'done' ORDER BY s.rowid LIMIT ${MOST_STEPS}`,
    )
    .all([root])
    .filter((s) => !NO_WORK.has(String(s['tool'])));
  if (steps.length === 0) return null;
  const places = new Map<string, string>();
  const accounts = new Set<string>();
  for (const s of steps) {
    const { privateSources } = JSON.parse(String(s['labels'])) as Labels;
    for (const x of privateSources) {
      const [id = ''] = x.replace(OLD_SOURCE, '').split('/');
      if (id.startsWith('acc_')) accounts.add(id);
    }
    for (const origin of readIn(blobs, s)) {
      const key = siteKey(origin);
      if (!places.has(key)) places.set(key, origin);
    }
  }
  const [task] = taskRunsOf(r, runId);
  return {
    ...{ runId: root, said, places: [...places.values()], accounts: [...accounts] },
    task: task?.task ?? null,
  };
}
/** The sites that answered to a call that opens pages. */
function readIn(blobs: Blobs, s: Record<string, unknown>): string[] {
  const blob = s['result_blob'];
  if (![FETCH_TOOL, BROWSER_TOOL].includes(String(s['tool'])) || typeof blob !== 'string') return [];
  const bytes = blobs.readNow(blob);
  const result = bytes === null ? undefined : parsed<StoredCall>(bytes).result;
  if (result === undefined || result.isError) return [];
  return citedIn(result, 0).flatMap(({ url }) => {
    const at = URL.parse(url);
    return at !== null && /^https?:$/.test(at.protocol) ? [at.origin] : [];
  });
}

/** So many runs back a run is looked for that did something: "Thanks." and its answer may stand between. */
const BACK = 5;
/** The last work of a talk before a message, which "save what you just did" is of. */
export function didBefore(r: Reader, blobs: Blobs, threadId: string, messageId: string): Did | null {
  const runs = r
    .prepare(
      `SELECT x.id FROM runs x WHERE x.thread_id = ?1 AND x.source = 'owner' AND x.parent_id IS NULL
         AND x.automation IS NULL AND x.state = 'succeeded' AND NOT ${HEALTH_RUN('x.id')}
         AND EXISTS (SELECT 1 FROM messages m WHERE m.run_id = x.id AND m.n > ${atReset('?1')}
           AND m.n < (SELECT n FROM messages WHERE id = ?2))
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = ?2 AND m.run_id = x.id)
       ORDER BY x.rowid DESC LIMIT ${BACK}`,
    )
    .all([threadId, messageId]);
  for (const { id } of runs) {
    const did = didIn(r, blobs, threadId, String(id));
    if (did !== null) return did;
  }
  return null;
}

// Whether the bot may pick it up by itself

const PRAISE =
  /^\W*(?:(?:that|this|it)(?:['’]s| is| was| looks?) )?(?:just |exactly |really |very |so |absolutely )*(?:what i (?:wanted|needed|meant|was looking for)|great|perfect|excellent|awesome|wonderful|lovely|brilliant|amazing|nice|super|good|helpful|thanks|thank you|thx|well done|good job|great job|love it|danke|super|perfekt|gracias|merci)(?!\p{L})/iu;
const NOT_CONTENT =
  /(?<!\p{L})(?:but|not|no|\p{L}+n['’]t|wrong|instead|except|missing|without|almost|nearly|however|though|next time|never|always|only|should|aber|nicht|pero)(?!\p{L})|\?/iu;
const isContent = (words: string): boolean =>
  !NOT_CONTENT.test(words) &&
  (PRAISE.test(words) || (isAcknowledgement(words) && /great|perfect|thank/iu.test(words)));
const SAME = 0.6;
const LATELY_MS = 30 * 86_400_000;
const wordsOf = (id: string, blocks: unknown): string =>
  saidIn(id, JSON.parse(String(blocks)) as MessageBlock[]).words;

/**
 * Whether the owner was content with a run, or had asked for the same kind of thing before, by their own words. Nothing
 * that was corrected on the way, that taught something itself or that a task did already is picked up. What was said for
 * one model alone that has not answered it says nothing of this work (R-736).
 */
export function wentWell(r: Reader, w: { threadId: string; bot: string; space: string }, did: Did): boolean {
  const [asked, ...corrected] = did.said;
  if (asked === undefined || corrected.length > 0 || did.task !== null) return false;
  if (asked.hasMore === true || asked.announced !== undefined || asked.masked.length > 0) return false;
  const isTaught = taughtOf(r, [asked.messageId]).some((x) => x.state === 'done' || x.state === 'asked');
  if (isTaught || meant(asked.words).size < 3) return false;
  const next = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ?1 AND role = 'owner'
         AND n > (SELECT n FROM messages WHERE id = ?2) ORDER BY n LIMIT 1`,
    )
    .get([w.threadId, asked.messageId]);
  const after = String(next?.['id']);
  const isOpen = next !== undefined && openTo(r, [did.runId], [after]).has(after);
  if (isOpen && isContent(wordsOf(after, next['blocks']))) return true;
  return r
    .prepare(
      `SELECT m.id, m.blocks FROM messages m JOIN runs x ON x.id = m.run_id
         JOIN devices d ON d.id = m.device_id
       WHERE x.bot = ?1 AND x.space = ?2 AND x.source = 'owner' AND x.parent_id IS NULL AND x.state = 'succeeded'
         AND ${THEIR_MESSAGE} AND NOT ${FOR_ONE_ELSE} AND m.n < (SELECT n FROM messages WHERE id = ?3)
         AND m.created_at > (SELECT created_at FROM messages WHERE id = ?3) - ${LATELY_MS}
       ORDER BY m.n DESC LIMIT 100`,
    )
    .all([w.bot, w.space, asked.messageId])
    .some((m) => {
      const words = wordsOf(String(m['id']), m['blocks']);
      return meant(words).size >= 3 && shared(words, asked.words) >= SAME;
    });
}

// The task

const VALUES = new Set<TaskInput['type']>(['place', 'airport', 'date', 'days', 'money', 'person']);
/** A longer row of words gives no value, and a text of more is looked through no further. */
const [MOST_WORDS, LONGEST] = [60, 8];
/** "in Porto" becomes "in [place]": what the owner gives each time is none of what is done each time. */
function withoutValue(given: string, input: TaskInput, today: Day, sites: readonly string[]): string {
  // The name of a site looks like that of a town, and is none.
  const text = sites.reduce(
    (now, x) => now.replaceAll(new RegExp(RegExp.escape(x), 'giu'), (m) => '_'.repeat(m.length)),
    given,
  );
  const value = VALUES.has(input.type) ? valueIn(input, text, today) : null;
  if (value === null) return given;
  const words = [...text.matchAll(/\S+/gu)].slice(0, MOST_WORDS).map((m) => ({ at: m.index, word: m[0] }));
  for (let long = 1; long <= Math.min(LONGEST, words.length); long += 1)
    for (let i = 0; i + long <= words.length; i += 1) {
      const [first, last] = [words[i], words[i + long - 1]];
      if (first === undefined || last === undefined) continue;
      const end = last.at + last.word.replace(/[.,;:!?]+$/u, '').length;
      const part = text.slice(first.at, end);
      if (valueIn(input, part, today) !== value) continue;
      const lead =
        /^(?:in|to|from|at|near|around|for|with|about|on|under|below|over) /iu.exec(part)?.[0] ?? '';
      return `${given.slice(0, first.at)}${lead}[${input.name}]${given.slice(end)}`;
    }
  return given;
}
const hostOf = (origin: string): string => new URL(origin).hostname.replace(/^www\./, '');
/** "Hotels at Kestrel" is of `kestrel.example` and of `kestrel.co.uk`, and of no `kestrel.somebody.example`. */
function isCalled(origin: string, label: string): boolean {
  const brand = /^([\p{L}\p{N}-]{3,})\.(?:[a-z]{2,24}|(?:com?|org|net|ac|gov)\.[a-z]{2})$/u.exec(
    hostOf(origin),
  )?.[1];
  const words: readonly string[] = label.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const plain = brand?.replaceAll('-', '');
  return plain !== undefined && (words.includes(plain) || words.slice(-3).join('').endsWith(plain));
}

/**
 * The task that a run comes to: what `madeOf` finds in the owner's words, at the sites that the run read. A place where
 * it did not look, an item of the vault and an act stay out, and stand under the answer as open.
 */
export function madeFromRun(
  p: Proposal,
  did: Did,
  o: Pick<Parameters<typeof madeOf>[2], 'id' | 'places' | 'at' | 'taken' | 'madeBy'> & { today: Day },
): Made {
  const { said } = did;
  const whole = said.map((s) => ({ messageId: s.messageId, start: 0, end: s.words.length }));
  const { task, notSure, missed } = madeOf(p, said, { ...o, whole });
  const open: Doubted[] = [...notSure];
  const isRead = (s: TaskSource, x: string): boolean =>
    s.origin === undefined ? isCalled(x, s.label) : isAt({ host: hostOf(x) }, s.origin);
  const found = task.sources.flatMap((s): { at: number; source: TaskSource }[] => {
    const { id, label, route, connection } = s;
    if (connection !== undefined && did.accounts.includes(connection))
      return [{ at: -1, source: { id, label, route, connection } }];
    const at = did.places.findIndex((x) => isRead(s, x));
    const origin = s.origin ?? did.places[at];
    if (at < 0 || origin === undefined || connection !== undefined) {
      open.push({
        what: `${short(label, 60)}, where I did not look this time`,
        say: `also look at ${label}.`,
      });
      return [];
    }
    return [{ at, source: { id, label, origin, route } }];
  });
  const taken = new Set(found.map((x) => x.source.id));
  for (const [at, origin] of did.places.entries()) {
    if (found.some(({ source: s }) => s.origin !== undefined && isAt({ host: hostOf(origin) }, s.origin)))
      continue;
    const id = idFor(hostOf(origin), taken);
    taken.add(id);
    found.push({ at, source: { id, label: hostOf(origin), origin, route: 'browser' } });
  }
  const names = did.places
    .flatMap((x) => [hostOf(x), hostOf(x).split('.')[0] ?? ''])
    .filter((x) => x.length > 2);
  const general = (text: string): string =>
    task.inputs.reduce((now, input) => withoutValue(now, input, o.today, names), text);
  const sources = found
    .toSorted((a, b) => a.at - b.at)
    .slice(0, LIMITS.sources)
    .map(({ source: s }) => ({ ...s, label: general(s.label).slice(0, LIMITS.text) }));
  const steps = task.steps
    .filter(({ text }) => {
      if (isPlainStep(text)) return true;
      open.push({ what: `whether "${short(text)}" belongs to it`, say: text });
      return false;
    })
    .map(({ source, ...s }, i) => ({
      ...{ ...s, n: i + 1, text: general(s.text).slice(0, LIMITS.text) },
      ...(source !== undefined && sources.some((x) => x.id === source) ? { source } : {}),
    }));
  const when = general(task.when).slice(0, LIMITS.text);
  const values = task.inputs.flatMap((i) =>
    VALUES.has(i.type) ? (valueIn(i, said[0]?.words ?? '', o.today) ?? []) : [],
  );
  const title = titled(task.title, when, values);
  const { result, exact, rules, inputs, notFor, madeBy, taughtAt } = task;
  return {
    task: {
      ...{ v: 1, id: task.id, name: idFor(title, o.taken), title, when, notFor, inputs, sources, steps },
      ...{ exact, rules, result, madeBy, taughtAt },
    },
    notSure: open,
    missed,
  };
}
const isPlainStep = (text: string): boolean => actsNamed(text).length === 0 && !text.includes('[vault: ');
/** The title without a value of this one time: "Porto hotels" is one of many. */
function titled(title: string, when: string, values: readonly string[]): string {
  const holds = values.some((x) => title.toLowerCase().includes(x.toLowerCase()));
  const plain = when.replace(/(?: (?:in|to|from|at|near|around|for|with|on|under))? ?\[[^\]]*\]/giu, '');
  return short(holds || /[[\]]/u.test(title) ? titleFrom(plain) : title, LIMITS.title);
}

/** Before the commit: a task from a run holds no place that the run did not read, no item, no account and no act (rule 40). */
export function requireOnlyDone(task: TaskJson, did: Did): void {
  const isDone = (s: TaskSource): boolean =>
    s.items === undefined &&
    s.account === undefined &&
    s.tool === undefined &&
    (s.connection === undefined
      ? s.origin !== undefined && did.places.some((x) => isAt({ host: hostOf(x) }, s.origin ?? ''))
      : did.accounts.includes(s.connection));
  if (!task.sources.every(isDone) || !task.steps.every((s) => isPlainStep(s.text)) || task.tool !== undefined)
    throw new XinuError('policy_blocked', 'this task holds more than the run did', { reason: 'not_done' });
}
