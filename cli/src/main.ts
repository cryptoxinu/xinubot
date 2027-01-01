import { parseArgs } from 'node:util';
import { versionLine } from '@xinu/daemon/build-info';
import { Client } from './client.ts';
import { agent } from './commands/agent.ts';
import { backupRun, backupStatus, backupVerify } from './commands/backup.ts';
import { answer, deny } from './commands/cards.ts';
import { chat } from './commands/chat.ts';
import { exportKey, exportOpen } from './commands/export.ts';
import { closeFolder, folders } from './commands/folders.ts';
import { lockOff } from './commands/lock.ts';
import { model } from './commands/model.ts';
import { pair } from './commands/pair.ts';
import { inspect, restoreStatus, restoreTest } from './commands/restore.ts';
import { runtime } from './commands/runtime.ts';
import { importBot, importPreview, share } from './commands/share.ts';
import {
  cancel,
  devices,
  diagnose,
  pause,
  revoke,
  stop,
  stopWork,
  usage as costs,
} from './commands/system.ts';
import { inbox, newThread, read, send, threads } from './commands/talk.ts';
import { Failure, failed, usage } from './failure.ts';
import { Output } from './io.ts';
import { KeyFile } from './keys.ts';

interface Named {
  name?: string;
  space?: string;
}
interface Command {
  /** The names of its arguments, each of which must be given. */
  args: string[];
  /** One more, which can be left out. */
  optional?: string;
  does: string;
  /** Takes `--op`. */
  changes?: true;
  /** Takes `--name` and `--space`. */
  names?: true;
  run(c: Client, out: Output, a: string[], op?: string, named?: Named): Promise<void>;
}

const COMMANDS: Record<string, Command> = {
  threads: { args: [], does: 'list the threads', run: (c, out) => threads(c, out) },
  new: {
    ...{ args: ['bot', 'space'], does: 'begin a thread', changes: true },
    run: (c, out, [bot = '', space = ''], op) => newThread(c, out, bot, space, op),
  },
  read: { args: ['thread'], does: 'print its messages', run: (c, out, [id = '']) => read(c, out, id) },
  chat: {
    ...{ args: ['thread'], does: 'talk. Ctrl-C cancels the run' },
    run: (c, out, [id = '']) => chat(c, out, id),
  },
  send: {
    ...{ args: ['thread'], does: 'send stdin as one message', changes: true },
    run: (c, out, [id = ''], op) => send(c, out, id, op),
  },
  inbox: { args: [], does: 'what waits for you', run: (c, out) => inbox(c, out) },
  answer: {
    ...{ args: ['card'], does: 'answer a question or a notice with stdin', changes: true },
    run: (c, out, [id = ''], op) => answer(c, out, id, op),
  },
  deny: {
    ...{ args: ['action'], does: 'say no to an action', changes: true },
    run: (c, out, [id = ''], op) => deny(c, out, id, op),
  },
  cancel: {
    ...{ args: ['run'], does: 'stop one run', changes: true },
    run: (c, out, [id = ''], op) => cancel(c, out, id, op),
  },
  pause: { args: [], does: 'pause everything', changes: true, run: (c, out, _, op) => pause(c, out, op) },
  devices: { args: [], does: 'list the devices', run: (c, out) => devices(c, out) },
  revoke: {
    ...{ args: ['device'], does: 'end the trust in a device', changes: true },
    run: (c, out, [id = ''], op) => revoke(c, out, id, op),
  },
  'devices stop': {
    ...{ args: ['device'], does: 'stop what a removed device began', changes: true },
    run: (c, out, [id = ''], op) => stopWork(c, out, id, op),
  },
  folders: {
    args: [],
    does: 'list the folders of this Mac that bots may use',
    run: (c, out) => folders(c, out),
  },
  'folders close': {
    ...{ args: ['folder'], does: 'take a folder back, also from what is at work in it', changes: true },
    run: (c, out, [id = ''], op) => closeFolder(c, out, id, op),
  },
  model: {
    ...{ args: [], optional: 'thread', does: 'which model answers, why, and what is left' },
    run: (c, out, [id]) => model(c, out, id),
  },
  agent: {
    ...{
      args: ['bot'],
      optional: 'change',
      does: 'which agent a bot works with, or keep it to one of your plans. efficient and full: how sparing it is',
      changes: true,
    },
    run: (c, out, [bot = '', change], op) => agent(c, out, bot, change, op),
  },
  runtime: {
    ...{
      args: ['action'],
      optional: 'runtime',
      does: 'status, or install, login and logout with claude, codex or antigravity: the plans that you pay',
    },
    run: (c, out, [action = '', which]) => runtime(c, out, action, which),
  },
  share: {
    ...{ args: ['bot'], does: 'print a link that gives this bot to somebody else, and say what stays here' },
    run: (c, out, [bot = '']) => share(c, out, bot),
  },
  'import preview': {
    ...{ args: [], optional: 'link', does: 'show the bot of a link, or of a link or a file on stdin' },
    run: (c, out, [link]) => importPreview(c, out, link),
  },
  import: {
    ...{ args: [], optional: 'link', does: 'the same, and ask for it. You sign it in the app' },
    ...{ changes: true, names: true },
    run: (c, out, [link], op, named = {}) => importBot(c, out, link, named, op),
  },
  usage: { args: [], does: 'what it has cost', run: (c, out) => costs(c, out) },
  'backup status': { args: [], does: 'whether the backups are good', run: (c, out) => backupStatus(c, out) },
  'backup run': {
    ...{ args: [], does: 'make a backup now', changes: true },
    run: (c, out, _, op) => backupRun(c, out, op),
  },
  'backup verify': {
    ...{ args: [], optional: 'set', does: 'check that a backup is whole' },
    run: (c, out, [set]) => backupVerify(c, out, set),
  },
  'restore test': {
    args: [],
    does: 'restore the newest backup into a copy',
    run: (c, out) => restoreTest(c, out),
  },
  'restore status': { args: [], does: 'where a restore stands', run: (c, out) => restoreStatus(c, out) },
  diagnose: { args: [], does: 'health, devices, link and audit log', run: (c, out) => diagnose(c, out) },
};

