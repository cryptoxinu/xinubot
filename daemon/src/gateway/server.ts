import {
  type IncomingMessage,
  STATUS_CODES,
  type Server,
  type ServerResponse,
  createServer,
} from 'node:http';
import { type Duplex, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type {
  HelloAnswer,
  HelloRequest,
  Json,
  JsonObject,
  OwnerBody,
  OwnerSigned,
  MandateSelection,
  RecoveryProofRequest,
  RestorePartQuery,
  SignedAuthority,
  SignedPairing,
  SuccessorAnswer,
  SuccessorRequest,
} from '@xinu/proto';
import { ROUTE_CHECKS } from '@xinu/proto/checks';
import { parseSignedBody } from '@xinu/proto/signing';
import { HEADERS, PROTOCOL, helloText } from '@xinu/proto/wire';
import { withDeadline } from '../clock.ts';
import { XinuError, diskError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, routes } from '../routes.ts';
import { PART_TYPE } from '../store/blob-rows.ts';
import type { OpAnswer, Tx } from '../store/index.ts';
import { isInTry } from '../try/routes.ts';
import { MAX_FILE, noTry, refuseSigned } from '../try/way.ts';
import { type Claims, checkSignature, readClaims } from './auth.ts';
import {
  CutOff,
  JSON_MS,
  MAX_BLOB_BYTES,
  MAX_JSON,
  MAX_PAIRING,
  checkLength,
  readBody,
  readJson,
  readQuery,
  uploadMs,
  wholeBody,
} from './body.ts';
import { partOf } from '../installation/incoming.ts';
import { noteUse } from '../installation/unused.ts';
import { Connections } from './connections.ts';
import { successorProofs } from './continuity.ts';
import type { Device } from './devices.ts';
import { type HttpError, bare, httpError } from './errors.ts';
import { Failures } from './failures.ts';
import { Files, UNKNOWN_TYPE, eraseAll, mediaTypeOf, noteUpload, partsTooMany } from './files.ts';
import { daemonKeyHash, hexDigest, signAnswer, signText } from './identity.ts';
import { epochOf } from './meta.ts';
import { Nonces, isNonce } from './nonces.ts';
import { Silent } from './pairing.ts';
import { type Serving, asJson } from './parts.ts';
import { LASTING, mayCall } from './permissions.ts';
import { type Door, type Listener, requestChecks, transients } from './ports.ts';
import { hidden } from './private.ts';
import { HEAVY, Turns } from './heavy.ts';
import { type InTry, type Match, findAnywhere } from './router.ts';
import { Upgrades } from './upgrade.ts';
import { deedOf } from './under-question.ts';
import { outside } from './versions.ts';

const HEAD_BYTES = 16 * 1024;
/** Two full packets, and no more than was sent. */
const FILL = /^x{1,2400}$/;
const HEAD_MS = 5000;
const KEEP_ALIVE_MS = 65_000;
const STRANGER_MS = 10_000;
const QUIET_MS = 60_000;
const FINISH_MS = 2000;
const HELLOS_PER_SECOND = 20;
/** Of the large reads so many are answered at a time, and of one device so many (R-066). */
const READS = { most: 4, each: 2 };
/** Who has not taken such an answer by then loses the connection, and others have their turn. */
const TAKE_MS = 120_000;

/**
 * All that a connection reaches which came with the key of a pairing code. After a restore a phone asks for the proof of
 * the daemon before it says who it is (R-544).
 */
const PAIRING: ReadonlySet<string> = new Set([
  ...[
    'POST /hello',
    'POST /pair/successor',
    'POST /pair/complete',
    'GET /pair/status',
    'POST /recovery/proof',
  ],
]);

/** Their body is a file, or a part of one. */
const TO_RESTORE = 'PUT /restore/staging/{name}';
const BRINGS_BYTES: ReadonlySet<string> = new Set(['POST /blobs', 'POST /blobs/parts', TO_RESTORE]);
/** Of these only the name is kept, not even a digest that could be tried against guesses (rule 24). */
const TAKES_A_SECRET: ReadonlySet<string> = new Set([
  ...['POST /secrets/{name}', 'POST /secrets/vault', 'POST /secrets/once/{id}'],
  // The PIN of the owner, or their recovery key.
  ...['POST /lock/unlock', 'POST /lock/pin'],
]);

/** A request whose signature was checked. */
export interface Caller {
  device: Device;
  claims: Claims;
  match: Match;
}

/** Of one request: where it goes, and what is in it as far as that may be kept. */
const digestOf = (req: IncomingMessage, content: string): string =>
  hexDigest(`${req.method ?? ''} ${req.url ?? ''}\n${content}`);

/** The HTTP side of the gateway. Every request passes the checks of rule 2 in their order. */
export class GatewayServer {
  readonly #p: Serving;
  readonly #h: Host;
  #hosts: ReadonlySet<string> = new Set();
  readonly #listener: Listener;
  readonly #startedAt: number;
  readonly #nonces: Nonces;
  readonly #connections: Connections;
  readonly #failures: Failures;
  readonly #upgrades: Upgrades;
  readonly #server: Server;
  readonly #busy = new Set<Promise<void>>();
  /** One at a time for each operation, as its work before the transaction is not covered by the stored answer. */
  readonly #ops = new Map<string, Promise<unknown>>();
  readonly #reads = new Turns(READS);
  /** The connections whose greeting named a range that shares no version with ours. */
  readonly #tooOld = new WeakMap<Duplex, XinuError>();
  /** The connections that came through another door than the listener's own. */
  readonly #doors = new WeakMap<Duplex, Door>();
  #hellos: number[] = [];
  #stopping = false;

  constructor(o: { parts: Serving; listener: Listener; startedAt: number }) {
    this.#p = o.parts;
    this.#h = o.parts.host();
    this.#listener = o.listener;
    this.#startedAt = o.startedAt;
    const { clock, log } = this.#h;
    this.#nonces = new Nonces(clock);
    this.#connections = new Connections(clock);
    this.#failures = new Failures(clock, log);
    this.#upgrades = new Upgrades({ parts: o.parts, ended: (id) => this.#connections.endOf(id) });
    this.#server = createServer({
      ...{ maxHeaderSize: HEAD_BYTES, headersTimeout: HEAD_MS, connectionsCheckingInterval: 1000 },
      // The time of a body is watched by `readBody`, since a large file may take long.
      ...{ requestTimeout: 0, keepAliveTimeout: KEEP_ALIVE_MS },
    });
    this.#server.on('connection', (socket) => this.#connections.add(socket));
    this.#server.on('request', (req, res) => this.#track(this.#request(req, res)));
    this.#server.on('checkContinue', (req: IncomingMessage, res: ServerResponse) => {
      this.#track(this.#request(req, res));
    });
    this.#server.on('upgrade', (req, socket, head) => {
      this.#track(this.#upgrade(req, socket, head));
    });
    this.#server.on('clientError', (_e, socket) => {
      this.#failures.add('malformed');
      const e = new XinuError('invalid_argument', 'not a request');
      this.#connections.end(socket, rawAnswer(httpError(e, ''), {}));
    });
  }

  async listen(): Promise<void> {
    await this.#listener.open(
      (connection, from) => {
        if (from !== undefined) this.#doors.set(connection, from);
        this.#server.emit('connection', connection);
      },
      (e) => this.#h.log.error('gateway.server', e),
    );
    this.#hosts = new Set(this.#listener.names.map((name) => name.toLowerCase()));
    // It listens nowhere itself. Without the word it would not watch for heads that never come.
    this.#server.emit('listening');
  }

  /** Rule 26. */
  async stop(): Promise<void> {
    this.#stopping = true;
    this.#reads.close();
    this.#listener.close();
    // Its idle connections and its own watch.
    this.#server.close();
    const late = (): Error => new XinuError('timeout', 'a request was left behind');
    try {
      await withDeadline(this.#h.clock, FINISH_MS, Promise.all(this.#busy), late);
    } catch (e) {
      this.#h.log.error('gateway.stop', e);
    }
    await this.#upgrades.close();
    this.#connections.closeAll();
    this.#failures.close();
  }

  #track(work: Promise<void>): void {
    const done = work.catch((e: unknown) => this.#h.log.error('gateway.fault', e));
    this.#busy.add(done);
    void done.finally(() => this.#busy.delete(done));
  }

  /** Host, origin and route: what a request must have before anybody asks who sent it. */
  #head(req: IncomingMessage, method: string): Match {
    const door = this.#doors.get(req.socket);
    const name = (req.headers.host ?? '').toLowerCase();
    if (!(door === undefined ? this.#hosts.has(name) : door.names.includes(name))) {
      throw new XinuError('unauthenticated', 'not an address of this daemon');
    }
    if (req.headers.origin !== undefined) throw new XinuError('unauthenticated', 'no web page may call here');
    const match = findAnywhere(method, req.url ?? '');
    if (match === null) throw new XinuError('not_found', 'no such route');
    // A code opens the way to pairing, and to no other route, also for a device that is paired (R-352).
    if (door?.pairingOnly === true && (match.inTry !== undefined || !PAIRING.has(match.id)))
      throw new XinuError('unauthenticated', 'this way leads to pairing alone');
    if (match.route.auth === 'none') this.#isOpen(match);
    return match;
  }

  /** Who sent it, and whether the signature, the time and the nonce are right. */
  #verify(req: IncomingMessage, match: Match, res?: ServerResponse): Caller {
    const claims = readClaims(req);
    const device = this.#h.store.readTx((r) => this.#p.devices.find(r, claims.device));
    if (device === null) throw new XinuError('unauthenticated', 'no such device');
    this.#checkSignature(req, claims, device.signPub);
    this.#connections.verified(req.socket, res && { deviceId: device.id, req, res });
    return { device, claims, match };
  }

  #checkSignature(req: IncomingMessage, claims: Claims, pub: string): void {
    const { clock } = this.#h;
    checkSignature(req, claims, { pub, clock, startedAt: this.#startedAt, nonces: this.#nonces });
  }

  #isOpen(match: Match): void {
    if (this.#p.only?.routes.has(match.id) === false) throw this.#p.only.why();
  }

  /** What a device that is known may do. Its refusals are signed. */
  #admit({ device, match }: Caller): void {
    this.#p.offered.called(device.id);
    try {
      this.#p.devices.called(device);
    } catch (e) {
      this.#h.log.error('gateway.called', e);
    }
    if (device.revoked) throw new XinuError('device_revoked', 'this device was revoked');
    if (match.inTry !== undefined && !isInTry(match.id))
      throw new XinuError('not_found', 'a try-out has no such route');
    if (!mayCall(device.kind, match.id)) {
      throw new XinuError('policy_blocked', `a device of the kind ${device.kind} may not do this`);
    }
    this.#isOpen(match);
    this.#ask(match, device);
    const place = this.#h.optional('installation');
    // Before the notice nothing is synchronised, so the entries of a ledger cannot come first.
    const isBefore = place?.notice() === 'pending' && place.beforeNotice(match.id);
    if (
      !isBefore &&
      match.id !== 'POST /sync/ledger' &&
      this.#h.optional('ledgerPort')?.pending(device.id) === true
    ) {
      throw new XinuError('conflict', 'send the entries of your ledger first', { reason: 'ledger_pending' });
    }
    try {
      this.#p.devices.contact(device);
    } catch (e) {
      // A full disk must not keep the owner from reading. The next request tries it again.
      this.#h.log.error('gateway.contact', e);
    }
    this.#p.devices.sendHostCalls();
  }

  async #request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const began = this.#h.clock.now();
    let match: Match | null = null;
    let caller: Caller | null = null;
    try {
      if (this.#stopping) {
        req.socket.destroy();
        return;
      }
      match = this.#head(req, req.method ?? '');
      // A try-out is for devices that are known, whatever the route asks for elsewhere.
      if (match.route.auth === 'none' && match.inTry === undefined) {
        this.#ask(match, null);
        if (match.id !== 'POST /hello') this.#fits(req.socket);
        await this.#open(req, res, match);
        return;
      }
      caller = this.#verify(req, match, res);
      this.#admit(caller);
      this.#mayStill(caller);
      await this.#serve(req, res, caller);
      this.#h.log.info('gateway.request', {
        ...{ route: match.id, status: res.statusCode, ms: this.#h.clock.now() - began },
      });
    } catch (e) {
      if (e instanceof Silent || e instanceof CutOff || req.socket.destroyed) {
        req.socket.destroy();
        return;
      }
      this.#refuse(req, res, e, { caller, match, began });
    }
  }

  #refuse(
    req: IncomingMessage,
    res: ServerResponse,
    thrown: unknown,
    o: { caller: Caller | null; match: Match | null; began: number },
  ): void {
    const { caller, match, began } = o;
    const requestId = randomUUID();
    const known = diskError(thrown);
    const error = httpError(known, requestId);
    if (error.status === 500) this.#h.log.error('gateway.fault', thrown, { route: match?.id, requestId });
    if (res.headersSent) {
      // Half an answer is on its way: only the end of the connection says that the rest is missing.
      req.socket.destroy();
      return;
    }
    if (caller === null) this.#failures.add(error.body.code);
    else {
      const ms = this.#h.clock.now() - began;
      this.#h.log.info('gateway.request', { route: match?.id, status: error.status, ms });
    }
    if (caller !== null && (req.complete || !hasBody(req))) {
      this.#send(res, error.status, asJson(error.body), caller.claims.nonce);
      return;
    }
    // The body was not read and will not be, so this connection has no use any more.
    const nonce = caller?.claims.nonce;
    this.#connections.end(req.socket, this.#raw(error, nonce, req.headers[HEADERS.fill]));
  }

  #raw(error: HttpError, nonce?: string, asked?: string | string[]): string {
    const fill = typeof asked === 'string' && FILL.test(asked) ? { [HEADERS.fill]: asked } : {};
    if (nonce === undefined) return rawAnswer(error, fill);
    const body = hexDigest(JSON.stringify(error.body));
    const signature = signAnswer(this.#h.port('identity'), { nonce, status: error.status, body });
    return rawAnswer(error, { ...fill, [HEADERS.daemonSignature]: signature });
  }

  #send(res: ServerResponse, status: number, body: Json, nonce: string | null): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      ...{ 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
      'cache-control': 'no-store',
      ...(nonce === null ? {} : { [HEADERS.daemonSignature]: this.#sign(nonce, status, hexDigest(text)) }),
    });
    res.end(text);
  }

  #sign(nonce: string, status: number, body: string): string {
    return signAnswer(this.#h.port('identity'), { nonce, status, body });
  }

  // The routes without a device key.

  async #open(req: IncomingMessage, res: ServerResponse, match: Match): Promise<void> {
    const nonceGiven = req.headers[HEADERS.nonce];
    const nonce = typeof nonceGiven === 'string' && isNonce(nonceGiven) ? nonceGiven : '';
    if (match.id === 'GET /pair/status') return this.#pairStatus(req, res);
    if (match.id === 'POST /pair/complete') {
      const body = await this.#strangerBody(req, res, match);
      this.#send(res, 200, asJson(this.#p.pairing.complete(body as unknown as SignedPairing)), nonce);
      return;
    }
    if (match.id === 'POST /hello') {
      const body = await this.#strangerBody(req, res, match);
      this.#send(res, 200, asJson(this.#greet(req.socket, body as unknown as HelloRequest)), null);
      return;
    }
    if (match.id === 'POST /pair/successor') {
      const body = await this.#strangerBody(req, res, match);
      this.#send(res, 200, asJson(this.#succeeds(body as unknown as SuccessorRequest)), nonce);
      return;
    }
    if (match.id === 'POST /recovery/proof') {
      const body = await this.#strangerBody(req, res, match);
      const answer = await this.#p.pairing.prove(body as unknown as RecoveryProofRequest);
      this.#send(res, 200, asJson(answer), nonce);
      return;
    }
    throw new XinuError('unsupported', 'nothing answers here yet');
  }

  #succeeds({ nonce }: SuccessorRequest): SuccessorAnswer {
    if (!isNonce(nonce)) throw new XinuError('invalid_argument', 'the nonce has 16 bytes');
    this.#mayGreet();
    const ledger = this.#h.optional('ledgerPort');
    const hash = daemonKeyHash(this.#h.port('identity'));
    return {
      proofs: this.#h.store.readTx((r) => successorProofs(r, { ledger, nonce, daemonKeyHash: hash })),
    };
  }

  async #strangerBody(req: IncomingMessage, res: ServerResponse, match: Match): Promise<JsonObject> {
    checkLength(req, MAX_PAIRING);
    this.#continue(req, res);
    const limits = { maxBytes: MAX_PAIRING, wholeMs: STRANGER_MS };
    const body = readJson(await wholeBody(req, this.#h.clock, limits));
    if (ROUTE_CHECKS[match.id].body?.(body) === false) {
      throw new XinuError('invalid_argument', 'the body does not fit the route');
    }
    return body;
  }

  /** Proves the key whatever the ranges are, so that Deny and Stop can follow from a side that is too old. */
  #greet(connection: Duplex, { nonce, protocol }: HelloRequest): HelloAnswer {
    if (!isNonce(nonce)) throw new XinuError('invalid_argument', 'the nonce has 16 bytes');
    const not = outside(protocol);
    this.#mayGreet();
    if (not === null) this.#tooOld.delete(connection);
    else this.#tooOld.set(connection, not.error);
    const said = { protocol: PROTOCOL, ...(not === null ? {} : { refused: not.code }) };
    const key = this.#h.port('identity');
    return { daemonPub: key.publicKey(), ...said, signature: signText(key, helloText({ nonce, ...said })) };
  }

  #ask({ id, params }: Pick<Match, 'id' | 'params'>, device: Device | null): void {
    for (const name of requestChecks.keys()) requestChecks.get(name)?.(id, device, params);
  }

  #fits(connection: Duplex): void {
    const error = this.#tooOld.get(connection);
    if (error !== undefined) throw error;
  }

  #mayGreet(): void {
    const now = this.#h.clock.now();
    this.#hellos = this.#hellos.filter((at) => at > now - 1000);
    if (this.#hellos.length >= HELLOS_PER_SECOND)
      throw new XinuError('timeout', 'too many at once', { perSecond: HELLOS_PER_SECOND });
    this.#hellos.push(now);
  }

  #pairStatus(req: IncomingMessage, res: ServerResponse): void {
    checkLength(req, 0);
    const claims = readClaims(req);
    const known = this.#p.pairing.keyFor(claims.device);
    if (known === 'ended') throw new XinuError('not_found', 'this pairing was declined or has run out');
    // The same words as for a key that waits, so that nobody learns which keys are known.
    if (known === null) throw new XinuError('pairing_pending', 'waiting for both answers');
    this.#checkSignature(req, claims, known.pub);
    this.#connections.verified(req.socket);
    try {
      // What stands here still is what an offer from before has left. The Mac waits for the answer to its new one.
      if (known.device !== null && this.#p.offered.isWaiting(known.device.id))
        throw new XinuError('pairing_pending', 'waiting for both answers');
      const status = this.#p.pairing.status(known.device);
      const link = this.#p.offered.answered(status.deviceId);
      this.#send(res, 200, asJson({ ...status, ...(link === undefined ? {} : { link }) }), claims.nonce);
    } catch (e) {
      const { status, body } = httpError(e, randomUUID());
      this.#send(res, status, asJson(body), claims.nonce);
    }
  }

  // The routes of a paired device.

  #continue(req: IncomingMessage, res: ServerResponse): void {
    if (req.headers.expect?.toLowerCase() === '100-continue') res.writeContinue();
  }

  async #serve(req: IncomingMessage, res: ServerResponse, caller: Caller): Promise<void> {
    const { match, claims, device } = caller;
    const { id, route, params } = match;
    if (match.inTry !== undefined) return this.#passOn(req, res, caller, match.inTry);
    if (BRINGS_BYTES.has(id)) {
      this.#fits(req.socket);
      if (id === TO_RESTORE) return this.#takeBack(req, res, caller);
      noteUse(this.#h.store, id, params, this.#h.clock.now());
      return this.#upload(req, res, caller);
    }
    const checks = ROUTE_CHECKS[id];
    const maxBytes = checks.body === null ? 0 : MAX_JSON;
    checkLength(req, maxBytes);
    const epoch = this.#epoch(caller);
    this.#continue(req, res);
    const limits = { maxBytes, digest: claims.body, quietMs: QUIET_MS, wholeMs: JSON_MS };
    const bytes = await wholeBody(req, this.#h.clock, limits);
    if (bytes.length > 0) {
      // It can have taken minutes.
      this.#mayStill(caller);
      this.#ask(match, device);
    }
    const query = readQuery((req.url ?? '').replace(/^[^?]*\??/, ''), checks.whole);
    const body = checks.body === null ? null : readJson(bytes);
    // Of the decisions only the deny is for sides of any age.
    const lasts = id === 'POST /actions/{id}/decision' ? body?.['decision'] === 'deny' : LASTING.has(id);
    if (!lasts) this.#fits(req.socket);
    const fits = checks.query === null ? Object.keys(query).length === 0 : checks.query(query);
    if (!fits) throw new XinuError('invalid_argument', 'the query does not fit the route');
    if (body !== null && !mayLackKey(match, body)) {
      throw new XinuError('needs_approval', 'this needs a signature of the approval key');
    }
    if (checks.body?.(body) === false)
      throw new XinuError('invalid_argument', 'the body does not fit the route');

    noteUse(this.#h.store, id, params, this.#h.clock.now());
    const c: CallContext = { deviceId: device.id, kind: device.kind, epoch };
    const q: RouteInput = { params, query, body };
    if (id === 'GET /blobs/{sha}') return this.#download(req, res, caller, params['sha'] ?? '');
    if (id === 'GET /exports/{id}/file') return this.#sendExport(req, res, caller, params['id'] ?? '');
    if (id === 'GET /backup/relay/{name}') return this.#sendRelay(req, res, caller, params['name'] ?? '');
    if (HEAVY.has(id)) await this.#turn(res, device.id);
    const send = (a: OpAnswer): void => this.#send(res, a.status, a.response, claims.nonce);
    if (route.transient) send(await this.#transient(req, caller, q, c));
    else if (route.mutation) send(await this.#mutation(req, caller, q, c));
    else send(await this.#plain(res, caller, q, c));
  }

  /** To the try-out and back (L95). The app is known here, and it hears the real daemon in any case. */
  async #passOn(req: IncomingMessage, res: ServerResponse, caller: Caller, to: InTry): Promise<void> {
    this.#fits(req.socket);
    const { claims, device, match } = caller;
    const isFile = BRINGS_BYTES.has(match.id);
    const maxBytes = isFile ? MAX_FILE : ROUTE_CHECKS[match.id].body === null ? 0 : MAX_JSON;
    checkLength(req, maxBytes);
    const way = this.#h.optional('tryOut')?.way(to.id) ?? null;
    if (way === null) throw noTry();
    this.#continue(req, res);
    const limits = { maxBytes, digest: claims.body, quietMs: QUIET_MS, wholeMs: JSON_MS };
    const body = await wholeBody(req, this.#h.clock, limits);
    this.#mayStill(caller);
    // Read from a copy, as reading wipes it.
    if (match.route.approvalKey !== null) refuseSigned(readJson(Buffer.from(body)));
    const answer = await way.ask({
      ...{ deviceId: device.id, method: match.route.method, path: to.path, epoch: claims.epoch, body },
      type: isFile ? req.headers['content-type'] : 'application/json',
    });
    // It can have taken a minute, and nothing goes on to a device that has ended.
    this.#mayStill(caller);
    if (isGone(res)) throw new CutOff();
    res.writeHead(answer.status, {
      ...{ 'content-type': answer.type, 'content-length': answer.body.length },
      ...{ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
      [HEADERS.daemonSignature]: this.#sign(claims.nonce, answer.status, hexDigest(answer.body)),
    });
    res.end(answer.body);
  }

  /** Waits until this device may load a page, and holds its place until the answer has been taken. */
  async #turn(res: ServerResponse, deviceId: string): Promise<void> {
    const gone = new AbortController();
    const leave = (): void => gone.abort(new CutOff());
    res.once('close', leave);
    const end = await this.#reads.take(deviceId, gone.signal);
    res.off('close', leave);
    if (this.#stopping || isGone(res)) {
      end();
      throw new CutOff();
    }
    // Behind an unfinished answer only the request has the connection that must be closed.
    const late = this.#h.clock.setTimer(TAKE_MS, () => res.req.socket.destroy());
    res.once('close', () => {
      late.cancel();
      end();
    });
  }

  /** Whatever changes something names the epoch it was made in (rule 15). */
  #epoch({ claims, match }: Caller): number {
    const now = this.#h.store.head().epoch;
    if (!match.route.mutation && match.id !== 'PUT /state/{key}') return now;
    if (claims.epoch === '') throw new XinuError('invalid_argument', 'a change names its epoch');
    if (Number(claims.epoch) !== now)
      throw new XinuError('stale_epoch', 'made before a restore', { epoch: now });
    return now;
  }

  /** Of a route that nobody answers: a part of this start is missing, or the version does not have it. */
  #nobody(): XinuError {
    const isShort = this.#h.without().length > 0;
    return new XinuError(
      'unsupported',
      isShort ? 'Not available now: a part of Xinu Bot is off' : 'no part of this version does this yet',
    );
  }

  async #plain(res: ServerResponse, caller: Caller, q: RouteInput, c: CallContext): Promise<OpAnswer> {
    const { id, route } = caller.match;
    const h = routes.get(id);
    if (h === undefined) throw this.#nobody();
    const { owners } = this.#p;
    await (route.method === 'GET' ? owners.forRead(routes.moduleOf(id)) : owners.need(routes.moduleOf(id)));
    this.#mayStill(caller);
    const prepared = await h.prepare?.(q, c);
    // A read that nobody waits for any more is not made, and ends no snapshot of the same device.
    if (route.method === 'GET' && isGone(res)) throw new CutOff();
    return this.#h.store.tx((t) => {
      this.#stillIn(t, caller);
      const { status, response } = h.handle(t, q, c, prepared);
      return { status, response: h.present === undefined ? (response as Json) : h.present(t, response, c) };
    });
  }

  async #mutation(req: IncomingMessage, caller: Caller, q: RouteInput, c: CallContext): Promise<OpAnswer> {
    const { id, route } = caller.match;
    const h = routes.get(id);
    if (h === undefined) throw this.#nobody();
    const body = q.body as JsonObject;
    const clientOpId = body['clientOpId'] as string;
    const content = TAKES_A_SECRET.has(id) ? '' : caller.claims.body;
    const op = {
      ...{ deviceId: c.deviceId, clientOpId, route: id },
      ...{ bodyDigest: digestOf(req, content), blindDigest: digestOf(req, '') },
    };
    return this.#oneAtATime(JSON.stringify([c.deviceId, clientOpId]), async () => {
      const { store } = this.#h;
      this.#mayStill(caller);
      let first = (t: Tx): void => this.#stillPaired(t, caller, c);
      if (route.approvalKey !== null && store.findOp(op) === null) {
        const spend = this.#authority(caller, body, c);
        first = (t) => {
          this.#stillPaired(t, caller, c);
          spend(t);
        };
      }
      const last = (t: Tx, response: Json): void => {
        const deed = deedOf(id, q, response);
        if (deed !== null) this.#p.newcomers.did(t, c.deviceId, deed);
      };
      const answer = await this.#p.mutations.answer(op, q, c, { first, last });
      if (h.present === undefined) return answer;
      return { status: answer.status, response: store.tx((t) => h.present?.(t, answer.response, c) ?? null) };
    });
  }

  /**
   * Asked again after every wait: a revocation can have come meanwhile, and so can a question about the device, while
   * which it does nothing that "This was not me" could not take back (R-530).
   */
  #stillIn(r: Parameters<Serving['devices']['find']>[0], { device, match }: Caller): void {
    if (this.#p.devices.find(r, device.id)?.revoked !== false)
      throw new XinuError('device_revoked', 'this device was revoked');
    this.#p.newcomers.mayCall(r, match.id, device);
  }
  #mayStill(caller: Caller): void {
    this.#h.store.readTx((r) => this.#stillIn(r, caller));
  }

  /** The same, and a restore. */
  #stillPaired(t: Tx, caller: Caller, c: CallContext): void {
    this.#stillIn(t, caller);
    if (epochOf(t) !== c.epoch) throw new XinuError('stale_epoch', 'made before a restore');
  }

  /** Rule 13, before the handler. What it returns spends the signature in the transaction of the operation. */
  #authority({ match, device }: Caller, body: JsonObject, c: CallContext): (t: Tx) => void {
    const { store } = this.#h;
    const nothing = (): void => undefined;
    const kinds = match.route.approvalKey ?? [];
    const signed = (body['authority'] ?? body['owner']) as unknown as
      OwnerSigned | SignedAuthority | undefined;
    // A sheet spends its nonce where it is written, once for each sheet of the request.
    const { selections = [], selection } = body as unknown as Partial<
      Record<'selections', MandateSelection[]> & Record<'selection', MandateSelection>
    >;
    for (const { sheet, terms } of selection === undefined ? selections : [selection]) {
      store.readTx((r) => this.#p.ownerSigned.verify(r, sheet, ['mandate'], device.id));
      for (const g of terms) this.#checkForm(g, 'grant', device.id);
    }
    if (signed === undefined) {
      const grants = (body['grants'] ?? []) as unknown as SignedAuthority[];
      for (const g of grants) this.#checkForm(g, 'grant', device.id);
      return nothing;
    }
    if ('kind' in signed) {
      this.#checkForm(signed, 'approval', device.id);
      const grant = body['grant'] as unknown as SignedAuthority | undefined;
      if (grant !== undefined) this.#checkForm(grant, 'grant', device.id);
      return nothing;
    }
    const own = kinds.filter((k): k is OwnerBody['kind'] => k !== 'approval' && k !== 'grant');
    c.signed = store.readTx((r) => this.#p.ownerSigned.verify(r, signed, own, device.id));
    return (t) => void this.#p.ownerSigned.check(t, signed, own, device.id);
  }

  /** A `SignedAuthority` goes on to L06, which checks the key, the signature, the policy version and the use. */
  #checkForm(s: SignedAuthority, kind: 'approval' | 'grant', deviceId: string): void {
    let body;
    try {
      if (s.kind !== kind) throw new TypeError('another kind');
      body = parseSignedBody(s.body, kind === 'approval' ? ['approval', 'approval_series'] : ['grant']);
    } catch {
      throw new XinuError('approval_mismatch', `the route takes a signed body of the kind ${kind}`);
    }
    if (body.deviceId !== deviceId) throw new XinuError('approval_mismatch', 'signed for another device');
    if (body.epoch !== this.#h.store.head().epoch)
      throw new XinuError('stale_epoch', 'signed before a restore');
    const until = body.kind === 'grant' ? body.notAfter : body.expiresAt;
    if (until <= this.#h.clock.now()) throw new XinuError('approval_expired', 'the time is over');
  }

  /** SEC-171: claimed first, run once, and any repeat only tells the present state. */
  async #transient(req: IncomingMessage, caller: Caller, q: RouteInput, c: CallContext): Promise<OpAnswer> {
    const h = transients.get(caller.match.id);
    if (h === undefined) throw this.#nobody();
    const clientOpId = (q.body as JsonObject)['clientOpId'] as string;
    const { store } = this.#h;
    const known = store.readTx((r) =>
      r
        .prepare('SELECT 1 FROM client_ops WHERE device_id = ? AND client_op_id = ?')
        .get([c.deviceId, clientOpId]),
    );
    // Before it is taken: a module that is off would leave it claimed for good.
    if (known === undefined) await this.#p.owners.need(transients.moduleOf(caller.match.id));
    this.#mayStill(caller);
    const { claimed, op } = store.claimOp({
      ...{ deviceId: c.deviceId, clientOpId, route: caller.match.id },
      blindDigest: digestOf(req, ''),
    });
    let answer: OpAnswer;
    try {
      answer = await (claimed ? h.run(q, c) : h.present(op, c, q));
    } catch (e) {
      throw bare(e);
    }
    // A repeat can have waited for minutes, and nothing goes on to a device that has ended.
    if (!claimed) this.#mayStill(caller);
    return answer;
  }

  async #oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#ops.get(key) ?? Promise.resolve();
    const mine = before.then(work, work);
    this.#ops.set(key, mine);
    try {
      return await mine;
    } finally {
      if (this.#ops.get(key) === mine) this.#ops.delete(key);
    }
  }

  // Files.

  async #upload(req: IncomingMessage, res: ServerResponse, caller: Caller): Promise<void> {
    const { claims, device, match } = caller;
    const isPart = match.id === 'POST /blobs/parts';
    checkLength(req, MAX_BLOB_BYTES);
    if ((req.url ?? '').includes('?')) throw new XinuError('invalid_argument', 'the route takes no query');
    this.#continue(req, res);
    const wholeMs = uploadMs(Number(req.headers['content-length'] ?? MAX_BLOB_BYTES));
    const limits = { maxBytes: MAX_BLOB_BYTES, digest: claims.body, quietMs: QUIET_MS, wholeMs };
    const { store, clock } = this.#h;
    const { sha256, size } = await this.#h.port('blobs').put(readBody(req, this.#h.clock, limits), {
      // Kept with the upload. The row is shared with whoever else has the same bytes.
      mediaType: isPart ? PART_TYPE : UNKNOWN_TYPE,
      origin: 'owner',
      // The owner chose the file but did not write what is in it (R-022).
      labels: { spaces: [], private: false, untrusted: true, privateSources: [] },
      maxBytes: MAX_BLOB_BYTES,
    });
    const mediaType = mediaTypeOf(req.headers['content-type'] ?? '');
    this.#ask(match, device);
    store.tx((t) => {
      this.#stillIn(t, caller);
      noteUpload(t, { deviceId: device.id, sha256, mediaType, at: clock.now(), isPart });
      if (isPart) eraseAll(this.#h.port('blobs'), t, partsTooMany(t, device.id));
    });
    this.#send(res, 201, { sha256, size }, claims.nonce);
  }

  /** A part of a file of the copy that the person brings back (R-725). Which part, the address says, which is signed. */
  async #takeBack(req: IncomingMessage, res: ServerResponse, caller: Caller): Promise<void> {
    const { claims, device, match } = caller;
    checkLength(req, MAX_BLOB_BYTES);
    const checks = ROUTE_CHECKS[TO_RESTORE];
    const query = readQuery((req.url ?? '').replace(/^[^?]*\??/, ''), checks.whole);
    if (checks.query?.(query) !== true)
      throw new XinuError('invalid_argument', 'the query does not fit the route');
    const length = Number(req.headers['content-length'] ?? 0);
    const part = partOf(query as unknown as RestorePartQuery, length);
    this.#ask(match, device);
    this.#mayStill(caller);
    this.#continue(req, res);
    const limits = { maxBytes: length, digest: claims.body, quietMs: QUIET_MS, wholeMs: uploadMs(length) };
    const bytes = readBody(req, this.#h.clock, limits);
    const answer = await this.#h.port('restoreParts').part(match.params['name'] ?? '', part, bytes);
    this.#send(res, 200, { ...answer }, claims.nonce);
  }

  /** The sealed export for the device that signed, from where it stopped the last time. */
  async #sendExport(
    req: IncomingMessage,
    res: ServerResponse,
    caller: Caller,
    exportId: string,
  ): Promise<void> {
    await this.#p.owners.forRead(routes.moduleOf('GET /exports/{id}'));
    await this.#sendFile(req, res, caller, this.#h.port('exportFiles').file(exportId, caller.device.id));
  }

  /** One sealed file of the copy that the person takes along. */
  async #sendRelay(req: IncomingMessage, res: ServerResponse, caller: Caller, name: string): Promise<void> {
    const { device } = caller;
    const file = await this.#h.port('relayFiles').file(name);
    try {
      // It can have taken minutes to come from the place of the backups.
      this.#mayStill(caller);
      const { store } = this.#h;
      const isGood = (): boolean =>
        store.readTx((r) => this.#p.devices.find(r, device.id))?.revoked === false;
      await this.#sendFile(req, res, caller, { ...file, isGood });
    } finally {
      file.end();
    }
  }

  async #sendFile(
    req: IncomingMessage,
    res: ServerResponse,
    { claims }: Caller,
    file: { path: string; size: number; sha256: string; isGood: () => boolean },
  ): Promise<void> {
    const { from, status, headers } = restOf(req.headers.range, file.size);
    const parts = createReadStream(file.path, { start: from })[Symbol.asyncIterator]();
    // Before the first answer, so that a file that is gone is still refused with one.
    const head = (await parts.next()) as IteratorResult<Buffer, undefined>;
    res.writeHead(status, {
      ...{ 'content-type': 'application/octet-stream', ...headers },
      [HEADERS.daemonSignature]: this.#sign(claims.nonce, status, file.sha256),
    });
    async function* all(): AsyncGenerator<Buffer> {
      for (let part = head; part.done !== true; part = await parts.next()) {
        // Nothing goes on of one that was stopped or thrown away, or to a device that has ended.
        if (!file.isGood()) return void res.destroy();
        yield part.value;
      }
    }
    try {
      await pipeline(Readable.from(all()), res);
    } finally {
      await parts.return?.();
    }
  }

  /** A file for a device that may read it, from where it stopped the last time. */
  async #download(
    req: IncomingMessage,
    res: ServerResponse,
    { claims, device }: Caller,
    sha: string,
  ): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(sha)) hidden('file');
    const { store, clock } = this.#h;
    const { size, mediaType } = store.readTx((r) => {
      // First, so that known bytes cost the same work as unknown ones.
      const held = new Files({ store, r, deviceId: device.id, now: clock.now() }).held(sha);
      const row = r.prepare('SELECT size, media_type FROM blobs WHERE sha256 = ?').get([sha]);
      if (held === null || row === undefined) return hidden('file');
      return { size: Number(row['size']), mediaType: held.mediaType ?? String(row['media_type']) };
    });
    const { from, status, headers } = restOf(req.headers.range, size);
    const parts = this.#h.port('blobs').open(sha)[Symbol.asyncIterator]();
    try {
      // The whole file is checked before the first part comes, so a damaged one is still refused with an answer.
      const head = await parts.next();
      res.writeHead(status, {
        ...{ 'content-type': mediaType, ...headers },
        [HEADERS.daemonSignature]: this.#sign(claims.nonce, status, sha),
      });
      const { devices } = this.#p;
      async function* all(): AsyncGenerator<Uint8Array> {
        let known = from;
        for (let part = head; part.done !== true; part = await parts.next()) {
          // A large file takes long, and nothing goes on to a device that has ended.
          if (store.readTx((r) => devices.find(r, device.id))?.revoked !== false) return void res.destroy();
          const rest = part.value.subarray(known);
          known -= part.value.length - rest.length;
          if (rest.length > 0) yield rest;
        }
      }
      await pipeline(Readable.from(all()), res);
    } finally {
      // Also when the other side hung up or was cut off, for then nobody reads to the end, where the file is closed.
      await parts.return?.();
    }
  }

  // Sockets.

  /** For a check of requests that has begun to refuse. */
  askAgain(): void {
    this.#upgrades.askAgain((id, device) => this.#ask({ id, params: {} }, device));
  }

  async #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    let caller: Caller | null = null;
    try {
      if (this.#stopping) {
        socket.destroy();
        return;
      }
      const match = this.#head(req, req.method === 'GET' ? 'WS' : '');
      caller = this.#verify(req, match);
      this.#admit(caller);
      this.#mayStill(caller);
      this.#fits(socket);
      await this.#upgrades.ready(caller);
      if (this.#stopping || socket.destroyed) {
        socket.destroy();
        return;
      }
      this.#upgrades.accept(req, socket, head, caller);
    } catch (e) {
      const error = httpError(e, randomUUID());
      if (caller === null) this.#failures.add(error.body.code);
      this.#connections.end(socket, this.#raw(error, caller?.claims.nonce));
    }
  }
}

