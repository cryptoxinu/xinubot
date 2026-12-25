import { join } from 'node:path';
import { backupModule } from './backup/module.ts';
import { delegationModule } from './bots/delegation/module.ts';
import { botsModule } from './bots/module.ts';
import { BUILD_KIND } from './build-info.ts';
import { GRACE_MS } from './engine/lease.ts';
import { engineModule } from './engine/module.ts';
import { waysIn } from './gateway/link.ts';
import type { Address } from './gateway/loopback.ts';
import { gatewayModule } from './gateway/module.ts';
import { type HelperLink, helperModule } from './helper/host-ports.ts';
import { cloudFilesModule } from './connections/files/module.ts';
import { connectionsModule } from './connections/module.ts';
import type { ModuleEntry } from './host.ts';
import { ledgerModule } from './ledger/module.ts';
import { mcpModule } from './mcp/module.ts';
import { memoryModule } from './memory/module.ts';
import { purgeModule } from './memory/purge/module.ts';
import { modelControlModule } from './model-control/module.ts';
import { houseModule } from './house/module.ts';
import { type ModelsOptions, modelsModule } from './models/module.ts';
import { policyModule } from './policy/module.ts';
import { retentionModule } from './retention/module.ts';
import type { Redactor } from './ports.ts';
import { restoreModule } from './restore/module.ts';
import { agentLoopModule } from './runtime/module.ts';
import { claudePlanModule } from './runtime/claude-plan/index.ts';
import { skillsModule } from './skills/module.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';
import { tasksModule } from './tasks/module.ts';
import { coreToolsModule } from './tools/core-tools.ts';
import { coreShellModule } from './tools/shell/module.ts';
import { vaultModule } from './vault/module.ts';
import { viewsModule } from './views/module.ts';
import { type WebOptions, webModule } from './web/module.ts';
import type { Health } from './works.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: {
  dir: DataDir;
  redactor: Redactor;
  /** The port of this Mac, or null: then only the sockets lead here. */
  address: Address | null;
  link: () => HelperLink;
  shutdown: () => void;
  parts: () => Health[];
  /** Only a test gives it: an internet of its own. */
  web?: Pick<WebOptions, 'net' | 'ca'>;
  /** Only a test gives it: its server on this Mac stands for one of a vendor. */
  models?: Pick<ModelsOptions, 'vendorHere'>;
  /** Only a test gives it: the services that the build knows, and where our own document is published. */
  connections?: { directory?: unknown; document?: string };
}): ModuleEntry[] => [
  { module: storeModule(o) },
  { module: restoreModule({ dir: o.dir }), whenPaused: true },
  { module: helperModule(o), whenPaused: true },
  { module: modelsModule(o.models) },
  // Model control (L40): the owner's scoped model choices and the Fixed/Balanced switching orders, above L04.
  { module: modelControlModule() },
  { module: agentLoopModule() },
  // Claude on the owner's subscription (L39). A second runtime beside the native loop, chosen by the bot's model.
  // The login and per-thread work folders live under the data folder, by absolute path (R-147, audit N1).
  { module: claudePlanModule({ dataDir: o.dir.root }) },
  { module: botsModule({ dir: o.dir }), whenPaused: true },
  { module: coreToolsModule({ folder: o.dir.root }) },
  { module: coreShellModule({ folder: o.dir.root }) },
  // A switch on the wall and its tile stay in step while the bots are paused.
  { module: houseModule({ dir: o.dir }), whenPaused: true },
  { module: skillsModule({ folder: o.dir.root }) },
  // What the owner teaches a bot by talking (L89a), above skills and memory.
  { module: tasksModule() },
  { module: webModule({ folder: o.dir.root, ...o.web }) },
  // The accounts of the owner. A pause and a removal of one count while Xinu Bot is paused as well.
  {
    module: connectionsModule({
      isTest: BUILD_KIND !== 'release',
      ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
      ...(o.connections?.document === undefined ? {} : { document: o.connections.document }),
    }),
    whenPaused: true,
  },
  // The files of an account at Google and at Microsoft (L36c). It brings both suites, to which other parts are added.
  { module: cloudFilesModule({ folder: o.dir.root, ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }) }) },
  // Servers of the Model Context Protocol. Each is an account, and its tools are found when they are needed.
  {
    module: mcpModule({
      ...{ folder: o.dir.root, directory: o.connections?.directory },
      ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
    }),
  },
  // Both work while paused too: decisions are taken, what expires, expires, and the system jobs run.
  { module: policyModule({ dir: o.dir }), whenPaused: true },
  // A send that is under way has two seconds, and then its receipt is written.
  { module: engineModule({ folder: o.dir.root }), whenPaused: true, stopMs: GRACE_MS + 1000 },
  { module: ledgerModule({ dir: o.dir }), whenPaused: true },
  // Behind the ledger, which knows at a start what a purge that was cut off has written there.
  { module: purgeModule({ dir: o.dir }), whenPaused: true },
  { module: memoryModule({ dir: o.dir }) },
  // Bots ask each other, hand work on and split it (L14), above the bots and what they know.
  { module: delegationModule({ dir: o.dir }) },
  { module: backupModule({ dir: o.dir }), whenPaused: true },
  { module: vaultModule(), whenPaused: true },
  { module: viewsModule(), whenPaused: true },
  { module: retentionModule({ dir: o.dir }), whenPaused: true },
  {
    module: gatewayModule({
      listener: waysIn({ run: join(o.dir.root, 'run'), address: o.address }),
      release: BUILD_KIND === 'release',
    }),
  },
];