/** What needs no daemon that answers. */
const LOCAL: Record<string, Pick<Command, 'args' | 'does'> & { run(out: Output, a: string[]): unknown }> = {
  'restore inspect': {
    ...{ args: ['folder'], does: 'what lies in a folder of backups. It needs no key' },
    run: (out, [folder = '']) => inspect(out, folder),
  },
  'export open': {
    ...{ args: ['file', 'folder'], does: 'open an export into a new folder. It asks for the key' },
    run: (out, [file = '', folder = '']) => exportOpen(out, file, folder),
  },
  'export key': {
    ...{ args: [], does: 'print the key of an export in the form of the program age' },
    run: (out) => exportKey(out),
  },
  'lock off': {
    ...{ args: [], does: 'switch the lock of your apps off, when none of them lets you in' },
    run: (out) => {
      lockOff(out);
    },
  },
};

/** The command as it is typed. */
const form = (name: string, { args, optional }: Pick<Command, 'args' | 'optional'>): string =>
  [name, ...args.map((a) => `<${a}>`), ...(optional === undefined ? [] : [`[${optional}]`])].join(' ');

/** What needs the approval key, which a command line never has. */
const APP_ONLY = ['approve', 'resume', 'policy'];

function help(): string {
  const rows = [
    ['pair', 'pair this command line. The text of the code comes on stdin'],
    ...Object.entries(COMMANDS).map(([name, c]) => [form(name, c), c.does]),
    ...Object.entries(LOCAL).map(([name, c]) => [form(name, c), c.does]),
    ['stop', 'end Xinu Bot on this Mac, also when it does not answer'],
  ];
  return [
    'xinu <command> [--json]',
    '',
    ...rows.map(([name = '', does = '']) => `  ${name.padEnd(24)} ${does}`),
    '',
    '  --json       one JSON object on each line',
    '  --name <name>, --space <space>   for import: what the bot is called here, and where it works',
    '  --op <id>    the id of a change. The same id again gives the first answer and changes nothing',
    '',
    'To approve, to resume or to change the policy, use the app.',
  ].join('\n');
}

async function main(argv: string[], out: (json: boolean) => Output): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        ...{ json: { type: 'boolean' }, version: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
        ...{ op: { type: 'string' }, name: { type: 'string' }, space: { type: 'string' } },
      },
      allowPositionals: true,
    });
  } catch (e) {
    throw usage((e as Error).message);
  }
  const { values, positionals } = parsed;
  const [first, second, ...others] = positionals;
  const twoWords = `${first} ${second}`;
  const isTwo = Object.hasOwn(COMMANDS, twoWords) || Object.hasOwn(LOCAL, twoWords);
  const name = isTwo ? twoWords : first;
  const args = isTwo ? others : positionals.slice(1);
  const o = out(values.json === true);
  if (values.version === true) return o.put({ version: versionLine('xinu') }, versionLine('xinu'));
  if (values.help === true) return o.put({ help: help() }, help());
  if (name === undefined) throw usage('give a command. See xinu --help');
  if (APP_ONLY.includes(name)) throw failed('use the app');

  const named: Named = {
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values.space === undefined ? {} : { space: values.space }),
  };
  if (Object.keys(named).length > 0 && (!Object.hasOwn(COMMANDS, name) || COMMANDS[name]?.names !== true))
    throw usage(`xinu ${name} takes no --name and no --space`);

  const local = Object.hasOwn(LOCAL, name) ? LOCAL[name] : undefined;
  if (local !== undefined) {
    if (args.length !== local.args.length || values.op !== undefined)
      throw usage(`xinu ${form(name, local)}`);
    await local.run(o, args);
    return;
  }
  const file = new KeyFile();
  const plainCommand = name === 'pair' ? () => pair(o, file) : name === 'stop' ? () => stop(o) : null;
  if (plainCommand !== null) {
    if (args.length > 0 || values.op !== undefined) throw usage(`xinu ${name} takes no argument`);
    return plainCommand();
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) throw usage(`there is no command ${name}. See xinu --help`);
  const most = command.args.length + (command.optional === undefined ? 0 : 1);
  if (args.length < command.args.length || args.length > most) throw usage(`xinu ${form(name, command)}`);
  if (values.op !== undefined && command.changes !== true) throw usage(`xinu ${name} takes no --op`);
  const client = new Client(file.read(), (p) => (p === null ? file.remove() : file.write(p)));
  try {
    await command.run(client, o, args, values.op, named);
  } finally {
    client.close();
  }
}

let output = new Output(process.argv.includes('--json'));
try {
  await main(process.argv.slice(2), (json) => (output = new Output(json)));
} catch (e) {
  // An error that is not ours could hold a key or a text, so only its kind is told.
  const f =
    e instanceof Failure ? e : failed(`something went wrong: ${e instanceof Error ? e.name : 'unknown'}`);
  if (output.json) {
    const error = {
      message: f.message,
      ...(f.code === undefined ? {} : { code: f.code, details: f.details }),
    };
    output.line(JSON.stringify({ error }));
  } else {
    const by = f.details['resolvedBy'];
    console.error(`xinu: ${f.message}${typeof by === 'string' ? `, by ${by}` : ''}`);
  }
  process.exitCode = f.exit;
}
// Stdin can still be open, as after a pairing at a terminal.
process.stdin.destroy();
