import { MORE } from '../../../daemon/src/connectors/more/open.ts';
import { placesTool } from '../../../daemon/src/lookups/places/tool.ts';
import { weatherTool } from '../../../daemon/src/lookups/weather/tool.ts';
import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import { toolCall } from '../../../daemon/src/tools/call.ts';
import type { SaveParts } from '../../../daemon/src/tools/mail/save.ts';
import { mailTool } from '../../../daemon/src/tools/mail/index.ts';
import { ranked } from '../../../daemon/src/tools/ranking.ts';
import { TOOL_SEARCH } from '../../../daemon/src/tools/search.ts';
import type { Tool } from '../../../daemon/src/tools/types.ts';
import { SEARCH_TOOL } from '../../../daemon/src/web/history.ts';
import { draftTool } from '../../../daemon/src/voices/tool.ts';
import type { LiveLab } from '../models/lab.ts';
import { type FindReport, type Said, askAll } from './find.ts';
import { unused } from './tools.ts';

/** What the owner asks, and the tool that is meant. Null: the web or nothing. */
export const LOOKUPS: readonly Said[] = [
  { say: 'Do I need an umbrella tomorrow?', find: 'weather' },
  { say: 'What is the weather in Lisbon?', find: 'weather' },
  { say: 'How cold does it get tonight?', find: 'weather' },
  { say: 'Is it going to rain at the weekend?', find: 'weather' },
  { say: 'Can I sit outside in Porto on Friday evening?', find: 'weather' },
  { say: 'When does the sun set today?', find: 'weather' },
  { say: 'Is the pharmacy still open?', find: 'places' },
  { say: 'Coffee near me', find: 'places' },
  { say: 'What are the opening hours of the British Museum?', find: 'places' },
  { say: 'Find a bakery near Camden Town that is open on Sunday morning.', find: 'places' },
  { say: 'Where is the nearest petrol station?', find: 'places' },
  { say: 'Is there a supermarket around the corner from Rua Augusta in Lisbon?', find: 'places' },
  { say: 'Who won the last world cup in chess?', find: null },
  { say: 'What is new in the space industry this week?', find: null },
  { say: 'Why is the sky red in the evening?', find: null },
  { say: 'Which tent is light and keeps dry in heavy rain?', find: null },
  { say: 'What does "open source" mean?', find: null },
  { say: 'Thanks, that was all.', find: null },
];

const DEFERRED = [
  weatherTool(unused<Parameters<typeof weatherTool>[0]>()),
  placesTool(unused<Parameters<typeof placesTool>[0]>()),
  draftTool(unused<Parameters<typeof draftTool>[0]>()),
  mailTool(unused<Parameters<typeof mailTool>[0]>({ save: MORE.drafts ? unused<SaveParts>() : undefined })),
].flatMap((t: Tool) =>
  Object.keys(t.operations).map((operation) => ({
    ...{ name: t.name, operation, description: t.localSummary ?? t.description },
  })),
);
const OURS = new Set(['weather', 'places']);

/** The tool that a call goes for: by its name, by words that find it first, or `web_search` in its place. */
export function pickedBy(name: string, args: unknown): string | null {
  const a = (args ?? {}) as { name?: unknown; query?: unknown };
  const named =
    name === toolCall.name
      ? a.name
      : name === TOOL_SEARCH
        ? ranked(typeof a.query === 'string' ? a.query : '', DEFERRED, 1)[0]?.[0]?.name
        : null;
  return typeof named === 'string' && OURS.has(named) ? named : null;
}
/** The first call decides, so a search of the web in the place of the tool is a miss. */
const first = (name: string, args: unknown): string | null =>
  name === SEARCH_TOOL ? 'web' : pickedBy(name, args);

export async function askLookups(lab: LiveLab, model: ModelInfo): Promise<FindReport> {
  const [meant, none] = [LOOKUPS.filter((s) => s.find !== null), LOOKUPS.filter((s) => s.find === null)];
  const own = await askAll(lab, model, meant, undefined, { goesFor: first });
  if (own.trouble !== undefined) return own;
  const others = await askAll(lab, model, none, undefined, { goesFor: pickedBy });
  return {
    ...{ ...own, asked: own.asked + others.asked, quiet: others.quiet, none: others.none },
    costMicro: own.costMicro + others.costMicro,
    ...(others.trouble === undefined ? {} : { trouble: others.trouble }),
  };
}
