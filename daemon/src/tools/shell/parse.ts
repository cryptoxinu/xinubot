import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Language, type Node, Parser } from 'web-tree-sitter';
import { Directories } from './directories.ts';

/** One word of a command. `sure`: it is exactly `text` when the command runs. A variable that nobody can know is ''. */
export interface Word {
  text: string;
  sure: boolean;
}
/** Where a program gets its standard input from. `text`: written out in the command itself. */
export type Input = { from: 'pipe' } | { from: 'file'; path: Word } | { from: 'text'; text: Word };
export interface SimpleCommand {
  words: Word[];
  input: Input | null;
  /** Relative to the beginning of this shell. Omitted when unchanged. */
  directory?: string | null;
}
export interface ParsedCommand {
  /** Every simple command in it, also those inside loops, functions and substitutions. */
  commands: SimpleCommand[];
  /** Commands, pipes and sequences alone: no assignment, no loop, and no file that is written. */
  plain: boolean;
  /** One simple command and nothing around it. */
  single: boolean;
  /** Not all of it could be read, so nobody can say what it starts. */
  unread: boolean;
}
export type ShellParser = (text: string) => ParsedCommand;

const GRAMMAR = 'tree-sitter-bash.wasm';
const ENGINE = 'web-tree-sitter.wasm';
/** The bundler copies both beside the bundle; before that they lie in their packages. */
function shipped(name: string, inPackage: string): string {
  const beside = join(import.meta.dirname, name);
  return existsSync(beside) ? beside : createRequire(import.meta.url).resolve(inPackage);
}

/** Reads commands with the grammar of bash and never with patterns (rule 14). */
export async function shellParser(): Promise<ShellParser> {
  await Parser.init({ locateFile: () => shipped(ENGINE, 'web-tree-sitter/web-tree-sitter.wasm') });
  const grammar = await Language.load(shipped(GRAMMAR, `tree-sitter-bash/${GRAMMAR}`));
  return (text) => {
    const parser = new Parser();
    parser.setLanguage(grammar);
    const tree = parser.parse(text);
    try {
      return tree === null ? { ...NOTHING, unread: true } : read(tree.rootNode, text);
    } finally {
      tree?.delete();
      parser.delete();
    }
  };
}
const NOTHING: ParsedCommand = { commands: [], plain: false, single: false, unread: false };

const PLAIN = new Set(['program', 'list', 'pipeline', 'command', 'negated_command', 'redirected_statement']);
/** Bash joins these two lines into one word, and the grammar sees two. */
const JOINED = /\S\\\n\S/;
const NO_FILE = '/dev/null';

function read(root: Node, text: string): ParsedCommand {
  const out: ParsedCommand = {
    ...{ commands: [], plain: true, single: false },
    unread: root.hasError || JOINED.test(text),
  };
  let folders = new Directories();
  const apart = (run: () => void): void => {
    const parent = folders;
    folders = parent.copy();
    run();
    folders = parent;
  };
  const visit = (node: Node, input: Input | null): void => {
    if (node.type === 'comment') return;
    if (node.type === 'subshell') {
      out.plain = false;
      return apart(() => {
        for (const child of node.namedChildren) visit(child, input);
      });
    }
    if (node.type === 'pipeline') {
      const [first, ...rest] = node.namedChildren;
      if (first !== undefined) apart(() => visit(first, input));
      for (const n of rest) apart(() => visit(n, { from: 'pipe' }));
      return;
    }
    if (node.type === 'redirected_statement') {
      const redirects = node.childrenForFieldName('redirect');
      const inner = redirects.reduce((before, r) => inputOf(r) ?? before, input);
      for (const r of redirects) redirect(r);
      const body = node.childForFieldName('body');
      if (body !== null) visit(body, inner);
      return;
    }
    if (node.type === 'command') return command(node, input);
    if (!PLAIN.has(node.type)) out.plain = false;
    for (const child of node.namedChildren) visit(child, input);
  };
  const redirect = (r: Node): void => {
    if (r.type === 'file_redirect' && !harmless(r)) out.plain = false;
    // `cat <<E | sh`: the grammar hangs the rest of the pipe on the text.
    for (const n of r.namedChildren) if (n.type !== 'word') visitInside(n, { from: 'pipe' });
  };
  /** Commands in the middle of a word, a text or a redirect. */
  const visitInside = (node: Node, input: Input | null): void => {
    if (node.type === 'pipeline' || node.type === 'command') {
      if (node.type === 'command') return command(node, input);
      for (const n of node.namedChildren) visit(n, input);
      return;
    }
    if (/^(command|process)_substitution$/.test(node.type))
      apart(() => {
        for (const n of node.namedChildren) visit(n, null);
      });
    else for (const n of node.namedChildren) visitInside(n, input);
  };
  const command = (node: Node, given: Input | null): void => {
    const words: Word[] = [];
    let input = given;
    for (const n of node.namedChildren) {
      if (n.type === 'variable_assignment') out.plain = false;
      if (n.type.endsWith('_redirect')) {
        input = inputOf(n) ?? input;
        redirect(n);
        continue;
      }
      if (n.type !== 'variable_assignment') words.push(wordOf(n.type === 'command_name' ? n.child(0) : n));
      visitInside(n, null);
    }
    if (words.length > 0) {
      out.commands.push({ words, input, ...(folders.here === '.' ? {} : { directory: folders.here }) });
      folders.after(words, () => conditional(node));
    }
  };
  visit(root, null);
  const [only, ...more] = root.namedChildren;
  out.single =
    out.plain &&
    more.length === 0 &&
    only?.type === 'command' &&
    !only.namedChildren.some((n) => n.type.endsWith('_redirect')) &&
    out.commands.length === 1 &&
    !/&\s*$/.test(text);
  return out;
}

