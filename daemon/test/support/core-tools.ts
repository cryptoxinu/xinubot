import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ApprovalDecision, JsonObject, Labels, Origin } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import type { Action, RunContext } from '../../src/engine/types.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import type { Helper } from '../../src/helper/client.ts';
import type { VolumeReader } from '../../src/tools/files/local-volume.ts';
import type { MarkOf, MarkOutside, Quarantined } from '../../src/tools/files/outside.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import type { Clock } from '../../src/ports.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import type { Executor } from '../../src/tools/executor.ts';
import type { ThreadLabels } from '../../src/tools/labels.ts';
import type { Tools } from '../../src/tools/registry.ts';
import { type ShellTestParts, coreShellModule } from '../../src/tools/shell/module.ts';
import type { Called } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import type { AtWork } from './engine-start.ts';
import { folderAdder, ownerRoot } from './folders.ts';
import { hostOfFiles, oneDisk } from './mac-disk.ts';
import { changesStart } from './policy-changes.ts';
import type { PolicyTest } from './policy-start.ts';
import { NO_LABELS } from './temp-store.ts';

/** A module with a clock of its own, made of the one of its daemon. */
export const onClock = (m: DaemonModule, clockOf: (clock: Clock) => Clock): DaemonModule => {
  const real = (h: Host): Host =>
    new Proxy(h, {
      get(target, k) {
        if (k === 'clock') return clockOf(target.clock);
        const v: unknown = Reflect.get(target, k, target);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  const work = m.work?.bind(m);
  return {
    ...m,
    wire: (h) => m.wire(real(h)),
    ...(work === undefined ? {} : { work: (h, t) => work(real(h), t) }),
  };
};
/** Processes, unlike the rest of these tests, need a clock that goes on by itself. */
export const onRealTime = (m: DaemonModule): DaemonModule => onClock(m, () => systemClock);

export interface CoreTools {
  p: PolicyTest;
  tools: Tools;
  labels: ThreadLabels;
  executor: Executor;
  /** A folder of the owner's that no bot was given, by its real path. */
  owner: string;
  /** What lies in the Trash. */
  trash: string;
  /** Set to be asked before each file goes there. */
  beforeTrash: ((real: string) => Promise<void>) | null;
  addFolder: ReturnType<typeof folderAdder>;
  /** Makes a file of the owner and gives its path. */
  put: (path: string, text: string | Uint8Array) => string;
  /** The real path in the workspace of a run. */
  ws: (w: AtWork, path?: string) => string;
  /** Puts a file into the workspace as `place` does with one of that origin. */
  placed(
    w: AtWork,
    name: string,
    text: string | Uint8Array,
    o?: { origin?: Origin; labels?: Labels },
  ): Promise<string>;
  call(w: { ctx: RunContext }, tool: string, args: JsonObject): Promise<Called>;
  /** The action that this call waits for, or has made. */
  actionOf(c: Called): Action;
  /** The owner answers the card of a call, and the call goes on. */
  answer(w: { ctx: RunContext }, c: Called, decision?: ApprovalDecision): Promise<Called>;
  /** Text of a stranger is read into the thread of the run. */
  taint(w: AtWork, more?: Partial<Labels>): void;
}

export const words = (c: Pick<Called, 'content'>): string =>
  c.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
/** The first block of a result, which holds its facts. */
export const said = (c: Pick<Called, 'content'>): JsonObject => {
  const [first] = c.content;
  assert.ok(first?.type === 'text');
  try {
    return JSON.parse(first.text) as JsonObject;
  } catch {
    return assert.fail(first.text);
  }
};
/** The text below the facts. */
export const below = (c: Pick<Called, 'content'>): string => {
  const block = c.content[1];
  return block?.type === 'text' ? block.text : '';
};
export const refusedWith = (c: Called, code: string, why: RegExp): void => {
  assert.equal(c.code ?? words(c).split(':')[0], code, words(c));
  assert.match(words(c), why);
  assert.equal(c.isError, true);
};

/** The five tools as the daemon runs them: real store, engine, policy, signatures and executor. Only the Trash is ours. */
export async function coreTools(
  t: TestContext,
  {
    wire,
    volumes = oneDisk(),
    helper = hostOfFiles(),
    more,
    readOwner,
    quarantined = () => Promise.resolve(false),
    marks = {},
    ...shell
  }: ShellTestParts & {
    wire?: (h: Host) => void;
    volumes?: VolumeReader;
    helper?: Pick<Helper, 'call'>;
    /** What macOS marked as brought from outside: here nothing, unless the test says so. */
    quarantined?: Quarantined;
    /** How a file is marked, and which mark it bears: as on this computer, unless the test says so. */
    marks?: { markOutside?: MarkOutside; markOf?: MarkOf };
    more?: (root: string) => DaemonModule[];
    /** Plays the model that reads what the owner has ordered. */
    readOwner?: ReadOwner;
  } = {},
): Promise<CoreTools> {
  const got: Partial<ReturnType<typeof wireTools>> = {};
  const owner = ownerRoot(t);
  const trash = join(owner, 'Trash');
  mkdirSync(trash);
  const x = { beforeTrash: null } as CoreTools;
  let n = 0;
  const toTrash = async (real: string): Promise<void> => {
    await x.beforeTrash?.(real);
    renameSync(real, join(trash, `${++n}-${basename(real)}`));
  };
  const { p } = await changesStart(
    t,
    (h) => {
      Object.assign(got, wireTools(h));
      wire?.(h);
    },
    {
      ...(readOwner === undefined ? {} : { readOwner }),
      tools: ({ root }) => [
        coreToolsModule({ folder: root, toTrash, volumes, helper, quarantined, ...marks }),
        onRealTime(coreShellModule({ folder: root, ...shell })),
        ...(more?.(root) ?? []),
      ],
    },
  );
  Object.assign(x, { p, owner, trash, addFolder: folderAdder(p) });
  for (const k of ['tools', 'labels', 'executor'] as const)
    Object.defineProperty(x, k, { get: () => got[k] });
  x.put = (path, text) => {
    const real = join(owner, path);
    mkdirSync(dirname(real), { recursive: true });
    writeFileSync(real, text);
    return real;
  };
  x.ws = (w, path = '') => join(p.f.dir.root, 'workspaces', w.run.id, 'files', path);
  x.placed = async (w, name, text, { origin = 'untrusted', labels } = {}) => {
    const data = Buffer.from(text);
    const workspace = p.port('workspace');
    await workspace.open(w.run.id);
    const relPath = join('files', name);
    workspace.note(w.run.id, {
      ...{ relPath, sha256: sha256(data), origin },
      labels: labels ?? { ...NO_LABELS, untrusted: origin === 'untrusted' },
    });
    mkdirSync(dirname(x.ws(w, name)), { recursive: true });
    writeFileSync(x.ws(w, name), data);
    return name;
  };
  let calls = 0;
  x.call = (w, name, args) => x.executor.call({ id: `call_${++calls}`, name, args }, w.ctx);
  x.actionOf = (c) => {
    const row = p.read((r) =>
      r.prepare('SELECT id FROM actions WHERE step_id = ? ORDER BY id DESC').get([c.stepId]),
    );
    return row === undefined ? assert.fail(`no action: ${words(c)}`) : p.action(String(row['id']));
  };
  x.answer = async (w, c, decision = 'once') => {
    p.decide(x.actionOf(c).id, decision);
    // What waited has ended, so the next calls of the run are taken up again.
    const all = await x.executor.resume(w.ctx);
    w.ctx = { ...w.ctx };
    const mine = all.find((r) => r.result.stepId === c.stepId);
    return mine?.result ?? assert.fail('the call did not go on');
  };
  x.taint = (w, more = {}) => {
    const { id } = w.ctx.beginStep({ kind: 'tool', tool: 'mail', operation: 'read' });
    w.ctx.endStep(id, { status: 'done' }, (tx) =>
      x.labels.add(tx, w.run.threadId, { ...NO_LABELS, untrusted: true, ...more }, id),
    );
  };
  return x;
}
