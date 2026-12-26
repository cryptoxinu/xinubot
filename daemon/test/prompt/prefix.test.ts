import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import {
  PART_FIGURES,
  PREFIX_CAP,
  type PrefixTexts,
  VENDOR_CAP,
  assemble,
  prefixSha,
} from '../../src/prompt/assemble.ts';
import { shippedTexts } from '../../src/prompt/built-in-sources.ts';
import { PREFIX_PARTS, type Prefix } from '../../src/prompt/types.ts';
import { clockLine, volatileTexts } from '../../src/prompt/volatile.ts';
import {
  forModel,
  resultPart,
  textPart,
  tokensOf,
  userEntry,
  withVolatile,
} from '../../src/runtime/history.ts';
import { toolCall } from '../../src/tools/call.ts';
import { NONE } from '../../src/tools/labels.ts';
import { toolSearch } from '../../src/tools/search.ts';
import { TOOL_ORDER } from '../../src/tools/tool-order.ts';
import type { Tool } from '../../src/tools/types.ts';
import { fakeTool } from '../support/tool-start.ts';

const shipped = shippedTexts();
const texts = (o: Partial<PrefixTexts> = {}): PrefixTexts => ({
  ...{ ...shipped, profile: '', standing: '', memory: '', spaceIndex: '', skills: '', connectors: '' },
  ...o,
});
const search = toolSearch({
  tools: { all: () => [], sources: () => [] } as never,
  log: () => assert.fail(),
  mayUse: () => true,
  isOn: () => true,
});
const own = [search, toolCall];
const total = (p: Prefix): number => PREFIX_PARTS.reduce((n, k) => n + p.tokens[k], 0);
const fault = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof XinuError);
    return e.message;
  }
  return assert.fail('it was built');
};
const shown = (p: Prefix): string =>
  [
    ...p.tools.map((t) => `== tool ${t.name}\n${t.description}\n${JSON.stringify(t.parameters)}`),
    ...p.system.map((s, i) => `== system ${i + 1}${s.cacheMark === true ? ' (mark)' : ''}\n${s.text}`),
    `== sha256 ${p.sha256}\n`,
  ].join('\n');

test('prefix.golden: the prefix of the default bot is the file in the repository, byte for byte', () => {
  const { prefix, over } = assemble({ tools: { core: own, pinned: [] }, texts: texts() });
  const file = join(import.meta.dirname, '../golden/prefix-default-bot.txt');
  if (!existsSync(file)) assert.fail(`${file} is missing; it should hold:\n${shown(prefix)}`);
  assert.equal(shown(prefix), readFileSync(file, 'utf8'));
  assert.deepEqual(over, []);
  assert.equal(prefix.sha256, prefixSha(JSON.parse(JSON.stringify(prefix)) as Prefix));
  console.log(
    `prefix of the default bot: ${total(prefix)} of ${PREFIX_CAP} tokens;`,
    PREFIX_PARTS.map((p) => `${p} ${prefix.tokens[p]}/${PART_FIGURES[p]}`).join(', '),
  );
});

test('prefix.golden: line ends, a byte order mark and spaces at line ends change nothing', () => {
  const plain = { profile: 'Lives in Graz.\nHas two children.', memory: 'Likes tea.' };
  const edited = { profile: '\uFEFFLives in Graz.  \r\nHas two children.\t\r\n\r\n', memory: 'Likes tea.\n' };
  const [a, b] = [plain, edited].map((x) => assemble({ tools: { core: own, pinned: [] }, texts: texts(x) }));
  assert.equal(a?.prefix.sha256, b?.prefix.sha256);
});

const core = (n: number): Tool[] => TOOL_ORDER.slice(0, n).map((name) => fakeTool(name, { do: {} }));

test('prefix.limits: the 16 core tools and two pins fit; a 19th tool and a third pin fail', () => {
  const pin = (name: string): Tool => fakeTool(name, { do: {} }, { localSummary: 'Of use.' });
  const all = core(16);
  const { prefix } = assemble({
    tools: { core: [...all].reverse(), pinned: [pin('b_pin'), pin('a_pin')] },
    texts: texts(),
  });
  assert.deepEqual(
    prefix.tools.map((t) => t.name),
    [...TOOL_ORDER, 'a_pin', 'b_pin'],
  );
  assert.match(
    fault(() => assemble({ tools: { core: core(3), pinned: ['a', 'b', 'c'].map(pin) }, texts: texts() })),
    /a, b, c are pinned, and a bot has at most 2 pins/,
  );
  assert.match(
    fault(() =>
      assemble({
        tools: { core: [...all, pin('one_more')], pinned: ['a', 'b'].map(pin) },
        texts: texts(),
      }),
    ),
    /19 tools are always loaded, at most 18 may be/,
  );
  const outside = { ...pin('x'), name: 'mcp:mail:send' };
  delete outside.localSummary;
  assert.match(
    fault(() => assemble({ tools: { core: core(1), pinned: [outside] }, texts: texts() })),
    /mcp:mail:send comes from outside and has no local summary/,
  );
});

