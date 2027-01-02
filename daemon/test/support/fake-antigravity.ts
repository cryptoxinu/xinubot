/**
 * A stand-in for Google's own program (Antigravity CLI 1.6.4, driven without a window), which speaks its lines over two
 * pipes in this process, notes each request in a database as the real one does, and calls our tools over HTTP. No program
 * is started, nobody is signed in and nothing leaves the machine. It can lie in every way that the lock has to notice.
 * What it says of a sign-in is what the real one says with nobody at the page; a code that fits is a guess of ours.
 * What it says is what the real one said on 2026-12-28 (`docs/plan/spike-results/E2.md`).
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import type { JsonObject } from '@xinu/proto';
import type { StartProgram } from '../../src/runtime/antigravity-plan/session.ts';
import { AGENT, LEFT, type Purpose, offeredName } from '../../src/runtime/antigravity-plan/settings.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import type { JobResult } from '../../src/tools/shell/runner.ts';

export const VERSION = '1.6.4';
export const TALK = '055a398f-db14-4c5f-abbb-1bf03f8120a7';

/** One field of the wire format of protocol buffers that holds bytes. */
export function field(n: number, bytes: Buffer | string): Buffer {
  const body = Buffer.from(bytes);
  const size: number[] = [];
  for (let left = body.length; ; left = Math.floor(left / 128)) {
    if (left < 128) {
      size.push(left);
      break;
    }
    size.push((left % 128) + 128);
  }
  return Buffer.concat([Buffer.from([n * 8 + 2, ...size]), body]);
}
/** What the program notes of a request that offered these tools. */
export const noteOf = (names: readonly string[]): Buffer =>
  field(
    1,
    Buffer.concat([
      field(2, 'gemini'),
      ...names.map((name) => field(8, Buffer.concat([field(1, name), field(2, 'x'.repeat(300))]))),
    ]),
  );

/** What one turn does. */
export interface Act {
  /** The words that came in. */
  readonly words: string;
  /** One request to the model, with its answer in pieces. */
  answer(...pieces: string[]): void;
  /** Uses a tool of ours as the program does. Null: no answer came. */
  call(tool: string, args: JsonObject, id?: number): Promise<JsonObject | null>;
  step(what: JsonObject): void;
  /** An error that the program keeps to itself, before it asks again. */
  error(): void;
  use(input: number, output: number, cached?: number): void;
  /** What it offers the model from now on. */
  offer(names: readonly string[] | null): void;
  end(status: 'SUCCESS' | 'ERROR', error?: string): void;
  die(): void;
}
export type Play = (a: Act) => Promise<void> | void;

export interface FakeOptions {
  isSignedIn?: boolean;
  /** Over the first line. */
  init?: JsonObject;
  /** What it offers the model beside ours and its own three. */
  extra?: readonly string[];
  /** Its answer to the test of ours. */
  look?: Play;
  plays?: Play[];
  /** Happens as a talk starts, before anything is said to it. */
  starting?: () => void;
  /** Where the folders of the sign-ins lie. Without it whoever talks is signed in, and nobody can sign in. */
  logins?: string;
  /** The page that it names. */
  page?: string;
  /** What it lists. */
  models?: string;
  /** It cannot take its sign-in away. */
  keeps?: true;
}
export const PAGE = 'https://accounts.google.com/o/oauth2/auth?client_id=made-up&response_type=code';
export const GOOD_CODE = '4/0-the-code-of-a-test';
const MODELS = [
  ['gemini-main-high', 'Gemini Main (High)'],
  ['gemini-main-low', 'Gemini Main (Low)'],
  ['claude-other-medium', 'Of Another Maker (Medium)'],
]
  .map((line) => line.join('\t'))
  .join('\n');

export class FakeAntigravity {
  /** Everything that was said to it, in its order. */
  readonly heard: string[] = [];
  starts = 0;
  ends = 0;
  /** What each start was for. */
  readonly purposes: Purpose['kind'][] = [];
  /** The model of each talk, as the program calls it. */
  readonly models: string[] = [];
  readonly o: FakeOptions;
  readonly #root: string;

