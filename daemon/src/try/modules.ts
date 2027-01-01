import { dirname } from 'node:path';
import { accessModule } from '../access/module.ts';
import { attentionModule } from '../attention/module.ts';
import { attentionRulesModule } from '../attention/rules.ts';
import { delegationModule } from '../bots/delegation/module.ts';
import { botsModule } from '../bots/module.ts';
import { BUILD_KIND } from '../build-info.ts';
import { captureModule } from '../capture/module.ts';
import { GRACE_MS } from '../engine/lease.ts';
import { engineModule } from '../engine/module.ts';
import { XinuError } from '../errors.ts';
import { featuresModule } from '../features/module.ts';
import { waysIn } from '../gateway/link.ts';
import { gatewayModule } from '../gateway/module.ts';
import { type HelperLink, helperModule } from '../helper/host-ports.ts';
import type { ModuleEntry } from '../host.ts';
import { ledgerModule } from '../ledger/module.ts';
import { memoryModule } from '../memory/module.ts';
import { purgeModule } from '../memory/purge/module.ts';
import { modelControlModule } from '../model-control/module.ts';
import { modelsModule } from '../models/module.ts';
import { moneyModule } from '../money/module.ts';
import { policyModule } from '../policy/module.ts';
import type { Redactor } from '../ports.ts';
import { retentionModule } from '../retention/module.ts';
import { agentLoopModule } from '../runtime/module.ts';
import { schedulerModule } from '../scheduler/module.ts';
import { silenceModule } from '../scheduler/silence-module.ts';
import { triggersModule } from '../scheduler/triggers/module.ts';
import { skillsModule } from '../skills/module.ts';
import type { DataDir } from '../store/datadir.ts';
import { storeModule } from '../store/module.ts';
import { tasksModule } from '../tasks/module.ts';
import { routinesModule } from '../tasks/routine/module.ts';
import { taskRulesModule } from '../tasks/rules/module.ts';
import { coreToolsModule } from '../tools/core-tools.ts';
import { trackersModule } from '../trackers/module.ts';
import { vaultModule } from '../vault/module.ts';
import { viewsModule } from '../views/module.ts';
import { voicesModule } from '../voices/module.ts';
import type { Health } from '../works.ts';
import { Asker } from './asker.ts';

const noTrash = (): Promise<never> =>
  Promise.reject(new XinuError('permission_missing', 'a try-out has no files of yours'));

/**
 * The parts of a try-out (R-569, the fourth wall): what thinks, remembers and reminds, and nothing that sends, reaches
 * a page, starts a program or moves a thing in the house. What is not in this list is not there, and no setting adds it.
 * A new part of the daemon is left out until somebody puts it here.
 */
export const tryModules = (o: {
  dir: DataDir;
  redactor: Redactor;
  link: () => HelperLink;
  shutdown: () => void;
  parts: () => Health[];
  /** The door to the models of the owner. */
  door: string;
}): ModuleEntry[] => {
  const { dir } = o;
  const folder = dir.root;
  const always = { whenPaused: true as const };
  return [
    { module: storeModule(o) },
    { module: helperModule(o), ...always },
    { module: modelsModule({ through: (models) => new Asker({ path: o.door, models }) }) },
    { module: modelControlModule() },
    { module: agentLoopModule() },
    { module: botsModule({ dir, version: () => o.link().health.appVersion }), ...always },
    { module: coreToolsModule({ folder, toTrash: noTrash }) },
    { module: skillsModule({ folder }) },
    { module: trackersModule() },
    { module: moneyModule() },
    { module: captureModule() },
    { module: taskRulesModule() },
    { module: tasksModule() },
    { module: routinesModule() },
    { module: voicesModule() },
    { module: policyModule({ dir }), ...always },
    { module: accessModule(), ...always },
    { module: silenceModule() },
    { module: attentionRulesModule() },
    { module: engineModule({ folder }), ...always, stopMs: GRACE_MS + 1000 },
    { module: ledgerModule({ dir, isCopy: true }), ...always },
    { module: purgeModule({ dir }), ...always },
    { module: memoryModule({ dir }) },
    { module: delegationModule({ dir }) },
    { module: schedulerModule({ dir }) },
    // The way in for other programs is that of the real one. There is no network, and none that could be looked at.
    { module: triggersModule({ dir, hookPort: null, isOffline: () => true }) },
    { module: attentionModule() },
    { module: vaultModule({}), ...always },
    { module: viewsModule(), ...always },
    { module: retentionModule({ dir }), ...always },
    { module: featuresModule(), ...always },
    {
      module: gatewayModule({
        // Its socket is beside the door (`wayIn`). One for a code cannot be opened there, and no device is paired here.
        listener: waysIn({ run: dirname(o.door), address: null }),
        release: BUILD_KIND === 'release',
      }),
      ...always,
    },
  ];
};
