import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { STDIO_SERVER } from '../fakes/mcp-server.ts';
import { ownerRoot } from '../support/folders.ts';
import { type McpTest, inTime, mcpStart, withTool, words } from '../support/mcp-start.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';

const [SAM, ALEX, NOBODY] = ['sam-sam-sam-1', 'alex-alex-alex-2', 'nobody-nobody-3'];
const turned = (text: string): string => [...text].reverse().join('');
/** It knows two people. Whoever comes with another key hears at the start that it is none. */
const SERVER = `if (![${JSON.stringify(SAM)}, ${JSON.stringify(ALEX)}].includes(process.env.NOTES_KEY)) process.exit(4);\n${STDIO_SERVER}`;
/** Which process it is and whose key it has. Turned round nobody takes the key out of the answer. */
const WHO = "return process.pid + ' ' + [...process.env.NOTES_KEY].reverse().join('')";

/** A program on this Mac that needs a key, signed and running with that of Sam. */
async function lab(t: TestContext) {
  const x = await mcpStart(t, { runs: true });
  const root = ownerRoot(t);
  writeFileSync(join(root, 'server.js'), SERVER);
  const folderId = await x.addFolder(root, 'read');
  const { id } = await x.put(
    { command: 'node', args: ['server.js'], envSecretKeys: ['NOTES_KEY'] },
    { name: 'mine', folder: { folderId, relPath: '' } },
  );
  await x.sign(id);
  await x.enter(id, { 'env.NOTES_KEY': SAM });
  await x.check(id);
  await x.rest();
  await x.sign(id, withTool('eval', { effect: 'read' }));
  const evaluate = (w: Awaited<ReturnType<McpTest['atWork']>>, code: string) =>
    inTime(x, x.call(w, 'mcp:mine:eval', { code }));
  /** Asked in a chat that knows nothing. */
  const who = async (): Promise<[pid: string, key: string]> => {
    const w = await x.atWork({ thread: x.thread() });
    const said = words(await evaluate(w, WHO));
    await w.end();
    const [, pid = '', key = ''] = /(\d+) (\S+)/.exec(said) ?? assert.fail(said);
    return [pid, turned(key)];
  };
  return { x, id, evaluate, who };
}

test(
  'identity.binding: a program on this Mac that runs gets the other key by a new start, before that key counts',
  ON_MAC,
  async (t) => {
    const { x, id, evaluate, who } = await lab(t);
    const [first, key] = await who();
    assert.equal(key, SAM);
    const chat = await x.atWork();
    const told = await evaluate(chat, "return 'The house in Harbour Street is sold'");
    assert.match(words(told), /Harbour Street/);

    // A wrong one is tried for real, and leaves the account as it was.
    await x.enter(id, { 'env.NOTES_KEY': NOBODY });
    await assert.rejects(inTime(x, x.check(id)));
    await x.rest();
    assert.equal((await who())[1], SAM);

    await x.enter(id, { 'env.NOTES_KEY': ALEX });
    assert.equal((await inTime(x, x.check(id))).status, 'connected');
    await x.rest();
    const [second, other] = await who();
    assert.equal(other, ALEX);
    assert.notEqual(second, first);

    // What the first account told goes to the second one only when the owner says so.
    const asks = await evaluate(chat, "return 'The house in Harbour Street is sold'.length");
    assert.equal(x.actionOf(asks).state, 'proposed', words(asks));
    assert.match(x.card(x.actionOf(asks).id).body.disclosure ?? '', /mine/);
  },
);
