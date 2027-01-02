// What R-464 needs for the mark of a home, read with common programs and no permission. It prints yes and no, numbers of
// entries, and whether the mark is the one of the last run; never an address, a name or the mark itself.
//   node mark.mjs <folder that keeps the key and the last mark>
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const run = (program, ...args) => ask('', program, ...args);
const ask = (input, program, ...args) => {
  try {
    return execFileSync(program, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10_000 });
  } catch {
    return '';
  }
};
const rows = (family) =>
  run('/usr/sbin/netstat', '-rnW', '-f', family).split('\n').map((l) => l.trim().split(/\s+/));
// The entry named "default" on a physical interface. `route get default` would follow a VPN that lays two halves over it.
const physical = (on) => /^en\d+$/.test(on ?? '');
const v4 = rows('inet');
const way = v4.find((r) => r[0] === 'default' && physical(r[3]));
const [router, on] = [way?.[1], way?.[3]];
const hardware = router && / at ([0-9a-f:]{11,17}) on /.exec(run('/usr/sbin/arp', '-n', router))?.[1];
// Why there is none, without the address.
const neighbour = router ? run('/usr/sbin/arp', '-n', router) : '';
const says = hardware ? (/^(0?0|0?2)(:0?0){5}$/.test(hardware) ? 'zeros' : 'an address') : /incomplete/.test(neighbour) ? 'no answer yet' : / at /.test(neighbour) ? 'something else' : 'no row';
// What else tells this network from another (E25.md, "If the router does not say who it is"): the system's own notes of the
// connection, the router's address of IPv6, and a prefix that the home made for itself. Only whether they are there is said.
const isHardware = (a) => a !== undefined && !/^(0?0|0?2)(:0?0){5}$/.test(a);
const store = (words) => ask(`${words}\nquit\n`, '/usr/sbin/scutil');
const notes = [...store('list State:/Network/Service/.*/IPv4').matchAll(/= (State:\S+)/g)]
  .map((m) => store(`show ${m[1]}`))
  .find((text) => on && new RegExp(`InterfaceName : ${on}\\b`).test(text));
const noted = notes && /ARPResolvedHardwareAddress : ([0-9a-f:]{11,17})/.exec(notes)?.[1];
const signed = notes && /RouterHardwareAddress=([0-9a-f:]{11,17})/.exec(notes)?.[1];
/** One leaves out the zeros in front and the other does not. */
const plain = (a) => a.split(':').map((b) => parseInt(b, 16)).join(':');
const config = on ? run('/sbin/ifconfig', on) : '';
const subnet = /inet (\S+) netmask (\S+)/.exec(config);
const net = subnet && [subnet[1].split('.').map((b, i) => Number(b) & Number(`0x${subnet[2].slice(2 + 2 * i, 4 + 2 * i)}`)).join('.'), subnet[2]];
const v6 = rows('inet6').filter((r) => r[3] === on && /\/\d+$/.test(r[0] ?? '') && !/^(fe80|ff)/.test(r[0]));
const router6 = rows('inet6').some((r) => r[0] === 'default' && r[3] === on && /^fe80:.*[1-9a-f]%/.test(r[1] ?? ''));
const direct = v6.filter((r) => /^link#/.test(r[1] ?? '')).map((r) => r[0]).sort();
// A border router of Thread announces a way to its devices: a prefix that is reached through another device of the home.
const through = v6.filter((r) => !/^link#/.test(r[1] ?? ''));
// R-614 counts a private one of 64 bits from a neighbour alone. `route get` only reads the table: it says which way an
// address of that network would go, and nothing is sent. The address is made up, so it is no device's.
const counts = through.filter((r) => /^f[cd].*\/64$/i.test(r[0]) && new RegExp(`^fe80:.*%${on}$`).test(r[1]));
const taken = counts.filter((r) => {
  const said = run('/sbin/route', '-n', 'get', '-inet6', r[0].replace(/(::)?\/64$/, '::1'));
  return new RegExp(`interface: ${on}\\b`).test(said) && said.includes(`gateway: ${r[1]}`);
}).length;
const kind = on && new RegExp(`Hardware Port: (.*)\\nDevice: ${on}\\n`).exec(run('/usr/sbin/networksetup', '-listallhardwareports'))?.[1];
const tunnels = v4.filter((r) => /^(utun|ipsec|ppp)/.test(r[3] ?? ''));

const folder = process.argv[2];
let same = 'no earlier run';
if (hardware && net && folder) {
  const [keyFile, last] = [join(folder, 'mark.key'), join(folder, 'mark.last')];
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 });
  const mark = createHmac('sha256', readFileSync(keyFile, 'utf8')).update(JSON.stringify([hardware, net, direct])).digest('hex');
  if (existsSync(last)) same = readFileSync(last, 'utf8') === mark ? 'the same' : 'ANOTHER';
  writeFileSync(last, mark, { mode: 0o600 });
}
console.log(`E25 mark ${JSON.stringify({
  physicalDefault: Boolean(way), routerHardwareAddress: isHardware(hardware), theNeighbourIs: says,
  theStoreHasNotes: Boolean(notes), theStoreHasTheHardwareAddress: isHardware(noted ?? signed), theSameAsTheNeighbour: hardware && (noted ?? signed) ? plain(hardware) === plain(noted ?? signed) : 'not to be said',
  routerByIPv6: router6, prefixesOfItsOwn: direct.filter((p) => /^f[cd]/i.test(p)).length, subnet: Boolean(net),
  prefixesOnTheLink: direct.length, prefixesThroughADevice: through.length, thatCountForThread: counts.length, takenByTheSystem: taken, kind: kind ? (/wi-?fi/i.test(kind) ? 'wifi' : 'ethernet') : 'not known',
  tunnelRoutes: tunnels.length, tunnelTakesAll: tunnels.some((r) => /^(default|0\/1|0.0.0.0\/1|128.0\/1)$/.test(r[0])),
  asTheLastRun: same,
})}`);
