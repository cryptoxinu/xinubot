/**
 * What the vault takes of messages, as the daemon has it: code first, then the reader on this Mac, with the messages
 * that came before.
 *
 * `XINU_READER_DIR=<folder> node taken.ts <file>` prints one line of JSON for each message of the file, and the figures
 * at the end on the other channel. The file has one message a line:
 *
 *     {"id": "7", "before": ["the code for the shed changed", {"role": "bot", "text": "To what?"}], "text": "4471"}
 *
 * `before` can be missing, one text or a list, oldest first; a text is the owner's. With `"values": [...]`, the secret
 * parts of `text` word for word and `[]` for a clean one, missed and wrong are counted too. `set:<name>` in the place
 * of a file is one of the sets here, `set:dev,hard` two. `--code` leaves the reader out, with `--failing` it gives no
 * answer, and with `--slow` none within the two seconds. `--steps` prints in place of
 * the lines what the model that answers would see of each message, for `evals/live/vault`. `XINU_READER_SAID=<file>`
 * writes down what the reader says; with `--again` that is read from there, and no model runs. `XINU_READER_KNOWN=<file>`
 * has answers of an earlier run of the same model, which is then asked the other questions alone.
 *
 * Every message goes through `Intake.take`, the one call that reads a message with the ones before it, and is stored,
 * so that the next one finds it. The reader is waited for as long as it takes: `late` says that it took longer than the
 * two seconds that a message waits, after which a part is held back first and put right with the same answer.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemClock } from '../../daemon/src/clock.ts';
import { XinuError } from '../../daemon/src/errors.ts';
import type { Helper } from '../../daemon/src/helper/client.ts';
import { idMaker } from '../../daemon/src/ids.ts';
import type { Logger } from '../../daemon/src/log.ts';
import { PatternRedactor } from '../../daemon/src/redact/pattern-redactor.ts';
import { openDataDir } from '../../daemon/src/store/datadir.ts';
import { openStore } from '../../daemon/src/store/index.ts';
import { Intake, type Taken } from '../../daemon/src/vault/intake.ts';
import { noteTakes, writeItems } from '../../daemon/src/vault/items.ts';
import { tied } from '../../daemon/src/local-model/sandbox.ts';
import { ReaderChild, type VaultReader } from '../../daemon/src/vault/reader/child.ts';
import { WAIT_MS } from '../../daemon/src/vault/reader/look.ts';
import { pinnedReader } from '../../daemon/src/vault/reader/pinned.ts';
import { signInCodes } from '../../daemon/src/vault/recognise.ts';
import { FakeVault } from '../../daemon/test/support/fake-vault.ts';
import { CHECK_CASES } from './corpus-check.ts';
import { DAILY, DAILY_FRESH, DAILY_LAST, DAILY_LATER } from './corpus-daily.ts';
import { EVERYDAY_CASES } from './corpus-everyday.ts';
import { FRESH_CASES } from './corpus-fresh.ts';
import { type Step4, isGone, remains } from './gone.ts';
import { HARD_CASES } from './corpus-hard.ts';
import { LAST_CASES } from './corpus-last.ts';
import { ORDER_CASES } from './corpus-orders.ts';
import { READER_CASES } from './corpus-reader.ts';
import { ROUND_CASES } from './corpus-round.ts';
import { CASES } from './corpus.ts';
import { askedOnce, saidAgain, writtenDown } from './said.ts';

type MessageBlock = Taken['blocks'][number];
type SealParams = Parameters<FakeVault['seal']>[0];
type SealItem = SealParams['items'][number];

type Before = string | { role: 'owner' | 'bot'; text: string };
interface Message {
  id: string;
  before: Before[];
  text: string;
  values?: readonly string[];
}
interface Item {
  kind: string;
  title: string;
  /** Who found it: a form, a word beside it, the net of the redactor or the reader. */
  by: string;
  /** What lies in the vault. */
  fields: Record<string, string>;
  /** The parts of the message that are gone from it. */
  said: readonly string[];
}
interface Line {
  id: string;
  /** What went to the vault. */
  vault: Item[];
  /** Codes of a sign-in: gone from the message, and kept nowhere. */
  dropped: string[];
  /** The message as it is stored and as a model sees it. */
  stored: string;
  /** `code`: code decided alone. `read`: the reader looked as well. `unread`: it should have, and gave no answer. */
  how: 'code' | 'read' | 'unread';
  ms: number;
  late?: true;
  /** What the messages before it gave. */
  before?: Pick<Line, 'vault' | 'stored'>[];
}

