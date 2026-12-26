import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { SystemBlock, ToolSchema } from '../models/types.ts';
import { modelSchema } from '../tools/schema.ts';
import { MAX_PINS, MAX_TOOLS, inOrder } from '../tools/tool-order.ts';
import type { Tool } from '../tools/types.ts';
import { textTokens, toolTokens } from './estimate.ts';
import { PREFIX_PARTS, type Prefix, type PrefixPart } from './types.ts';

/** What each part should take, in tokens; together 7,890 (R-072). */
export const PART_FIGURES: Readonly<Record<PrefixPart, number>> = {
  ...{ tools: 3_200, harness: 840, owner: 650, identity: 900 },
  ...{ memory: 550, skills: 1_500, connectors: 150, spaces: 100 },
};
export const PREFIX_CAP = 8_100;
/** With a vendor's own tool, which only a desktop session loads. */
export const VENDOR_CAP = 12_600;

export interface PrefixTexts {
  harness: string;
  profile: string;
  standing: string;
  soul: string;
  voiceCard: string;
  memory: string;
  spaceIndex: string;
  skills: string;
  connectors: string;
}

/** The same bytes for the same words, whichever editor saved them (rule 2). */
export const normalised = (text: string): string =>
  text
    .replace(/^\uFEFF/, '')
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .trim();

interface Section {
  part: PrefixPart;
  title: string;
  text: string;
  /** Stands there when there is no text: no provider takes an empty block. */
  empty: string;
}

/** The four system texts, from what changes least to what changes most. */
const sections = (x: PrefixTexts): Section[][] => [
  [{ part: 'harness', title: '', text: x.harness, empty: 'You are an assistant.' }],
  [
    { part: 'owner', title: 'The owner', text: x.profile, empty: 'There is no profile of the owner yet.' },
    { part: 'owner', title: 'Standing rules of the owner', text: x.standing, empty: 'There are none yet.' },
  ],
  [
    { part: 'identity', title: '', text: x.soul, empty: 'You have no character file yet.' },
    { part: 'identity', title: '', text: x.voiceCard, empty: '' },
  ],
  [
    { part: 'memory', title: 'What you remember', text: x.memory, empty: 'Nothing yet.' },
    { part: 'spaces', title: 'Spaces and their bots', text: x.spaceIndex, empty: '' },
    { part: 'skills', title: 'Skills', text: x.skills, empty: '' },
    { part: 'connectors', title: 'Connections', text: x.connectors, empty: '' },
  ],
];

const OWN_NAME = /^[a-z][a-z0-9_]*$/;

/** The schemas in the one order that all bots share, then the two pins of this bot by name. */
function toolParts(t: { core: Tool[]; pinned: Tool[] }): ToolSchema[] {
  const fail = (message: string): never => {
    throw new XinuError('invalid_argument', `the prefix cannot be built: ${message}`);
  };
  const names = new Set(t.core.map((c) => c.name));
  const pins = t.pinned.filter((p) => !names.has(p.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  if (pins.length > MAX_PINS)
    fail(`${pins.map((p) => p.name).join(', ')} are pinned, and a bot has at most ${MAX_PINS} pins`);
  const all = [...inOrder(t.core), ...pins];
  if (all.length > MAX_TOOLS)
    fail(
      `${all.length} tools are always loaded, at most ${MAX_TOOLS} may be; the last is ${all.at(-1)?.name}`,
    );
  const nameless = all.find((x) => !OWN_NAME.test(x.name) && x.localSummary === undefined);
  if (nameless !== undefined) fail(`the tool ${nameless.name} comes from outside and has no local summary`);
  return all.map(modelSchema);
}

/**
 * Builds the fixed part of a session's requests. Nothing is dropped to make it fit: over its cap it fails and names the
 * parts that are too large. `over` lists the parts above their figure, for whoever can shorten them.
 */
export function assemble(o: { tools: { core: Tool[]; pinned: Tool[] }; texts: PrefixTexts }): {
  prefix: Prefix;
  over: PrefixPart[];
} {
  const tools = toolParts(o.tools);
  const tokens = Object.fromEntries(PREFIX_PARTS.map((p) => [p, 0])) as Prefix['tokens'];
  tokens.tools = toolTokens(tools);
  const blocks = sections(o.texts).map((list) =>
    list.reduce((block, { part, title, text, empty }) => {
      const words = normalised(text) || empty;
      if (words === '') return block;
      const section = `${block === '' ? '' : '\n\n'}${title === '' ? '' : `# ${title}\n\n`}${words}`;
      tokens[part] += textTokens(section);
      return block + section;
    }, ''),
  );
  const system = blocks.map((text, i): SystemBlock => (i === 0 ? { text } : { text, cacheMark: true }));
  const total = PREFIX_PARTS.reduce((n, p) => n + tokens[p], 0);
  const over = PREFIX_PARTS.filter((p) => tokens[p] > PART_FIGURES[p]);
  const cap = tools.some((t) => t.vendorTool !== undefined) ? VENDOR_CAP : PREFIX_CAP;
  if (total > cap) {
    const which = over.map((p) => `${p} ${tokens[p]} of ${PART_FIGURES[p]}`).join(', ');
    throw new XinuError(
      'invalid_argument',
      `the prefix cannot be built: it takes ${total} tokens and may take ${cap}; too large: ${which}`,
    );
  }
  const fixed = { tools, system: system as Prefix['system'] };
  return { prefix: { ...fixed, sha256: prefixSha(fixed), tokens }, over };
}

export const prefixSha = (p: Pick<Prefix, 'tools' | 'system'>): string =>
  sha256Hex(new TextEncoder().encode(JSON.stringify({ tools: p.tools, system: p.system })));
