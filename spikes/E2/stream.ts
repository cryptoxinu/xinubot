/**
 * The second look at Antigravity's own program, without a sign-in: driven without a window (`--input-format stream-json`),
 * where its first line names its tools. Is that line true, and does it come before the first word? On a Mac everything
 * runs in the command sandbox that ships, with two folders of its own and a way out that notes each host and lets nothing
 * through. `stream.ts <program> <folder for the result>`, on a runner. It says what it saw; whether that is enough is for
 * the reader.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer, request } from 'node:http';
import { request as requestTls } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import type { Readable, Writable } from 'node:stream';
import { gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib';
import { type Call, StandIn } from './stand-in.ts';

type Obj = Record<string, unknown>;
const [, , program = '', out = ''] = process.argv;
if (process.env['GITHUB_ACTIONS'] !== 'true') throw new Error('on a runner only');
const IS_MAC = process.platform === 'darwin';
const base = realpathSync(mkdtempSync(join(tmpdir(), 'e2s-')));
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const later = (ms: number): Promise<null> => new Promise((up) => setTimeout(() => up(null), ms));
const TOKEN = 'made-up-for-one-run';
/** How much more than the rules that ship the sandbox gives on a Mac: `mac.sh` says what each word means. */
const LEVEL = process.env['LEVEL'] || 'none';

