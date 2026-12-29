// Puts the relay on Railway, or a new version or another list of hosts into the one that is there:
//   node relay/deploy.mjs <key of the host>[,<key of a second one>]
//   node relay/deploy.mjs                      the same hosts, this version
// It needs the Railway command line, signed in. It touches the project `xinu-relay` and no other, sets the limits before
// anything runs, and ends with 0 only when they hold and the relay answers.
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { URL, fileURLToPath } from 'node:url';

const { AbortSignal, fetch } = globalThis;

const [PROJECT, SERVICE, PORT] = ['xinu-relay', 'relay', '8080'];
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SETTINGS = join(HERE, 'settings.mjs');

/** An empty folder, since the command line remembers for each folder which project it belongs to. */
const folder = mkdtempSync(join(tmpdir(), 'xinu-relay-'));
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));

function stop(why) {
  console.error(why);
  process.exit(1);
}

function run(what, program, args, { input, shown = false } = {}) {
  const done = spawnSync(program, args, {
    cwd: folder,
    encoding: 'utf8',
    ...(input === undefined ? {} : { input }),
    stdio: [input === undefined ? 'ignore' : 'pipe', shown ? 'inherit' : 'pipe', 'inherit'],
  });
  if (done.status !== 0) stop(`stopped at: ${what}. Start this command again once that is put right`);
  return done.stdout ?? '';
}
const railway = (what, args, o) => run(what, 'railway', args, o);

const keys = process.argv[2]
  ?.split(',')
  .map((k) => k.trim().toLowerCase())
  .join(',');
if (process.argv.length > 3 || (keys !== undefined && !/^[0-9a-f]{64}(,[0-9a-f]{64})*$/.test(keys)))
  stop('usage: node relay/deploy.mjs <key>[,<key>]: 64 hexadecimal digits each, as the app shows them');

// Only an answer that lists the projects says that ours is missing.
const projects = JSON.parse(railway('the list of your projects', ['list', '--json']));
if (!Array.isArray(projects)) stop('Railway gave no list of projects');
const ours = projects.filter((p) => p.name === PROJECT);
if (ours.length > 1)
  stop(`there are ${ours.length} projects named ${PROJECT}: remove the ones that are not used`);
if (ours.length === 1) {
  const link = ['link', '--project', ours[0].id, '--environment', 'production', '--service', SERVICE];
  railway('opening the project', link);
  if (keys !== undefined)
    railway('the keys', [
      ...['variable', 'set', '--service', SERVICE, '--skip-deploys'],
      `HOST_KEYS=${keys}`,
    ]);
} else {
  if (keys === undefined) stop('there is no relay yet: give the key of your Mac');
  railway('making the project', ['init', '--name', PROJECT]);
  const variables = ['--variables', `PORT=${PORT}`, '--variables', `HOST_KEYS=${keys}`];
  railway('making the service', ['add', '--service', SERVICE, ...variables]);
}

const status = () => railway('asking how it stands', ['status', '--json']);
const edit = ['environment', 'edit', '--message', 'limits', '--json'];
railway('the limits', edit, { input: run('the limits', process.execPath, [SETTINGS], { input: status() }) });

const nameIn = (text) => /\b[a-z0-9-]+\.up\.railway\.app\b/.exec(text)?.[0];
const name =
  nameIn(status()) ??
  nameIn(railway('its address', ['domain', '--service', SERVICE, '--port', PORT, '--json']));
if (name === undefined) stop('Railway gave no address');

railway('the deploy', ['up', HERE, '--service', SERVICE, '--path-as-root', '--ci'], { shown: true });

/** The deploy is reported a moment before it runs. */
let last = '';
for (let tries = 0; tries < 30; tries++) {
  if (tries > 0) await sleep(Number(process.env['RELAY_DEPLOY_PAUSE'] ?? 4000));
  const held = spawnSync(process.execPath, [SETTINGS, '--check'], { input: status(), encoding: 'utf8' });
  last = held.stdout.trim();
  if (held.status !== 0) continue;
  const answer = await fetch(`https://${name}/healthz`, { signal: AbortSignal.timeout(5000) }).catch(
    () => null,
  );
  if (answer?.status === 200) {
    console.log(
      `the limits hold and the relay answers. Its address, for the page "Connection": https://${name}/`,
    );
    process.exit(0);
  }
  last = `https://${name}/healthz does not answer`;
}
stop(`${last}. The apps go on with the free relay meanwhile`);
