import type { Word } from './parse.ts';

/**
 * The commands that only read (rule 15). This file is data and is reviewed as a whole. An option that does not stand
 * here makes a command an ordinary job in the workspace, which is stricter in one thing only: it does not run beside
 * others. What really keeps a reading job from writing is its sandbox, which gives it no folder to write in.
 */
interface Rule {
  /** The letters of short options, alone, together and with a number behind them. */
  short?: string;
  long?: readonly string[];
  /** Options of one dash and a whole word, as `find` has them. */
  words?: readonly string[];
  /** The words that are no options. */
  operands?: (words: readonly Word[]) => boolean;
}

export const READ_ONLY: Readonly<Record<string, Rule>> = {
  ls: { short: 'aAlhRrtSs1dFGinopTuUcCmkgLHP@' },
  cat: { short: 'benstuv' },
  head: { short: 'ncqv', long: ['lines', 'bytes'] },
  tail: { short: 'ncrqv', long: ['lines', 'bytes'] },
  wc: { short: 'clmwL' },
  file: { short: 'bLhiIkNnprsz', long: ['brief', 'mime', 'mime-type'] },
  stat: { short: 'FflLnqrsxt' },
  du: { short: 'AHLPacghkmnrstx d' },
  df: { short: 'abgHhIikmlnPTtY' },
  pwd: { short: 'LP' },
  cd: { short: 'LP' },
  echo: { short: 'neE' },
  printf: {},
  true: {},
  false: {},
  // A date without the sign is the time to set the clock to.
  date: { short: 'juRI', operands: (w) => w.every((x) => x.sure && x.text.startsWith('+')) },
  basename: { short: 'as' },
  dirname: {},
  realpath: { short: 'q' },
  diff: {
    short: 'abBcdeiNpqrstTuUwyCWx',
    long: ['brief', 'unified', 'recursive', 'ignore-all-space', 'ignore-blank-lines', 'side-by-side', 'stat'],
  },
  cmp: { short: 'lsbinz' },
  cut: { short: 'bcdfnsw' },
  tr: { short: 'Ccdsu' },
  // A second name is the file it writes.
  uniq: { short: 'cdufsiD', operands: (w) => w.length <= 1 },
  shasum: { short: 'abtcqsw', long: ['algorithm', 'check', 'binary', 'text'] },
  grep: {
    short: 'abABCcDdEeFfGHhIiJLlmnOopqRrSsUVvwxZz',
    long: [
      ...['include', 'exclude', 'exclude-dir', 'color', 'colour', 'count', 'ignore-case', 'line-number'],
      ...[
        'only-matching',
        'recursive',
        'regexp',
        'fixed-strings',
        'extended-regexp',
        'invert-match',
        'max-count',
      ],
      ...['files-with-matches', 'context', 'after-context', 'before-context', 'word-regexp', 'no-filename'],
    ],
  },
  sort: { short: 'bdfghiknMrRstuVzc', long: ['key', 'numeric-sort', 'reverse', 'unique', 'field-separator'] },
  find: {
    short: 'EHLPXdsx',
    words: [
      ...[
        'name',
        'iname',
        'path',
        'ipath',
        'type',
        'size',
        'mtime',
        'mmin',
        'ctime',
        'cmin',
        'atime',
        'amin',
      ],
      ...[
        'newer',
        'maxdepth',
        'mindepth',
        'depth',
        'empty',
        'print',
        'print0',
        'prune',
        'ls',
        'and',
        'or',
        'not',
      ],
      ...[
        'a',
        'o',
        'regex',
        'iregex',
        'perm',
        'user',
        'group',
        'links',
        'inum',
        'xdev',
        'mount',
        'true',
        'false',
      ],
    ],
  },
};
/** Of git, these: without another program that shows a difference, without a file to write and without `-c`. */
const GIT: Readonly<Record<string, Rule>> = {
  status: { short: 'sbuvz', long: ['short', 'branch', 'porcelain', 'untracked-files', 'ignored', 'long'] },
  log: {
    short: 'npiSGLE',
    long: [
      ...[
        'oneline',
        'graph',
        'all',
        'stat',
        'patch',
        'format',
        'pretty',
        'since',
        'until',
        'after',
        'before',
      ],
      ...['author', 'grep', 'max-count', 'name-only', 'name-status', 'decorate', 'follow', 'reverse', 'date'],
      ...['no-merges', 'merges', 'first-parent', 'abbrev-commit', 'shortstat', 'numstat', 'no-pager'],
    ],
  },
  diff: {
    short: 'UwbpsRMC',
    long: [
      'cached',
      'staged',
      'stat',
      'name-only',
      'name-status',
      'shortstat',
      'numstat',
      'word-diff',
      'check',
    ],
  },
  show: {
    short: 'spU',
    long: ['stat', 'name-only', 'name-status', 'format', 'pretty', 'oneline', 'no-patch'],
  },
  'rev-parse': {
    long: ['short', 'abbrev-ref', 'show-toplevel', 'verify', 'is-inside-work-tree', 'git-dir', 'symbolic'],
  },
  'ls-files': {
    short: 'comdtsz',
    long: ['cached', 'others', 'modified', 'deleted', 'exclude-standard', 'stage', 'full-name'],
  },
};

/** Whether this command is on the list, with options of the list alone. */
export function isReadOnly(words: readonly Word[]): boolean {
  const [name, ...rest] = words;
  if (name?.sure !== true) return false;
  if (name.text !== 'git')
    return Object.hasOwn(READ_ONLY, name.text) && fits(READ_ONLY[name.text] ?? {}, rest);
  const [verb, ...more] = rest[0]?.text === '--no-pager' ? rest.slice(1) : rest;
  return verb?.sure === true && Object.hasOwn(GIT, verb.text) && fits(GIT[verb.text] ?? {}, more);
}

function fits(rule: Rule, words: readonly Word[]): boolean {
  const operands: Word[] = [];
  let options = true;
  for (const w of words) {
    // A pattern of names may stay open; a variable could hold an option.
    if (!w.sure && w.text === '') return false;
    if (options && w.text === '--') options = false;
    else if (!options || !w.text.startsWith('-') || w.text === '-') operands.push(w);
    else if (!w.sure || !isListed(rule, w.text)) return false;
  }
  return rule.operands?.(operands) ?? true;
}

function isListed({ short = '', long = [], words = [] }: Rule, option: string): boolean {
  if (option.startsWith('--')) return long.includes(option.slice(2).replace(/=[^]*$/, ''));
  if (words.includes(option.slice(1))) return true;
  // A number, or the value of the last letter, may stand right behind it.
  if (/^-\d+$/.test(option)) return true;
  const letters = /^-([A-Za-z1@]+)[^A-Za-z]*$/.exec(option)?.[1];
  return letters !== undefined && [...letters].every((c) => short.includes(c));
}
