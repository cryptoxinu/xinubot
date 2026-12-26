import type { Json, RouteId } from '@xinu/proto';
import type { FileWords } from '../bots/file-words.ts';
import type { Host } from '../host.ts';
import type { LinkSetting } from '../link/choice.ts';
import type { LateWords } from './late-words.ts';
import type { Intake } from '../vault/intake.ts';
import type { OwnerWords } from './accept.ts';
import type { Mutations } from '../routes.ts';
import type { Devices } from './devices.ts';
import type { Newcomers } from './newcomers.ts';
import type { Offered } from './offered.ts';
import type { Offers } from './offers.ts';
import type { Owners } from './owners.ts';
import type { OwnerSignedBodies } from './owner-signed.ts';
import type { Pairing } from './pairing.ts';
import type { PresenceBook } from './presence.ts';
import type { Streams } from './stream.ts';
import type { Sync } from './sync.ts';

/** What the parts of the gateway share. The host is asked for only after `wire`. */
export interface Parts {
  host: () => Host;
  devices: Devices;
  newcomers: Newcomers;
  offers: Offers;
  offered: Offered;
  owners: Owners;
  ownerSigned: OwnerSignedBodies;
  pairing: Pairing;
  presence: PresenceBook;
  intake: Intake;
  late: LateWords;
  words: OwnerWords;
  files: FileWords;
  sync: Sync;
  link: LinkSetting;
  /** What Xinu Host must know of the link has changed. */
  linkChanged: () => void;
  /** While an unfinished update waits for the owner: the routes that answer (L86). Every other one says so. */
  only: { routes: ReadonlySet<RouteId>; why: () => Error } | null;
}

/** What exists once the daemon serves. */
export interface Serving extends Parts {
  mutations: Mutations;
  streams: Streams;
}

export const asJson = (v: object): Json => v as unknown as Json;