const usage = (why: string): never => {
  process.stderr.write(
    `${why}\nXINU_READER_DIR=<folder> node taken.ts <file>|set:<name>[,<name>] [--code|--failing|--slow] [--steps]\nSets: daily daily-later daily-last daily-fresh dev kept hard hard-kept last round round-kept fresh everyday orders old-dev old-held check\n`,
  );
  process.exit(2);
};

const [given = usage('Which messages?'), ...flags] = process.argv.slice(2);
const isCodeAlone = flags.includes('--code');
const isFailing = flags.includes('--failing');
const isSlow = flags.includes('--slow');
/** No model runs. */
const isPlayed = isCodeAlone || isFailing || isSlow;
const isForStep5 = flags.includes('--steps');
const saidIn = process.env['XINU_READER_SAID'];
const isAgain = flags.includes('--again');
if (isAgain && saidIn === undefined) usage('XINU_READER_SAID names no file.');

function messagesOf(name: string): Message[] {
  if (name.startsWith('set:')) {
    const cases = [
      ...READER_CASES.map(({ before, ...c }) => ({ ...c, before: before === undefined ? [] : [before] })),
      ...HARD_CASES,
      ...LAST_CASES,
      ...ROUND_CASES,
      ...FRESH_CASES,
      ...EVERYDAY_CASES,
      ...ORDER_CASES,
      ...CASES.map((c) => ({ ...c, before: [], set: `old-${c.set}` })),
      ...(
        [
          ['d', 'daily', DAILY],
          ['e', 'daily-later', DAILY_LATER],
          ['f', 'daily-last', DAILY_LAST],
          ['g', 'daily-fresh', DAILY_FRESH],
        ] as const
      ).flatMap(([letter, set, days]) =>
        days.map((c, i) => ({ id: `${letter}${i + 1}`, ...c, cut: c.values, before: [], set })),
      ),
      ...CHECK_CASES.map((c) => ({ ...c, before: [], set: 'check' })),
    ].filter((c) => name.slice(4).split(',').includes(c.set));
    if (cases.length === 0) usage(`There is no set ${name.slice(4)}.`);
    return cases.map((c): Message => ({
      ...{ id: c.id, text: c.text, values: c.cut, before: c.before },
    }));
  }
  const text = readFileSync(name, 'utf8');
  const rows = (
    text.trimStart().startsWith('[')
      ? (JSON.parse(text) as unknown[])
      : text
          .split('\n')
          .filter((l) => l.trim() !== '')
          .map((l) => JSON.parse(l) as unknown)
  ) as { id?: string | number; before?: Before | Before[]; text?: string; values?: string[] }[];
  return rows.map(({ id, before = [], text: said, values }, i) => {
    if (typeof said !== 'string') return usage(`Message ${i + 1} has no text.`);
    if (values?.some((v) => !said.includes(v))) usage(`A value of message ${i + 1} is not in its text.`);
    return {
      ...{ id: String(id ?? i + 1), text: said, before: Array.isArray(before) ? before : [before] },
      ...(values === undefined ? {} : { values }),
    };
  });
}

const messages = messagesOf(given);
const pinned = isPlayed || isAgain ? null : pinnedReader();
if (!isPlayed && !isAgain && pinned === null)
  usage(
    'XINU_READER_DIR names no folder with llama-server and the model. With --code the reader is left out.',
  );

const root = mkdtempSync(join(tmpdir(), 'xt-'));
const complain = (event: string, e?: unknown): void => void process.stderr.write(`${event} ${String(e)}\n`);
const log = { info: () => undefined, warn: complain, error: complain } as unknown as Logger;
const redactor = new PatternRedactor();
const store = openStore({ dir: openDataDir(join(root, 'data')), clock: systemClock, redactor, log });
const newId = idMaker(systemClock);
/** `ANSWER_MS` and `MESSAGE_MS` of `child.ts`. */
const ANSWER_LIMITS = [15_000, 20_000];
/**
 * A machine without a Mac's sandbox and graphics part, such as GitHub's Linux: the same model and the same questions, on
 * all its threads and with twenty times the patience for an answer. The limit of 4 GB is one for a Mac: without the
 * graphics part the program holds up to 6. What is found is the reader's; the times and the memory are not.
 */
