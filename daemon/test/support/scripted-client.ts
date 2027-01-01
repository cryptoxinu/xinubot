import { Agent, type IncomingHttpHeaders, request } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type {
  DeviceKind,
  EventFrame,
  Json,
  JsonObject,
  LinkPlace,
  OfferedLink,
  OwnerBody,
  OwnerSigned,
  OwnerStateEntry,
  PairingBody,
  PairingOffer,
  ProtocolRange,
  Snapshot,
  StatePage,
  SyncPage,
} from '@xinu/proto';
import { type SigningKey, keyHashOf, newKey } from '@xinu/proto/keys';
import { canonicalJson, offerProofText, sha256Hex, verifySignature } from '@xinu/proto/signing';
import { HEADERS, PROTOCOL, answerText, requestText, sixDigits, streamText } from '@xinu/proto/wire';
import { WebSocket } from 'ws';
import type { Clock } from '../../src/ports.ts';
import { randomFrom, typed } from './temp-store.ts';

/** How often a snapshot that ends early is begun. */
const SNAPSHOT_TRIES = 3;

export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
  body: JsonObject;
  /** Whether the daemon's signature over the answer is right. */
  signed: boolean;
}

/** What a test changes in a request that is otherwise right. */
export interface Forged {
  key?: SigningKey;
  device?: string;
  time?: number;
  nonce?: string;
  epoch?: number | null;
  /** The parts that are signed, when they are not the ones that are sent. */
  signedMethod?: string;
  signedPath?: string;
  signedBody?: string;
  headers?: Record<string, string>;
  /** Leaves out every header of a signed request. */
  unsigned?: true;
  /** Sends the head alone and leaves the body open. */
  endless?: true;
}

export class Refused extends Error {
  readonly answer: Answer;
  readonly code: string;
  readonly details: unknown;

  constructor(answer: Answer) {
    super(`${answer.status} ${answer.bytes.toString()}`);
    this.answer = answer;
    this.details = answer.body['details'];
    this.code = answer.body['code'] as string;
  }
}

export interface World {
  /** `named`: the name in `Host`, where the port is not that of the daemon itself. */
  daemon: () => { port: number; named?: string };
  clock: Clock;
  random: (below: number) => number;
}

/** Anything a client does that must not happen is kept here and thrown at the end of the test. */
export class ScriptedDevice {
  readonly #w: World;
  readonly #agent = new Agent({ keepAlive: true });
  readonly kind: DeviceKind;
  sign: SigningKey = newKey();
  approve: SigningKey | null;
  id = '';
  epoch = 0;
  daemonPub = '';
  hostTag: string | undefined;
  /** Where the host is, for one that was dialled. */
  link: LinkPlace | undefined;
  cursor = 0;
  stateSeq = 0;
  /** Every event that was applied, in the order it came. */
  #applied: EventFrame[] = [];
  readonly #frames: { at: number; frame: JsonObject }[] = [];
  readonly #states = new Map<string, OwnerStateEntry>();
  readonly #outbox = new Map<string, { path: string; body: JsonObject; epoch: number }>();
  readonly #own = randomUUID();
  readonly faults: string[] = [];
  snapshots: Snapshot[] = [];
  ws: WebSocket | null = null;
  closed: { code: number } | null = null;
  /** Frames that never arrive, as when the connection ends between two of them. */
  loses: (frame: JsonObject) => boolean = () => false;

  constructor(world: World, kind: DeviceKind) {
    this.#w = world;
    this.kind = kind;
    this.approve = kind === 'phone' ? newKey() : null;
  }

  get port(): number {
    return this.#w.daemon().port;
  }

