import type { CommandPlace } from '@xinu/proto';
import type { Commands } from '../../tools/shell/tool.ts';
import type { ToolContext } from '../../tools/types.ts';
import type { Sink } from '../use/give.ts';

export interface CommandArgs {
  command: string;
  cwd?: string;
  folders?: string[];
  timeoutSeconds?: number;
}

/** The whole command is the place: "Always" covers these very words, started there, with these folders, and no others. */
export const commandPlace = (
  commands: Pick<Commands, 'wordsOf'>,
  { command, cwd, folders = [] }: CommandArgs,
): CommandPlace => ({
  ...{ kind: 'command', prefix: commands.wordsOf(command) },
  ...(cwd === undefined ? {} : { cwd }),
  ...(folders.length === 0 ? {} : { folders: [...new Set(folders)].sort() }),
});

export const commandText = ({ command, cwd, folders }: CommandArgs, standIn: string): string =>
  [
    command,
    `It reads ${standIn} from its standard input`,
    ...(cwd === undefined ? [] : [`It starts in ${cwd}`]),
    ...(folders === undefined ? [] : [`It may read the folders ${folders.join(', ')}`]),
  ].join('\n');

/** Its standard input, and nothing else: an argument or a variable could be read by others on this Mac (rule 28). */
export const commandSink =
  (commands: Commands, args: CommandArgs, ctx: ToolContext): Sink =>
  (value, begins) =>
    commands.run(args, { value, begins }, ctx);