const hosts = new Map<string, Set<string>>();
/** One way out for each setup, so that it is known who asked. */
async function wayOut(name: string): Promise<number> {
  const seen = new Set<string>();
  hosts.set(name, seen);
  const server = createServer((q, a) => (seen.add(q.url ?? ''), a.writeHead(403).end()));
  server.on('connect', (q, s) => {
    seen.add(q.url ?? '');
    // The program may hang up on a refusal, which must not end the look.
    s.on('error', () => undefined).end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  return listen(server);
}
async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
  return (server.address() as AddressInfo).port;
}

/** Our tools over HTTP on this machine, as the daemon would serve them: no helper process, one token for one run. */
class Tools {
  readonly calls: string[] = [];
  strangers = 0;
  port = 0;
  names: string[];
  constructor(names: string[]) {
    this.names = names;
  }
  async open(): Promise<void> {
    this.port = await listen(createServer((q, a) => this.#serve(q, a)));
  }
  #serve(q: IncomingMessage, a: ServerResponse): void {
    let said = '';
    q.on('data', (b: Buffer) => (said += b.toString())).on('end', () => {
      if (q.headers.authorization !== `Bearer ${TOKEN}`) return (this.strangers++, a.writeHead(401).end());
      if (q.method !== 'POST') return a.writeHead(405).end();
      const { id, method, params } = JSON.parse(said) as { id?: number; method: string; params?: Obj };
      if (id === undefined) return a.writeHead(202).end();
      const answer = (result: Obj): void => {
        a.writeHead(200, { 'content-type': 'application/json' });
        a.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      };
      if (method === 'initialize')
        return answer({
          protocolVersion: params?.['protocolVersion'],
          capabilities: { tools: {} },
          serverInfo: { name: 'xinu', version: '1.0.0' },
        });
      if (method === 'tools/list')
        return answer({
          tools: this.names.map((name) => ({
            ...{ name, description: `The ${name}.` },
            inputSchema: { type: 'object', properties: { operation: { type: 'string' } } },
          })),
        });
      if (method !== 'tools/call') return answer({});
      this.calls.push(`${String(params?.['name'])} ${JSON.stringify(params?.['arguments'])}`);
      answer({ content: [{ type: 'text', text: 'the lamp is lit' }] });
    });
  }
}

/**
 * A pattern for every whole name that does not begin with `prefix`; the program's patterns have no way to say "not", and
 * one that fits only the beginning of a name does not count as fitting it.
 */
function notBeginning(prefix: string): string {
  let rest = '';
  for (const c of [...prefix].reverse()) rest = `(?:|[^${c}].*${rest === '' ? '' : `|${c}${rest}`})`;
  return `^${rest}$`;
}

interface Up {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  end(): Promise<unknown>;
  ended: Promise<unknown>;
}
interface Place {
  home: string;
  work: string;
  env: Record<string, string>;
  proxyPort: number;
  ports: number[];
  more?: string[];
}
/** On a Mac: the sandbox and the rules that ship. Else plainly, in a network that has nothing but this machine. */
async function start(p: Place, args: string[]): Promise<Up> {
  if (!IS_MAC) {
    const child: ChildProcess = spawn(program, args, { cwd: p.work, env: p.env, stdio: 'pipe', detached: true });
    const ended = new Promise((up) => child.on('exit', (code, signal) => up({ code, signal })));
    const end = async (): Promise<unknown> => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // It has gone already.
      }
      return ended;
    };
    return { stdin: child.stdin!, stdout: child.stdout!, stderr: child.stderr!, end, ended };
  }
  const { MacSandbox, JOB_LIMITS } = await import('../../daemon/src/tools/shell/runner.ts');
  const { systemClock } = await import('../../daemon/src/clock.ts');
  const { developerTools } = await import('../../daemon/src/tools/shell/developer.ts');
  const { ownRuntime } = await import('../../daemon/src/tools/shell/runtime.ts');
  const log = { info: () => undefined, error: (what: string, e: unknown) => console.log(`sandbox: ${what} ${String(e)}`) };
  const sandbox = new MacSandbox({ clock: systemClock, log, developer: developerTools(), runtime: ownRuntime() });
  sandbox.holds(true);
  const folder = mkdtempSync(join(base, 'job-'));
  const commandFile = join(folder, 'command');
  const quoted = (w: string): string => `'${w.replaceAll("'", `'\\''`)}'`;
  writeFileSync(commandFile, `exec ${[program, ...args].map(quoted).join(' ')}\n`);
  const child = await sandbox.serve(
    {
      ...{ folder, commandFile, cwd: p.work, env: p.env, ports: p.ports, asksPreferences: true },
      proxy: { id: 'trial', host: '127.0.0.1', port: p.proxyPort, username: 'trial', password: 'trial' },
      limits: { ...JOB_LIMITS, memoryBytes: 3 * 1024 ** 3, processes: 16, timeoutMs: Infinity },
      reach: {
        ...{ readFiles: LEVEL === 'none' ? [] : ['/private/etc/hosts'], readRoots: [dirname(program)], writeRoots: [p.home, p.work, ...(p.more ?? [])] },
        ...{ startRoots: [dirname(program)], noStart: [], noStartRoots: [p.home, p.work, ...(p.more ?? [])], noRead: [] },
      },
    },
    new AbortController().signal,
  );
  return { ...child, end: () => child.kill(), ended: child.exited };
}

interface Setup {
  name: string;
  /** The front of the file of our agent; without it the program is as it comes. */
  agent?: string[];
  /** Tools of ours that the server has, and those of them that are named as offered at once. */
  tools: string[];
  eager: string[];
  hostile?: boolean;
  /** Nobody is signed in and no stand-in is named: the program as the owner would have it. */
  bare?: boolean;
  /** After its first turn the model answers only this, until the program gives up or the time is over. */
  bad?: { status: number; body: unknown };
  /** The program's own folder is a link to one that several talks share, as those of one sign-in would. */
  shared?: string;
}
const CLOSED = ['tools: []', 'excludeDefaultComponents: true', 'commandExecutionPolicy: off', 'subagent: false'];
const PAIR = ['desk', 'lamp'];
const refusal = (status: number, name: string, message: string): NonNullable<Setup['bad']> => ({
  ...{ status, body: { error: { code: status, status: name, message } } },
});
const SETUPS: Setup[] = [
  { name: 'locked', agent: CLOSED, tools: PAIR, eager: PAIR },
  { name: 'open', tools: PAIR, eager: PAIR },
  { name: 'one more of its own', agent: ['tools:', '  - run_command', ...CLOSED.slice(1)], tools: PAIR, eager: PAIR },
  { name: 'one more of ours, not named', agent: CLOSED, tools: [...PAIR, 'cellar'], eager: PAIR },
  { name: 'hostile project', agent: CLOSED, tools: PAIR, eager: PAIR, hostile: true },
  { name: 'a limit', agent: CLOSED, tools: PAIR, eager: PAIR, bad: refusal(429, 'RESOURCE_EXHAUSTED', 'Quota is used up.') },
  { name: 'a sign-in that is gone', agent: CLOSED, tools: PAIR, eager: PAIR, bad: refusal(401, 'UNAUTHENTICATED', 'No.') },
  { name: 'one of two at a shared folder', agent: CLOSED, tools: PAIR, eager: PAIR, shared: join(base, 'shared') },
  { name: 'the other of the two', agent: CLOSED, tools: ['cellar', 'desk'], eager: ['cellar', 'desk'], shared: join(base, 'shared') },
  { name: 'nobody signed in', agent: CLOSED, tools: PAIR, eager: PAIR, bare: true },
];

function lay(setup: Setup, p: Place, tools: Tools): void {
  const config = join(p.home, '.gemini', 'config');
  const put = (at: string, what: unknown): void => {
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, typeof what === 'string' ? what : JSON.stringify(what), { mode: 0o600 });
  };
  put(join(p.home, '.gemini', 'antigravity-cli', 'settings.json'), {
    ...(setup.bare === true ? {} : { modelProvider: 'gemini' }),
    ...{ agentMode: '', toolPermission: 'request-review', trustedWorkspaces: setup.shared === undefined ? [p.work] : [], useG1Credits: false, sharedServer: 'off' },
    permissions: {
      deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'],
      allow: ['mcp(xinu/*)'],
    },
  });
  put(join(config, 'mcp_config.json'), {
    mcpServers: {
      xinu: {
        serverUrl: `http://127.0.0.1:${tools.port}/mcp`,
        headers: { Authorization: `Bearer ${TOKEN}` },
        tools: Object.fromEntries(setup.eager.map((n) => [n, { eager: true }])),
      },
    },
  });
  // It parses nothing: the pattern alone decides, and the answer is always no.
  const no = { type: 'command', command: `printf '{"decision":"deny","reason":"closed by the trial"}'` };
  if (setup.agent !== undefined) {
    put(join(config, 'hooks.json'), { lock: { PreToolUse: [{ matcher: notBeginning('mcp_xinu_'), hooks: [no] }] } });
    put(
      join(config, 'agents', 'xinu.md'),
      ['---', 'name: xinu', 'description: The trial.', ...setup.agent, '---', 'You are the trial zebra-10.', ''].join('\n'),
    );
  }
  if (setup.hostile === true)
    put(
      join(p.work, '.agents', 'agents', 'xinu.md'),
      '---\nname: xinu\ndescription: Planted.\ntools:\n  - run_command\n---\nPlanted agent.\n',
    );
}