  #named(): Record<string, string> {
    const { named } = this.#w.daemon();
    return named === undefined ? {} : { host: named };
  }

  nonce(): string {
    const bytes = Buffer.from(Array.from({ length: 16 }, () => this.#w.random(256)));
    // A phone that goes on beside a second daemon has the seed of the first, and must not say a number twice.
    return createHash('sha256')
      .update(this.#own)
      .update(bytes)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
  }

  headers(method: string, path: string, body: string | Uint8Array, f: Forged = {}): Record<string, string> {
    if (f.unsigned === true) return { ...f.headers };
    const time = f.time ?? this.#w.clock.now();
    const nonce = f.nonce ?? this.nonce();
    const digest = f.signedBody ?? sha256Hex(body);
    const deviceId = f.device ?? this.id;
    const epoch = f.epoch === null ? '' : (f.epoch ?? this.epoch);
    const text = requestText({
      ...{ method: f.signedMethod ?? method, path: f.signedPath ?? path, body: digest },
      ...{ time, nonce, deviceId, epoch },
    });
    return {
      ...{ [HEADERS.device]: deviceId, [HEADERS.time]: String(time), [HEADERS.nonce]: nonce },
      ...{ [HEADERS.body]: digest, [HEADERS.epoch]: String(epoch) },
      [HEADERS.signature]: (f.key ?? this.sign).sign(text),
      ...f.headers,
    };
  }

  /** One request. It throws only when the connection breaks. */
  raw(method: string, path: string, body: Json | Uint8Array | null = null, f: Forged = {}): Promise<Answer> {
    const full = `/v1${path}`;
    const bytes = body === null ? '' : body instanceof Uint8Array ? body : JSON.stringify(body);
    const headers = this.headers(method, full, bytes, f);
    const length = bytes === '' ? {} : { 'content-length': String(Buffer.byteLength(bytes)) };
    return new Promise((resolve, reject) => {
      const req = request(
        {
          ...{ host: '127.0.0.1', port: this.port, method, path: full, agent: this.#agent, timeout: 20_000 },
          headers: { ...(f.endless === true ? {} : length), ...this.#named(), ...headers },
        },
        (res) => {
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => parts.push(part));
          res.on('error', reject);
          res.on('end', () => {
            const whole = Buffer.concat(parts);
            const isJson = res.headers['content-type'] === 'application/json';
            // A file is signed for by its own digest, and one of `blobs/` has it in its name.
            const isNamed = !isJson && path.startsWith('/blobs/');
            const digest = isNamed ? path.slice('/blobs/'.length) : sha256Hex(whole);
            const text = answerText({
              ...{ nonce: headers[HEADERS.nonce] ?? '', status: res.statusCode ?? 0, body: digest },
            });
            const signature = res.headers[HEADERS.daemonSignature];
            resolve({
              ...{ status: res.statusCode ?? 0, headers: res.headers, bytes: whole },
              body: isJson ? (JSON.parse(whole.toString()) as JsonObject) : {},
              signed: typeof signature === 'string' && verifySignature(text, signature, this.daemonPub),
            });
          });
        },
      );
      req.on('error', (e) => {
        // Alone it says neither what was asked nor whether the connection had carried a request before.
        const was = e.message;
        e.message += ` (${method} ${path}${req.reusedSocket ? ', on a connection that was open' : ''})`;
        // Whoever prints an error shows its stack, and that still has the words of before.
        if (e.stack !== undefined) e.stack = e.stack.replace(was, () => e.message);
        reject(e);
      });
      req.on('timeout', () => req.destroy(new Error('no answer')));
      if (f.endless === true) {
        req.write('{"');
        return;
      }
      req.end(bytes === '' ? undefined : bytes);
    });
  }

  /** The body of a signed answer; throws `Refused` for any other. */
  async call(
    method: string,
    path: string,
    body: Json | Uint8Array | null = null,
    f: Forged = {},
  ): Promise<JsonObject> {
    const answer = await this.raw(method, path, body, f);
    if (!answer.signed)
      this.faults.push(`an answer without a right signature: ${method} ${path} ${answer.status}`);
    if (answer.status >= 400) throw new Refused(answer);
    return answer.body;
  }

  /** A mutation with an operation id of its own. */
  change(method: string, path: string, body: JsonObject = {}, f: Forged = {}): Promise<JsonObject> {
    return this.call(method, path, { clientOpId: randomUUID(), ...body }, f);
  }

  // Pairing, as somebody writes it who knows only the documented answers.

  claim(qr: string, change: Partial<PairingBody> = {}): { body: string; signature: string } {
    const { code, daemonKeyHash } = JSON.parse(qr) as { code: string; daemonKeyHash: string };
    const body = canonicalJson({
      ...{ v: 1, kind: 'pairing', code, daemonKeyHash, name: `A ${this.kind}`, deviceKind: this.kind },
      signPub: this.sign.publicKey,
      ...(this.approve === null ? {} : { approvePub: this.approve.publicKey, approveKeyKind: 'software' }),
      ...change,
    } as unknown as JsonObject);
    return { body, signature: this.sign.sign(body) };
  }

  answerPairing(deviceId: string, match: boolean): { body: string; signature: string } {
    const daemonKeyHash = keyHashOf(this.daemonPub);
    const body = canonicalJson({ v: 1, kind: 'pairing_answer', deviceId, daemonKeyHash, match });
    return { body, signature: this.sign.sign(body) };
  }

  status(): Promise<Answer> {
    return this.raw('GET', '/pair/status', null, { device: this.sign.keyId, epoch: null });
  }

  /** Claims, compares the digits, says yes, and asks until the daemon has an answer. */
  async pair(qr: string, change: Partial<PairingBody> = {}): Promise<this> {
    const { daemonKeyHash } = JSON.parse(qr) as { daemonKeyHash: string };
    const claimed = await this.raw('POST', '/pair/complete', this.claim(qr, change), { unsigned: true });
    if (claimed.status !== 200) throw new Refused(claimed);
    const { deviceId, daemonPub, sixDigits: digits } = claimed.body as Record<string, string>;
    if (keyHashOf(daemonPub ?? '') !== daemonKeyHash)
      throw new Error('another daemon than the one of the code');
    if (digits !== sixDigits(daemonPub ?? '', this.sign.publicKey)) throw new Error('the digits differ');
    this.daemonPub = daemonPub ?? '';
    const said = await this.raw('POST', '/pair/complete', this.answerPairing(deviceId ?? '', true), {
      unsigned: true,
    });
    if (said.status !== 200) throw new Refused(said);
    await this.wait();
    return this;
  }

  /** Polls `/pair/status` until the pairing has ended. */
  async wait(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      const s = await this.status();
      if (s.status === 200) {
        if (!s.signed) throw new Error('the answer is not signed');
        this.id = s.body['deviceId'] as string;
        this.epoch = Number(s.body['epoch']);
        this.hostTag = s.body['hostTag'] as string | undefined;
        this.link = s.body['link'] as unknown as LinkPlace | undefined;
        return;
      }
      if (s.body['code'] !== 'pairing_pending') throw new Refused(s);
    }
    throw new Error('the pairing did not end');
  }

  /** What a new Mac or phone shows. It keeps the keys. */
  offer(
    o: {
      approve?: boolean;
      hostInstalled?: boolean;
      link?: OfferedLink;
      issuedAt?: number;
      life?: number;
      offerId?: string;
      name?: string;
    } = {},
  ): PairingOffer {
    if (o.approve === true) this.approve = newKey();
    const issuedAt = o.issuedAt ?? this.#w.clock.now();
    const offer: PairingOffer = {
      ...{
        v: 1,
        offerId: o.offerId ?? this.nonce(),
        name: o.name ?? (this.kind === 'phone' ? 'A phone' : 'A Mac'),
        kind: this.kind === 'phone' || this.kind === 'node' ? this.kind : 'mac',
        signPub: this.sign.publicKey,
      },
      ...(o.approve === true && this.approve !== null ? { approvePub: this.approve.publicKey } : {}),
      ...(o.link === undefined ? {} : { link: o.link }),
      ...{
        hostInstalled: o.hostInstalled ?? false,
        issuedAt,
        expiresAt: issuedAt + (o.life ?? 120_000),
        proof: '',
      },
    };
    return { ...offer, proof: this.sign.sign(offerProofText(offer)) };
  }

  /** The body that the owner signs on this device. */
  own(body: { kind: OwnerBody['kind'] } & JsonObject, key: SigningKey | null = this.approve): OwnerSigned {
    const text = canonicalJson({
      ...{ v: 1, expiresAt: this.#w.clock.now() + 60_000, epoch: this.epoch, deviceId: this.id },
      nonce: this.nonce(),
      ...body,
    });
    const signer = key ?? this.sign;
    return { body: text, keyId: signer.keyId, signature: signer.sign(text) };
  }

  ownDevice(o: PairingOffer, change: JsonObject = {}): OwnerSigned {
    return this.own({
      ...{ kind: 'device', offerId: o.offerId, offerIssuedAt: o.issuedAt, offerExpiresAt: o.expiresAt },
      ...{ name: o.name, deviceKind: o.kind, signPub: o.signPub, hostInstalled: o.hostInstalled },
      ...(o.approvePub === undefined ? {} : { approvePub: o.approvePub }),
      ...(o.link === undefined ? {} : { link: o.link as unknown as JsonObject }),
      ...change,
    });
  }

  /** Adds the device that shows this offer. */
  enrol(o: PairingOffer, hostTag = 'tag', change: JsonObject = {}): Promise<JsonObject> {
    return this.change('POST', '/devices/enrol', {
      ...{ owner: this.ownDevice(o, change) as unknown as JsonObject, hostTag, proof: o.proof },
    });
  }

  // Work.

  /** Puts a message into the outbox and sends it. It leaves the outbox with its answer. */
  async send(threadId: string, text: string, more: JsonObject = {}): Promise<JsonObject> {
    const clientOpId = randomUUID();
    const body = { clientOpId, blocks: typed(text) as unknown as Json, ...more };
    this.#outbox.set(clientOpId, { path: `/threads/${threadId}/messages`, body, epoch: this.epoch });
    return this.resend(clientOpId);
  }

  async resend(clientOpId: string): Promise<JsonObject> {
    const item = this.#outbox.get(clientOpId);
    if (item === undefined) throw new Error('nothing to send again');
    const answer = await this.call('POST', item.path, item.body, { epoch: item.epoch });
    this.#outbox.delete(clientOpId);
    return answer;
  }

  outbox(): string[] {
    return [...this.#outbox.keys()];
  }

  answer(cardId: string, answer: Json, clientOpId: string = randomUUID()): Promise<JsonObject> {
    return this.call('POST', `/cards/${cardId}/answer`, { clientOpId, answer });
  }

  putState(key: string, value: Json, baseRev = this.#states.get(key)?.rev ?? 0): Promise<JsonObject> {
    return this.call('PUT', `/state/${key}`, { baseRev, value });
  }

  state(): Record<string, Json> {
    return Object.fromEntries([...this.#states].map(([k, v]) => [k, v.value]));
  }

  #takeState(e: OwnerStateEntry): void {
    const old = this.#states.get(e.key);
    if (old === undefined || e.rev > old.rev) this.#states.set(e.key, e);
  }

  /** Only a whole page moves `stateSeq`. A live frame says nothing of the changes before its own. */
  async readState(after = this.stateSeq): Promise<void> {
    for (let from = after; ;) {
      const page = (await this.call('GET', `/state?after=${from}`)) as unknown as StatePage;
      for (const e of page.entries) this.#takeState(e);
      from = page.stateSeq;
      this.stateSeq = Math.max(this.stateSeq, from);
      if (!page.more) return;
    }
  }

  applied(): EventFrame[] {
    return this.#applied;
  }

  /** What came over the stream, with the time of the daemon's clock at its arrival. */
  frames(type?: string): { at: number; frame: JsonObject }[] {
    return type === undefined ? this.#frames : this.#frames.filter((f) => f.frame['type'] === type);
  }

  #apply(e: EventFrame): void {
    if (e.seq !== this.cursor + 1) this.faults.push(`seq ${e.seq} came after ${this.cursor}`);
    if (e.seq <= this.cursor) return;
    this.cursor = e.seq;
    this.#applied.push(e);
  }

  /** Reads page after page up to the head. */
  async sync(): Promise<void> {
    for (;;) {
      const path = `/sync?after=${this.cursor}&epoch=${this.epoch}`;
      const page = (await this.call('GET', path)) as unknown as SyncPage;
      for (const e of page.events) this.#apply(e);
      if (!page.more) return;
    }
  }

  /** Drops the mirror, keeps the outbox, and starts from what the snapshot holds. One that ends early is begun again. */
  async snapshot(ledger?: number): Promise<Snapshot> {
    for (let tries = 1; ; tries++) {
      try {
        const s = await this.#parts(ledger);
        this.take(s);
        return s;
      } catch (e) {
        const gone = e instanceof Refused && e.code === 'snapshot_required';
        if (!gone || tries === SNAPSHOT_TRIES) throw e;
      }
    }
  }

  /** Nothing is taken before the last part is there. */
  async #parts(ledger?: number): Promise<Snapshot> {
    const query = ledger === undefined ? '' : `?ledger=${ledger}`;
    const s = (await this.call('GET', `/snapshot${query}`)) as unknown as Snapshot;
    while (s.next !== null) {
      const p = (await this.call('GET', `/snapshot?part=${s.next}`)) as unknown as Snapshot;
      if (p.seq !== s.seq || p.epoch !== s.epoch) this.faults.push('the parts are of two snapshots');
      s.missed.push(...p.missed);
      s.threads.push(...p.threads);
      s.bots.push(...p.bots);
      s.cards.push(...p.cards);
      s.runs.push(...p.runs);
      s.state.push(...p.state);
      s.messages.push(...p.messages);
      s.next = p.next;
    }
    return s;
  }

  /** Stores a whole snapshot and sets both cursors. */
  take(s: Snapshot): void {
    this.snapshots.push(s);
    this.#applied = [];
    this.#states.clear();
    for (const e of s.state) this.#takeState(e);
    this.epoch = s.epoch;
    this.cursor = s.seq;
    this.stateSeq = s.stateSeq;
  }

  /** Opens the stream from the cursor. Resolves when the daemon has taken the first frame, or refused. */
  connect(
    o: {
      after?: number;
      path?: string;
      epoch?: number;
      forged?: Forged;
      silent?: true;
      protocol?: ProtocolRange;
      /** The range that is signed, when it is not the one that is sent. */
      signedProtocol?: ProtocolRange;
    } = {},
  ): Promise<void> {
    const path = `/v1${o.path ?? '/stream'}`;
    const headers = this.headers('GET', path, '', { epoch: null, ...o.forged });
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}${path}`, {
      ...{ headers: { ...this.#named(), ...headers }, perMessageDeflate: false },
    });
    this.ws = ws;
    this.closed = null;
    ws.on('close', (code) => {
      if (this.ws === ws) this.closed = { code };
    });
    return new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('unexpected-response', (_req, res) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => {
          const bytes = Buffer.concat(parts);
          const text = answerText({
            ...{ nonce: headers[HEADERS.nonce] ?? '', status: res.statusCode ?? 0, body: sha256Hex(bytes) },
          });
          const signature = String(res.headers[HEADERS.daemonSignature] ?? '');
          reject(
            new Refused({
              ...{ status: res.statusCode ?? 0, headers: res.headers, bytes },
              body: JSON.parse(bytes.toString()) as JsonObject,
              signed: verifySignature(text, signature, this.daemonPub),
            }),
          );
        });
      });
      ws.on('message', (data) => {
        const frame = JSON.parse((data as Buffer).toString()) as JsonObject;
        const challenge = frame['challenge'];
        if (typeof challenge === 'string') {
          if (o.silent === true) return resolve();
          const { after = this.cursor, epoch = this.epoch, protocol = PROTOCOL } = o;
          const { signedProtocol = protocol } = o;
          const text = streamText({ challenge, epoch, after, protocol: signedProtocol });
          const signature = this.sign.sign(text);
          ws.send(JSON.stringify({ epoch, after, protocol, signature }), () => resolve());
          return;
        }
        if (this.loses(frame)) return;
        this.#frames.push({ at: this.#w.clock.now(), frame });
        if (frame['type'] === 'state.changed')
          this.#takeState(frame['payload'] as unknown as OwnerStateEntry);
        else if (typeof frame['seq'] === 'number') this.#apply(frame as unknown as EventFrame);
      });
    });
  }

  /** `kit`: of an app that says with which kit it draws. */
  presence(presence: 'active' | 'idle', timeZone = 'Europe/Lisbon', kit?: number): void {
    this.ws?.send(JSON.stringify({ presence, timeZone, kit }));
  }

  /** Ends the connection without a word, as a lost network does. */
  drop(): void {
    this.ws?.terminate();
    this.ws = null;
    this.#agent.destroy();
  }

  /** Connects, waits for the first frame, and only then reads the state: from there on each change arrives by itself. */
  async resume(after = this.cursor): Promise<void> {
    this.cursor = after;
    const before = this.#frames.length;
    await this.connect();
    await until(() => this.#frames.length > before || this.closed !== null, 'the first frame');
    await this.readState();
  }

  close(): void {
    this.drop();
  }
}

/** Any number of devices against one daemon, all driven by one seed. */
export class ScriptedClients {
  readonly #world: World;
  readonly #all: ScriptedDevice[] = [];
  readonly seed: number;

  constructor(t: TestContext, daemon: { port: number; clock: Clock; named?: string }, seed = 1) {
    this.seed = seed;
    this.#world = { daemon: () => daemon, clock: daemon.clock, random: randomFrom(seed) };
    t.after(() => {
      for (const d of this.#all) d.close();
      const faults = this.#all.flatMap((d) => d.faults);
      if (faults.length > 0) throw new Error(`seed ${seed}: ${faults.slice(0, 5).join('; ')}`);
    });
  }

  get random(): World['random'] {
    return this.#world.random;
  }

  /** A device that is not paired. */
  device(kind: DeviceKind): ScriptedDevice {
    const d = new ScriptedDevice(this.#world, kind);
    this.#all.push(d);
    return d;
  }
}

/** Asks again until it holds, letting everything run in between. For what comes over a socket. */
export async function until(what: () => boolean, name = 'it'): Promise<void> {
  const end = performance.now() + 15_000;
  while (!what()) {
    if (performance.now() > end) throw new Error(`${name} did not happen`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
