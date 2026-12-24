import { registerModelCard } from '../../../daemon/src/model-control/for-bots.ts';
import { askOwnerTool } from '../../../daemon/src/tools/cards/ask-owner.ts';
import { registerOwnKinds } from '../../../daemon/src/tools/cards/own-kinds.ts';
import { sendCardTool } from '../../../daemon/src/tools/cards/send-card.ts';
import { toolCall } from '../../../daemon/src/tools/call.ts';
import { filesWriteTool } from '../../../daemon/src/tools/files/files-write.ts';
import { filesTool } from '../../../daemon/src/tools/files/files.ts';
import { Tools } from '../../../daemon/src/tools/registry.ts';
import { toolSearch } from '../../../daemon/src/tools/search.ts';
import { developerTools } from '../../../daemon/src/tools/shell/developer.ts';
import { shellTool } from '../../../daemon/src/tools/shell/tool.ts';
import { TOOL_ORDER } from '../../../daemon/src/tools/tool-order.ts';
import type { Tool } from '../../../daemon/src/tools/types.ts';
import { fetchTool } from '../../../daemon/src/tools/web/fetch-tool.ts';
import { searchTool } from '../../../daemon/src/tools/web/search-tool.ts';
import { registeringAs } from '../../../daemon/src/registry.ts';
import { viewsModule } from '../../../daemon/src/views/module.ts';

/** Nothing here is run: a model is shown the tools, and what it calls is only looked at. */
const unused = <T extends object>(has: Partial<T> = {}): T =>
  new Proxy(has as T, {
    get(_, key) {
      if (key in has) return has[key as keyof T];
      throw new Error('a tool of this set is only shown');
    },
  });

type Json = Tool['operations'][string]['schema'][string];

/** The cards that a bot can send are those that the modules have registered by then. */
function sendCard(): Tool {
  registeringAs('model-control', () => registerModelCard(unused()));
  registeringAs('core-tools', () => registerOwnKinds(unused()));
  registeringAs('views', () => void viewsModule().wire(unused()));
  return sendCardTool();
}

const built: readonly Tool[] = [
  askOwnerTool(unused()),
  sendCard(),
  filesTool(unused()),
  filesWriteTool(unused()),
  shellTool(unused<Parameters<typeof shellTool>[0]>({ developer: developerTools() })),
  toolSearch(unused<{ tools: Tools } & Parameters<typeof toolSearch>[0]>()),
  toolCall,
  searchTool(unused()),
  fetchTool(unused()),
];

const text = (description?: string): Json => ({
  type: 'string',
  ...(description === undefined ? {} : { description }),
});
/**
 * The tools of lanes that are not built yet, by the operations of the contract (07, section 6). Whoever builds one takes
 * its row out here and puts the real one above; `skills.live_tools` fails when one of a name is there twice or missing.
 */
const PLANNED: Record<string, { about: string; operations: Record<string, Record<string, Json>> }> = {
  draft_message: {
    about:
      'Prepare a mail, a Slack message or a text for the owner to look at and send. Nothing goes out by itself.',
    operations: {
      draft: { channel: text('mail, slack or text'), to: text(), subject: text(), body: text() },
    },
  },
  browser: {
    about: 'Use a page that needs clicks or a sign-in: open it, look at it, act on it.',
    operations: {
      open: { url: text() },
      snapshot: {},
      screenshot: {},
      act: { ref: text(), action: text(), value: text() },
      download: { ref: text() },
      close: {},
    },
  },
  sign_in: {
    about: 'Have the owner signed in to a site in the browser. You never see the password.',
    operations: { sign_in: { account: text() } },
  },
  memory: {
    about: 'Look up or save what is known of the owner, of people and of earlier decisions.',
    operations: { search: { query: text() }, save: { text: text() }, forget_request: { id: text() } },
  },
  session_search: {
    about: 'Search earlier conversations by words, and read around a hit.',
    operations: { search: { query: text() }, around: { id: text() } },
  },
  task: {
    about: 'The list of open work: see it, add to it, change it, hand it to another bot.',
    operations: {
      list: {},
      create: { title: text(), notes: text() },
      update: { id: text(), state: text() },
      handoff: { id: text(), bot: text() },
    },
  },
  consult_bot: {
    about: 'Ask another bot of this space a question and get its answer.',
    operations: { consult: { bot: text(), question: text() } },
  },
  spawn_task: {
    about: 'Start a piece of work that goes on beside this conversation, look how it goes, and stop it.',
    operations: {
      spawn: { brief: text() },
      check: { id: text() },
      message: { id: text(), text: text() },
      stop: { id: text() },
    },
  },
};
const planned: readonly Tool[] = Object.entries(PLANNED).map(([name, { about, operations }]) => ({
  ...{ name, description: about, load: 'always' as const },
  operations: Object.fromEntries(
    Object.entries(operations).map(([operation, properties]) => [
      operation,
      {
        ...{ effect: 'read' as const, labels: { readsPrivate: false, returnsUntrusted: false } },
        schema: { type: 'object', properties, additionalProperties: false },
      },
    ]),
  ),
  run: () => Promise.reject(new Error('a tool of this set is only shown')),
}));

export const PLANNED_NAMES: readonly string[] = Object.keys(PLANNED);
/** Every tool that a request of a bot holds, in its order. */
export function requestTools(): Tool[] {
  const all = [...built, ...planned];
  return TOOL_ORDER.map((name) => {
    const [tool, ...more] = all.filter((t) => t.name === name);
    if (tool === undefined || more.length > 0)
      throw new Error(`the tool ${name} is there ${more.length + 1} times`);
    return tool;
  });
}