/** Fills the memory until the prefix takes exactly so many tokens. */
function filled(tools: Tool[], tokens: number): ReturnType<typeof assemble> {
  const build = (bytes: number): ReturnType<typeof assemble> =>
    assemble({ tools: { core: tools, pinned: [] }, texts: texts({ memory: 'm'.repeat(bytes) }) });
  const empty = total(build(1).prefix);
  const near = Math.floor((tokens - empty) * 3.5);
  for (let bytes = near - 8; bytes < near + 12; bytes++) {
    const at = bytes === near - 8 ? 0 : bytes;
    if (at > 0 && textFits(build, at, tokens)) return build(at);
  }
  return assert.fail(`no text fills ${tokens} tokens`);
}
const textFits = (build: (n: number) => ReturnType<typeof assemble>, n: number, tokens: number): boolean => {
  try {
    return total(build(n).prefix) === tokens;
  } catch (e) {
    if (e instanceof XinuError && e.message.includes(`takes ${tokens} tokens`)) throw e;
    return false;
  }
};

test('prefix.limits: 8,100 tokens pass and 8,101 fail; with a vendor tool 12,600 and 12,601', () => {
  const computer = fakeTool('computer', { look: {}, act: {} });
  const vendor = fakeTool(
    'computer',
    { look: {}, act: {} },
    { vendorTool: { provider: 'anthropic', type: 'computer_1' } },
  );
  for (const [tools, cap] of [
    [own, PREFIX_CAP],
    [[...own, computer], PREFIX_CAP],
    [[...own, vendor], VENDOR_CAP],
  ] as const) {
    const { prefix, over } = filled([...tools], cap);
    assert.equal(total(prefix), cap);
    assert.deepEqual(over, ['memory'], 'a part over its figure is named');
    assert.match(
      fault(() => filled([...tools], cap + 1)),
      new RegExp(`takes ${cap + 1} tokens and may take ${cap}; too large: memory \\d+ of 550`),
    );
  }
});

test('prefix.limits: nothing that changes is in the prefix, and every system text holds something', () => {
  const { prefix } = assemble({
    tools: { core: own, pinned: [] },
    texts: texts({ soul: '', voiceCard: '' }),
  });
  assert.ok(prefix.system.every((s) => s.text.length > 0));
  assert.deepEqual(
    prefix.system.map((s) => s.cacheMark === true),
    [false, true, true, true],
  );
  assert.doesNotMatch(JSON.stringify(prefix), /Now: |20\d\d-\d\d|run_|thr_/);
});

test('volatile.block: the clock line, in the zone of the owner, before the words and after results', () => {
  const at = Date.UTC(2026, 11, 23, 13, 5);
  assert.equal(clockLine(at, 'Europe/Vienna'), 'Now: 2026-12-23 14:05, Wednesday, Europe/Vienna');
  assert.equal(clockLine(at, 'Asia/Tokyo'), 'Now: 2026-12-23 22:05, Wednesday, Asia/Tokyo');
  const given = { now: 'Now: x', task: '', recall: '', openLoops: ' call Ada \n' };
  const [{ text: block } = { text: '' }, ...more] = volatileTexts(given);
  assert.deepEqual(more, []);
  assert.equal(block, 'Notes from Xinu Bot, for this message only.\nNow: x\n\nStill open:\ncall Ada');
  const result = resultPart('c', { content: [], isError: true });
  const sent = withVolatile(
    [userEntry(result, textPart('owner', 'hello', NONE))],
    [textPart('volatile', block, NONE)],
  );
  const [text, words] = [block, 'hello'].map((text) => ({ type: 'text', text }));
  assert.deepEqual(forModel(sent), [{ role: 'user', content: [result.block, text, words] }]);
  assert.equal(tokensOf(sent) - tokensOf(sent, 'volatile'), Math.ceil(Buffer.byteLength(block) / 3.5));
});
