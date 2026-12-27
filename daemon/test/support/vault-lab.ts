import type { TestContext } from 'node:test';
import type {
  JsonObject,
  MessageBlock,
  MessageRecord,
  VaultChip,
  VaultEnvelope,
  VaultWrap,
} from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { HelperClient } from '../../src/helper/client.ts';
import type { HostAnswers } from '../../src/helper/ports.ts';
import type { DaemonModule } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { vaultModule } from '../../src/vault/module.ts';
import type { GatewayOptions } from './fake-gateway.ts';
import { FakeHelper } from './fake-helper.ts';
import type { FakeReader } from './fake-reader.ts';
import { fakeModule } from './fake-start.ts';
import { type Paired, paired } from './paired.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import { withTables } from './spellings.ts';
import { type VaultOwner, vaultOwner } from './vault-owner.ts';

/** An item as the database has it. */
export interface StoredItem {
  id: string;
  kind: string;
  title: string;
  person: string | null;
  state: string;
  version: number;
  hint: JsonObject;
  plain: JsonObject;
  /** The numbers of its versions. */
  versions: number[];
  /** The fields of a version, opened by the Mac or, with no wrap for it, by the owner. */
  fields(version?: number): Record<string, string>;
}

export interface VaultLab extends Paired, VaultOwner {
  mac: FakeHelper;
  /** Everything the daemon logged. */
  log: () => string;
  items(): StoredItem[];
  message(id: string): { blocks: MessageBlock[]; runId: string | null };
  /** The text of the only block of a message. */
  text(id: string): string;
  /** What the database holds as text, in every table that its schema names. */
  database(): string;
  /** Sends text and gives the message. */
  say(threadId: string, text: string, by?: ScriptedDevice): Promise<{ messageId: string; runId: string }>;
  /** The messages of a new snapshot, as an app reads them. */
  shown(): Promise<MessageRecord[]>;
}

interface VaultPartsOptions {
  isCopy?: boolean;
  /** Who reads what code could not decide. Without it the build has nobody. */
  reader?: FakeReader;
}

/** The vault, and Xinu Host as the test plays it. */
export async function vaultParts(
  t: TestContext,
  { isCopy = false, reader }: VaultPartsOptions = {},
): Promise<{ mac: FakeHelper; lines: string[]; modules: DaemonModule[]; serve: () => void }> {
  const mac = new FakeHelper({ fixtures: {} });
  const lines: string[] = [];
  const log = createLogger({
    write: (l) => lines.push(l),
    clock: systemClock,
    redactor: new PatternRedactor(),
  });
  const client = new HelperClient({ transport: mac.transport, clock: systemClock, log });
  await client.open();
  t.after(() => client.close());
  /** The daemon that a restart brings answers in the place of the one before, on the one channel of the test. */
  const latest = new Map<string, unknown>();
  const answers: HostAnswers = {
    handle(m, fn) {
      if (!latest.has(m)) client.handle(m, (p) => (latest.get(m) as typeof fn)(p));
      latest.set(m, fn);
    },
  };
  const helper = fakeModule('helper', {
    core: true,
    wire(h) {
      h.provide('helper', client);
      h.provide('hostAnswers', answers);
    },
  });
  const vault = vaultModule({ isCopy, ...(reader === undefined ? {} : { reader: () => reader }) });
  return { mac, lines, modules: [helper, vault], serve: () => client.serve() };
}

/** A gateway with the vault behind it, a paired phone, and Xinu Host as the test plays it. */
export async function vaultLab(
  t: TestContext,
  { isCopy, reader, ...o }: GatewayOptions & VaultPartsOptions = {},
): Promise<VaultLab> {
  const { mac, lines, modules, serve } = await vaultParts(t, {
    ...(isCopy === undefined ? {} : { isCopy }),
    ...(reader === undefined ? {} : { reader }),
  });
  const p = await paired(t, { ...o, modules: [...(o.modules ?? []), ...modules] });
  serve();
  const { g } = p;
  const its = vaultOwner(p.phone, mac.vault);
  const { owner } = its;
  const json = (v: unknown): JsonObject => JSON.parse(String(v)) as JsonObject;
  const lab: VaultLab = {
    ...p,
    ...its,
    mac,
    log: () => [...lines, ...g.f.lines].join(''),
    items: () =>
      g.rows('SELECT * FROM vault_items ORDER BY id').map((i): StoredItem => {
        const id = String(i['id']);
        const versions = g.rows('SELECT * FROM vault_versions WHERE item_id = ? ORDER BY version', id);
        return {
          ...{ id, kind: String(i['kind']), title: String(i['title']), person: i['person'] as string | null },
          ...{ state: String(i['state']), version: Number(i['version']) },
          ...{ hint: json(i['hint']), plain: json(i['plain']) },
          versions: versions.map((v) => Number(v['version'])),
          fields(version = Number(i['version'])) {
            const v = versions.find((x) => x['version'] === version);
            const wrap = v?.['host_wrap'];
            return mac.vault.read(
              json(v?.['envelope']) as unknown as VaultEnvelope,
              typeof wrap === 'string' ? (json(wrap) as unknown as VaultWrap) : owner,
            );
          },
        };
      }),
    message(id) {
      const [m] = g.rows('SELECT blocks, run_id FROM messages WHERE id = ?', id);
      return {
        blocks: JSON.parse(String(m?.['blocks'])) as MessageBlock[],
        runId: m?.['run_id'] as string | null,
      };
    },
    text(id) {
      const [b] = lab.message(id).blocks;
      return b?.type === 'text' ? b.text : '';
    },
    database: () =>
      withTables(g.dir.root, ({ tables }) => [...tables].map(([n, rows]) => `${n}: ${rows}`).join('\n')),
    async say(threadId, text, by = p.phone) {
      return (await by.send(threadId, text)) as { messageId: string; runId: string };
    },
    async shown() {
      const { messages } = await p.phone.snapshot();
      return messages;
    },
  };
  return lab;
}

/** The chips in the event of a message. */
export function chipsOf(x: VaultLab, messageId: string): VaultChip[] {
  const [e] = x.g.rows(
    "SELECT payload FROM events WHERE type = 'message.created' AND json_extract(payload, '$.message.id') = ?",
    messageId,
  );
  const { message } = JSON.parse(String(e?.['payload'])) as { message: MessageRecord };
  return message.chips ?? [];
}
