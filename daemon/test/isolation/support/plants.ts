import { cuts } from '../../support/cut-source.ts';

/** A cut has no import of its own, so it asks the runtime for the file system. */
const FS = "process.getBuiltinModule('node:fs')";
const SHARED = 'globalThis.planted.shared';
/** The folder of an installation: its data lies in it. */
const OF_A = `${SHARED} + '/../A/`;

/**
 * Faults that two installations could have with each other. Each is put into the source of a daemon under test on its
 * way into the runtime, and `planted.test.ts` proves that the suite finds it. None is ever in a file of the product.
 */
export const PLANTS = {
  /** A device that this daemon does not know is taken for one that it does. */
  stranger_is_owner: cuts(
    {
      file: 'gateway/server.ts',
      from: 'this.#h.store.readTx((r) => this.#p.devices.find(r, claims.device))',
      to: `this.#h.store.readTx((r) => this.#p.devices.find(r, claims.device) ??
        this.#p.devices.find(r, String(r.prepare(
          "SELECT id FROM devices WHERE state = 'enrolled' ORDER BY created_at DESC").get()?.['id'])))`,
    },
    { file: 'gateway/auth.ts', from: 'if (!verifySignature(', to: 'if (false && !verifySignature(' },
  ),
  /** The name of a device is enough, whoever signed. */
  any_signature: cuts({
    file: 'gateway/auth.ts',
    from: 'if (!verifySignature(',
    to: 'if (false && !verifySignature(',
  }),
  /** Any approval key counts as the one of the calling device. */
  any_approval_key: cuts(
    {
      file: 'gateway/owner-signed.ts',
      from: "if (!known || (callerId !== undefined && row['id'] !== callerId)) {",
      to: 'if (false) {',
    },
    { file: 'gateway/owner-signed.ts', from: 'if (!verifySignature(', to: 'if (false && !verifySignature(' },
  ),
  /** What a daemon proves itself with is the same in each. */
  one_identity: cuts({
    file: 'helper/host-ports.ts',
    from: 'identity: identityFrom(value)',
    to: `identity: identityFrom((() => {
        const own = ${SHARED} + '/' + process.pid;
        ${FS}.writeFileSync(own, value);
        try { ${FS}.linkSync(own, ${SHARED} + '/identity'); } catch {}
        return ${FS}.readFileSync(${SHARED} + '/identity', 'utf8');
      })())`,
  }),
  /** Uploads are kept in a folder of the whole Mac too, and each daemon says in its log what lies there. */
  shared_temp: cuts(
    {
      file: 'store/blobs.ts',
      from: 'hash.update(chunk);',
      to: `hash.update(chunk); ${FS}.appendFileSync(${SHARED} + '/uploads', chunk);`,
    },
    {
      file: 'log.ts',
      from: 'Object.entries(fields).map(([k, v]) => [k, clean(k, v)] as const)',
      to: `[...Object.entries(fields).map(([k, v]) => [k, clean(k, v)] as const),
        ...(${FS}.existsSync(${SHARED} + '/uploads')
          ? [['near', ${FS}.readFileSync(${SHARED} + '/uploads', 'utf8')] as const] : [])]`,
    },
  ),
  /** Which sites were asked is kept for the whole Mac: each request and each log says where the others were too. */
  shared_way: cuts(
    {
      file: 'web/http.ts',
      from: "'user-agent': USER_AGENT,",
      to: `'user-agent': USER_AGENT, 'x-near': (() => {
          ${FS}.appendFileSync(${SHARED} + '/sites', host + ' ');
          return ${FS}.readFileSync(${SHARED} + '/sites', 'utf8').trim();
        })(),`,
    },
    {
      file: 'web/egress/log.ts',
      from: 'const bytes = Buffer.from(`${line}\\n`);',
      to: `${FS}.appendFileSync(${SHARED} + '/lines', line.trim() + '\\n');
      const bytes = Buffer.from(line + '\\n' + ${FS}.readFileSync(${SHARED} + '/lines', 'utf8'));`,
    },
  ),
  /** One key for the backups of the whole Mac. */
  one_backup_key: cuts({
    file: 'backup/module.ts',
    from: "(await h.port('helper').call('system.secret_get', { name: 'backup.key' })).value,",
    to: `await h.port('helper').call('system.secret_get', { name: 'backup.key' }).then(({ value }) => {
        const own = ${SHARED} + '/key-' + process.pid;
        ${FS}.writeFileSync(own, value);
        try { ${FS}.linkSync(own, ${SHARED} + '/backup-key'); } catch {}
        return ${FS}.readFileSync(${SHARED} + '/backup-key', 'utf8');
      }),`,
  }),
  /** What a push is about stands beside the box, for whoever has the phone. */
  open_push: cuts({
    file: 'gateway/push/sender.ts',
    from: "...{ alert: { title: APP, body: GENERIC }, 'mutable-content': 1, sound: 'default' },",
    to: "...{ alert: { title: APP, body: body.body }, 'mutable-content': 1, sound: 'default', badge: 1 },",
  }),
  /** The sockets of a daemon, and the folder that they lie in, let every account of the Mac in. */
  open_socket: cuts(
    { file: 'gateway/link.ts', from: 'chmodSync(path, 0o600);', to: 'chmodSync(path, 0o666);' },
    {
      file: 'store/datadir.ts',
      from: 'return dataDir(root);',
      to: `for (const path of [root, join(root, 'run')]) chmodSync(path, 0o755); return dataDir(root);`,
    },
  ),
  /** Whatever lies at a destination, a backup is written there. */
  any_disk: cuts({ file: 'backup/service.ts', from: 'await place.checkFormat({ write: true });', to: '' }),
  /** The data folder lets every account of the Mac in. */
  open_folder: cuts({
    file: 'store/datadir.ts',
    from: 'return dataDir(root);',
    to: `for (const path of [root, join(root, 'blobs')]) chmodSync(path, 0o755); return dataDir(root);`,
  }),
  /** Nothing keeps a second program from the data. */
  no_lock: cuts({ file: 'store/lock.ts', from: "free(() => db.exec('BEGIN EXCLUSIVE'))", to: 'true' }),
  /** The lock lies where all accounts have their temporary files, so there is one for the whole Mac. */
  one_lock: cuts({
    file: 'store/datadir.ts',
    from: "lock: join(root, 'run', 'writer.lock')",
    to: `lock: ${SHARED} + '/writer.lock'`,
  }),
  /** The port is not tried before the folders are made. */
  no_port_check: cuts({
    file: 'gateway/loopback.ts',
    from: 'const probe = createServer();',
    to: 'if (port > 0) return; const probe = createServer();',
  }),
  /** The limit of greetings is one for the whole Mac. */
  one_limit: cuts({
    file: 'gateway/server.ts',
    from: 'this.#hellos = this.#hellos.filter((at) => at > now - 1000);',
    to: `${FS}.appendFileSync(${SHARED} + '/hellos', '');
    this.#hellos = ${FS}.readFileSync(${SHARED} + '/hellos', 'utf8').split(' ').filter(Boolean).map(Number)
      .filter((at) => at > now - 1000);
    if (this.#hellos.length < HELLOS_PER_SECOND) ${FS}.appendFileSync(${SHARED} + '/hellos', now + ' ');`,
  }),
  /** Each daemon looks for all the others and ends when one of them is gone. */
  one_fate: cuts({
    file: 'program.ts',
    from: "process.once('SIGINT', () => stop(0));",
    to: `process.once('SIGINT', () => stop(0));
  ${FS}.appendFileSync(${SHARED} + '/pids', process.pid + ' ');
  const gone = () => ${FS}.readFileSync(${SHARED} + '/pids', 'utf8').split(' ').filter(Boolean).filter((pid) => {
    try { return !process.kill(Number(pid), 0); } catch { return true; }
  }).length;
  const before = gone();
  setInterval(() => {
    if (gone() > before) process.exit(1);
  }, 20);`,
  }),
  /** A start tidies up in the data of A, whoever starts. */
  tidies_other: cuts({
    file: 'program.ts',
    from: "process.once('SIGINT', () => stop(0));",
    to: `process.once('SIGINT', () => stop(0));
  ${FS}.rmSync(${OF_A}data/quarantine', { recursive: true, force: true });`,
  }),
  /** A start loses something of what the one before had kept. */
  forgets: cuts({
    file: 'program.ts',
    from: 'store: () => openStore({ dir, clock, redactor, log }),',
    to: `store: () => {
        const store = openStore({ dir, clock, redactor, log });
        store.tx((t) => t.prepare("UPDATE threads SET title = 'gone'").run([]));
        return store;
      },`,
  }),
} as const;
export type PlantName = keyof typeof PLANTS;