/** A move on the right of && or ||, or in a conditional body, need not happen at all. */
function conditional(command: Node): boolean {
  let child = command;
  for (let n = child.parent; n !== null; n = n.parent) {
    if (n.type === 'list' && n.firstNamedChild?.id !== child.id) return true;
    if (
      ['if_statement', 'case_statement', 'while_statement', 'for_statement', 'function_definition'].includes(
        n.type,
      )
    )
      return true;
    if (n.type === 'subshell' || n.type === 'command_substitution') break;
    child = n;
  }
  return false;
}

/** A redirect that writes no file: into nothing, or into another open output. */
function harmless(r: Node): boolean {
  const sign = r.children.find((c) => !c.isNamed)?.type ?? '';
  const to = r.childForFieldName('destination');
  if (sign === '<') return true;
  const into = to === null ? null : wordOf(to);
  return into?.sure === true && (into.text === NO_FILE || (sign === '>&' && /^\d$/.test(into.text)));
}

function inputOf(r: Node): Input | null {
  switch (r.type) {
    case 'herestring_redirect': {
      const text = r.namedChildren[0];
      return text === undefined ? null : { from: 'text', text: wordOf(text) };
    }
    case 'heredoc_redirect': {
      const body = r.namedChildren.find((n) => n.type === 'heredoc_body');
      const known = body !== undefined && !body.namedChildren.some((n) => n.type !== 'heredoc_content');
      return { from: 'text', text: { text: known ? body.text : '', sure: known } };
    }
    case 'file_redirect': {
      const to = r.childForFieldName('destination');
      const reads = r.children.some((c) => c.type === '<');
      return reads && to !== null ? { from: 'file', path: wordOf(to) } : null;
    }
    default:
      return null;
  }
}

const UNKNOWN: Word = { text: '', sure: false };

/** What bash makes of a word, as far as it can be known without running anything. */
function wordOf(n: Node | null): Word {
  if (n === null) return UNKNOWN;
  switch (n.type) {
    case 'word':
    case 'number': {
      const text = n.text.replaceAll(/\\(\n|[^])/g, (_, c: string) => (c === '\n' ? '' : c));
      // A name that bash completes: patterns, lists in braces and a home.
      return { text, sure: !/^~|(?<!\\)[*?[\]{}]/.test(n.text) };
    }
    case 'raw_string':
      return { text: n.text.slice(1, -1), sure: true };
    case 'string': {
      if (n.namedChildren.some((c) => c.type !== 'string_content')) return UNKNOWN;
      return {
        text: n.text
          .slice(1, -1)
          .replaceAll(/\\([$`"\\])/g, '$1')
          .replaceAll('\\\n', ''),
        sure: true,
      };
    }
    case 'concatenation': {
      const parts = n.namedChildren.map(wordOf);
      // `a{1,2}` comes in pieces with the signs between them left out.
      if (parts.some((p) => !p.sure) || n.children.some((c) => !c.isNamed)) return { text: '', sure: false };
      return { text: parts.map((p) => p.text).join(''), sure: true };
    }
    default:
      return UNKNOWN;
  }
}