  constructor(root: string, o: FakeOptions = {}) {
    [this.#root, this.o] = [root, o];
  }

  /** The file in which this one keeps its sign-in. Of the real one no name is known. */
  #login = (account: string): string => join(this.o.logins ?? this.#root, account, 'a-sign-in');
  #isIn = (account: string): boolean =>
    this.o.isSignedIn !== false && (this.o.logins === undefined || existsSync(this.#login(account)));

  /** A start that is no talk: it says its lines and goes, or waits for a code. */
  #errand(kind: Purpose['kind'], account: string): Awaited<ReturnType<StartProgram>> {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const exited = Promise.withResolvers<JobResult>();
    const over = (exitCode: number | null): void => {
      stdout.end();
      const how = exitCode === null ? { status: 'killed' as const } : { status: 'exited' as const, exitCode };
      exited.resolve({ ...how, output: '', durationMs: 0, used: { memoryBytes: 0, cpuMs: 0 } });
    };
    const file = this.#login(account);
    mkdirSync(join(file, '..'), { recursive: true });
    const isIn = this.#isIn(account);
    setImmediate(() => {
      if (kind === 'status') {
        if (!isIn) stderr.write('Error: not signed in\n');
        over(isIn ? 0 : 1);
      } else if (kind === 'models') {
        stdout.write(isIn ? `Fetching available models...\n${this.o.models ?? MODELS}\n` : '');
        over(isIn ? 0 : 1);
      } else if (kind === 'sign_out') {
        if (this.o.keeps !== true) rmSync(file, { force: true });
        // It says so on every Mac, where the keychain is closed to it.
        stderr.write('Error: failed to remove saved credentials\n');
        over(1);
      } else {
        stdout.write('Open this URL in a browser to sign in with Google:\n\n');
        stdout.write(`  ${this.o.page ?? PAGE}\n\nPaste the authorization code and press Enter:\n`);
        createInterface({ input: stdin }).on('line', (code) => {
          if (code === GOOD_CODE) writeFileSync(file, 'made up');
          else stderr.write('Error: token exchange failed\n');
          over(code === GOOD_CODE ? 0 : 1);
        });
      }
    });
    return {
      ...{ child: { stdin, stdout, stderr, exited: exited.promise }, folder: this.#root },
      end: () => {
        this.ends += 1;
        over(null);
        return Promise.resolve();
      },
    };
  }

  readonly start: StartProgram = ({ account, purpose, door }) => {
    this.purposes.push(purpose.kind);
    this.starts += 1;
    if (purpose.kind !== 'talk' || door === null) return Promise.resolve(this.#errand(purpose.kind, account));
    this.models.push(purpose.model);
    this.o.starting?.();
    const folder = join(this.#root, `start-${this.starts}`);
    mkdirSync(join(folder, 'conversations'), { recursive: true });
    const db = openDatabase(join(folder, 'conversations', `${TALK}.db`), { waitMs: 0 });
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)');
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const exited = Promise.withResolvers<JobResult>();
    let isUp = true;
    const die = (): void => {
      if (!isUp) return;
      isUp = false;
      stdout.end();
      db.close();
      exited.resolve({} as JobResult);
    };
    const tell = (m: JsonObject): void => {
      if (isUp) stdout.write(`${JSON.stringify(m)}\n`);
    };
    const offered = [...door.tools.map(offeredName), ...LEFT, ...(this.o.extra ?? [])];
    let [offers, at, total, turns]: [readonly string[] | null, number, number[], number] = [
      offered,
      0,
      [0, 0, 0],
      0,
    ];
    const step = (what: JsonObject): void =>
      tell({
        event: 'step_update',
        step_update: { conversation_id: TALK, step_index: at++, state: 'DONE', ...what },
      });
    const run = async (words: string): Promise<void> => {
      let isEnded = false;
      const play = turns === 0 ? (this.o.look ?? ready) : this.o.plays?.[turns - 1];
      turns += 1;
      step({ step_type: 'user_input' });
      const act: Act = {
        words,
        answer: (...pieces) => {
          if (isUp && offers !== null)
            db.prepare('INSERT INTO gen_metadata (data) VALUES (?)').run([noteOf(offers)]);
          const here = at++;
          pieces.forEach((text_delta, n) =>
            step({
              ...{ step_index: here, step_type: 'agent_response', text_delta },
              state: n === pieces.length - 1 ? 'DONE' : 'ACTIVE',
            }),
          );
        },
        call: async (name, args, id) => {
          const here = at++;
          const say = (state: string): void =>
            step({ step_index: here, step_type: 'tool', tool_name: offeredName(name), state });
          say('ACTIVE');
          const r = await fetch(door.url, {
            method: 'POST',
            headers: { authorization: `Bearer ${door.secret}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              ...{ jsonrpc: '2.0', id: id ?? here, method: 'tools/call' },
              params: { name, arguments: args },
            }),
          }).catch(() => null);
          if (r === null) return null;
          const { result } = (await r.json()) as { result: JsonObject };
          say(result['isError'] === true ? 'ERROR' : 'DONE');
          return result;
        },
        step,
        error: () => step({ step_type: 'error_message' }),
        use: (input, output, cached = 0) => {
          total = [input, output, cached].map((n, i) => n + (total[i] ?? 0));
        },
        offer: (names) => (offers = names),
        end: (status, error) => {
          isEnded = true;
          const [input_tokens = 0, output_tokens = 0, cache_read_tokens = 0] = total;
          tell({
            event: 'result',
            result: {
              ...{ conversation_id: TALK, status, response: '', num_turns: turns },
              ...(error === undefined ? {} : { error }),
              usage: { input_tokens, output_tokens, thinking_tokens: 0, cache_read_tokens },
            },
          });
        },
        die,
      };
      await play?.(act);
      if (!isEnded && play !== undefined && isUp && !HANGS.has(play)) act.end('SUCCESS');
    };
    createInterface({ input: stdin }).on('line', (l) => {
      const { content } = (JSON.parse(l) as { message: { content: string } }).message;
      this.heard.push(content);
      void run(content);
    });
    if (!this.#isIn(account)) {
      stderr.write('error: authentication required. Run the program to log in, then retry.\n');
      setImmediate(die);
    } else
      tell({
        event: 'init',
        conversation_id: TALK,
        init: {
          ...{ cwd: '/w', tools: ['run_command'], permission_mode: 'request-review' },
          ...{ agent: AGENT, model: purpose.model, ...this.o.init },
        },
      });
    return Promise.resolve({
      ...{ child: { stdin, stdout, stderr, exited: exited.promise }, folder },
      end: () => {
        this.ends += 1;
        die();
        return Promise.resolve();
      },
    });
  };
}

const ready: Play = (a) => {
  a.use(10, 5);
  a.answer('ready');
};
const HANGS = new Set<Play>();
/** A turn that does this and then says nothing more by itself. */
export function hanging(play: Play): Play {
  HANGS.add(play);
  return play;
}