/** Whether a request without a signed body may go on: the route needs none, or this use of it needs none. */
function mayLackKey({ id, route }: Match, body: JsonObject): boolean {
  if (route.approvalKey === null || body['authority'] !== undefined || body['owner'] !== undefined)
    return true;
  if (id === 'POST /actions/{id}/decision') return body['decision'] === 'deny';
  // The handler and Xinu Host refuse what lets a bot do more.
  if (id === 'POST /vault/items/{id}/choice') return true;
  // The PIN of before, or the recovery key, stands for the signature. The handler checks them.
  if (id === 'POST /lock/pin') return body['old'] !== undefined || body['recoveryKey'] !== undefined;
  // When a proposal needs a key depends on what it holds, and only its lane knows.
  if (id === 'POST /proposals/{id}/resolve') return true;
  return ['grants', 'selections'].some((k) => Array.isArray(body[k]) && body[k].length > 0);
}

/** Whether nobody can get this answer any more. One that waits for the answer before it has no socket of its own yet. */
const isGone = (res: ServerResponse): boolean => res.closed || res.destroyed || res.req.socket.destroyed;
const hasBody = (req: IncomingMessage): boolean =>
  req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;

function rawAnswer(e: HttpError, headers: Record<string, string>): string {
  const text = JSON.stringify(e.body);
  return [
    `HTTP/1.1 ${e.status} ${STATUS_CODES[e.status] ?? 'Error'}`,
    ...['content-type: application/json', 'cache-control: no-store', 'connection: close'],
    `content-length: ${Buffer.byteLength(text)}`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    '',
    text,
  ].join('\r\n');
}

interface Rest {
  readonly from: number;
  readonly status: 200 | 206;
  readonly headers: Record<string, string | number>;
}

/** What `Range: bytes=<n>-` asks of a file, the only form that is served. The answer is signed for as the whole file. */
function restOf(range: string | undefined, size: number): Rest {
  const more = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
  if (range === undefined) return { from: 0, status: 200, headers: { ...more, 'content-length': size } };
  const from = Number(/^bytes=(\d{1,15})-$/.exec(range)?.[1] ?? size);
  if (from >= size) throw new XinuError('invalid_argument', 'only `bytes=<n>-` within the file is a range');
  const which = { 'content-length': size - from, 'content-range': `bytes ${from}-${size - 1}/${size}` };
  return { from, status: 206, headers: { ...more, ...which } };
}
