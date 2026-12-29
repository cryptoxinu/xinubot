import { basename, extname, isAbsolute } from 'node:path';
import { under } from './directories.ts';
import { type PackageRef, packagesOf } from './packages.ts';
import type { ParsedCommand, ShellParser, SimpleCommand, Word } from './parse.ts';
import { isReadOnly } from './read-only-list.ts';

/**
 * What a command is, before it runs. Every job runs in the sandbox, so a class never decides what a job can reach; it
 * decides whether the owner is asked (R-154, R-155) and whether it may run beside others.
 *
 * `read_only`: it only reads, and its sandbox gives it nothing to write in. `workspace`: it writes in the workspace at
 * most. `install`: it brings in packages, which the owner is asked about by name. `refuse`: it is never run.
 */
export type CommandClass = 'read_only' | 'workspace' | 'install' | 'refuse';
export interface CommandReport {
  class: CommandClass;
  /** Why it is refused, for the model. */
  reason: string;
  /** Of one simple command whose every word is known; a grant can name only such a one (rule 16). */
  argv: string[] | null;
  packages: PackageRef[];
  /** The files it starts, hands to an interpreter or builds with, as they stand in the command (rule 18). */
  starts: string[];
  /** It could start a file that nobody can name before it runs, so it may not even read an untrusted one. */
  opaque: boolean;
}

/** Commands that ask for rights that no job has. */
const MORE_RIGHTS = new Set(['sudo', 'su', 'doas', 'login', 'pkexec']);
/** Programs that start the command behind them, with their options that take a value. */
const WRAPPERS: Readonly<Record<string, string>> = {
  ...{ env: 'uPC', command: '', builtin: '', exec: 'a', nohup: '', time: 'o', nice: 'n', coproc: '' },
  ...{ caffeinate: 'tw', xargs: 'EIJLnPRs', stdbuf: 'ioe', arch: '', setsid: '', script: '', timeout: 'ks' },
};
const SHELLS = /^(?:ba|z|da|k|c|tc|fi|r?ba)?sh$/;

interface Interpreter {
  name: RegExp;
  /** Options with the program itself behind them. */
  text: readonly string[];
  /** Options that name a file which runs too. */
  file?: readonly string[];
  /** Options with any other value. */
  value?: readonly string[];
  /** The verb before the file. */
  verb?: string;
}
const INTERPRETERS: readonly Interpreter[] = [
  { name: SHELLS, text: ['-c'], file: ['--rcfile', '--init-file'], value: ['-o', '-O', '+o', '+O'] },
  { name: /^(?:python|pypy)[\d.]*$/, text: ['-c', '-m'], value: ['-W', '-X', '-Q'] },
  {
    ...{ name: /^node(?:js)?$/, text: ['-e', '--eval', '-p', '--print', '-pe'] },
    file: ['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file'],
  },
  { name: /^(?:deno|bun)$/, text: ['-e', '--eval'], verb: 'run', file: ['-r', '--preload'] },
  { name: /^perl[\d.]*$/, text: ['-e', '-E'], value: ['-I'] },
  { name: /^ruby[\d.]*$/, text: ['-e'], file: ['-r'], value: ['-I', '-C'] },
  { name: /^php[\d.]*$/, text: ['-r'], file: ['-f'], value: ['-d', '-c'] },
  { name: /^(?:osascript|osacompile)$/, text: ['-e'], value: ['-l', '-o'] },
  { name: /^[gmn]?awk$/, text: [], file: ['-f', '--file'], value: ['-F', '-v'] },
  {
    name: /^(?:lua|tclsh|wish|rscript|expect|swift|bc|dc|m4|jq|sed)$/,
    text: ['-e'],
    file: ['-f', '--from-file'],
  },
];
/** Of these the first word is the program itself and not a file. */
const TEXT_FIRST = /^(?:[gmn]?awk|jq|sed)$/;

