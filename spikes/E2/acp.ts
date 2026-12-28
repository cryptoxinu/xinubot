/** The smallest client of the Agent Client Protocol, version 1, that the trial needs: one program, many talks. */
import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type Obj = Record<string, unknown>;
const WAIT_MS = 25_000;

export class Acp {
  /** Everything the program sent by itself: its kind, and of a tool call its title and state. */
  readonly told: string[] = [];
  /** What the program asked us for: leave for a call, a file, a shell. */
  readonly asked: string[] = [];
  readonly child: ChildProcess;
  #id = 0;
  #open = new Map<number, { ok: (v: Obj) => void; no: (e: Error) => void }>();
  #allows: boolean;

  constructor(o: { program: string; args: string[]; cwd: string; env: Record<string, string>; allows: boolean }) {
    this.#allows = o.allows;
    this.child = spawn(o.program, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    this.child.stderr?.on('data', (b: Buffer) => this.told.push(`stderr: ${b.toString().trim().slice(0, 300)}`));
    createInterface({ input: this.child.stdout! }).on('line', (l) => this.#line(l));
    this.child.on('exit', (code, signal) => {
      this.told.push(`ended: ${code ?? signal}`);
      for (const p of this.#open.values()) p.no(new Error('the program ended'));
    });
  }
  ask(method: string, params: Obj): Promise<Obj> {
    const id = ++this.#id;
    return new Promise((ok, no) => {
      const late = setTimeout(() => {
        this.#open.delete(id);
        no(new Error(`${method}: no answer in ${WAIT_MS / 1000} s`));
      }, WAIT_MS);
      this.#open.set(id, {
        ok: (v) => (clearTimeout(late), ok(v)),
        no: (e) => (clearTimeout(late), no(e)),
      });
      this.#send({ id, method, params });
    });
  }
  tell(method: string, params: Obj): void {
    this.#send({ method, params });
  }
  /** Ends it with all its children, which are in its own group. */
  end(): void {
    try {
      process.kill(-this.child.pid!, 'SIGKILL');
    } catch {
      // It has gone already.
    }
  }

  #send(m: Obj): void {
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }
  #line(line: string): void {
    let m: Obj;
    try {
      m = JSON.parse(line) as Obj;
    } catch {
      this.told.push(`no JSON: ${line.slice(0, 200)}`);
      return;
    }
    const params = (m['params'] ?? {}) as Obj;
    if (typeof m['method'] === 'string' && m['id'] !== undefined) return this.#serve(m['id'], m['method'], params);
    if (typeof m['method'] === 'string') {
      const u = (params['update'] ?? {}) as Obj;
      this.told.push([u['sessionUpdate'] ?? m['method'], u['title'], u['kind'], u['status']].filter(Boolean).join(' | '));
      return;
    }
    const p = this.#open.get(m['id'] as number);
    this.#open.delete(m['id'] as number);
    if (m['error'] !== undefined) p?.no(new Error(JSON.stringify(m['error']).slice(0, 400)));
    else p?.ok((m['result'] ?? {}) as Obj);
  }
  #serve(id: unknown, method: string, params: Obj): void {
    const options = (params['options'] ?? []) as { optionId: string; kind: string }[];
    const title = ((params['toolCall'] ?? {}) as Obj)['title'];
    this.asked.push(`${method} ${typeof title === 'string' ? title.slice(0, 120) : ''}`.trim());
    if (method !== 'session/request_permission')
      return this.#send({ id, error: { code: -32601, message: 'this client has none' } });
    const pick = options.find((o) => o.kind.startsWith(this.#allows ? 'allow' : 'reject'));
    this.#send({
      id,
      result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } },
    });
  }
}
