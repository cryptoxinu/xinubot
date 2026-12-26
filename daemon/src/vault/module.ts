import type { VaultChip, VaultEnvelope, VaultSettleItem, VaultWrap } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { HealthReports } from '../engine/health.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { registerFacts } from '../policy/index.ts';
import { CATCH_TOOL, catchTool } from './catch.ts';
import { keptInFiles, leaveFiles, withoutItem } from './files.ts';
import { type Rename, forgetAgain, forgottenIn, inForce, keptWords, rename } from './items.ts';
import type { ReaderFault, VaultReader } from './reader/child.ts';
import { inParts } from './sealing.ts';

export interface VaultPort {
  /**
   * Seals what was taken in before the owner had a key again, for the owner alone, and drops the host's way in (R-313).
   * For L81, once `vault_setup` holds; a start does it as well. Without a key of the owner it does nothing.
   */
  settle(): Promise<void>;
  /** The one change a model may make, from the owner's own words (rule 16). */
  rename(t: Tx, o: Rename): VaultChip;
}
declare module '../host.ts' {
  interface PortMap {
    vault: VaultPort;
    /** Reads on this Mac what code could not decide (R-312, step 4). A build without it has no such port. */
    vaultReader: VaultReader;
  }
}
export interface VaultOptions {
  reader?: (h: Host) => VaultReader & { stop(): void };
}

/** What the owner reads of a reader that does not read. Its parts of a message stay in the vault meanwhile. */
const NOT_READ: Readonly<Record<ReaderFault, string>> = {
  missing: 'This build came without the reader of messages.',
  changed:
    'The file of the reader of messages is not the one that belongs to this build. Install Xinu Bot again.',
  memory: 'This Mac is short of memory, so the reader of messages does not run.',
  fails: 'The reader of messages does not run on this Mac.',
};
const WITHOUT =
  'What could be a password in a message goes into the vault unread, with Undo, and a secret in unusual words may reach a model.';

/** Items in one call. Each brings its versions, and what the owner said of each. */
const AT_ONCE = 10;

interface Open {
  item: string;
  version: number;
  envelope: string;
  sources: string[];
  call: VaultSettleItem;
}
/** The next versions after this one that only the host opens and nobody chose "Always" for. What is held back stays so. */
function provisional(r: Pick<SqlDriver, 'prepare'>, after: Pick<Open, 'item' | 'version'>): Open[] {
  return r
    .prepare(
      `SELECT item_id, version, envelope, host_wrap FROM vault_versions
       WHERE host_wrap IS NOT NULL AND json_extract(envelope, '$.owner') IS NULL
         AND json_extract(envelope, '$.held') IS NULL
         AND (item_id, version) > (?, ?) ORDER BY item_id, version LIMIT ?`,
    )
    .all([after.item, after.version, AT_ONCE])
    .map((v) => {
      const [item, version] = [String(v['item_id']), Number(v['version'])];
      const takes = r
        .prepare('SELECT source, said FROM vault_takes WHERE item_id = ? AND version = ? ORDER BY source')
        .all([item, version]);
      return {
        ...{ item, version, envelope: String(v['envelope']) },
        sources: takes.map((x) => String(x['source'])),
        call: {
          envelope: JSON.parse(String(v['envelope'])) as VaultEnvelope,
          hostWrap: JSON.parse(String(v['host_wrap'])) as VaultWrap,
          said: takes.map((x) => String(x['said'])),
        },
      };
    });
}

/** How often the run has used the tool before this step. What was refused has taken nothing. */
const catchesOf = (r: Pick<SqlDriver, 'prepare'>, runId: string, stepId: string): number =>
  Number(
    r
      .prepare(
        `SELECT count(*) AS n FROM steps WHERE run_id = ?1 AND tool = ?2 AND status IN ('done', 'started')
           AND n < (SELECT n FROM steps WHERE id = ?3)`,
      )
      .get([runId, CATCH_TOOL, stepId])?.['n'],
  );

const notOpened = (n: number): string =>
  `${n === 1 ? '1 item' : `${n} items`} of the vault cannot be opened on this Mac, so I left ${n === 1 ? 'it' : 'them'} as ${n === 1 ? 'it is' : 'they are'}. This happens after a backup of another Mac was read back.`;

