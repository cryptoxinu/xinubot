import type {
  AuditLog,
  AutomationDigests,
  ContactsSent,
  Grants,
  LabelStore,
  OwnerAuthority,
  Policy,
  TrustChange,
  TrustFeed,
} from './types.ts';

/** What the policy engine gives to other parts of the daemon. */
export * from './types.ts';
export {
  onPolicyConfirm,
  registerFacts,
  registerFloor,
  registerGrantLimit,
  registerHelperGated,
  registerRepliedTo,
  registerSubjectRule,
  setUnattendedGate,
} from './registries.ts';

declare module '../host.ts' {
  interface PortMap {
    policy: Policy;
    /** The same object as `audit`, with what only its owner and a purge need. */
    auditLog: AuditLog;
    contactsSent: ContactsSent;
    grants: Grants;
    ownerAuthority: OwnerAuthority;
    trust: TrustFeed;
    /** L05. */
    labels: LabelStore;
    /** L19a, and empty until then. */
    automationDigests: AutomationDigests;
    /** L08: what `work` attaches to the trust feed as `host`. */
    hostTrust: (c: TrustChange) => Promise<void>;
  }
}