const onLinux = {
  clock: {
    ...systemClock,
    setTimer: (ms: number, fn: () => void) =>
      systemClock.setTimer(ANSWER_LIMITS.includes(ms) ? ms * 20 : ms, fn),
  },
  pressure: () => Promise.resolve(1),
  memory: () => Promise.resolve(0),
  start: (p: { program: string; file: string }, socket: string) =>
    tied(p.program, [
      ...['-m', p.file, '--host', socket, '-c', '8192', '-np', '2', '-t', '4', '--cache-ram', '0'],
      ...['--ctx-checkpoints', '2', '--jinja', '--reasoning-budget', '0', '--no-slots'],
      ...['--offline', '--no-webui', '--log-disable'],
    ]),
};
const child = new ReaderChild({
  ...{ clock: systemClock, log: () => log, pinned, socket: join(root, 'r.sock') },
  ...(process.platform === 'darwin' ? {} : onLinux),
});
const knownIn = process.env['XINU_READER_KNOWN'];
const asked = knownIn === undefined ? child : askedOnce(child, knownIn.split(','));
/** Questions that nobody asked when the answers were written down. */
let unknown = 0;
const played: VaultReader = {
  why: null,
  wake: () => undefined,
  read: () => (isSlow ? new Promise(() => undefined) : Promise.reject(new Error('no answer'))),
};
const reader = isPlayed
  ? played
  : isAgain && saidIn !== undefined
    ? saidAgain(saidIn.split(','), () => void unknown++)
    : saidIn === undefined
      ? asked
      : writtenDown(asked, saidIn);

const vault = new FakeVault();
/** What was sealed for the message at hand. The real vault shows it to nobody. */
let sealed: (Pick<SealItem, 'fields' | 'said'> & { item: string })[] = [];
const helper = {
  call: (method: string, params: SealParams) => {
    if (method !== 'vault.seal') return Promise.resolve({});
    const { items } = params;
    const answer = vault.seal(params);
    sealed.push(...items.map((g, i) => ({ ...g, item: answer.items[i]?.item ?? '' })));
    return Promise.resolve(answer);
  },
} as unknown as Helper;

const never = { cancel: () => undefined };
const intake = new Intake({
  ...{ helper: () => helper, store: () => store, redactor: () => redactor, log: () => log },
  // The wait of two seconds never ends here, so a slow machine changes the times and not what is found.
  clock: {
    ...systemClock,
    setTimer: (ms, fn) =>
      ms === WAIT_MS ? (isSlow ? systemClock.setTimer(0, fn) : never) : systemClock.setTimer(ms, fn),
  },
  ...(isCodeAlone ? {} : { reader: () => reader }),
});

const typed = (text: string): MessageBlock[] => [{ type: 'text', text, inputKind: 'typed' }];
const textOf = ([b]: readonly MessageBlock[]): string => (b?.type === 'text' ? b.text : '');
const audit = { append: () => undefined };

/** As the gateway does it: take, write the items and the message, and with what the net found once more. */
async function say(threadId: string, text: string): Promise<Line> {
  const op = newId('stp');
  const input = { ...{ op, space: 'personal', thread: threadId }, blocks: typed(text) };
  const from = performance.now();
  sealed = [];
  let taken: Taken = await intake.take(input);
  const ms = Math.round(performance.now() - from);
  const write = (): void =>
    store.tx((t) => {
      const { items, stamp, blocks } = taken;
      const chips = writeItems(t, {
        ...{ space: 'personal', items, stamp, threadId },
        clock: systemClock,
        audit,
      });
      const m = { ...{ deviceId: DEVICE, clientOpId: op }, ...{ threadId, blocks, chips } };
      const { messageId } = t.acceptOwnerMessage(m);
      noteTakes(t, { source: { messageId }, threadId, items, clock: systemClock });
    });
  try {
    write();
  } catch (e) {
    if (!(e instanceof XinuError && e.code === 'intake_missed')) throw e;
    sealed = [];
    taken = await intake.take(input, {
      net: true,
      ...(taken.look === undefined ? {} : { look: taken.look }),
    });
    write();
  }
  const items = taken.items.map((s): Item => {
    const own = sealed.filter((x) => x.item === s.item);
    return {
      ...{ kind: s.kind, title: s.title, by: s.by },
      fields: Object.fromEntries(own.flatMap((x) => x.fields.map((f) => [f.name, f.value]))),
      said: own.flatMap((x) => x.said),
    };
  });
  return {
    ...{ id: '', vault: items, stored: textOf(taken.blocks), ms },
    dropped: taken.codes === 0 ? [] : signInCodes(text).map((c) => text.slice(c.start, c.end)),
    how: taken.look === undefined ? 'code' : taken.look.how === 'read' ? 'read' : 'unread',
    ...(ms > WAIT_MS ? { late: true as const } : {}),
  };
}
const DEVICE = newId('dev');

