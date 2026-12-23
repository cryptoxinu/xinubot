import type {
  AuditLog,
  ContactsSent,
  Grants,
  LabelStore,
  OwnerAuthority,
  Policy,
  TrustFeed,
} from './types.ts';

/** What the policy engine gives to other parts of the daemon. */
export * from './types.ts';
export {
  onPolicyConfirm,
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
  }
}