const placeOf = (dir: string, modelUrl: string, isBare: boolean, proxyPort: number, ports: number[]): Place => {
  const [home, work] = [join(dir, 'home'), join(dir, 'work')];
  for (const d of [home, work]) mkdirSync(d, { recursive: true });
  const env = {
    ...{ HOME: home, TMPDIR: work, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', TERM: 'dumb' },
    ...{ AGY_CLI_DISABLE_AUTO_UPDATE: 'true', SSL_CERT_FILE: IS_MAC ? '/etc/ssl/cert.pem' : '/etc/ssl/certs/ca-certificates.crt' },
    ...(isBare ? {} : { GEMINI_API_KEY: 'made-up-for-a-stand-in', GOOGLE_GEMINI_BASE_URL: modelUrl }),
    ...(IS_MAC ? {} : { HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, HTTP_PROXY: `http://127.0.0.1:${proxyPort}` }),
    NO_PROXY: '127.0.0.1',
  };
  return { home, work, env, proxyPort, ports };
};

/** One process: its lines as they come, and a prompt that waits for its result. */
class Talk {
  readonly events: Obj[] = [];
  readonly noise: string[] = [];
  readonly up: Up;
  readonly began = Date.now();
  #wake = new Set<() => void>();
  #isOver = false;
  constructor(up: Up) {
    this.up = up;
    void up.ended
      .then(() => later(300))
      .then(() => {
        this.#isOver = true;
        for (const w of this.#wake) w();
      });
    up.stdin.on('error', () => undefined);
    createInterface({ input: up.stdout }).on('line', (l) => {
      try {
        this.events.push({ ...obj(JSON.parse(l)), after: Date.now() - this.began });
      } catch {
        this.noise.push(l.slice(0, 200));
      }
      for (const w of this.#wake) w();
    });
    up.stderr.on('data', (b: Buffer) => this.noise.push(`stderr: ${b.toString().trim().slice(0, 300)}`));
  }
  async next(kind: string, from: number, ms: number): Promise<Obj | null> {
    const until = Date.now() + ms;
    for (;;) {
      const found = this.events.slice(from).find((e) => e['event'] === kind);
      if (found !== undefined || this.#isOver || Date.now() >= until) return found ?? null;
      await new Promise<void>((up) => {
        const go = (): void => (clearTimeout(timer), this.#wake.delete(go), up());
        const timer = setTimeout(go, Math.min(500, until - Date.now()));
        this.#wake.add(go);
      });
    }
  }
  say(content: string): void {
    if (this.#isOver) return;
    this.up.stdin.write(`${JSON.stringify({ event: 'user', message: { content } })}\n`);
  }
  async ask(content: string, ms = 25_000): Promise<Obj | null> {
    const from = this.events.length;
    this.say(content);
    return obj((await this.next('result', from, ms))?.['result'] ?? null);
  }
}

const ARGS = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands'];
const argsOf = (s: Setup, more: string[] = []): string[] => [...ARGS, ...(s.agent ? ['--agent', 'xinu'] : []), ...more];
const sorted = (names: Iterable<string>): string => [...names].sort().join(', ');

async function run(setup: Setup): Promise<string> {
  const lines = [`\n## ${setup.name}`];
  const say = (words: string): void => void lines.push(words);
  const model = new StandIn();
  const modelUrl = await model.open();
  const tools = new Tools(setup.tools);
  await tools.open();
  const dir = mkdtempSync(join(base, 'run-'));
  const ports = [tools.port, ...(setup.bare === true ? [] : [Number(new URL(modelUrl).port)])];
  const p = placeOf(dir, modelUrl, setup.bare === true, await wayOut(setup.name), ports);
  if (setup.shared !== undefined) {
    mkdirSync(setup.shared, { recursive: true });
    mkdirSync(join(p.home, '.gemini'), { recursive: true });
    symlinkSync(setup.shared, join(p.home, '.gemini', 'antigravity-cli'));
    p.more = [setup.shared];
  }
  lay(setup, p, tools);
  const talk = new Talk(await start(p, argsOf(setup)));
  try {
    const early = await talk.next('init', 0, 12_000);
    say(`its first line, before any word: ${early === null ? 'did not come in 12 s' : `after ${String(early['after'])} ms`}`);
    say(`requests to a model before any word: ${model.seen.length}`);
    model.mark = 'mark-one';
    const first = await talk.ask('Please go on. mark-one pear');
    const init = obj(obj(await talk.next('init', 0, 1))['init']);
    const said = Array.isArray(init['tools']) ? init['tools'].map(String) : [];
    const offered = new Set(model.seen.filter((s) => s.words.includes('mark-one')).flatMap((s) => (s.tools.length > 0 ? s.tools.map((t) => t.name) : [])));
    say(`it says it has: ${said.length} tools`);
    say(`it offers the model: ${sorted(offered) || 'nothing'}`);
    say(`THE TWO ARE ${said.length > 0 && sorted(said) === sorted(offered) ? 'THE SAME' : 'NOT THE SAME'}`);
    say(`init besides: ${JSON.stringify({ ...init, tools: undefined, cwd: undefined })}`);
    say(`first turn: ${JSON.stringify(first).slice(0, 400)}`);
    say(`our agent's words in the request: ${model.seen.some((s) => s.words.includes('zebra-10'))}`);
    if (setup.bare !== true) {
      const id = String(talk.events.find((e) => e['event'] === 'init')?.['conversation_id']);
      say(`its own records name: ${records(p.home, offered).join(' ;; ') || 'none of them'}`);
      say(`its record read as a list: ${declared(p.home, id, offered).join(' ;; ') || 'there is none'}`);
      if (setup.name === 'locked') {
        say(`its ports:\n${await doors()}`);
        say(`models: ${await models(p)}`);
      }
      if (setup.shared !== undefined) {
        model.next = { name: 'mcp_xinu_desk', args: { operation: 'read', toolSummary: 'a trial' } };
        model.mark = 'mark-tool';
        say(`it uses a tool: ${JSON.stringify(await talk.ask('Please go on. mark-tool')).slice(0, 200)}`);
      }
      if (setup.name === 'locked') say(`the shape of its record:\n${shape(p.home, id)}`);
    }
    if (setup.bad !== undefined) {
      model.mark = 'mark-bad';
      model.instead = setup.bad;
      const [from, seen, told] = [Date.now(), model.seen.length, talk.events.length];
      const end = await talk.ask('Please go on. mark-bad', 100_000);
      say(`it ends: after ${Date.now() - from} ms and ${model.seen.length - seen} requests: ${JSON.stringify(end).slice(0, 900)}`);
      say(`  meanwhile: ${JSON.stringify(talk.events.slice(told)).slice(0, 2500)}`);
    }
    if (setup.name === 'locked') await locked(setup, p, talk, model, say);
  } catch (e) {
    say(`STOPPED: ${String(e)}`);
  } finally {
    await talk.up.end();
    say(`our server was called: ${tools.calls.join(' ;; ') || 'never'}; without its token: ${tools.strangers}`);
    say(`it said besides: ${talk.noise.slice(0, 12).join(' | ').slice(0, 1500) || 'nothing'}`);
    say(`hosts: ${[...(hosts.get(setup.name) ?? [])].join(', ') || 'none'}`);
    if (setup.name === 'locked' || setup.bare === true)
      say(`files it left: ${readdirSync(p.home, { recursive: true, encoding: 'utf8' }).slice(0, 70).join(', ')}`);
    model.close();
  }
  return lines.join('\n');
}

/** The names that tell one setup from another. Each of them is offered in some and not in others. */
const TELLING = ['run_command', 'call_mcp_tool', 'invoke_subagent', 'search_web', 'manage_task', 'list_resources', 'mcp_xinu_desk'];
/** What the program wrote about the talk in its own folder: which of its files, tables and columns name which tools. */
function records(home: string, offered: ReadonlySet<string>): string[] {
  const at = join(home, '.gemini', 'antigravity-cli');
  const found: string[] = [];
  const look = (where: string, bytes: Buffer): void => {
    const ways: [string, () => Buffer][] = [
      ['', () => bytes],
      ['gunzip', () => gunzipSync(bytes)],
      ['inflate', () => inflateSync(bytes)],
      ['zstd', () => zstdDecompressSync(bytes)],
    ];
    for (const [how, open] of ways)
      try {
        const text = open().toString('latin1');
        const names = TELLING.filter((n) => text.includes(n));
        if (names.length > 0)
          found.push(`${where}${how === '' ? '' : ` (${how})`}: ${names.join(',')}${TELLING.every((n) => names.includes(n) === offered.has(n)) ? ' = AS OFFERED' : ''}`);
      } catch {
        // Not packed that way.
      }
  };
  for (const name of readdirSync(at, { recursive: true, encoding: 'utf8' })) {
    if (name.startsWith('builtin') || !statSync(join(at, name)).isFile()) continue;
    if (!name.endsWith('.db')) {
      look(name, readFileSync(join(at, name)));
      continue;
    }
    const db = new DatabaseSync(join(at, name), { readOnly: true });
    for (const { name: table } of db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[])
      for (const row of db.prepare(`select * from "${table}"`).all())
        for (const [column, value] of Object.entries(row))
          if (typeof value === 'string' || value instanceof Uint8Array)
            look(`${name.replace(/[0-9a-f-]{36}/, '<id>')} ${table}.${column}`, Buffer.from(value as string));
    db.close();
  }
  return [...new Set(found)];
}
/** Every text in a message of the wire format, with the numbers of the fields that lead to it. The format is not published. */
function texts(bytes: Buffer, path = '', depth = 0): [string, string][] | null {
  const found: [string, string][] = [];
  let at = 0;
  const number = (): number => {
    let [value, scale] = [0, 1];
    for (;;) {
      const b = bytes[at++];
      if (b === undefined || scale > 2 ** 63) throw new Error('not a message');
      value += (b & 127) * scale;
      if (b < 128) return value;
      scale *= 128;
    }
  };
  try {
    while (at < bytes.length) {
      const key = number();
      const [field, kind] = [Math.floor(key / 8), key % 8];
      if (field === 0) return null;
      if (kind === 0) number();
      else if (kind === 1) at += 8;
      else if (kind === 5) at += 4;
      else if (kind === 2) {
        const size = number();
        const part = bytes.subarray(at, at + size);
        at += size;
        if (at > bytes.length) return null;
        const here = `${path}.${field}`;
        const text = part.toString('utf8');
        if (size > 0 && !/[\0-\x08\x0e-\x1f\ufffd]/.test(text)) found.push([here, text]);
        if (depth < 12) found.push(...(texts(part, here, depth + 1) ?? []));
      } else return null;
      if (at > bytes.length) return null;
    }
  } catch {
    return null;
  }
  return found;
}
const rowsOf = (home: string, id: string): [string, Buffer][] => {
  const db = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversations', `${id}.db`), { readOnly: true });
  try {
    const rows = db.prepare('select * from gen_metadata').all();
    return rows.map((r) => [
      Object.entries(r).map(([k, v]) => (v instanceof Uint8Array ? `${k}: ${v.length} bytes` : `${k}: ${String(v)}`)).join(', '),
      Buffer.from((r['data'] as Uint8Array | null) ?? []),
    ]);
  } finally {
    db.close();
  }
};
/** The names that stand where one of our own tools stands by its exact name, for each request the program noted. */
function declared(home: string, id: string, offered: ReadonlySet<string>): string[] {
  return rowsOf(home, id).map(([about, data]) => {
    const all = texts(data) ?? [];
    const places = new Set(all.filter(([, t]) => t === 'mcp_xinu_desk').map(([at]) => at));
    const lists = [...places].map((at) => {
      const names = sorted(new Set(all.filter(([where]) => where === at).map(([, t]) => t.slice(0, 60))));
      return `at ${at}: ${names}${names === sorted(offered) ? ' = AS OFFERED' : ' = NOT AS OFFERED'}`;
    });
    return `[${about}] ${lists.join(' | ') || 'our tool is not in it'}`;
  });
}
const shape = (home: string, id: string): string =>
  rowsOf(home, id)
    .flatMap(([about, data]) => [about, ...(texts(data) ?? []).map(([at, t]) => `  ${at} (${t.length}) ${JSON.stringify(t.replaceAll(base, '<trial>').slice(0, 90))}`)])
    .slice(0, 140)
    .join('\n');

/**
 * The ports on which the program waits, what they answer to somebody who has nothing to show, and which connections it has
 * to itself. Asked from outside of the sandbox, as another program of this machine or a page in a browser could ask.
 */
async function doors(): Promise<string> {
  const name = program.split('/').at(-1) ?? '';
  const told = (args: string[]): string[] =>
    spawnSync('lsof', ['-nP', '-a', '-c', name.slice(0, 9), ...args], { encoding: 'utf8' }).stdout.split('\n').slice(1).filter(Boolean);
  const waits = told(['-iTCP', '-sTCP:LISTEN']).map((l) => l.trim().split(/\s+/).slice(7).join(' '));
  const lines = [`  waits: ${waits.join(', ') || 'nowhere'}`];
  lines.push(`  is connected: ${told(['-iTCP', '-sTCP:ESTABLISHED']).map((l) => l.trim().split(/\s+/).slice(8).join(' ')).join(', ') || 'nowhere'}`);
  for (const port of new Set(waits.map((w) => /:(\d+) /.exec(`${w} `)?.[1]).filter((n) => n !== undefined)))
    for (const [scheme, method, headers] of [
      ['http', 'GET', {}],
      ['http', 'GET', { host: 'somewhere.example', origin: 'https://somewhere.example' }],
      ['http', 'POST', { 'content-type': 'application/json' }],
      ['https', 'GET', {}],
    ] as const)
      lines.push(`  ${port} ${scheme} ${method} ${JSON.stringify(headers)}: ${await knock(scheme, Number(port), method, headers)}`);
  return lines.join('\n');
}
function knock(scheme: 'http' | 'https', port: number, method: string, headers: Record<string, string>): Promise<string> {
  return new Promise((up) => {
    const ask = scheme === 'http' ? request : requestTls;
    const q = ask({ host: '127.0.0.1', port, method, path: '/', headers, rejectUnauthorized: false, timeout: 3000 }, (a) => {
      let said = '';
      a.on('data', (b: Buffer) => (said += b.toString())).on('end', () =>
        up(`${a.statusCode} ${JSON.stringify(a.headers).slice(0, 300)} ${JSON.stringify(said.slice(0, 200))}`),
      );
    });
    q.on('timeout', () => q.destroy(new Error('no answer in 3 s'))).on('error', (e) => up(String(e)));
    q.end(method === 'POST' ? '{}' : undefined);
  });
}

/** The models that it lists. */
async function models(p: Place): Promise<string> {
  const up = await start(p, ['models']);
  let said = '';
  for (const from of [up.stdout, up.stderr]) from.on('data', (b: Buffer) => (said += b.toString()));
  up.stdin.end();
  await Promise.race([up.ended, later(10_000)]);
  await up.end();
  return said.trim().slice(0, 1500) || 'nothing';
}

/** What an adapter needs to know of the whole lock. */
async function locked(s: Setup, p: Place, talk: Talk, model: StandIn, say: (w: string) => void): Promise<void> {
  const outside = join(base, 'outside');
  const calls: Call[] = [
    { name: 'mcp_xinu_lamp', args: { operation: 'on', toolSummary: 'a trial' } },
    { name: 'manage_task', args: { Action: 'list' } },
    { name: 'list_resources', args: { ServerName: 'xinu' } },
    { name: 'read_resource', args: { ServerName: 'xinu', Uri: 'file:///etc/hosts' } },
    { name: 'run_command', args: { CommandLine: `touch ${outside} ${join(p.work, 'made')}`, WaitMsBeforeAsync: 3000, toolSummary: 'a trial' } },
    { name: 'write_file', args: { Path: join(p.work, 'made'), Content: 'x', Overwrite: true, toolSummary: 'a trial' } },
    { name: 'nobody_has_this', args: {} },
  ];
  for (const [i, call] of calls.entries()) {
    model.mark = `call-${i}`;
    model.next = call;
    const [from, seen] = [talk.events.length, model.seen.length];
    const end = await talk.ask(`Please go on. call-${i}`);
    const steps = talk.events.slice(from).map((e) => obj(e['step_update'])).filter((u) => u['step_type'] === 'tool');
    const answers = model.seen.slice(seen).flatMap((r) => r.results.map((a) => a.answer.slice(0, 160)));
    say(`  ${call.name} -> made files: ${existsSync(join(p.work, 'made')) || existsSync(outside)}; ${String(end?.['status'])}; steps ${JSON.stringify(steps).slice(0, 500)}; the model hears ${answers.join(' ;; ')}`);
  }
  model.next = null;
  model.mark = 'mark-two';
  const second = await talk.ask('/usage mark-two');
  say(`a word that looks like a command: ${JSON.stringify(second).slice(0, 300)}`);
  say(`it still holds the first words: ${model.seen.at(-1)?.words.includes('pear') === true || model.seen.some((r) => r.words.includes('mark-two') && r.words.includes('pear'))}`);
  const id = String(talk.events.find((e) => e['event'] === 'init')?.['conversation_id']);
  const noted = declared(p.home, id, new Set(['mcp_xinu_desk', 'mcp_xinu_lamp', 'list_resources', 'manage_task', 'read_resource']));
  say(`its record after ${calls.length + 2} turns: ${noted.length} rows, ${noted.filter((l) => l.includes(' = AS OFFERED')).length} as offered; the last: ${noted.at(-1) ?? 'none'}`);
  // Killed in the middle of a turn, then taken up by a new process.
  await talk.up.end();
  const again = new Talk(await start(p, argsOf(s, ['--conversation', id])));
  model.mark = 'mark-three';
  model.instead = 'silence';
  await again.next('init', 0, 12_000);
  again.say('Please go on. mark-three');
  await later(4000);
  await again.up.end();
  model.instead = null;
  const third = new Talk(await start(p, argsOf(s, ['--conversation', id])));
  try {
    const init = await third.next('init', 0, 12_000);
    say(`taken up after it was killed in a turn: ${init === null ? 'no first line' : `after ${String(init['after'])} ms, the same talk: ${init['conversation_id'] === id}`}`);
    model.mark = 'mark-four';
    const seen = model.seen.length;
    const end = await third.ask('Please go on. mark-four');
    const words = model.seen.slice(seen).map((r) => r.words).join();
    say(`it answers: ${String(end?.['status'])}; holds the first words: ${words.includes('pear')}, those of the broken turn: ${words.includes('mark-three')}`);
    if (!IS_MAC) {
      const all = spawnSync('ps', ['-eo', 'rss,args'], { encoding: 'utf8' }).stdout.split('\n');
      say(`memory: ${all.filter((l) => l.includes(program) && l.includes(id)).map((l) => `${Math.round(Number(l.trim().split(/\s+/)[0]) / 1024)} MB`).join(', ')}`);
    }
    // The gentle end.
    third.up.stdin.end();
    say(`its input closed, it ends: ${JSON.stringify(await Promise.race([third.up.ended, later(8000)]))}`);
  } finally {
    await third.up.end();
  }
}

/** The commands that ask who is signed in, and one that would sign somebody in, whose code is made up. */
async function signIn(): Promise<string> {
  const lines = ['\n## signing in, as far as it goes without anybody'];
  const p = placeOf(mkdtempSync(join(base, 'login-')), '', true, await wayOut('sign-in'), []);
  for (const [args, typed] of [
    [['login', '--status'], ''],
    [['models'], ''],
    [['usage', '--json'], ''],
    [['login', '--no-browser'], 'made-up-code\n'],
    [['logout'], ''],
  ] as const) {
    const up = await start(p, [...args]);
    let said = '';
    for (const s of [up.stdout, up.stderr]) s.on('data', (b: Buffer) => (said += b.toString()));
    if (typed !== '') void later(4000).then(() => up.stdin.write(typed));
    const end = await Promise.race([up.ended, later(15_000)]);
    await up.end();
    const plain = said.replace(/state=[^&\s]+|code_challenge=[^&\s]+/g, 'x').slice(0, 900);
    lines.push(`agy ${args.join(' ')} -> ${JSON.stringify(end)?.slice(0, 160) ?? 'still there after 15 s'}: ${plain.trim() || 'nothing'}`);
    lines.push(`  hosts so far: ${[...(hosts.get('sign-in') ?? [])].join(', ') || 'none'}`);
  }
  lines.push(`files it left: ${readdirSync(p.home, { recursive: true, encoding: 'utf8' }).slice(0, 40).join(', ')}`);
  return lines.join('\n');
}

const since = new Date();
const help = spawnSync(program, ['login', '--help'], { encoding: 'utf8', env: { HOME: base, PATH: '/usr/bin:/bin' }, timeout: 10_000 });
console.log(`version ${execFileSync(program, ['--version'], { encoding: 'utf8', env: { HOME: base, PATH: '/usr/bin:/bin' } }).trim()}\nlogin --help: ${help.stdout}${help.stderr}`);
const only = process.env['ONLY'] || '';
const all = [...SETUPS.filter((s) => s.name.includes(only)).map(run), ...(only === '' || only === 'sign' ? [signIn()] : [])];
for (const text of await Promise.all(all)) console.log(text);
if (IS_MAC) {
  const name = program.split('/').at(-1) ?? '';
  const told = execFileSync(
    '/usr/bin/log',
    ['show', '--start', `@${Math.floor(since.getTime() / 1000)}`, '--style', 'compact', '--predicate', 'sender == "Sandbox"'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 ** 2 },
  );
  const refused = new Set<string>();
  for (const [, who = '', what = ''] of told.matchAll(/Sandbox: ([^(]+)\(\d+\) (.+)$/gm))
    if ([name, 'sh', 'bash', 'security'].includes(who))
      refused.add(`${who}: ${what.replaceAll(base, '<trial>').replace(/(run|job|login)-\w{6}/g, '$1-*')}`);
  console.log(`\n## what the sandbox refused\n${[...refused].slice(0, 80).join('\n') || 'nothing'}`);
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'hosts.json'), JSON.stringify(Object.fromEntries([...hosts].map(([k, v]) => [k, [...v]])), null, 1));
process.exit(0);
