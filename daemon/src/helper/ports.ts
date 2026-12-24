import type {
  DateRow,
  DeviceRecord,
  HealthComponent,
  HealthResult,
  OwnerSigned,
  PairingOffer,
  SignedPairing,
} from '@xinu/proto';
import type { EngineControl } from '../ports.ts';
import type { Helper } from './client.ts';

/** The daemon's own key, read once from Xinu Host before anything else starts. */
export interface IdentityKey {
  /** base64url of the 65 bytes of the point. */
  publicKey(): string;
  /** ECDSA P-256 with SHA-256, as the 64 bytes `r || s`. */
  sign(data: Uint8Array): Uint8Array;
}

/**
 * Pairing as the gateway sees it (L02). Each answers after Xinu Host has made its own checks. `confirm` and `enrol`
 * throw `outcome_unknown` when no answer came: the device may be stored there. `forget` settles that, and may be repeated.
 */
export interface PairingHost {
  /** True once the owner agreed on both screens and the key is active at Xinu Host. */
  confirm(p: {
    pairingId: string;
    request: SignedPairing;
    deviceId: string;
    daemonPub: string;
    sixDigits: string;
  }): Promise<boolean>;
  /**
   * The attempt is over here, for instance by the phone's no: its window at the Mac closes. An id that is unknown there,
   * or whose pairing is over, changes nothing.
   */
  cancel(pairingId: string): Promise<void>;
  enrol(p: { deviceId: string; keyId?: string; owner: OwnerSigned; offer: PairingOffer }): Promise<boolean>;
  forget(deviceId: string, keyIds: string[]): Promise<void>;
  retire(keyId: string, activates?: string): Promise<void>;
}

/** Carries a value typed on another device to the Keychain and keeps nothing. */
export interface SecretCarrier {
  put(name: string, value: string): Promise<void>;
}
/** Values stay in the memory of the caller: never in a file, a log, an argument or the environment. */
export interface SecretSource {
  get(name: string): Promise<string>;
}
export interface HostProbe {
  sample(): Promise<{ loadPerCore: number; freeDiskBytes: number }>;
}

/** Every clock that can stop something (R-122). */
export interface Dates {
  /** In `wire` only: a source and how to read it. */
  register(source: string, read: () => DateRow[]): void;
  /** The rows of every source that could be read, and the names of the others: "not known". */
  read(): { rows: DateRow[]; notKnown: string[] };
}

/** What the daemon knows of the Mac it runs on. */
export interface HostStatus {
  /** The gateway says so once it listens. Until then `daemon.status` answers that nothing is served. */
  serving(port: number | null): void;
  /** The last health of Xinu Host; null while it could not be asked. */
  health(): HealthResult | null;
}

/** What only Xinu Host knows, for `GET /health`. */
export interface HealthParts {
  components(): HealthComponent[];
  dates(): DateRow[];
}

// The gateway (L02) and the policy engine (L06) provide these. Until they do, the calls that need one answer
// `unsupported`.
export interface PairingService {
  /** `pairingId` names this one attempt, before and after its claim. */
  begin(): { pairingId: string; code: string; qr: string; expiresAt: number };
  /** Ends the attempt with this id, begun or claimed or from an offer. Any other id changes nothing. */
  cancel(pairingId: string): void;
  /** A Mac that is known keeps its `deviceId`; each of its offers is an attempt of its own. */
  openOffer(o: PairingOffer): {
    pairingId: string;
    deviceId: string;
    daemonPub: string;
    sixDigits: string;
    expiresAt: number;
  };
  /** 'active' only when the new device's own answer is yes as well; 'declined' on a no or when the time runs out. */
  hostSaidYes(pairingId: string, keyId?: string): Promise<'active' | 'declined'>;
  /** Null: the owner declined. */
  confirmOffer(pairingId: string, hostTag: string | null): Promise<'active' | 'declined'>;
}
/** The part of `DeviceService` that Xinu Host uses. */
export interface DeviceList {
  list(): DeviceRecord[];
  revoke(deviceId: string, by: string): void;
}
export interface TrustedKeys {
  enrolled(p: { keyId: string; deviceId: string; owner: OwnerSigned; offer: PairingOffer }): void;
}

declare module '../host.ts' {
  interface PortMap {
    helper: Helper;
    identity: IdentityKey;
    pairingHost: PairingHost;
    secretCarrier: SecretCarrier;
    secretSource: SecretSource;
    hostProbe: HostProbe;
    dates: Dates;
    hostStatus: HostStatus;
    healthParts: HealthParts;
    engine: EngineControl;
    pairing: PairingService;
    devices: DeviceList;
    trustFeed: TrustedKeys;
  }
}