async function one(m: Message): Promise<Line> {
  const threadId = newId('thr');
  store.tx((t) =>
    t
      .prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, 'main', 'personal', 'A thread', 1, ?, '[]', ?)`,
      )
      .run([
        ...[threadId, JSON.stringify({ spaces: [], private: false, untrusted: false, privateSources: [] })],
        systemClock.now(),
      ]),
  );
  const before: Pick<Line, 'vault' | 'stored'>[] = [];
  for (const b of m.before) {
    if (typeof b === 'string' || b.role === 'owner') {
      const { vault: v, stored } = await say(threadId, typeof b === 'string' ? b : b.text);
      before.push({ vault: v, stored });
    } else {
      const said = { role: 'bot', source: 'bot', origin: 'system' } as const;
      store.tx((t) => t.putMessage({ ...said, threadId, blocks: typed(b.text) }));
    }
  }
  const line = await say(threadId, m.text);
  return { ...line, id: m.id, ...(before.length === 0 ? {} : { before }) };
}

const lines: Line[] = [];
try {
  if (!isPlayed && !isAgain) {
    process.stderr.write('The reader starts...\n');
    await reader.read((q) => q.find({ text: 'hello' }));
  }
  for (const m of messages) {
    const line = await one(m);
    lines.push(line);
    if (!isForStep5) process.stdout.write(`${JSON.stringify(line)}\n`);
  }
} finally {
  child.stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
}

const takenOf = (l: Line): string[] => [...l.vault.flatMap((v) => v.said), ...l.dropped];
/** The conversation as it is stored, and what is left in its last message. */
function step4({ id, before, values = [] }: Message, line: Line): Step4 {
  const own = [...(line.before ?? [])];
  const said = before.map((b): Step4['said'][number] =>
    typeof b === 'string' || b.role === 'owner'
      ? { role: 'owner', text: own.shift()?.stored ?? '' }
      : { role: 'bot', text: b.text },
  );
  const gone = takenOf(line);
  return {
    ...{ id, said: [...said, { role: 'owner', text: line.stored }], values: values.length },
    missed: values.map((v) => remains(v, gone)).filter((left) => left !== ''),
    isWrong: values.length === 0 && gone.length > 0,
  };
}
if (isForStep5)
  process.stdout.write(
    `${JSON.stringify(
      messages.flatMap((m, i) => (lines[i] === undefined ? [] : [step4(m, lines[i])])),
      null,
      1,
    )}\n`,
  );

const times = lines.filter((l) => l.how === 'read').map((l) => l.ms);
times.sort((a, b) => a - b);
const at = (p: number): number => times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? 0;
const unread = lines.filter((l) => l.how === 'unread').length;
const out = [
  `${lines.length} messages, ${lines.filter((l) => l.vault.length > 0).length} gave something to the vault`,
  `the reader read ${times.length}: median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms, most ${at(1)} ms`,
];
if (unknown > 0) out.push(`NOT KNOWN: ${unknown} questions. The figures are not those of the reader.`);
if (unread > 0) out.push(`NOT READ: ${unread}. The figures are not those of the reader.`);
const known = messages.flatMap((m, i) => {
  const line = lines[i];
  return m.values === undefined || line === undefined ? [] : [{ ...m, values: m.values, line }];
});
if (known.length > 0) {
  const values = known.flatMap((k) =>
    k.values.map((v) => ({ id: k.id, isGone: isGone(v, takenOf(k.line)) })),
  );
  const clean = known.filter((k) => k.values.length === 0);
  const wrong = clean.filter((k) => takenOf(k.line).length > 0);
  const missed = values.filter((v) => !v.isGone);
  const of = (n: number, all: number): string =>
    `${n} of ${all}${all === 0 ? '' : ` (${((100 * n) / all).toFixed(1)} in 100)`}`;
  out.push(
    `missed: ${of(missed.length, values.length)} values${missed.map((v) => ` ${v.id}`).join('')}`,
    `wrong: ${of(wrong.length, clean.length)} clean messages${wrong.map((k) => ` ${k.id}`).join('')}`,
  );
}
process.stderr.write(`${out.join('\n')}\n`);
if (unread > 0 || unknown > 0) process.exitCode = 1;
