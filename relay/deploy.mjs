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

function validId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(value);
}

// Only a complete list with a single matching name may select an existing project.
function projectId() {
  const projects = JSON.parse(railway('the list of your projects', ['list', '--json']));
  if (!Array.isArray(projects) || projects.some((p) => !validId(p?.id) || typeof p.name !== 'string'))
    stop('Railway gave no list of projects');
  const ours = projects.filter((p) => p.name === PROJECT);
  if (ours.length > 1) stop(`there are ${ours.length} projects named ${PROJECT}`);
  return ours[0]?.id;
}

let project = projectId();
const creating = project === undefined;
if (creating) {
  if (keys === undefined) stop('there is no relay yet: give the key of your Mac');
  railway('making the project', ['init', '--name', PROJECT]);
  project = projectId();
  if (!project) stop('Railway did not list the new relay project');
} else {
  // An interrupted first deploy has a production environment but no service to link yet.
  railway('opening the project', ['link', '--project', project, '--environment', 'production']);
}

function nodes(collection) {
  if (!Array.isArray(collection?.edges) || collection.pageInfo?.hasNextPage)
    stop('Railway gave an incomplete description of the relay project');
  return collection.edges.map((edge) => edge.node);
}

function inspect(environmentId, serviceId) {
  const text = railway('asking how it stands', ['status', '--json']);
  const status = JSON.parse(text);
  const environments = nodes(status.environments);
  const services = nodes(status.services);
  const environment = environments[0];
  if (
    status.id !== project ||
    status.name !== PROJECT ||
    environments.length !== 1 ||
    environment?.name !== 'production' ||
    !validId(environment.id) ||
    (environmentId !== undefined && environment.id !== environmentId)
  )
    stop('Railway did not show the expected relay project and production environment');
  const instances = nodes(environment.serviceInstances);
  if (serviceId === undefined && services.length === 0 && instances.length === 0)
    return { text, environment: environment.id, service: undefined };
  const service = services[0];
  const instance = instances[0];
  if (
    services.length !== 1 ||
    service?.name !== SERVICE ||
    !validId(service.id) ||
    (serviceId !== undefined && service.id !== serviceId) ||
    instances.length !== 1 ||
    instance?.serviceId !== service.id ||
    instance.environmentId !== environment.id
  )
    stop('Railway did not show the expected relay service in production');
  return { text, environment: environment.id, service: service.id };
}

let target = inspect();
const adding = target.service === undefined;
if (adding) {
  if (!keys) stop('the project has no relay service yet: give the key of your Mac');
  const variables = ['--variables', `PORT=${PORT}`, '--variables', `HOST_KEYS=${keys}`];
  railway('making the service', ['add', '--service', SERVICE, ...variables]);
  target = inspect(target.environment);
  if (!target.service) stop('Railway did not list the new relay service');
} else if (creating) stop('the new project was not empty');

const { environment, service } = target;
const status = () => inspect(environment, service).text;
const limits = run('the limits', process.execPath, [SETTINGS], { input: target.text });
if (!adding && keys !== undefined)
  railway('the keys', [
    'variable',
    'set',
    '--service',
    service,
    '--environment',
    environment,
    '--skip-deploys',
    `HOST_KEYS=${keys}`,
  ]);
const edit = ['environment', 'edit', '--message', 'limits', '--json'];
railway('the limits', edit, { input: limits });

const nameIn = (text) => /\b[a-z0-9-]+\.up\.railway\.app\b/.exec(text)?.[0];
const name =
  nameIn(status()) ??
  nameIn(railway('its address', ['domain', '--service', service, '--port', PORT, '--json']));
if (name === undefined) stop('Railway gave no address');

railway('the deploy', ['up', HERE, '--service', service, '--path-as-root', '--ci'], { shown: true });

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
