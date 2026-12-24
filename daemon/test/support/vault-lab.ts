import type { TestContext } from 'node:test';
import type {
  JsonObject,
  MessageBlock,
  MessageRecord,
  OwnerSigned,
  VaultChip,
  VaultChoice,
  VaultEnvelope,
  VaultEnvelopeAnswer,
  VaultWrap,
} from '@xinu/proto';
import { parseSignedBody, verifySignature } from '@xinu/proto/signing';
import { systemClock } from '../../src/clock.ts';
import { HelperClient } from '../../src/helper/client.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { vaultModule } from '../../src/vault/module.ts';
import type { GatewayOptions } from './fake-gateway.ts';
import { FakeHelper } from './fake-helper.ts';
import { VaultRefusal, textOf } from './fake-vault.ts';
import { fakeModule } from './fake-start.ts';
import { type Paired, paired } from './paired.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import { withTables } from './spellings.ts';
import { PairOfKeys, sealFor } from './vault-keys.ts';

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

export interface VaultLab extends Paired {
  mac: FakeHelper;
  /** The owner's key, which a real device has only sealed for itself. */
  owner: PairOfKeys;
  /** What the phone opens the owner's key with. */
  chip: PairOfKeys;
  /** The first signature after pairing: the owner's key, sealed for the phone. */
  setUp(change?: JsonObject): Promise<JsonObject>;
  /** The owner's choice, signed on the phone. */
  signChoice(item: string, choice: VaultChoice, change?: JsonObject): Promise<OwnerSigned>;
  /** An item as the phone opens it: with its own chip, from what the route answers. */
  open(item: string): Promise<Record<string, string>>;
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

/** A gateway with the vault behind it, a paired phone, and Xinu Host as the test plays it. */
export async function vaultLab(t: TestContext, o: GatewayOptions = {}): Promise<VaultLab> {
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
  const helper = fakeModule('helper', { core: true, wire: (h) => h.provide('helper', client) });
  const p = await paired(t, { ...o, modules: [...(o.modules ?? []), helper, vaultModule()] });
  const { g } = p;
  const [owner, chip] = [new PairOfKeys(), new PairOfKeys()];
  mac.vault.verify = (s) => {
    const pub = p.phone.approve?.publicKey ?? '';
    if (!verifySignature(s.body, s.signature, pub)) throw new VaultRefusal('not signed', 'bad_signature');
    return parseSignedBody(s.body, ['vault_setup', 'vault_choice']);
  };
  const json = (v: unknown): JsonObject => JSON.parse(String(v)) as JsonObject;
  const envelopeFor = async (item: string): Promise<VaultEnvelopeAnswer> =>
    (await p.phone.call('GET', `/vault/items/${item}/envelope`)) as unknown as VaultEnvelopeAnswer;
  const lab: VaultLab = {
    ...p,
    mac,
    ...{ owner, chip },
    setUp(change = {}) {
      const wrap = { deviceId: p.phone.id, vaultPub: chip.pub, wrap: sealFor(chip.pub, owner.secret) };
      const authority = p.phone.own({ kind: 'vault_setup', ownerPub: owner.pub, wraps: [wrap], ...change });
      return p.phone.change('POST', '/vault/setup', { authority: authority as unknown as JsonObject });
    },
    async signChoice(item, choice, change = {}) {
      const { envelope, ownerWrap, hostPub } = await envelopeFor(item);
      const key = PairOfKeys.of(chip.open(ownerWrap));
      const hostWrap = sealFor(hostPub ?? '', key.open(textOf(envelope.owner)));
      return p.phone.own({
        ...{
          kind: 'vault_choice',
          item,
          version: envelope.version,
          choice,
          places: [],
          everyBot: true,
          bots: [],
        },
        ...(choice === 'always' ? { hostWrap } : {}),
        ...change,
      });
    },
    async open(item) {
      const { envelope, ownerWrap } = await envelopeFor(item);
      return mac.vault.read(envelope, PairOfKeys.of(chip.open(ownerWrap)));
    },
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
