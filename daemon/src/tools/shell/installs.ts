import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type { Reader } from '../../engine/rows.ts';
import type { Installed } from '../../policy/types.ts';
import { readWhole } from '../files/hash.ts';
import type { FileParts } from '../files/parts.ts';
import type { PackageFetcher } from '../packages/fetcher.ts';
import { npmList } from '../packages/npm.ts';
import { pipRequirements } from '../packages/pip.ts';
import { pythonHere } from '../packages/python-mac.ts';
import { type ApprovedPackage, type Coming, type Family, type Wanted, cannot } from '../packages/types.ts';
import type { ToolContext } from '../types.ts';
import type { ShellParser } from './parse.ts';
import type { JobPlan } from './plan.ts';
import { type PackageRef, listOf, usualSource } from './packages.ts';

/** The program that a job gets as `npm`: its bundle, or in a checkout its source. */
const BUNDLED = join(import.meta.dirname, 'npm-install.mjs');
const NPM = existsSync(BUNDLED) ? BUNDLED : join(import.meta.dirname, '../packages/npm-install.ts');

const isFamily = (manager: string): manager is Family => manager === 'npm' || manager === 'pip';
const INSTALLS = /^(?:install|i|add)$/;
const MOVES = /^(?:cd|pushd)$/;

/** The packages of the command and of the lists that it names, for whoever finds out what would come. */
async function wantedBy(
  p: FileParts,
  parse: ShellParser,
  plan: JobPlan,
  ctx: ToolContext,
): Promise<Wanted[]> {
  const all: Wanted[] = [];
  const read = async (name: string): Promise<string | null> => {
    const at = p.guard.resolve(resolve(plan.cwd, name), ctx.runId);
    if (at.zone === 'outside' || at.zone === 'sensitive')
      throw cannot(`${name} is not open to you`, 'policy_blocked');
    const file = await readWhole(at.real).catch(() => null);
    return file === null ? null : new TextDecoder().decode(file.data);
  };
  const isNpm = plan.report.packages.some((p) => p.manager === 'npm');
  if (isNpm) requireForm(parse, plan.command);
  for (const ref of plan.report.packages) {
    const { manager, name } = ref;
    if (!isFamily(manager))
      throw cannot(
        `packages of ${manager} cannot be fetched; those of npm (\`npm install\`) and pip (\`pip3 install\`) can`,
      );
    if (ref.source !== usualSource(manager))
      throw cannot(
        `packages come from ${usualSource(manager) ?? 'the usual source'} only, and from no other address`,
      );
    const list = listOf(ref);
    if (list === null) {
      all.push({ manager, name, spec: specOf(ref) });
      continue;
    }
    const text = await read(list);
    if (text === null) throw cannot(`there is no ${list} in the folder of the command`, 'not_found');
    all.push(...(manager === 'npm' ? npmList(text) : pipRequirements(text)));
  }
  if (!isNpm) return all;
  // An install makes the whole of `node_modules` anew, with what was there before.
  const [text, named] = [await read('package.json'), new Set(all.map((w) => `${w.manager} ${w.name}`))];
  return [...all, ...(text === null ? [] : npmList(text)).filter((w) => !named.has(`npm ${w.name}`))];
}

/** Said before any list is looked for: that one is missing helps nobody whose command would not do anyway. */
function requireForm(parse: ShellParser, command: string): void {
  const { commands } = parse(command);
  const others = commands.filter(
    ({ words: [program, verb] }) =>
      /(?:^|\/)npm$/.test(program?.text ?? '') && !INSTALLS.test(verb?.text ?? ''),
  );
  if (others.length > 0)
    throw cannot('of npm only `npm install` works here, with its options after it', 'invalid_argument');
  // The packages go into the folder where the command runs, so nobody may leave it in between.
  if (commands.some(({ words }) => MOVES.test(words[0]?.text ?? '')))
    throw cannot(
      'npm installs into the folder where the command starts: give it as `cwd`, without `cd`',
      'invalid_argument',
    );
}
function specOf({ manager, version, wants }: PackageRef): string {
  const said = version ?? wants ?? '';
  return manager === 'pip' && said !== '' ? `==${said}` : said;
}