/** The part of the daemon that keeps the vault between messages. What takes a value in is the gateway's `Intake`. */
export function vaultModule(o: VaultOptions = {}): DaemonModule {
  let host: Host;
  let child: (VaultReader & { stop(): void }) | null = null;
  const health = new HealthReports();
  let follows = false;

  /** Said once for each change (rule 28), after the first message that nobody read. */
  function told(why: ReaderFault | null): void {
    if (health.is('vault_reader', why === null ? 'ok' : 'degraded')) return;
    host.store.tx((t) => {
      if (why === null) health.report(t, 'vault_reader', 'ok');
      else health.report(t, 'vault_reader', 'degraded', `${NOT_READ[why]} ${WITHOUT}`);
    });
  }
  const watched = (r: VaultReader): VaultReader => ({
    wake: () => r.wake(),
    get why() {
      return r.why;
    },
    async read(work) {
      try {
        const answer = await r.read(work);
        told(null);
        return answer;
      } catch (e) {
        if (r.why !== null) told(r.why);
        throw e;
      }
    },
  });

  /** Each start tries all of them again, so what this Mac cannot open now is sealed once it can. */
  async function settle(): Promise<void> {
    const helper = host.optional('helper');
    let last = { item: '', version: 0 };
    let closed = 0;
    for (;;) {
      const [open = []] = inParts(
        host.store.readTx((r) => provisional(r, last)),
        AT_ONCE,
      );
      if (open.length === 0) {
        host.store.tx((t) => {
          if (closed === 0) health.report(t, 'vault', 'ok');
          else health.report(t, 'vault', 'degraded', notOpened(closed));
        });
        return;
      }
      if (helper === null) throw new XinuError('vault_unavailable', 'Xinu Host is not there');
      let items;
      try {
        ({ items } = await helper.call('vault.settle', { items: open.map((o) => o.call) }));
      } catch (e) {
        // The vault is not set up yet, so there is nobody to seal it for.
        if (e instanceof XinuError && e.code === 'needs_device') return;
        throw e;
      }
      host.store.tx((t) => {
        for (const [i, o] of open.entries()) {
          const sealed = items[i];
          const isSame = sealed?.item === o.item && sealed.version === o.version;
          if (isSame && sealed.envelope === undefined) {
            closed += 1;
            continue;
          }
          const { envelope, said } = sealed ?? {};
          if (!isSame || envelope?.owner === undefined || said?.length !== o.sources.length)
            throw new XinuError('tool_failed', 'an item came back in another form');
          const { changes } = t
            .prepare(
              'UPDATE vault_versions SET envelope = ?, host_wrap = NULL WHERE item_id = ? AND version = ? AND envelope = ?',
            )
            .run([JSON.stringify(envelope), o.item, o.version, o.envelope]);
          if (changes === 0) continue;
          for (const [n, source] of o.sources.entries())
            t.prepare('UPDATE vault_takes SET said = ? WHERE source = ? AND item_id = ? AND version = ?').run(
              [...[said[n] ?? '', source, o.item, o.version]],
            );
          const now = t.prepare('SELECT version FROM vault_items WHERE id = ?').get([o.item]);
          if (now?.['version'] === o.version) inForce(t, o.item, o.version);
        }
      });
      last = open.at(-1) ?? last;
    }
  }

  return {
    name: 'vault',
    core: true,
    requires: ['redactor'],
    wire(h) {
      host = h;
      h.provide('vault', {
        settle,
        rename: (t, o) => rename(t, { ...o, clock: h.clock, audit: h.port('audit') }),
      });
      // The vault of that time lacks the value, and the message of that time has it in clear: so the message goes (R-545).
      h.extend('updates', (u) =>
        u.onAgain('vault', async (sources, ours) => {
          // It looks through `home/` too.
          await h.need('bots');
          const purger = h.port('purger');
          const gathered = await purger.gather(sources);
          if (gathered.named.length === 0) return;
          await purger.written(
            h.store.tx((t) => {
              const id = purger.begin(t, gathered, true);
              ours(id);
              return id;
            }),
          );
        }),
      );
      child = o.reader?.(h) ?? null;
      if (child !== null) h.provide('vaultReader', watched(child));
      h.extend('toolRegistry', (r) =>
        r.register(
          catchTool({
            late: () => h.port('lateWords'),
            isUntrusted: (threadId) => h.port('labels').read(threadId).labels.untrusted,
            before: ({ runId, stepId }) => h.store.readTx((r) => catchesOf(r, runId, stepId)),
          }),
        ),
      );
      registerFacts(CATCH_TOOL, '*', []);
      h.extend('revocationLedger', (ledger) =>
        ledger.onPurged('itm_', {
          entries: forgottenIn,
          again(t, e, line) {
            for (const { path, standIn } of e.refs.flatMap((item) => leaveFiles(t, item)))
              h.optional('homeWords')?.reword(t, path, 'ledger', (text) =>
                text.includes(standIn) ? withoutItem(text, standIn) : null,
              );
            forgetAgain(t, e, { line, clock: h.clock, audit: h.port('audit') });
          },
        }),
      );
    },
    /** What the owner has said is no secret stays none (rule 14). */
    reconcile(h) {
      const redactor = h.port('redactor');
      for (const words of h.store.readTx((r) => [...keptWords(r), ...keptInFiles(r)])) redactor.keep(words);
      return Promise.resolve();
    },
    async work(h) {
      if (!follows) h.store.onCommit((events) => health.saw(events));
      follows = true;
      await settle().catch((e: unknown) => h.log.error('vault.settle_failed', e));
    },
    stop() {
      child?.stop();
      return Promise.resolve();
    },
  };
}
