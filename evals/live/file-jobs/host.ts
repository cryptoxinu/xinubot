import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { WordsLine } from '../../../daemon/src/documents/pdf/words.ts';
import type { Helper } from '../../../daemon/src/helper/client.ts';
import type { DocsStartParams, DocsStatus, ErrorCode } from '../../../proto/gen/ts/index.ts';
import { helperMethods } from '../../../proto/gen/ts/validators.ts';
import { ROOT } from '../../../tools/src/lib.ts';

/** The rules of the sandbox as Xinu Host has them. They stand there and nowhere else. */
const DESK = join(ROOT, 'apps/mac/Packages/Docs/Sources/Desk/DocsTool.swift');
export function rulesOf(name: 'closed' | 'withoutNetwork', source = readFileSync(DESK, 'utf8')): string {
  const text = new RegExp(`static let ${name} = """\\n([\\s\\S]*?)\\n *"""`).exec(source)?.[1];
  if (text === undefined) throw new Error(`Xinu Host has no rules named ${name}`);
  return text;
}
const FAULTS: Readonly<Record<number, ErrorCode>> = {
  10: 'invalid_file',
  12: 'invalid_argument',
  13: 'too_large',
};

/** What the workers of one job have cost. */
export interface Cost {
  /** Seconds of the processor, and the most memory that one of them held, in megabytes. */
  cpu: number;
  peak: number;
}
interface Step {
  name: string;
  out: string;
  child: ChildProcess | null;
  status?: number | null;
}

/**
 * Does the work of Xinu Host for `docs.*` with the real `xinu-docs` in the real sandbox, so that the kinds are tried without
 * an app that has to be signed. It says that the screen is open whatever it is: whether the work goes well with the
 * screen locked is what a run on a locked host shows.
 */
export class RealWorker {
  readonly cost: Cost = { cpu: 0, peak: 0 };
  readonly #tool: string;
  readonly #data: string;
  readonly #steps = new Map<string, Step>();
  readonly #words: readonly WordsLine[][] | undefined;
  /** `words`: the lines of each page, for a Mac whose reader of pictures does not work, as a virtual one. */
  constructor(tool: string, data: string, words?: readonly WordsLine[][]) {
    [this.#tool, this.#data, this.#words] = [realpathSync(tool), data, words];
  }

  readonly helper: Helper = {
    call: (m, p) =>
      Promise.try(() => {
        const { params, result } = helperMethods[m];
        if (!params(p)) throw new XinuError('invalid_argument', `${m} got a wrong argument`);
        const answer = this.#answer(m, p);
        if (!result(answer)) throw new XinuError('tool_failed', `${m} gave another form`);
        return answer as never;
      }),
  };
  #answer(method: string, params: unknown): unknown {
    const { jobId } = params as { jobId: string };
    switch (method) {
      case 'system.session_state':
        return { loggedIn: true, onConsole: true, locked: false, displayOn: true };
      case 'docs.start':
        return this.#start(params as DocsStartParams);
      case 'docs.status':
        return this.#status(jobId);
      case 'docs.cancel':
        this.#steps.get(jobId)?.child?.kill('SIGKILL');
        this.#steps.delete(jobId);
        return { ended: true };
      default:
        throw new XinuError('unsupported', `${method} is not here`);
    }
  }
  #start(ask: DocsStartParams): { started: boolean } {
    const job = realpathSync(join(this.#data, 'work/file-jobs', ask.jobId));
    const out = join(job, ask.step);
    mkdirSync(out, { mode: 0o700 });
    if (ask.op === 'ocr' && this.#words !== undefined) {
      writeFileSync(join(out, 'words.json'), JSON.stringify(this.#words));
      this.#steps.set(ask.jobId, { name: ask.step, out, child: null, status: 0 });
      return { started: true };
    }
    const child = this.#run(ask, job, out);
    const step: Step = { name: ask.step, out, child };
    this.#steps.set(ask.jobId, step);
    let said = '';
    child.stderr?.on('data', (more: Buffer) => (said += more.toString('utf8')));
    child.once('close', (status) => {
      step.status = status;
      const seen = (of: RegExp): number => Number(of.exec(said)?.[1] ?? 0);
      this.cost.cpu += seen(/([\d.]+) user/) + seen(/([\d.]+) sys/);
      this.cost.peak = Math.max(this.cost.peak, seen(/(\d+) +peak memory footprint/) / 1_048_576);
      if (status !== 0) console.error(said.split('\n').slice(0, 3).join('\n'));
    });
    return { started: true };
  }
  /** As `DocsTool.start` does it, with `time` in front to say what it cost. */
  #run(ask: DocsStartParams, job: string, out: string): ChildProcess {
    const rules = rulesOf(ask.op === 'render' || ask.op === 'read' ? 'closed' : 'withoutNetwork');
    const places = { TOOL: this.#tool, JOB: job, OUT: out, HOME: realpathSync(homedir()) };
    const given = Object.entries(places).flatMap(([k, v]) => ['-D', `${k}=${v}`]);
    const command = [
      '/usr/bin/sandbox-exec',
      '-p',
      rules,
      ...given,
      this.#tool,
      JSON.stringify(ask),
      job,
      out,
    ];
    return spawn('/usr/bin/time', ['-l', ...command], {
      ...{ stdio: ['ignore', 'ignore', 'pipe'], cwd: '/' },
      env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', HOME: homedir(), TMPDIR: tmpdir() },
    });
  }
  #status(jobId: string): DocsStatus {
    const step = this.#steps.get(jobId);
    if (step === undefined) return { state: 'gone', done: 0 };
    const done = statSync(join(step.out, '.done'), { throwIfNoEntry: false })?.size ?? 0;
    if (step.status === undefined) return { step: step.name, state: 'running', done };
    if (step.status === 0) return { step: step.name, state: 'done', done };
    const code = FAULTS[step.status ?? -1] ?? 'tool_failed';
    return { step: step.name, state: 'failed', done, code, message: `it ended with ${step.status}` };
  }

  /** Pictures of all pages of a file, to make a scan of them. */
  static async pictures(tool: string, bytes: Buffer, count: number): Promise<Buffer[]> {
    const data = realpathSync(mkdtempSync(join(tmpdir(), 'file-jobs-')));
    try {
      const jobId = `fjb_${'0'.repeat(26)}`;
      const folder = join(data, 'work/file-jobs', jobId);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'input-1'), bytes);
      const { helper } = new RealWorker(tool, data);
      const pages = Array.from({ length: count }, (_, i) => ({ file: 0, page: i + 1 }));
      const what = { files: ['input-1'], pages, dpi: 200 };
      await helper.call('docs.start', { jobId, step: 'drawn', op: 'render', form: 'png', ...what });
      let now = await helper.call('docs.status', { jobId });
      for (; now.state === 'running'; now = await helper.call('docs.status', { jobId }))
        await new Promise((go) => setTimeout(go, 50));
      if (now.state !== 'done') throw new Error(`the pages were not drawn: ${now.message}`);
      return pages.map((_, i) => readFileSync(join(folder, 'drawn', `p-${i + 1}.png`)));
    } finally {
      rmSync(data, { recursive: true, force: true });
    }
  }
}