/** Whether this bot has had these bytes before, with the owner's word. */
export const hadBefore = (
  r: Reader,
  bot: string,
  p: Pick<ApprovedPackage, 'manager' | 'name' | 'integrity'>,
): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM actions a, json_each(a.target, '$.downloads') e
       WHERE a.tool = 'shell' AND a.operation = 'run' AND a.bot = ? AND a.state = 'confirmed'
         AND json_extract(a.receipt, '$.ref.exitCode') = 0
         AND json_extract(e.value, '$.manager') = ? AND json_extract(e.value, '$.name') = ?
         AND json_extract(e.value, '$.integrity') = ? LIMIT 1`,
    )
    .get([bot, p.manager, p.name, p.integrity]) !== undefined;

/** A package that a command or a list asks for, and what comes along with it. */
interface New extends Installed {
  more: string[];
}
/**
 * What would really be put in and was not here before, by the packages that the command or a list asks for: each with its
 * manager, its own name and its version. What comes along belongs to the one that brings it, so a package that is here
 * already stands there too when it brings something new.
 */
export function newIn(packages: readonly ApprovedPackage[]): New[] {
  const all = new Map<string, New>();
  for (const { manager, name, version, along } of packages) {
    const own = `${name} ${version}`;
    const asked = along ?? own;
    const cut = asked.lastIndexOf(' ');
    const one = all.get(`${manager} ${asked}`) ?? {
      ...{ manager, name: asked.slice(0, cut), version: asked.slice(cut + 1), more: [] },
    };
    if (along !== undefined) one.more.push(own);
    all.set(`${manager} ${asked}`, one);
  }
  return [...all.values()];
}
/** The same for the card: `npm left 1.0.0 with low 1.1.0`. */
export const lineOf = ({ manager, name, version, more }: New): string =>
  `${manager} ${name} ${version}${more.length === 0 ? '' : ` with ${more.join(', ')}`}`;

/** What this command would bring, frozen for the card: every package with its version, its digest and its day. */
export async function comingWith(
  o: { parts: FileParts; parse: ShellParser; fetcher: PackageFetcher; developer: string | null },
  plan: JobPlan,
  ctx: ToolContext,
): Promise<Coming> {
  const wanted = await wantedBy(o.parts, o.parse, plan, ctx);
  if (wanted.length === 0) throw cannot('the list names no package', 'invalid_argument');
  const store = o.parts.store();
  return await o.fetcher.resolve(wanted, {
    ...{ signal: ctx.signal, runId: ctx.runId, python: pythonHere(o.developer) },
    has: (p) => store.readTx((r) => hadBefore(r, ctx.bot, p)),
  });
}

/** What a job needs besides the files to install them: where they lie, and that nobody is asked for more. */
export interface Installing {
  readRoots: string[];
  startRoots: string[];
  env: Record<string, string>;
}

/** Fetches what stands in the approved action and lays it beside the job, which can read it and nothing more. */
export async function bring(
  fetcher: PackageFetcher,
  approved: readonly ApprovedPackage[],
  jobFolder: string,
  ctx: ToolContext,
): Promise<Installing> {
  const [folder, programs] = [join(jobFolder, 'packages'), join(jobFolder, 'programs')];
  await fetcher.fetch(approved, folder, { signal: ctx.signal, runId: ctx.runId });
  mkdirSync(programs, { mode: 0o700 });
  const program = `npm-install${extname(NPM)}`;
  copyFileSync(NPM, join(programs, program));
  writeFileSync(
    join(programs, 'npm'),
    `#!/bin/bash\nexec node "$XINU_PROGRAMS/${basename(program)}" "$@"\n`,
    { mode: 0o500 },
  );
  return {
    ...{ readRoots: [folder, programs], startRoots: [programs] },
    env: {
      ...{ XINU_PACKAGES: folder, XINU_PROGRAMS: programs },
      ...{ PIP_NO_INDEX: '1', PIP_FIND_LINKS: join(folder, 'pip'), PIP_ONLY_BINARY: ':all:' },
      ...{ PIP_NO_CACHE_DIR: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PIP_CONFIG_FILE: '/dev/null' },
    },
  };
}

/** The list as it stands in the approved action. */
export function approvedIn(target: { downloads?: unknown }): ApprovedPackage[] {
  return Array.isArray(target.downloads) ? (target.downloads as ApprovedPackage[]) : [];
}