/** Programs that do what a file in their folder says. */
const BUILDS: Readonly<Record<string, readonly string[]>> = {
  make: ['Makefile', 'makefile', 'GNUmakefile'],
  gmake: ['Makefile', 'makefile', 'GNUmakefile'],
  npm: ['package.json', '.npmrc'],
  pnpm: ['package.json', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs'],
  yarn: ['package.json', '.yarnrc', '.yarnrc.yml'],
  bun: ['package.json', 'bunfig.toml'],
  cargo: ['Cargo.toml', 'build.rs', '.cargo/config.toml'],
  swift: ['Package.swift'],
  xcodebuild: ['project.pbxproj'],
  go: ['go.mod'],
  cmake: ['CMakeLists.txt'],
  ninja: ['build.ninja'],
  gradle: ['build.gradle', 'build.gradle.kts', 'settings.gradle'],
  mvn: ['pom.xml'],
  ant: ['build.xml'],
  rake: ['Rakefile'],
  bundle: ['Gemfile'],
  just: ['justfile'],
  pytest: ['conftest.py', 'pytest.ini', 'pyproject.toml'],
  tox: ['tox.ini'],
  pip: ['setup.py', 'pyproject.toml'],
  git: ['.git/config', '.gitmodules', '.gitattributes'],
};
const BUILD_FILE = [
  '-f',
  '--file',
  '--makefile',
  '-C',
  '--directory',
  '--manifest-path',
  '--prefix',
  '--dir',
];

const MAX_DEPTH = 4;

export interface ScriptStart {
  name: string;
  cwd: string | null;
}

export function classify(
  command: string,
  parse: ShellParser,
  track?: { cwd: string | null; starts: ScriptStart[] },
): CommandReport {
  const found = new Findings(parse, track);
  const parsed = found.read(command, 0);
  const report = { reason: '', packages: found.packages, starts: [...found.starts], opaque: found.opaque };
  const [only] = parsed.commands;
  const argv =
    parsed.single && !parsed.unread && only?.words.every((w) => w.sure) === true
      ? only.words.map((w) => w.text)
      : null;
  if (found.refused !== null)
    return {
      ...{ ...report, class: 'refuse', argv },
      reason: `${found.refused} is never run: a command has no more rights than its sandbox gives. Do it without.`,
    };
  if (found.packages.length > 0) return { ...report, class: 'install', argv };
  const reads =
    parsed.plain &&
    !parsed.unread &&
    parsed.commands.length > 0 &&
    parsed.commands.every((c) => isReadOnly(c.words));
  return { ...report, class: reads ? 'read_only' : 'workspace', argv };
}

class Findings {
  readonly packages: PackageRef[] = [];
  readonly starts = new Set<string>();
  refused: string | null = null;
  opaque = false;
  readonly #parse: ShellParser;

  #cwd: string | null;
  readonly #located: ScriptStart[] | undefined;

  constructor(parse: ShellParser, track?: { cwd: string | null; starts: ScriptStart[] }) {
    this.#parse = parse;
    this.#cwd = track === undefined ? '.' : track.cwd;
    this.#located = track?.starts;
  }

  #file(name: string): void {
    this.starts.add(name);
    if (this.#cwd === null && !isAbsolute(name)) this.opaque = true;
    this.#located?.push({ name, cwd: this.#cwd });
  }

  read(text: string, depth: number): ParsedCommand {
    const parsed = this.#parse(text);
    if (parsed.unread || depth > MAX_DEPTH) this.opaque = true;
    const base = this.#cwd;
    if (depth <= MAX_DEPTH)
      for (const c of parsed.commands) {
        this.#cwd = c.directory === null ? null : under(base, c.directory ?? '.');
        this.#command(c, depth);
      }
    this.#cwd = base;
    return parsed;
  }

  #command({ words, input }: SimpleCommand, depth: number): void {
    const [first, ...args] = words;
    if (first === undefined) return;
    if (!first.sure) {
      this.opaque = true;
      return;
    }
    // The disk ignores case, so `SUDO` is `sudo` too.
    const name = basename(first.text).toLowerCase();
    if (first.text.includes('/')) this.#file(first.text);
    if (MORE_RIGHTS.has(name)) this.refused ??= name;
    if (Object.hasOwn(WRAPPERS, name)) return this.#wrapped(name, args, input, depth);
    if (name === 'eval') return this.#text(args, depth);
    if (name === 'source' || name === '.') return this.#start(args[0]);
    if (name === 'find') this.#findExec(args, depth);
    this.packages.push(...packagesOf(name, args));
    this.#builds(name, args);
    const by = INTERPRETERS.find((i) => i.name.test(name));
    if (by !== undefined) this.#interpreter(name, by, args, input, depth);
  }

  #start(w: Word | undefined): void {
    if (w === undefined) return;
    if (w.sure) this.#file(w.text);
    else this.opaque = true;
  }

  /** Text that a shell runs. What is not written out could be anything. */
  #text(words: readonly Word[], depth: number): void {
    if (words.every((w) => w.sure)) this.read(words.map((w) => w.text).join(' '), depth + 1);
    else this.opaque = true;
  }

  #wrapped(name: string, args: readonly Word[], input: SimpleCommand['input'], depth: number): void {
    const values = WRAPPERS[name] ?? '';
    let at = 0;
    for (; at < args.length; at++) {
      const { text } = args[at] ?? { text: '' };
      // `env -S` takes a whole command in one word.
      if (name === 'env' && /^-[a-z]*S|^--split-string/.test(text)) this.opaque = true;
      if (name === 'env' && /^\w+=/.test(text)) continue;
      // `timeout` has its time before the command.
      if (name === 'timeout' && /^[\d.]+[smhd]?$/.test(text)) continue;
      if (!text.startsWith('-')) break;
      if (/^-[A-Za-z]$/.test(text) && values.includes(text.slice(1))) at++;
    }
    const words = args.slice(at);
    if (words.length === 0) return;
    // It adds words that only the pipe knows.
    if (name === 'xargs') words.push({ text: '', sure: false });
    this.#command({ words: [...words], input: name === 'xargs' ? null : input }, depth);
  }

  #findExec(args: readonly Word[], depth: number): void {
    for (const [at, w] of args.entries()) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(w.text)) continue;
      const end = args.findIndex((x, n) => n > at && (x.text === ';' || x.text === '+'));
      const words = args.slice(at + 1, end < 0 ? undefined : end);
      this.#command(
        { words: words.map((x) => (x.text.includes('{}') ? { text: '', sure: false } : x)), input: null },
        depth,
      );
    }
  }

  #builds(name: string, args: readonly Word[]): void {
    const files = BUILDS[/^pip[\d.]*$/.test(name) ? 'pip' : name];
    if (files === undefined || !Object.hasOwn(BUILDS, /^pip[\d.]*$/.test(name) ? 'pip' : name)) return;
    const folders = ['.'];
    for (const [at, w] of args.entries()) {
      const [option = '', value] = w.text.split('=', 2);
      if (!BUILD_FILE.includes(option)) continue;
      const given = value === undefined ? args[at + 1] : { text: value, sure: w.sure };
      if (given?.sure !== true) this.opaque ||= given !== undefined;
      else if (/^(?:-C|--dir(?:ectory)?|--prefix)$/.test(option)) folders.push(given.text);
      else this.#file(given.text);
    }
    for (const folder of folders)
      for (const file of files) this.#file(folder === '.' ? file : `${folder}/${file}`);
  }

  #interpreter(
    name: string,
    by: Interpreter,
    given: readonly Word[],
    input: SimpleCommand['input'],
    depth: number,
  ): void {
    const isShell = SHELLS.test(name);
    const args = by.verb !== undefined && given[0]?.text === by.verb ? given.slice(1) : given;
    for (let at = 0; at < args.length; at++) {
      const w = args[at] ?? { text: '', sure: false };
      const [option = '', value] = w.text.split('=', 2);
      if (!w.sure && w.text === '') return this.#start(w);
      if (w.text === '-') break;
      if (!/^[-+]./.test(w.text)) {
        if (TEXT_FIRST.test(name)) return;
        return this.#start(w);
      }
      if (by.file?.includes(option) === true) {
        this.#start(value === undefined ? args[++at] : { text: value, sure: w.sure });
        if (TEXT_FIRST.test(name)) return;
      } else if (by.text.includes(option) || (isShell && /^-[a-z]*c$/.test(option))) {
        const text = args[at + 1];
        if (isShell && text !== undefined) this.#text([text], depth);
        else if (/^-m$/.test(option)) this.#module(args.slice(at + 1));
        return;
      } else if (by.value?.includes(option) === true) at++;
    }
    if (TEXT_FIRST.test(name)) return;
    // No file: it runs what it is given.
    if (input?.from === 'pipe') this.opaque = true;
    else if (input?.from === 'file') this.#start(input.path);
    else if (input?.from === 'text' && isShell) this.#text([input.text], depth);
  }

  /** `python -m pip` is `pip`. */
  #module(words: readonly Word[]): void {
    const [module, ...args] = words;
    if (module?.sure !== true) return;
    this.packages.push(...packagesOf(module.text, args));
    this.#builds(module.text, args);
    // A module of the folder itself has the name of its file.
    if (extname(module.text) === '') this.#file(`${module.text.replaceAll('.', '/')}.py`);
  }
}
