import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { fakeServer } from '../fakes/mcp-server.ts';
import { rawEntry, vendorTools } from './directory.ts';
import { sam } from './fake-auth/profiles.ts';
import { signInAt } from './mcp-auth.ts';
import { type McpTest, mcpStart } from './mcp-start.ts';

/** When the clock of these tests begins. */
export const NOW = 1_800_000_000_000;
export const SERVICE = 'mcp.example_tasks';

/** An installation whose list holds these entries, and the one service of the tests behind them. */
export async function lab(
  t: TestContext,
  entry: JsonObject = rawEntry(NOW),
  o: { desk?: Parameters<typeof signInAt>[2]; document?: string } = {},
) {
  const x = await mcpStart(t, {
    directory: [entry],
    ...(o.document === undefined ? {} : { document: o.document }),
  });
  const s = fakeServer(x.web, { tools: vendorTools() });
  // Longer than the hour of a sheet and than the weeks of a look, so that no renewal is under way.
  const desk = signInAt(x, s, { ...o.desk, more: { lasts: 90 * 24 * 60 * 60, ...o.desk?.more } });
  const add = () => x.add(SERVICE, { space: 'work' });
  const signIn = async (id: string): Promise<void> => {
    const said = await x.signIn(id, desk.auth, sam);
    if (said.status !== 'connected')
      throw new Error(`the sign-in asks for ${'why' in said ? said.why : said.status}`);
    await x.rest();
  };
  /** Found, signed in and signed. */
  const connected = async (): Promise<string> => {
    const { id } = await add();
    await signIn(id);
    await x.sign(id);
    return id;
  };
  const offered = async () => (await x.list()).services.find((v) => v.id === SERVICE);
  return { x, s, desk, add, signIn, connected, offered };
}
/** What a connection that did not begin has left behind. */
export const leftBy = async (x: McpTest) => ({
  accounts: (await x.list()).accounts.length,
  secrets: x.keychain.secrets.size,
  signed: x.read((r) => r.prepare("SELECT key FROM policy_items WHERE key LIKE 'mcp:%'").all()).length,
  offered: x.read((r) => r.prepare("SELECT id FROM proposals WHERE kind = 'rule' AND state = 'open'").all())
    .length,
});
export const NOTHING = { accounts: 0, secrets: 0, signed: 0, offered: 0 };
