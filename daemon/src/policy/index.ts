import type { LabelStore } from '../tools/types.ts';
import type { PolicyChanges } from './changes.ts';
import type { Mandates } from './mandates/index.ts';
import type {
  Access,
  AuditLog,
  AutomationDigests,
  ContactsSent,
  Correspondents,
  Grants,
  OwnerAuthority,
  OwnerOrder,
  Policy,
  TrustChange,
  TrustFeed,
} from './types.ts';

/** What the policy engine gives to other parts of the daemon. */
export * from './types.ts';
export type { Forgotten, Mandates, Proposer, Work } from './mandates/index.ts';
export { type Ask, type Condition, type SignatureReason, signature, term } from './asks.ts';
export {
  accessManifest,
  onPolicyChange,
  onPolicyConfirm,
  registerAudience,
  registerContactGroups,
  registerFacts,
  registerFloor,
  registerFolderPlace,
  registerGrantLimit,
  registerHelperGated,
  registerPurchase,
  registerNames,
  registerRepliedTo,
  registerServerTools,
  registerStoreAccess,
  registerCalendarSubject,
  registerSubjectRule,
  registerTermLimit,
  setUnattendedGate,
} from './registries.ts';
export { dropSettings, settingKeysOf } from './setting-rows.ts';

export { siteOfLookup } from './errand.ts';
export { siteOfDevice } from './hard-blocks.ts';
export { purgeRule } from './closed.ts';
export { blankDenial } from './untold.ts';

import type { HostRules, PolicyHost } from './host-rules.ts';

declare module '../host.ts' {
  interface PortMap {
    policy: Policy;
    /** Whether the owner has ordered an act in their open app (R-708). */
    ownerOrder: OwnerOrder;
    /** The same object as `audit`, with what only its owner and a purge need. */
    auditLog: AuditLog;
    contactsSent: ContactsSent;
    correspondents: Correspondents;
    access: Access;
    grants: Grants;
    /** Changes of the policy that wait for the owner, for the lane whose files hold some of it (L11). */
    policyChanges: Pick<
      PolicyChanges,
      'stage' | 'stageFor' | 'decline' | 'offerAgain' | 'offer' | 'offered' | 'endHostApproval'
    >;
    /** L42c. */
    mandates: Mandates;
    ownerAuthority: OwnerAuthority;
    trust: TrustFeed;
    /** L05. */
    labels: LabelStore;
    /** L19a, and empty until then. */
    automationDigests: AutomationDigests;
    /** L08: what `work` attaches to the trust feed as `host`. */
    hostTrust: (c: TrustChange) => Promise<void>;
    /** L08: what keeps the newest signed rule of each kind and key outside this process. */
    policyHost: PolicyHost;
    /** Asked before any other part reads what the owner has signed. */
    hostRules: Pick<HostRules, 'ask' | 'tell' | 'heard'>;
  }
}
