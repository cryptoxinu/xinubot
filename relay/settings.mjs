// What the relay may use on Railway. The platform no longer reads a `railway.json` of a new service, and without these
// limits it would give the relay whatever the plan allows, 24 processors and 24 GB, and bill what is used of them.
//   railway status --json | node settings.mjs | railway environment edit --message limits --json
//   railway status --json | node settings.mjs --check      after each deploy: ends with 1 when they do not hold
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';

const DEPLOY = {
  numReplicas: 1,
  limitOverride: { containers: { cpu: 0.25, memoryBytes: 96 * 1024 * 1024 } },
  healthcheckPath: '/healthz',
  healthcheckTimeout: 60,
  restartPolicyType: 'ALWAYS',
  // Never two copies: a phone could sit on one and the host on the other.
  overlapSeconds: 0,
  drainingSeconds: 5,
  sleepApplication: false,
};

const parts = [];
for await (const part of process.stdin) parts.push(part);
const status = JSON.parse(Buffer.concat(parts).toString('utf8'));
// This folder may be linked to one project only, and nothing else of the owner may be in it.
const services = (status.services?.edges ?? []).map((e) => e.node);
const places = (status.environments?.edges ?? []).map((e) => e.node);
// Nor may there be a second environment: which of them the limits are of would be a matter of their order.
const isOurs = status.name === 'xinu-relay' && services.length === 1 && services[0].name === 'relay';
if (!isOurs || places.length !== 1) {
  console.error(
    'not the project xinu-relay with its one service relay in one environment: nothing was changed',
  );
  process.exit(1);
}

if (process.argv[2] === '--check') {
  const place = places[0].serviceInstances?.edges?.[0]?.node;
  const { status: state, meta } = place?.latestDeployment ?? {};
  const used = meta?.serviceManifest?.deploy ?? {};
  const wrong = Object.keys(DEPLOY).filter((k) => JSON.stringify(used[k]) !== JSON.stringify(DEPLOY[k]));
  if (state !== 'SUCCESS') wrong.unshift(`the last deploy is ${state}`);
  console.log(wrong.length === 0 ? 'the limits hold' : `does not hold: ${wrong.join(', ')}`);
  process.exit(wrong.length === 0 ? 0 : 1);
}
console.log(JSON.stringify({ services: { [services[0].id]: { deploy: DEPLOY } } }));
